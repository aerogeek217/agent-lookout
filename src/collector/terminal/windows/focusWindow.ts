import { execFile } from "node:child_process";

import { childEnvironment } from "../../processes/childEnvironment.ts";
import { powershellExecutable } from "../../processes/windows/windowsProcesses.ts";
import type { FocusOutcome } from "../focusTab.ts";
import { terminalJumpOff } from "../program.ts";

/** How long PowerShell gets to focus a Windows terminal window. */
export const WINDOWS_FOCUS_TIMEOUT_MS = 5_000;

const MAX_OUTPUT_BYTES = 64 * 1024;
const FOUND = "found";
const MISSING = "missing";

/**
 * Fixed static PowerShell block accepting one integer PID (`$args[0]`), restoring
 * any minimized main window via Win32 `ShowWindowAsync`, and calling
 * `SetForegroundWindow`. No path or session text ever enters this script.
 */
export const WINDOWS_FOCUS_SCRIPT = [
  "& {",
  "$ErrorActionPreference = 'Stop';",
  `if ($args.Count -lt 1) { Write-Output '${MISSING}'; exit 0 }`,
  "$targetPid = 0;",
  `if (-not [int]::TryParse([string]$args[0], [ref]$targetPid) -or $targetPid -le 0) { Write-Output '${MISSING}'; exit 0 }`,
  `try { $proc = Get-Process -Id $targetPid -ErrorAction Stop } catch { Write-Output '${MISSING}'; exit 0 }`,
  "$hwnd = $proc.MainWindowHandle;",
  `if ($hwnd -eq [IntPtr]::Zero) { Write-Output '${MISSING}'; exit 0 }`,
  `$win32 = Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);' -Name 'Win32WindowFocus' -Namespace 'AgentLookout' -PassThru;`,
  "if ($win32::IsIconic($hwnd)) { [void]$win32::ShowWindowAsync($hwnd, 9) }",
  "[void]$win32::SetForegroundWindow($hwnd);",
  `Write-Output '${FOUND}'`,
  "}",
].join(" ");

/** Brings a Windows terminal window to the foreground by host process ID. Never rejects. */
export type RunWindowsFocus = (pid: number) => Promise<FocusOutcome>;

/** Interprets what `WINDOWS_FOCUS_SCRIPT` printed into a `FocusOutcome`. */
export function windowsFocusOutcome(ok: boolean, stdout: string): FocusOutcome {
  if (!ok) return { ok: false, reason: "failed" };
  const said = stdout.trim();
  if (said === FOUND) return { ok: true };
  if (said === MISSING) return { ok: false, reason: "tab-gone" };
  return { ok: false, reason: "failed" };
}

/**
 * Runs PowerShell directly (never via a shell) with stdin closed and `windowsHide: true`
 * to bring `pid`'s main window to the front.
 */
export function focusWindowsWindow(
  pid: number,
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<FocusOutcome> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return Promise.resolve({ ok: false, reason: "tab-gone" });
  }
  const env = options.env ?? process.env;
  const program = powershellExecutable(env);
  const timeout = options.timeoutMs ?? WINDOWS_FOCUS_TIMEOUT_MS;

  return new Promise((resolve) => {
    try {
      const child = execFile(
        program,
        ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_FOCUS_SCRIPT, String(pid)],
        {
          env: childEnvironment(env),
          timeout,
          maxBuffer: MAX_OUTPUT_BYTES,
          encoding: "utf8",
          windowsHide: true,
        },
        (error, stdout) => {
          resolve(windowsFocusOutcome(!error, stdout ?? ""));
        },
      );
      child.stdin?.end();
    } catch {
      resolve({ ok: false, reason: "failed" });
    }
  });
}

/** Returns the Windows terminal focus runner, or a no-op when turned off or not on Windows. */
export function createWindowsFocusRunner(options: {
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}): RunWindowsFocus {
  const platform = options.platform ?? process.platform;
  const off = terminalJumpOff(options.env) || platform !== "win32";
  return async (pid) =>
    off ? { ok: false, reason: "failed" } : focusWindowsWindow(pid, { env: options.env });
}
