import { createHash } from "node:crypto";
import path from "node:path";

/**
 * Windows named pipe naming and validation for Claude Code permission prompt
 * answering (`../hookSocket.ts`, `../answerSettings.ts`).
 *
 * Agent Lookout listens on Unix domain sockets on macOS/Linux and per-user
 * Windows named pipes under `\\.\pipe\` on Windows so web pages cannot connect
 * and the default endpoint is deterministic from the user's home directory
 * without touching the filesystem under `\\.\pipe\`.
 */

export const WINDOWS_PIPE_PREFIX = "\\\\.\\pipe\\";

/** Maximum character length of a Windows named pipe path enforced by Agent Lookout. */
export const MAX_NAMED_PIPE_CHARS = 256;

const VALID_PIPE_NAME = /^[A-Za-z0-9._-]+$/;

/** Whether `candidate` addresses the Windows named pipe namespace (`\\.\pipe\...`). */
export function isWindowsNamedPipe(candidate: string): boolean {
  return candidate.toLowerCase().startsWith(WINDOWS_PIPE_PREFIX);
}

/**
 * Normalizes and validates a Windows named pipe path (`\\.\pipe\<name>`), or
 * returns `null` when it escapes the pipe namespace, uses unsafe characters,
 * or exceeds `MAX_NAMED_PIPE_CHARS`.
 */
export function validateWindowsNamedPipe(candidate: string): string | null {
  if (candidate.length > MAX_NAMED_PIPE_CHARS || !isWindowsNamedPipe(candidate)) return null;
  const name = candidate.slice(WINDOWS_PIPE_PREFIX.length);
  if (name === "" || name === "." || name === ".." || !VALID_PIPE_NAME.test(name)) return null;
  return `${WINDOWS_PIPE_PREFIX}${name}`;
}

/**
 * Normalizes a Windows home directory path for deterministic hashing in both
 * Node and the plugin's PowerShell hook.
 */
export function normalizeWindowsHome(homeDir: string): string {
  const resolved = path.win32.resolve(homeDir);
  const trimmed = resolved.length > 3 ? resolved.replace(/\\+$/, "") : resolved;
  return trimmed.toLowerCase();
}

/**
 * The default per-user named pipe for a Windows home directory:
 * `\\.\pipe\agent-lookout-<32-hex-sha256>`.
 */
export function defaultNamedPipePath(homeDir: string): string {
  const digest = createHash("sha256")
    .update(normalizeWindowsHome(homeDir), "utf8")
    .digest("hex")
    .slice(0, 32);
  return `${WINDOWS_PIPE_PREFIX}agent-lookout-${digest}`;
}
