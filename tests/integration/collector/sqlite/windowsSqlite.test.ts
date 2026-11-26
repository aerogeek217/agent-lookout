import { copyFile, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_SQLITE_COPY_BYTES, runWindowsSqlite } from "@collector/sqlite/windowsSqlite";
import { openTestDatabase } from "@tests/support/sqlite/database";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agent-lookout-sqlite-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  }
});

describe("runWindowsSqlite", () => {
  it("exposes a 128 MiB snapshot limit", () => {
    expect(MAX_SQLITE_COPY_BYTES).toBe(128 * 1024 * 1024);
  });

  it("reads uncommitted WAL rows with includeWal and never creates or touches source sidecars", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "summaries.db");

    const writer = openTestDatabase(dbPath);
    writer.exec(
      "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT);",
    );
    writer.exec("INSERT INTO items (id, label) VALUES (1, 'checkpointed');");
    writer.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    writer.exec("INSERT INTO items (id, label) VALUES (2, 'in-wal');");

    // Keep an uncheckpointed WAL file without keeping an open writer or -shm sidecar.
    const dbBytes = await stat(dbPath);
    const walBytes = await stat(`${dbPath}-wal`);
    expect(walBytes.size).toBeGreaterThan(0);

    const filesBefore = (await readdir(dir)).sort();
    const mtimesBefore = new Map<string, number>();
    for (const name of filesBefore) {
      const info = await stat(path.join(dir, name));
      mtimesBefore.set(name, info.mtimeMs);
    }

    try {
      const withWal = await runWindowsSqlite({
        file: dbPath,
        query: "SELECT id, label FROM items ORDER BY id;",
        includeWal: true,
      });
      expect(withWal).toEqual({
        ok: true,
        stdout: JSON.stringify([
          { id: 1, label: "checkpointed" },
          { id: 2, label: "in-wal" },
        ]),
      });

      const withoutWal = await runWindowsSqlite({
        file: dbPath,
        query: "SELECT id, label FROM items ORDER BY id;",
        includeWal: false,
      });
      expect(withoutWal).toEqual({
        ok: true,
        stdout: JSON.stringify([{ id: 1, label: "checkpointed" }]),
      });

      expect((await readdir(dir)).sort()).toEqual(filesBefore);
      expect((await stat(dbPath)).size).toBe(dbBytes.size);
      expect((await stat(dbPath)).mtimeMs).toBe(mtimesBefore.get("summaries.db"));
      expect((await stat(`${dbPath}-wal`)).mtimeMs).toBe(mtimesBefore.get("summaries.db-wal"));

      // Snapshot .db + .db-wal without -shm to verify orphaned WAL recovery never writes source -shm.
      const orphanedDir = await makeTempDir();
      const orphanedDb = path.join(orphanedDir, "summaries.db");
      await copyFile(dbPath, orphanedDb);
      await copyFile(`${dbPath}-wal`, `${orphanedDb}-wal`);
      const orphanStat = await stat(orphanedDb);
      const orphanWalStat = await stat(`${orphanedDb}-wal`);

      const resNoShm = await runWindowsSqlite({
        file: orphanedDb,
        query: "SELECT id, label FROM items ORDER BY id;",
        includeWal: true,
      });
      expect(resNoShm).toEqual({
        ok: true,
        stdout: JSON.stringify([
          { id: 1, label: "checkpointed" },
          { id: 2, label: "in-wal" },
        ]),
      });
      expect((await readdir(orphanedDir)).sort()).toEqual(["summaries.db", "summaries.db-wal"]);
      expect((await stat(orphanedDb)).size).toBe(orphanStat.size);
      expect((await stat(orphanedDb)).mtimeMs).toBe(orphanStat.mtimeMs);
      expect((await stat(`${orphanedDb}-wal`)).mtimeMs).toBe(orphanWalStat.mtimeMs);
    } finally {
      writer.close();
    }
  });

  it("reads rollback-journal databases with zero or more rows", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "steps.db");

    const writer = openTestDatabase(dbPath);
    writer.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, status TEXT);");
    writer.close();

    const emptyResult = await runWindowsSqlite({
      file: dbPath,
      query: "SELECT idx, status FROM steps ORDER BY idx DESC LIMIT 1;",
      includeWal: false,
    });
    expect(emptyResult).toEqual({ ok: true, stdout: "" });

    const updater = openTestDatabase(dbPath);
    updater.exec("INSERT INTO steps (idx, status) VALUES (3, 'WAITING_FOR_USER');");
    updater.close();

    const oneResult = await runWindowsSqlite({
      file: dbPath,
      query: "SELECT idx, status FROM steps ORDER BY idx DESC LIMIT 1;",
      includeWal: false,
    });
    expect(oneResult).toEqual({
      ok: true,
      stdout: JSON.stringify([{ idx: 3, status: "WAITING_FOR_USER" }]),
    });
  });

  it("returns { ok: false } for missing files, directories, invalid SQL, and write attempts", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "ro.db");

    const writer = openTestDatabase(dbPath);
    writer.exec("CREATE TABLE items (id INTEGER PRIMARY KEY);");
    writer.close();

    expect(
      await runWindowsSqlite({
        file: path.join(dir, "missing.db"),
        query: "SELECT 1;",
      }),
    ).toEqual({ ok: false });

    expect(await runWindowsSqlite({ file: dir, query: "SELECT 1;" })).toEqual({ ok: false });

    expect(
      await runWindowsSqlite({ file: dbPath, query: "SELECT * FROM nonexistent_table;" }),
    ).toEqual({ ok: false });

    expect(
      await runWindowsSqlite({
        file: dbPath,
        query: "INSERT INTO items (id) VALUES (1);",
      }),
    ).toEqual({ ok: false });

    const afterAttempt = await runWindowsSqlite({
      file: dbPath,
      query: "SELECT id FROM items;",
    });
    expect(afterAttempt).toEqual({ ok: true, stdout: "" });
  });

  it("enforces maxCopyBytes, maxOutputBytes, and query timeouts cleanly", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "limits.db");

    const writer = openTestDatabase(dbPath);
    writer.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT);");
    writer.exec("INSERT INTO items (id, body) VALUES (1, 'abcdefghij');");
    writer.close();

    expect(
      await runWindowsSqlite({
        file: dbPath,
        query: "SELECT id, body FROM items;",
        maxCopyBytes: 128,
      }),
    ).toEqual({ ok: false });

    expect(
      await runWindowsSqlite({
        file: dbPath,
        query: "SELECT id, body FROM items;",
        maxOutputBytes: 8,
      }),
    ).toEqual({ ok: false });

    expect(
      await runWindowsSqlite({
        file: dbPath,
        query:
          "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 10000000) SELECT count(*) AS n FROM cnt;",
        timeoutMs: 25,
      }),
    ).toEqual({ ok: false });
  });

  it.skipIf(process.platform === "win32")(
    "never follows a symlinked database or -wal file",
    async () => {
      const dir = await makeTempDir();
      const realDb = path.join(dir, "real.db");
      const linkDb = path.join(dir, "link.db");

      const writer = openTestDatabase(realDb);
      writer.exec("CREATE TABLE items (id INTEGER PRIMARY KEY);");
      writer.close();

      await symlink(realDb, linkDb);
      expect(await runWindowsSqlite({ file: linkDb, query: "SELECT id FROM items;" })).toEqual({
        ok: false,
      });

      const fakeWal = path.join(dir, "real.db-wal");
      await writeFile(path.join(dir, "other.wal"), "");
      await symlink(path.join(dir, "other.wal"), fakeWal);
      expect(
        await runWindowsSqlite({ file: realDb, query: "SELECT id FROM items;", includeWal: true }),
      ).toEqual({ ok: false });
    },
  );
});
