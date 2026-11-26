import type { ProcessFacts } from "../processTable.ts";
import {
  runWindowsProcesses,
  type WindowsProcessAnswer,
  type WindowsProcessEntry,
} from "./windowsProcesses.ts";

/** How long a Windows process table snapshot is reused across polls and adapters. */
export const WINDOWS_PROCESS_CACHE_TTL_MS = 5_000;

export interface WindowsProcessCacheOptions {
  read?: () => Promise<WindowsProcessAnswer>;
  now?: () => number;
  ttlMs?: number;
}

export interface WindowsProcessCache {
  read(options?: { fresh?: boolean }): Promise<WindowsProcessAnswer>;
}

/**
 * Caches Windows process snapshots briefly and coalesces concurrent callers so
 * multiple adapters polling at once share one PowerShell invocation. Failures
 * are never cached.
 */
export function createWindowsProcessCache(
  options: WindowsProcessCacheOptions = {},
): WindowsProcessCache {
  const read = options.read ?? (() => runWindowsProcesses());
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? WINDOWS_PROCESS_CACHE_TTL_MS;

  let cached: { at: number; processes: Map<number, WindowsProcessEntry> } | null = null;
  let inFlight: Promise<WindowsProcessAnswer> | null = null;
  let requestSeq = 0;

  return {
    async read(readOptions = {}) {
      const at = now();
      if (!readOptions.fresh && cached !== null && at >= cached.at && at - cached.at < ttlMs) {
        return { ok: true, processes: cached.processes };
      }
      if (inFlight !== null) return inFlight;

      const seq = ++requestSeq;
      const promise = (async (): Promise<WindowsProcessAnswer> => {
        try {
          const answer = await read();
          if (answer.ok) {
            cached = { at: now(), processes: answer.processes };
          }
          return answer;
        } catch {
          return { ok: false };
        } finally {
          if (requestSeq === seq) inFlight = null;
        }
      })();
      inFlight = promise;
      return promise;
    },
  };
}

const defaultCache = createWindowsProcessCache();

/** Reads the cached Windows process table, or refreshes it if expired or `fresh` is true. */
export function readWindowsProcesses(options?: { fresh?: boolean }): Promise<WindowsProcessAnswer> {
  return defaultCache.read(options);
}

/** UTC FILETIME start values for the requested Windows PIDs, omitting any missing or unavailable. */
export async function readWindowsProcessStarts(
  pids: readonly number[],
  options: { fresh?: boolean } = {},
): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  const answer = await readWindowsProcesses(options);
  if (!answer.ok) return new Map();
  const starts = new Map<number, string>();
  for (const pid of pids) {
    const entry = answer.processes.get(pid);
    if (entry?.startFileTime) starts.set(pid, entry.startFileTime);
  }
  return starts;
}

/** Each Windows process's parent PID, or empty when processes could not be read. */
export async function readWindowsProcessParents(): Promise<Map<number, number>> {
  const answer = await readWindowsProcesses();
  if (!answer.ok) return new Map();
  const parents = new Map<number, number>();
  for (const [pid, entry] of answer.processes) parents.set(pid, entry.ppid);
  return parents;
}

/** Windows processes shaped as `ProcessFacts` (`executablePath` falling back to `name`). */
export async function readWindowsProcessTable(): Promise<Map<number, ProcessFacts>> {
  const answer = await readWindowsProcesses();
  if (!answer.ok) return new Map();
  const table = new Map<number, ProcessFacts>();
  for (const [pid, entry] of answer.processes) {
    table.set(pid, {
      ppid: entry.ppid,
      tty: "",
      path: entry.executablePath ?? entry.name,
    });
  }
  return table;
}
