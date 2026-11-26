import { constants as fsConstants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { mkdtemp, open, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { openWithoutFollowing } from "../files/noFollow.ts";

/** Hard cap on a single SQLite file or WAL snapshot copied to temp storage (128 MiB). */
export const MAX_SQLITE_COPY_BYTES = 128 * 1024 * 1024;

/** Default query timeout in milliseconds, matching `sqlite3` on macOS and Linux. */
export const DEFAULT_SQLITE_TIMEOUT_MS = 5_000;

/** Default cap on UTF-8 JSON bytes returned from a query (4 MiB). */
export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Result of a read-only Windows SQLite query, matching `SqliteAnswer`. */
export type WindowsSqliteAnswer = { ok: true; stdout: string } | { ok: false };

/** Options for {@link runWindowsSqlite}. */
export interface WindowsSqliteOptions {
  file: string;
  query: string;
  includeWal?: boolean;
  timeoutMs?: number;
  maxCopyBytes?: number;
  maxOutputBytes?: number;
}

/** Test seam matching {@link runWindowsSqlite}. */
export type RunWindowsSqlite = (options: WindowsSqliteOptions) => Promise<WindowsSqliteAnswer>;

const COPY_CHUNK_BYTES = 64 * 1024;
const WORKER_SCRIPT = `
(async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { parentPort, workerData } = await import("node:worker_threads");
  const { dbPath, query, maxOutputBytes } = workerData;
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;");
    const stmt = db.prepare(query);
    stmt.setReadBigInts(false);
    const rows = stmt.all();
    const stdout = rows.length === 0 ? "" : JSON.stringify(rows);
    if (Buffer.byteLength(stdout, "utf8") > maxOutputBytes) {
      parentPort.postMessage({ ok: false });
    } else {
      parentPort.postMessage({ ok: true, stdout });
    }
  } finally {
    db.close();
  }
})().catch(() => {
  import("node:worker_threads")
    .then(({ parentPort }) => parentPort?.postMessage({ ok: false }))
    .catch(() => {});
});
`;

function errorCodeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

async function copyHandleToFile(
  source: FileHandle,
  destFile: string,
  maxBytes: number,
): Promise<boolean> {
  const stat = await source.stat();
  if (!stat.isFile() || stat.size > maxBytes) return false;
  const target = await open(
    destFile,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
    0o600,
  );
  try {
    if (stat.size === 0) return true;
    const chunk = Buffer.allocUnsafe(Math.min(stat.size, COPY_CHUNK_BYTES));
    let offset = 0;
    while (true) {
      const { bytesRead } = await source.read(chunk, 0, chunk.length, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
      if (offset > maxBytes) return false;
      let written = 0;
      while (written < bytesRead) {
        const result = await target.write(chunk, written, bytesRead - written);
        written += result.bytesWritten;
      }
    }
    return true;
  } finally {
    await target.close().catch(() => {});
  }
}

async function copyWalIfPresent(
  walSource: string,
  walDest: string,
  maxBytes: number,
): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await openWithoutFollowing(walSource, fsConstants.O_RDONLY);
  } catch (error) {
    const code = errorCodeOf(error);
    return code === "ENOENT" || code === "ENOTDIR";
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) return false;
    if (stat.size === 0) return true;
    return await copyHandleToFile(handle, walDest, maxBytes);
  } finally {
    await handle.close().catch(() => {});
  }
}

function isValidWorkerAnswer(value: unknown): value is WindowsSqliteAnswer {
  if (typeof value !== "object" || value === null || !("ok" in value)) return false;
  const candidate = value as { ok: unknown; stdout?: unknown };
  if (candidate.ok === false) return true;
  return candidate.ok === true && typeof candidate.stdout === "string";
}

function queryCopiedDatabase(
  dbPath: string,
  query: string,
  timeoutMs: number,
  maxOutputBytes: number,
): Promise<WindowsSqliteAnswer> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER_SCRIPT, {
      eval: true,
      execArgv: ["--disable-warning=ExperimentalWarning"],
      workerData: { dbPath, query, maxOutputBytes },
    });
    let answer: WindowsSqliteAnswer = { ok: false };
    let settled = false;

    const finish = (result: WindowsSqliteAnswer, terminateFirst: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!terminateFirst) {
        resolve(result);
        return;
      }
      worker
        .terminate()
        .catch(() => {})
        .finally(() => resolve(result));
    };

    const timer = setTimeout(() => {
      finish({ ok: false }, true);
    }, timeoutMs);
    timer.unref?.();

    worker.once("message", (msg: unknown) => {
      if (isValidWorkerAnswer(msg)) answer = msg;
    });
    worker.once("error", () => {
      finish({ ok: false }, false);
    });
    worker.once("exit", () => {
      finish(answer, false);
    });
  });
}

/**
 * Run one fixed SQLite query without ever writing to the source directory.
 *
 * `node:sqlite`'s `DatabaseSync` rejects `file:` URIs and writes `-wal`/`-shm`
 * sidecars even when `{ readOnly: true }`, so this reads the database (and optional
 * `-wal`) strictly read-only via {@link openWithoutFollowing} into an ephemeral
 * directory under `os.tmpdir()`, executes the query inside a worker thread with
 * `PRAGMA query_only = ON` and `PRAGMA trusted_schema = OFF`, and removes the
 * snapshot in `finally`.
 */
export async function runWindowsSqlite(
  options: WindowsSqliteOptions,
): Promise<WindowsSqliteAnswer> {
  const {
    file,
    query,
    includeWal = false,
    timeoutMs = DEFAULT_SQLITE_TIMEOUT_MS,
    maxCopyBytes = MAX_SQLITE_COPY_BYTES,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  } = options;

  let mainHandle: FileHandle;
  try {
    mainHandle = await openWithoutFollowing(file, fsConstants.O_RDONLY);
  } catch {
    return { ok: false };
  }

  let tempDir: string | null = null;
  try {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "agent-lookout-sqlite-"));
    const tempDb = path.join(tempDir, "snapshot.db");
    const copiedMain = await copyHandleToFile(mainHandle, tempDb, maxCopyBytes);
    await mainHandle.close().catch(() => {});
    if (!copiedMain) return { ok: false };

    if (includeWal) {
      const copiedWal = await copyWalIfPresent(`${file}-wal`, `${tempDb}-wal`, maxCopyBytes);
      if (!copiedWal) return { ok: false };
    }

    return await queryCopiedDatabase(tempDb, query, timeoutMs, maxOutputBytes);
  } catch {
    await mainHandle.close().catch(() => {});
    return { ok: false };
  } finally {
    if (tempDir !== null) {
      await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(
        () => {},
      );
    }
  }
}
