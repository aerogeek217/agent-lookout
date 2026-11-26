import { describe, expect, test } from "vitest";

import {
  isPlainWindowsPath,
  isWindowsFolderPath,
  WINDOWS_EDITOR_PROGRAMS,
  windowsEditorOfProcess,
  windowsEditorOfProgram,
} from "@collector/editor/windows/windowsEditor";
import { EDITOR_APPS } from "@core/sessions/session";
import { processTable, type ProcessRow } from "@tests/support/node/terminal";

const HOME = "C:\\Users\\example";
const CODE_EXE = "C:\\Users\\example\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe";
const INSIDERS_EXE = "D:\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe";

describe("WINDOWS_EDITOR_PROGRAMS", () => {
  test("maps Windows Code executables to the shared EditorApp names", () => {
    expect([...WINDOWS_EDITOR_PROGRAMS.values()]).toEqual([...EDITOR_APPS]);
  });
});

describe("isPlainWindowsPath", () => {
  test.each(["C:\\", "C:\\Users\\example\\code\\demo", "D:\\My Project\\repo"])(
    "accepts canonical drive path %s",
    (value) => {
      expect(isPlainWindowsPath(value)).toBe(true);
    },
  );

  test.each([
    "",
    "C:relative",
    "code\\demo",
    "/Users/example/code/demo",
    "C:/Users/example/code/demo",
    "\\\\server\\share\\demo",
    "\\\\?\\C:\\Users\\example\\code\\demo",
    "C:\\a\\..\\b",
    "C:\\a\\.\\b",
    "C:\\a\\\\b",
    "C:\\a\\b\\",
    "C:\\a\nb",
    "C:\\a\tb",
    "C:\\a\u0000b",
    "C:\\a\u202eb",
    `C:\\${"a".repeat(1024)}`,
    null,
    42,
  ])("rejects %j", (value) => {
    expect(isPlainWindowsPath(value)).toBe(false);
  });
});

describe("isWindowsFolderPath", () => {
  test("accepts Windows project folders and rejects drive roots and home directories", () => {
    expect(isWindowsFolderPath("C:\\Users\\example\\code\\demo", HOME)).toBe(true);
    expect(isWindowsFolderPath("D:\\work\\app", HOME)).toBe(true);
    expect(isWindowsFolderPath("C:\\", HOME)).toBe(false);
    expect(isWindowsFolderPath(HOME, HOME)).toBe(false);
    expect(isWindowsFolderPath("c:\\users\\EXAMPLE", HOME)).toBe(false);
    expect(isWindowsFolderPath("C:\\Users\\example", `${HOME}\\`)).toBe(false);
    expect(isWindowsFolderPath("/Users/example/code/demo", HOME)).toBe(false);
  });
});

describe("windowsEditorOfProgram", () => {
  test("matches Code.exe and Code - Insiders.exe regardless of filename case", () => {
    expect(windowsEditorOfProgram(CODE_EXE)).toEqual({ app: "VS Code", bundle: CODE_EXE });
    expect(windowsEditorOfProgram("C:\\VSCode\\code.exe")).toEqual({
      app: "VS Code",
      bundle: "C:\\VSCode\\code.exe",
    });
    expect(windowsEditorOfProgram(INSIDERS_EXE)).toEqual({
      app: "VS Code Insiders",
      bundle: INSIDERS_EXE,
    });
    expect(windowsEditorOfProgram("C:\\Windows\\System32\\cmd.exe")).toBeNull();
    expect(windowsEditorOfProgram("\\\\server\\share\\Code.exe")).toBeNull();
  });
});

describe("windowsEditorOfProcess", () => {
  test("walks up parent processes to find VS Code on Windows", () => {
    const rows: ProcessRow[] = [
      [500, 1, "??", "C:\\Windows\\explorer.exe"],
      [800, 500, "??", CODE_EXE],
      [810, 800, "??", CODE_EXE],
      [4242, 810, "??", "C:\\Users\\example\\.local\\bin\\claude.exe"],
    ];
    expect(windowsEditorOfProcess(4242, processTable(rows))).toEqual({
      app: "VS Code",
      bundle: CODE_EXE,
    });
  });

  test("stops on system root, missing parent, or cycles", () => {
    expect(
      windowsEditorOfProcess(4242, processTable([[4242, 1, "??", "C:\\tools\\claude.exe"]])),
    ).toBeUndefined();
    const looped: ProcessRow[] = [
      [4242, 777, "??", "C:\\tools\\claude.exe"],
      [777, 4242, "??", "C:\\Windows\\System32\\cmd.exe"],
    ];
    expect(windowsEditorOfProcess(4242, processTable(looped))).toBeUndefined();
  });
});
