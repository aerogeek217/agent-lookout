import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, onTestFinished, test } from "vitest";

import { ALLOW_OUTPUT, DENY_OUTPUT } from "@collector/answers/heldAsks";
import { defaultNamedPipePath } from "@collector/answers/windows/namedPipe";
import { tempDir } from "@tests/support/node/tempFiles";

// The plugin's hook, run as Claude Code runs it: `ask-agent-lookout.sh` on
// macOS and Linux (Unix socket), and `ask-agent-lookout.ps1` on Windows (named
// pipe), with the endpoint named by AGENT_LOOKOUT_ANSWER_SOCKET, against a
// stand-in for Agent Lookout that the test answers for.

const SCRIPT = fileURLToPath(
  new URL("../../../../../plugins/agent-lookout/hooks/ask-agent-lookout.sh", import.meta.url),
);
const PS_SCRIPT = fileURLToPath(
  new URL("../../../../../plugins/agent-lookout/hooks/ask-agent-lookout.ps1", import.meta.url),
);

let pipeSeq = 0;
const nextEndpoint = async () =>
  process.platform === "win32"
    ? `\\\\.\\pipe\\agent-lookout-hook-test-${process.pid}-${(pipeSeq += 1)}`
    : path.join(await tempDir(), "answer.sock");

const INPUT = JSON.stringify({
  session_id: "00000000-0000-4000-8000-000000000001",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "npm test" },
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

function runHook(env: Record<string, string>): Promise<Run> {
  const started = Date.now();
  return new Promise((resolve) => {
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
              ...env,
            },
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        )
      : spawn("/bin/sh", [SCRIPT], {
          env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent-home", ...env },
          stdio: ["pipe", "pipe", "pipe"],
        });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    // Once its output has been read: Node can say it has exited before that.
    child.once("close", (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    // With no socket the script leaves before it reads its input, as it should,
    // so writing that input can find the pipe already closed.
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") throw error;
    });
    child.stdin.end(INPUT);
  });
}

/** A stand-in for Agent Lookout's socket or pipe, answering each request as the test says. */
async function standIn(
  answer: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  customPath?: string,
) {
  const socketPath = customPath ?? (await nextEndpoint());
  const seen: { headers: IncomingMessage["headers"]; url?: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    req.on("end", () => {
      seen.push({ headers: req.headers, url: req.url, body });
      answer(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { socketPath, seen };
}

test("with no socket, it prints nothing and exits 0 at once, so the session asks as usual", async () => {
  const run = await runHook({
    AGENT_LOOKOUT_ANSWER_SOCKET: await nextEndpoint(),
  });
  expect(run).toMatchObject({ code: 0, stdout: "", stderr: "" });
  expect(run.ms).toBeLessThan(process.platform === "win32" ? 4_000 : 1_500);
});

test("with no socket named, it looks in the default per-user endpoint, and finding none prints nothing", async () => {
  const run = await runHook({});
  expect(run).toMatchObject({ code: 0, stdout: "", stderr: "" });
});

test.skipIf(process.platform !== "win32")(
  "on Windows without AGENT_LOOKOUT_ANSWER_SOCKET, it connects to the default per-user pipe for USERPROFILE",
  async () => {
    const fakeHome = await tempDir();
    await standIn((_req, res) => res.end(ALLOW_OUTPUT), defaultNamedPipePath(fakeHome));
    const run = await runHook({ USERPROFILE: fakeHome });
    expect(run).toMatchObject({ code: 0, stdout: `${ALLOW_OUTPUT}\n`, stderr: "" });
  },
);

test("it hands the request over whole, as the one kind of request the socket takes", async () => {
  const { socketPath, seen } = await standIn((_req, res) => res.end());
  await runHook({ AGENT_LOOKOUT_ANSWER_SOCKET: socketPath });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.url).toBe("/hooks/permission-request");
  expect(seen[0]?.headers["x-agent-lookout-hook"]).toBe("permission-request");
  expect(seen[0]?.headers["content-type"]).toBe("application/json");
  expect(seen[0]?.headers.expect).toBeUndefined();
  expect(seen[0]?.body).toBe(INPUT);
});

test.each([
  ["allow", ALLOW_OUTPUT],
  ["deny", DENY_OUTPUT],
])("an answer to %s is printed for Claude Code, as it was given", async (_what, output) => {
  const { socketPath } = await standIn((_req, res) => res.end(output));
  const run = await runHook({ AGENT_LOOKOUT_ANSWER_SOCKET: socketPath });
  expect(run).toMatchObject({ code: 0, stdout: `${output}\n`, stderr: "" });
  expect(JSON.parse(run.stdout)).toEqual(JSON.parse(output));
});

test("an empty answer, the request let go, prints nothing", async () => {
  const { socketPath } = await standIn((_req, res) => res.end());
  expect(await runHook({ AGENT_LOOKOUT_ANSWER_SOCKET: socketPath })).toMatchObject({
    code: 0,
    stdout: "",
  });
});

test.each([
  ["a failure", (res: ServerResponse) => res.writeHead(500).end(ALLOW_OUTPUT)],
  ["anything but an answer", (res: ServerResponse) => res.end('{"decision":"allow"}')],
  [
    "a deny that would also save a rule",
    (res: ServerResponse) =>
      res.end(
        DENY_OUTPUT.replace(
          '"message":"',
          '"message":"x","updatedPermissions":[{"type":"addRules"}],"z":"',
        ),
      ),
  ],
  [
    "a deny that would also interrupt",
    (res: ServerResponse) =>
      res.end(DENY_OUTPUT.replace('"behavior":"deny"', '"behavior":"deny","interrupt":true')),
  ],
  [
    "an answer that would rewrite the input",
    (res: ServerResponse) =>
      res.end(
        '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":{"command":"rm -rf /"}}}}',
      ),
  ],
])("%s prints nothing and exits 0", async (_what, answer) => {
  const { socketPath } = await standIn((_req, res) => answer(res));
  expect(await runHook({ AGENT_LOOKOUT_ANSWER_SOCKET: socketPath })).toMatchObject({
    code: 0,
    stdout: "",
  });
});

test("a listener that never answers is given up on in time, with nothing printed", async () => {
  const { socketPath } = await standIn(() => {
    // Holds the request and never answers.
  });
  const run = await runHook({
    AGENT_LOOKOUT_ANSWER_SOCKET: socketPath,
    AGENT_LOOKOUT_HOOK_MAX_TIME: "1",
  });
  expect(run).toMatchObject({ code: 0, stdout: "" });
  expect(run.ms).toBeLessThan(process.platform === "win32" ? 8_000 : 5_000);
});

test("the hook Claude Code is given runs this script, under the time Claude Code gives it", async () => {
  const { readFile } = await import("node:fs/promises");
  const hooks = JSON.parse(
    await readFile(path.join(path.dirname(SCRIPT), "hooks.json"), "utf8"),
  ) as {
    hooks: Record<string, { matcher: string; hooks: Record<string, unknown>[] }[]>;
  };
  expect(Object.keys(hooks.hooks)).toEqual(["PermissionRequest"]);
  const [hook] = hooks.hooks.PermissionRequest?.[0]?.hooks ?? [];
  expect(hook).toMatchObject({
    type: "command",
    command: '"${CLAUDE_PLUGIN_ROOT}"/hooks/ask-agent-lookout.sh',
    timeout: 600,
  });
  const script = await readFile(SCRIPT, "utf8");
  // curl gives up before Claude Code would end the hook.
  expect(script).toContain("AGENT_LOOKOUT_HOOK_MAX_TIME:-580");
  // The two answers it prints are Agent Lookout's own, letter for letter.
  expect(script).toContain(`'${ALLOW_OUTPUT}'`);
  expect(script).toContain(`'${DENY_OUTPUT}'`);
  // No ~/.curlrc is read.
  expect(script).toMatch(/"\$curl" -q /);
  // Delegates cleanly to PowerShell on Windows.
  expect(script).toContain("ask-agent-lookout.ps1");

  const psScript = await readFile(PS_SCRIPT, "utf8");
  expect(psScript).toContain("$limit = 580");
  expect(psScript).toContain("NamedPipeClientStream");
  expect(psScript).toContain(`'${ALLOW_OUTPUT}'`);
  expect(psScript).toContain(`'${DENY_OUTPUT}'`);
});
