import { describe, expect, test } from "vitest";

import { windowsTerminalOfProcess } from "@collector/terminal/windows/windowsTerminal";
import { processTable, type ProcessRow } from "@tests/support/node/terminal";

const WT = "C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\WindowsTerminal.exe";
const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const CMD = "C:\\Windows\\System32\\cmd.exe";
const VSCODE = "C:\\Users\\example\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe";
const CLAUDE = "C:\\Users\\example\\.local\\bin\\claude.exe";
const CLAUDE_DESKTOP = "C:\\Program Files\\Claude\\Claude.exe";

describe("windowsTerminalOfProcess", () => {
  test("finds Windows Terminal above PowerShell or cmd and targets the Windows Terminal PID", () => {
    const rows: ProcessRow[] = [
      [500, 1, "??", "C:\\Windows\\explorer.exe"],
      [1000, 500, "??", WT],
      [1050, 1000, "??", "C:\\Windows\\System32\\OpenConsole.exe"],
      [1100, 1000, "??", PWSH],
      [4242, 1100, "??", CLAUDE],
    ];
    expect(windowsTerminalOfProcess(4242, processTable(rows))).toEqual({
      app: "Windows Terminal",
      tty: "",
      pid: 1000,
    });
  });

  test("falls back to standalone pwsh, powershell, or cmd when Windows Terminal is absent", () => {
    expect(
      windowsTerminalOfProcess(
        4242,
        processTable([
          [900, 1, "??", "C:\\Windows\\explorer.exe"],
          [1100, 900, "??", PWSH],
          [4242, 1100, "??", CLAUDE],
        ]),
      ),
    ).toEqual({ app: "PowerShell", tty: "", pid: 1100 });

    expect(
      windowsTerminalOfProcess(
        4242,
        processTable([
          [1100, 1, "??", POWERSHELL],
          [1200, 1100, "??", CMD],
          [4242, 1200, "??", CLAUDE],
        ]),
      ),
    ).toEqual({ app: "Command Prompt", tty: "", pid: 1200 });
  });

  test("excludes VS Code integrated terminals so they route via Editor Jump instead", () => {
    const rows: ProcessRow[] = [
      [800, 1, "??", VSCODE],
      [900, 800, "??", PWSH],
      [4242, 900, "??", CLAUDE],
    ];
    expect(windowsTerminalOfProcess(4242, processTable(rows))).toBeUndefined();
  });

  test("returns undefined for Claude Desktop, missing parents, or cycles", () => {
    expect(
      windowsTerminalOfProcess(
        4242,
        processTable([
          [800, 1, "??", CLAUDE_DESKTOP],
          [4242, 800, "??", CLAUDE],
        ]),
      ),
    ).toBeUndefined();
    expect(windowsTerminalOfProcess(4242, processTable([]))).toBeUndefined();
    expect(
      windowsTerminalOfProcess(
        4242,
        processTable([
          [4242, 5000, "??", CLAUDE],
          [5000, 4242, "??", PWSH],
        ]),
      ),
    ).toBeUndefined();
  });
});
