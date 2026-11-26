import { execFile } from "node:child_process";

import type { Notice } from "../../core/notices/waiting.ts";
import { MAX_NOTICE_TEXT_LENGTH, oneLine } from "../../core/text.ts";
import { childEnvironment } from "../processes/childEnvironment.ts";
import { powershellExecutable } from "../processes/windows/windowsProcesses.ts";

/** How long PowerShell gets to display one Windows Toast notification. */
export const WINDOWS_TOAST_TIMEOUT_MS = 5_000;

/** Built-in System32 PowerShell AppUserModelID registered on Windows 10/11 for unbundled toasts. */
export const WINDOWS_TOAST_APP_ID =
  "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

const MAX_OUTPUT_BYTES = 64 * 1024;

/** Fixed static PowerShell toast command reading XML strictly from `AGENT_LOOKOUT_TOAST_XML`. */
export const WINDOWS_TOAST_SCRIPT = [
  "$ErrorActionPreference = 'Stop';",
  "$xmlText = $env:AGENT_LOOKOUT_TOAST_XML;",
  "if ([string]::IsNullOrEmpty($xmlText)) { exit 1 };",
  "$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime];",
  "$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime];",
  "$xml = [Windows.Data.Xml.Dom.XmlDocument]::new();",
  "$xml.LoadXml($xmlText);",
  "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml);",
  `$appId = '${WINDOWS_TOAST_APP_ID}';`,
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast);",
].join(" ");

/** Runs one Windows Toast notification command. Never rejects. */
export type RunWindowsToast = (xml: string) => Promise<void>;

/** Escapes XML metacharacters (`&`, `<`, `>`, `"`, `'`) in text inserted into Toast XML. */
export function escapeToastXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Sanitizes `notice` title/body to single safe lines and renders ToastText02 XML. */
export function buildToastXml(notice: Notice): string {
  const title = escapeToastXml(oneLine(notice.title));
  const body = escapeToastXml(oneLine(notice.body, MAX_NOTICE_TEXT_LENGTH));
  return `<toast><visual><binding template="ToastText02"><text id="1">${title}</text><text id="2">${body}</text></binding></visual></toast>`;
}

/**
 * Displays one Windows Toast notification via PowerShell directly (no shell),
 * passing XML through `AGENT_LOOKOUT_TOAST_XML`, closing stdin, hiding the console
 * window, and dropping any failure cleanly.
 */
export function runWindowsToast(
  xml: string,
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<void> {
  const env = options.env ?? process.env;
  const program = powershellExecutable(env);
  const timeout = options.timeoutMs ?? WINDOWS_TOAST_TIMEOUT_MS;

  return new Promise((resolve) => {
    try {
      const child = execFile(
        program,
        ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_TOAST_SCRIPT],
        {
          env: { ...childEnvironment(env), AGENT_LOOKOUT_TOAST_XML: xml },
          timeout,
          maxBuffer: MAX_OUTPUT_BYTES,
          encoding: "utf8",
          windowsHide: true,
        },
        () => {
          resolve();
        },
      );
      child.stdin?.end();
    } catch {
      resolve();
    }
  });
}
