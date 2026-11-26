import { describe, expect, test } from "vitest";

import {
  parseWindowsProcesses,
  POWERSHELL_PROCESS_SCRIPT,
  powershellExecutable,
  runWindowsProcesses,
} from "@collector/processes/windows/windowsProcesses";

describe("POWERSHELL_PROCESS_SCRIPT", () => {
  test("never queries CommandLine", () => {
    expect(POWERSHELL_PROCESS_SCRIPT).not.toMatch(/CommandLine/i);
    expect(POWERSHELL_PROCESS_SCRIPT).toContain("Win32_Process");
    expect(POWERSHELL_PROCESS_SCRIPT).toContain("ToFileTimeUtc()");
  });
});

describe("powershellExecutable", () => {
  test("resolves powershell.exe under SystemRoot and ignores PATH", () => {
    expect(powershellExecutable({ SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(powershellExecutable({ systemroot: "C:\\Windows" })).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(powershellExecutable({ SystemRoot: "relative\\path" })).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(powershellExecutable({})).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
  });
});

describe("parseWindowsProcesses", () => {
  test("reads tab-separated Windows process entries including FILETIME and executable path", () => {
    const stdout = [
      "4\t0\t134401330000000000\tSystem\t",
      "12756\t34948\t134401891606606980\tclaude.exe\tC:\\Users\\example\\.local\\bin\\claude.exe",
      "33948\t34948\t\tlanguage_server.exe\tC:\\Users\\example\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\language_server.exe",
    ].join("\r\n");

    const map = parseWindowsProcesses(stdout);
    expect([...map.entries()]).toEqual([
      [
        4,
        {
          pid: 4,
          ppid: 0,
          startFileTime: "134401330000000000",
          name: "System",
          executablePath: null,
        },
      ],
      [
        12756,
        {
          pid: 12756,
          ppid: 34948,
          startFileTime: "134401891606606980",
          name: "claude.exe",
          executablePath: "C:\\Users\\example\\.local\\bin\\claude.exe",
        },
      ],
      [
        33948,
        {
          pid: 33948,
          ppid: 34948,
          startFileTime: null,
          name: "language_server.exe",
          executablePath:
            "C:\\Users\\example\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\language_server.exe",
        },
      ],
    ]);
  });

  test("skips malformed lines, non-positive pids, and invalid FILETIMEs", () => {
    const stdout = [
      "",
      "0\t0\t134401330000000000\tIdle\t",
      "-5\t1\t134401330000000000\tBad\t",
      "abc\t1\t134401330000000000\tBad\t",
      "10\t2\t12345\tshorttime.exe\tC:\\bin\\shorttime.exe",
      "only-two\tcolumns",
    ].join("\n");

    const map = parseWindowsProcesses(stdout);
    expect([...map.entries()]).toEqual([
      [
        10,
        {
          pid: 10,
          ppid: 2,
          startFileTime: null,
          name: "shorttime.exe",
          executablePath: "C:\\bin\\shorttime.exe",
        },
      ],
    ]);
  });
});

describe("runWindowsProcesses", () => {
  test("returns { ok: false } on non-Windows platforms without running anything", async () => {
    expect(await runWindowsProcesses({ platform: "darwin" })).toEqual({ ok: false });
    expect(await runWindowsProcesses({ platform: "linux" })).toEqual({ ok: false });
  });
});
