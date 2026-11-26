import { describe, expect, test, vi } from "vitest";

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

import { execFile } from "node:child_process";

import {
  buildToastXml,
  escapeToastXml,
  runWindowsToast,
  WINDOWS_TOAST_APP_ID,
  WINDOWS_TOAST_SCRIPT,
  WINDOWS_TOAST_TIMEOUT_MS,
} from "@collector/notifications/windowsNotifier";

describe("escapeToastXml and buildToastXml", () => {
  test("escapes XML special characters and strips control chars and line breaks", () => {
    expect(escapeToastXml(`a & b <c> "d" 'e'`)).toBe(
      "a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;",
    );
    const xml = buildToastXml({
      title: `proj <1> & "test"\nline2`,
      body: `Waiting\r\n\0\u202efor <ok> & 'yes'`,
    });
    expect(xml).toBe(
      `<toast><visual><binding template="ToastText02"><text id="1">proj &lt;1&gt; &amp; &quot;test&quot; line2</text><text id="2">Waiting for &lt;ok&gt; &amp; &apos;yes&apos;</text></binding></visual></toast>`,
    );
  });

  test("caps long title and body text to one line limits", () => {
    const xml = buildToastXml({ title: "t".repeat(300), body: "b".repeat(400) });
    const titleMatch = /<text id="1">([^<]+)<\/text>/.exec(xml);
    const bodyMatch = /<text id="2">([^<]+)<\/text>/.exec(xml);
    expect(Array.from(titleMatch?.[1] ?? "")).toHaveLength(80);
    expect(Array.from(bodyMatch?.[1] ?? "")).toHaveLength(240);
  });
});

describe("WINDOWS_TOAST_SCRIPT and runWindowsToast", () => {
  test("keeps toast content out of the script via AGENT_LOOKOUT_TOAST_XML", () => {
    expect(WINDOWS_TOAST_SCRIPT).toContain("$env:AGENT_LOOKOUT_TOAST_XML");
    expect(WINDOWS_TOAST_SCRIPT).toContain("ToastNotificationManager");
    expect(WINDOWS_TOAST_SCRIPT).toContain(WINDOWS_TOAST_APP_ID);
  });

  test("invokes powershell.exe directly with xml in env, windowsHide, and stdin closed", async () => {
    vi.mocked(execFile).mockClear();
    const end = vi.fn();
    vi.mocked(execFile).mockImplementation(((
      _file: string,
      _args: readonly string[],
      _options: unknown,
      callback: (error: Error | null) => void,
    ) => {
      callback(null);
      return { stdin: { end } };
    }) as unknown as typeof execFile);

    const xml = buildToastXml({ title: "demo", body: "Waiting for permission" });
    await runWindowsToast(xml, {
      env: { SystemRoot: "C:\\Windows", AGENT_LOOKOUT_HISTORY: "off" },
    });
    expect(end).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledTimes(1);
    const [program, args, options] = vi.mocked(execFile).mock.calls[0] ?? [];
    expect(program).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(args).toEqual(["-NoProfile", "-NonInteractive", "-Command", WINDOWS_TOAST_SCRIPT]);
    expect(options).toMatchObject({ timeout: WINDOWS_TOAST_TIMEOUT_MS, windowsHide: true });
    expect((options as { env: Record<string, string> }).env.AGENT_LOOKOUT_TOAST_XML).toBe(xml);
    expect((options as { env: Record<string, string> }).env.AGENT_LOOKOUT_HISTORY).toBeUndefined();
  });
});
