import path from "node:path/win32";

import type { TerminalApp } from "../../../core/sessions/session.ts";
import { isPlainWindowsPath, windowsEditorOfProgram } from "../../editor/windows/windowsEditor.ts";
import type { ProcessFacts } from "../../processes/processTable.ts";
import type { TerminalTab } from "../terminalTabs.ts";

const SHELL_PROGRAMS: ReadonlyMap<
  string,
  Extract<TerminalApp, "PowerShell" | "Command Prompt">
> = new Map([
  ["pwsh.exe", "PowerShell"],
  ["powershell.exe", "PowerShell"],
  ["cmd.exe", "Command Prompt"],
]);

/**
 * Finds the standalone Windows terminal window hosting `pid` by walking up its
 * ancestor chain:
 *
 * - Stops with `undefined` if VS Code (`Code.exe` / `Code - Insiders.exe`) is
 *   in the ancestor chain, so VS Code integrated terminals route through Editor Jump.
 * - Returns `"Windows Terminal"` immediately if `WindowsTerminal.exe` is an ancestor.
 * - Otherwise falls back to the closest `pwsh.exe`, `powershell.exe`, or `cmd.exe`
 *   ancestor so standalone console sessions still get Jump.
 */
export function windowsTerminalOfProcess(
  pid: number,
  table: ReadonlyMap<number, ProcessFacts>,
): TerminalTab | undefined {
  const passed = new Set<number>();
  let shell:
    { app: Extract<TerminalApp, "PowerShell" | "Command Prompt">; pid: number } | undefined;
  let current = pid;

  while (current > 1) {
    if (passed.has(current)) return undefined;
    const facts = table.get(current);
    if (!facts) break;
    if (windowsEditorOfProgram(facts.path) !== null) return undefined;
    if (isPlainWindowsPath(facts.path)) {
      const exe = path.basename(facts.path).toLowerCase();
      if (exe === "windowsterminal.exe") {
        return { app: "Windows Terminal", tty: "", pid: current };
      }
      if (shell === undefined) {
        const match = SHELL_PROGRAMS.get(exe);
        if (match !== undefined) shell = { app: match, pid: current };
      }
    }
    passed.add(current);
    current = facts.ppid;
  }

  return shell === undefined ? undefined : { app: shell.app, tty: "", pid: shell.pid };
}
