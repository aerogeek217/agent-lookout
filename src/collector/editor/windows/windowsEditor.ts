import path from "node:path/win32";

import type { EditorApp } from "../../../core/sessions/session.ts";
import type { ProcessFacts } from "../../processes/processTable.ts";
import type { EditorWindow } from "../editorWindows.ts";

/** Windows VS Code executables whose window Jump brings forward, matching case-insensitively. */
export const WINDOWS_EDITOR_PROGRAMS: ReadonlyMap<string, EditorApp> = new Map([
  ["code.exe", "VS Code"],
  ["code - insiders.exe", "VS Code Insiders"],
]);

const MAX_WINDOWS_PATH_LENGTH = 1024;
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:\\/;
const WINDOWS_DRIVE_ROOT = /^[A-Za-z]:\\$/;
const UNSAFE_IN_PATH = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

function trimNormalizedTrailingSlash(normalized: string): string {
  return WINDOWS_DRIVE_ROOT.test(normalized) ? normalized : normalized.replace(/\\+$/, "");
}

/**
 * Whether text is a canonical Windows drive path (`C:\...`) with no `/`, `.`,
 * `..`, duplicate separators, trailing `\` (except `C:\`), or control/bidi characters.
 * UNC paths (`\\server\share`) and verbatim device paths (`\\?\...`) are rejected.
 */
export function isPlainWindowsPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_WINDOWS_PATH_LENGTH) {
    return false;
  }
  if (!WINDOWS_DRIVE_PATH.test(value) || value.includes("/")) return false;
  if (UNSAFE_IN_PATH.test(value)) return false;
  if (!WINDOWS_DRIVE_ROOT.test(value) && value.endsWith("\\")) return false;
  return path.normalize(value) === value;
}

/**
 * Whether a Windows path may be handed to an editor: a canonical drive path
 * that is not a bare drive root (`C:\`) and not any representation of `homeDirs`.
 */
export function isWindowsFolderPath(
  value: unknown,
  ...homeDirs: readonly string[]
): value is string {
  if (!isPlainWindowsPath(value) || WINDOWS_DRIVE_ROOT.test(value)) return false;
  const folder = value.toLowerCase();
  return !homeDirs.some((homeDir) => {
    if (homeDir === "") return false;
    const normalizedHome = trimNormalizedTrailingSlash(path.normalize(homeDir));
    return normalizedHome.toLowerCase() === folder;
  });
}

/**
 * The Windows VS Code installation named by an executable path, or null if not
 * a canonical Windows drive path to `Code.exe` / `Code - Insiders.exe`.
 */
export function windowsEditorOfProgram(program: string): EditorWindow | null {
  if (!isPlainWindowsPath(program)) return null;
  const app = WINDOWS_EDITOR_PROGRAMS.get(path.basename(program).toLowerCase()) ?? null;
  return app === null ? null : { app, bundle: program };
}

/**
 * Walks up a process's parent chain (`ppid`) to find the Windows VS Code
 * executable hosting it, stopping at system PID `<= 1`, missing parents, or cycles.
 */
export function windowsEditorOfProcess(
  pid: number,
  table: ReadonlyMap<number, ProcessFacts>,
): EditorWindow | undefined {
  const passed = new Set<number>();
  let current = pid;
  while (current > 1 && !passed.has(current)) {
    const facts = table.get(current);
    if (!facts) return undefined;
    const editor = windowsEditorOfProgram(facts.path);
    if (editor !== null) return editor;
    passed.add(current);
    current = facts.ppid;
  }
  return undefined;
}
