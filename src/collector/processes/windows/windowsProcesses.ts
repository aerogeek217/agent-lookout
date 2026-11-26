import { execFile } from "node:child_process";
import path from "node:path";

import { variable } from "../../files/paths.ts";

/**
 * Reads running Windows processes via PowerShell's `Get-CimInstance Win32_Process`,
 * invoked directly with no shell, stdin closed, `windowsHide: true`, a fixed
 * script and a timeout. Never uses `wmic.exe` (removed in Windows 11 24H2+) and
 * never queries `CommandLine`.
 */

/** How long PowerShell gets to list Windows processes. */
export const WINDOWS_PS_TIMEOUT_MS = 8_000;

/** Ceiling on stdout read from `Get-CimInstance Win32_Process`. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Fixed static PowerShell command: PID, parent PID, UTC FILETIME, process name, executable path. */
export const POWERSHELL_PROCESS_SCRIPT =
  'Get-CimInstance Win32_Process | ForEach-Object { "{0}`t{1}`t{2}`t{3}`t{4}" -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { "" }), $_.Name, $_.ExecutablePath }';

export interface WindowsProcessEntry {
  pid: number;
  ppid: number;
  /** UTC Windows FILETIME (100ns ticks since 1601-01-01), or null when unavailable. */
  startFileTime: string | null;
  name: string;
  executablePath: string | null;
}

export type WindowsProcessAnswer =
  { ok: true; processes: Map<number, WindowsProcessEntry> } | { ok: false };

const NOT_RUN: WindowsProcessAnswer = { ok: false };
const FILETIME_DIGITS = /^\d{17,19}$/;
const INTEGER = /^\d+$/;

/** Full path to Windows PowerShell 5.1 under SystemRoot (never resolved from PATH). */
export function powershellExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const named = variable(env, "SystemRoot", "win32")?.trim();
  const root = named && path.win32.isAbsolute(named) ? named : "C:\\Windows";
  return path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** Parses tab-separated lines printed by `POWERSHELL_PROCESS_SCRIPT`. Malformed lines are skipped. */
export function parseWindowsProcesses(stdout: string): Map<number, WindowsProcessEntry> {
  const processes = new Map<number, WindowsProcessEntry>();
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const parts = line.split("\t");
    if (parts.length < 5) continue;
    const [pidText, ppidText, fileTimeText, nameText, ...rest] = parts as [
      string,
      string,
      string,
      string,
      ...string[],
    ];
    const pidRaw = pidText.trim();
    const ppidRaw = ppidText.trim();
    if (!INTEGER.test(pidRaw) || !INTEGER.test(ppidRaw)) continue;
    const pid = Number(pidRaw);
    const ppid = Number(ppidRaw);
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(ppid) || ppid < 0) {
      continue;
    }
    const rawTime = fileTimeText.trim();
    const startFileTime = FILETIME_DIGITS.test(rawTime) ? rawTime : null;
    const name = nameText.trim();
    const executableRaw = rest.join("\t").trim();
    const executablePath = executableRaw === "" ? null : executableRaw;
    processes.set(pid, { pid, ppid, startFileTime, name, executablePath });
  }
  return processes;
}

export interface RunWindowsProcessesOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}

/** Lists Windows processes once via PowerShell. Never rejects; resolves `{ ok: false }` off Windows or on failure. */
export function runWindowsProcesses(
  options: RunWindowsProcessesOptions = {},
): Promise<WindowsProcessAnswer> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return Promise.resolve(NOT_RUN);
  const env = options.env ?? process.env;
  return new Promise((resolve) => {
    try {
      const child = execFile(
        powershellExecutable(env),
        ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_PROCESS_SCRIPT],
        {
          env,
          timeout: options.timeoutMs ?? WINDOWS_PS_TIMEOUT_MS,
          maxBuffer: MAX_OUTPUT_BYTES,
          encoding: "utf8",
          windowsHide: true,
        },
        (error, stdout) => {
          if (error) {
            resolve(NOT_RUN);
            return;
          }
          const processes = parseWindowsProcesses(String(stdout ?? ""));
          resolve(processes.size > 0 ? { ok: true, processes } : NOT_RUN);
        },
      );
      child.stdin?.end();
    } catch {
      resolve(NOT_RUN);
    }
  });
}
