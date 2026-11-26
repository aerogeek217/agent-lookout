// The Agent Lookout plugin's hook, run as Claude Code runs it: on POSIX its
// `ask-agent-lookout.sh` script, and on Windows its PowerShell implementation
// `ask-agent-lookout.ps1`, with a permission request of the test's own on
// stdin, sent to the test's own endpoint. No Claude Code is run, and the hook
// reaches no socket or pipe but the one the test names. Each run is ended when
// its test finishes.

import { spawn } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { onTestFinished } from "vitest";

const SH_SCRIPT = fileURLToPath(
  new URL("../../../plugins/agent-lookout/hooks/ask-agent-lookout.sh", import.meta.url),
);
const PS_SCRIPT = fileURLToPath(
  new URL("../../../plugins/agent-lookout/hooks/ask-agent-lookout.ps1", import.meta.url),
);

/** What the hook printed for Claude Code, and how it exited. */
export interface HookRun {
  code: number | null;
  stdout: string;
}

/** Runs the hook for a request of `sessionId`'s, and resolves once it exits. */
export function runPermissionHook(
  socketPath: string,
  request: { sessionId: string; toolName: string; toolInput: unknown },
): Promise<HookRun> {
  const isWindows = process.platform === "win32";
  const child = isWindows
    ? spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", PS_SCRIPT],
        {
          env: {
            SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
            TEMP: process.env.TEMP ?? os.tmpdir(),
            TMP: process.env.TMP ?? os.tmpdir(),
            USERPROFILE: "C:\\nonexistent-home",
            AGENT_LOOKOUT_ANSWER_SOCKET: socketPath,
          },
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
        },
      )
    : spawn("/bin/sh", [SH_SCRIPT], {
        env: {
          PATH: "/usr/bin:/bin",
          HOME: "/nonexistent-home",
          AGENT_LOOKOUT_ANSWER_SOCKET: socketPath,
        },
        stdio: ["pipe", "pipe", "ignore"],
      });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  // Once its output has been read: Node can say it has exited before that.
  const done = new Promise<HookRun>((resolve) =>
    child.once("close", (code) => resolve({ code, stdout })),
  );
  onTestFinished(() => {
    child.kill("SIGKILL");
  });
  // With no socket the script leaves before it reads its input, as it should,
  // so writing that input can find the pipe already closed.
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
  child.stdin.end(
    JSON.stringify({
      session_id: request.sessionId,
      transcript_path: "/Users/example/.claude/projects/demo/x.jsonl",
      cwd: "/Users/example/code/demo",
      hook_event_name: "PermissionRequest",
      tool_name: request.toolName,
      tool_input: request.toolInput,
    }),
  );
  return done;
}
