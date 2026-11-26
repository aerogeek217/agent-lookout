import { createHash } from "node:crypto";
import { expect, test } from "vitest";

import {
  defaultNamedPipePath,
  isWindowsNamedPipe,
  MAX_NAMED_PIPE_CHARS,
  normalizeWindowsHome,
  validateWindowsNamedPipe,
  WINDOWS_PIPE_PREFIX,
} from "@collector/answers/windows/namedPipe";

test("isWindowsNamedPipe recognizes \\\\.\\pipe\\ case-insensitively and rejects filesystem paths", () => {
  expect(isWindowsNamedPipe("\\\\.\\pipe\\agent-lookout")).toBe(true);
  expect(isWindowsNamedPipe("\\\\.\\PIPE\\Agent-Lookout_1.sock")).toBe(true);
  expect(isWindowsNamedPipe("/Users/example/.agent-lookout/answer.sock")).toBe(false);
  expect(isWindowsNamedPipe("C:\\Users\\example\\.agent-lookout\\answer.sock")).toBe(false);
  expect(isWindowsNamedPipe("\\\\server\\share\\pipe")).toBe(false);
  expect(isWindowsNamedPipe("//./pipe/agent-lookout")).toBe(false);
});

test("validateWindowsNamedPipe canonicalizes the pipe prefix and rejects invalid names", () => {
  expect(validateWindowsNamedPipe("\\\\.\\PIPE\\My-Pipe_1.sock")).toBe(
    "\\\\.\\pipe\\My-Pipe_1.sock",
  );

  const exactMaxName = "a".repeat(MAX_NAMED_PIPE_CHARS - WINDOWS_PIPE_PREFIX.length);
  expect(validateWindowsNamedPipe(`${WINDOWS_PIPE_PREFIX}${exactMaxName}`)).toBe(
    `${WINDOWS_PIPE_PREFIX}${exactMaxName}`,
  );
  expect(validateWindowsNamedPipe(`${WINDOWS_PIPE_PREFIX}${exactMaxName}x`)).toBeNull();

  for (const invalid of [
    "",
    WINDOWS_PIPE_PREFIX,
    `${WINDOWS_PIPE_PREFIX}.`,
    `${WINDOWS_PIPE_PREFIX}..`,
    `${WINDOWS_PIPE_PREFIX}sub\\pipe`,
    `${WINDOWS_PIPE_PREFIX}sub/pipe`,
    `${WINDOWS_PIPE_PREFIX}has space`,
    `${WINDOWS_PIPE_PREFIX}bad\nname`,
    `${WINDOWS_PIPE_PREFIX}pipe;calc`,
    "C:\\tmp\\answer.sock",
    "/tmp/answer.sock",
  ]) {
    expect(validateWindowsNamedPipe(invalid), invalid).toBeNull();
  }
});

test("defaultNamedPipePath normalizes Windows home case and trailing backslashes identically", () => {
  expect(normalizeWindowsHome("C:\\Users\\Example\\")).toBe("c:\\users\\example");
  expect(normalizeWindowsHome("C:\\")).toBe("c:\\");

  const canonical = defaultNamedPipePath("C:\\Users\\example");
  const expectedDigest = createHash("sha256")
    .update("c:\\users\\example", "utf8")
    .digest("hex")
    .slice(0, 32);

  expect(canonical).toBe(`\\\\.\\pipe\\agent-lookout-${expectedDigest}`);
  expect(canonical.length).toBeLessThan(MAX_NAMED_PIPE_CHARS);
  expect(defaultNamedPipePath("c:\\users\\EXAMPLE\\")).toBe(canonical);
  expect(defaultNamedPipePath("C:\\Users\\other")).not.toBe(canonical);
});
