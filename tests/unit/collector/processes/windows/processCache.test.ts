import { describe, expect, test } from "vitest";

import {
  createWindowsProcessCache,
  WINDOWS_PROCESS_CACHE_TTL_MS,
} from "@collector/processes/windows/processCache";
import type {
  WindowsProcessAnswer,
  WindowsProcessEntry,
} from "@collector/processes/windows/windowsProcesses";

const entry = (pid: number): WindowsProcessEntry => ({
  pid,
  ppid: 1,
  startFileTime: "134401891606606980",
  name: "claude.exe",
  executablePath: "C:\\Users\\example\\.local\\bin\\claude.exe",
});

const answerWith = (pid: number): WindowsProcessAnswer => ({
  ok: true,
  processes: new Map([[pid, entry(pid)]]),
});

describe("createWindowsProcessCache", () => {
  test("caches successful snapshots within TTL and refreshes after expiry", async () => {
    let clock = 1_000;
    let calls = 0;
    const cache = createWindowsProcessCache({
      now: () => clock,
      read: async () => {
        calls += 1;
        return answerWith(100 + calls);
      },
    });

    const first = await cache.read();
    expect(first.ok && first.processes.has(101)).toBe(true);
    expect(calls).toBe(1);

    clock += WINDOWS_PROCESS_CACHE_TTL_MS - 1;
    const second = await cache.read();
    expect(second.ok && second.processes.has(101)).toBe(true);
    expect(calls).toBe(1);

    clock += 1;
    const third = await cache.read();
    expect(third.ok && third.processes.has(102)).toBe(true);
    expect(calls).toBe(2);
  });

  test("refreshes when fresh is true or when the clock moves back", async () => {
    let clock = 10_000;
    let calls = 0;
    const cache = createWindowsProcessCache({
      now: () => clock,
      read: async () => {
        calls += 1;
        return answerWith(200 + calls);
      },
    });

    await cache.read();
    expect(calls).toBe(1);

    const forced = await cache.read({ fresh: true });
    expect(forced.ok && forced.processes.has(202)).toBe(true);
    expect(calls).toBe(2);

    clock -= 1;
    const rewound = await cache.read();
    expect(rewound.ok && rewound.processes.has(203)).toBe(true);
    expect(calls).toBe(3);
  });

  test("coalesces concurrent callers into a single process query", async () => {
    let calls = 0;
    let release!: (answer: WindowsProcessAnswer) => void;
    const cache = createWindowsProcessCache({
      read: () => {
        calls += 1;
        return new Promise<WindowsProcessAnswer>((resolve) => {
          release = resolve;
        });
      },
    });

    const p1 = cache.read();
    const p2 = cache.read();
    const p3 = cache.read();
    expect(calls).toBe(1);

    release(answerWith(300));
    const [a1, a2, a3] = await Promise.all([p1, p2, p3]);
    expect(a1.ok && a1.processes.has(300)).toBe(true);
    expect(a2).toBe(a1);
    expect(a3).toBe(a1);
  });

  test("never caches failures or thrown errors", async () => {
    let calls = 0;
    const cache = createWindowsProcessCache({
      read: async () => {
        calls += 1;
        if (calls === 1) return { ok: false };
        if (calls === 2) throw new Error("boom");
        return answerWith(400);
      },
    });

    expect(await cache.read()).toEqual({ ok: false });
    expect(await cache.read()).toEqual({ ok: false });
    const third = await cache.read();
    expect(third.ok && third.processes.has(400)).toBe(true);
    expect(calls).toBe(3);
  });
});
