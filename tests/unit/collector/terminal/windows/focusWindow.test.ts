import { describe, expect, test, vi } from "vitest";

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

import { execFile } from "node:child_process";

import {
  createWindowsFocusRunner,
  focusWindowsWindow,
  WINDOWS_FOCUS_SCRIPT,
  WINDOWS_FOCUS_TIMEOUT_MS,
  windowsFocusOutcome,
} from "@collector/terminal/windows/focusWindow";

describe("WINDOWS_FOCUS_SCRIPT", () => {
  test("keeps all session/user data out of the static script and checks MainWindowHandle", () => {
    expect(WINDOWS_FOCUS_SCRIPT).toContain("SetForegroundWindow");
    expect(WINDOWS_FOCUS_SCRIPT).toContain("ShowWindowAsync");
    expect(WINDOWS_FOCUS_SCRIPT).toContain("MainWindowHandle");
    expect(WINDOWS_FOCUS_SCRIPT).toContain("$args[0]");
  });
});

describe("windowsFocusOutcome", () => {
  test("maps found, missing, and failure outputs", () => {
    expect(windowsFocusOutcome(true, "found\r\n")).toEqual({ ok: true });
    expect(windowsFocusOutcome(true, "missing\r\n")).toEqual({ ok: false, reason: "tab-gone" });
    expect(windowsFocusOutcome(true, "unexpected")).toEqual({ ok: false, reason: "failed" });
    expect(windowsFocusOutcome(false, "found")).toEqual({ ok: false, reason: "failed" });
  });
});

describe("focusWindowsWindow", () => {
  test("rejects non-positive or non-integer PIDs without starting PowerShell", async () => {
    vi.mocked(execFile).mockClear();
    expect(await focusWindowsWindow(0)).toEqual({ ok: false, reason: "tab-gone" });
    expect(await focusWindowsWindow(-1)).toEqual({ ok: false, reason: "tab-gone" });
    expect(await focusWindowsWindow(1.5)).toEqual({ ok: false, reason: "tab-gone" });
    expect(execFile).not.toHaveBeenCalled();
  });

  test("invokes powershell.exe directly with WINDOWS_FOCUS_SCRIPT, PID arg, windowsHide, and stdin closed", async () => {
    vi.mocked(execFile).mockClear();
    const end = vi.fn();
    vi.mocked(execFile).mockImplementation(((
      _file: string,
      _args: readonly string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string) => void,
    ) => {
      callback(null, "found\r\n");
      return { stdin: { end } };
    }) as unknown as typeof execFile);

    const outcome = await focusWindowsWindow(4242, { env: { SystemRoot: "C:\\Windows" } });
    expect(outcome).toEqual({ ok: true });
    expect(end).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledTimes(1);
    const [program, args, options] = vi.mocked(execFile).mock.calls[0] ?? [];
    expect(program).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(args).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_FOCUS_SCRIPT,
      "4242",
    ]);
    expect(options).toMatchObject({ timeout: WINDOWS_FOCUS_TIMEOUT_MS, windowsHide: true });
  });
});

describe("createWindowsFocusRunner", () => {
  test("runs nothing when AGENT_LOOKOUT_TERMINAL_JUMP is off or platform is not win32", async () => {
    vi.mocked(execFile).mockClear();
    const offEnv = createWindowsFocusRunner({
      env: { AGENT_LOOKOUT_TERMINAL_JUMP: "off" },
      platform: "win32",
    });
    const linux = createWindowsFocusRunner({ env: {}, platform: "linux" });
    expect(await offEnv(4242)).toEqual({ ok: false, reason: "failed" });
    expect(await linux(4242)).toEqual({ ok: false, reason: "failed" });
    expect(execFile).not.toHaveBeenCalled();
  });
});
