# Windows Port Plan (Browser App + Native Agents)

## Context & Current State

Agent Lookout currently has partial Windows support focused on running the Node.js CLI, collector, and web dashboard in CI (`test-windows` and `start-windows` in `.github/workflows/ci.yml`):

- **Already working on Windows:**
  - Standalone server and CLI (`npx agent-lookout`, `npm start`, `agent-lookout status`, `agent-lookout mcp`, `--open` via `rundll32.exe` in `src/cli/start/openBrowser.ts`)
  - Web dashboard in browser, email/webhook/ntfy/Pushover notifications, git branch reading (`src/collector/git/branchFinder.ts`), GitHub PRs via `gh.exe`, remote hosts via `ssh.exe`, `vscode://` jump links
  - Cross-platform path handling (`src/collector/files/paths.ts`), symlink-safe file reading (`src/collector/files/noFollow.ts`), and `claude.exe` binary discovery (`src/collector/adapters/claude-code/findBinary.ts`)
- **Missing or degraded on Windows:**
  - **Process inspection (`src/collector/processes/`):** `runPs` in `ps.ts` returns `{ ok: false }` on `win32`; `processTable.ts` is `darwin`-only; `processStart.ts` and `processParents.ts` do not inspect Windows processes. This breaks PID-reuse detection, Antigravity hub liveness, Stop, and Editor/Terminal Jump.
  - **SQLite-backed adapters:** `antigravity/app` (`summaries.ts`, `waits.ts`), `opencode` (`database.ts`, shared with `kilo-code` and `mimo-code`), `hermes-agent`, `goose`, and `crush` return `not-on-windows` or skip `sqlite3` reads. For **Antigravity Desktop**, this means chats have no workspace folders, never show `needs-you` approval waits, and never show `finished` when closed.
  - **Interactive actions:** `Stop` / `Left running` (`stopsOn` in `src/collector/collector.ts`), `Allow` / `Deny` + permission rules (`src/collector/answers/answerSettings.ts`, `hookSocket.ts`, `plugins/agent-lookout/hooks/ask-agent-lookout.sh`), `Resume` (`src/core/mapping/claudeCodeResume.ts`), Editor/Terminal `Jump` (`src/collector/editor/program.ts`, `src/collector/terminal/program.ts`), and standalone notifications (`src/collector/notifications/systemNotifier.ts`).
  - **Native Electron desktop app (`src/desktop/`, `electron-builder.ts`):** macOS-only today.

---

## Scope & Fork Governance

### Scope

- **In scope (this port):**
  - Browser-served collector and dashboard (`npx agent-lookout` / `npm start` at `http://127.0.0.1:4777`)
  - Full Windows parity for the three priority native Windows apps: **Antigravity Desktop App**, **Claude Code (Desktop App + CLI/VS Code)**, and **Codex Desktop App**
  - Shared Windows process inspection, read-only SQLite access, Resume, Stop (where safe), Jump, Allow/Deny + permission rules (Windows named pipe + Claude Code hook), standalone Windows Toast notifications, full test coverage, and documentation/CI updates (**Phases 0–4 and Phase 6**)
- **Deferred (future pass — Phase 5):**
  - Native Windows Electron desktop app (`src/desktop/`), system tray, taskbar overlay badge, Electron auto-updater, and Windows installer (`dist:win` in `electron-builder.ts`).

### Fork Rules

- **Fork-only operations:** Operate strictly on `origin` (`aerogeek217/agent-lookout`, working branch `windows-port`). **Never** push to or open pull requests against `upstream` (`Olanetsoft/agent-lookout`).
- **Sync discipline:** Keep local `main` clean (fast-forward only from `upstream/main`) and periodically merge `upstream/main` into `windows-port`.
- **Conflict minimization:** Upstream already uses clean dependency-injection seams (`ReadProcessStarts`, `ReadProcessParents`, `ReadProcessTable`, `RunSqlite`, `SystemNotifier`, `RunEditor`). Keep edits to upstream files minimal (thin platform dispatch) and place new Windows implementations in dedicated kebab-case subfolders.

---

## Phase 0 — Fork Guardrails, Baseline & Real-Machine Spikes

**Goal:** Lock upstream safety, get a clean local baseline, and measure real on-disk and process behavior for Antigravity, Claude Code, and Codex on this Windows machine before writing implementation code.

1. **Git and GitHub CLI guardrails:**
   - Disable push on upstream: `git remote set-url --push upstream DISABLED`
   - Point GitHub CLI default repo to the fork: `gh repo set-default aerogeek217/agent-lookout`
2. **Local environment baseline:**
   - Run `npm install` and `npx playwright install chromium`.
   - Run `npm run check`, `npm run build`, and `npm run start:check`, recording baseline pass/skip results.
   - Note local Node version (`v22.13.0`+; DeepSeek Harness Zstandard decompression requires Node 22.15+).
3. **Four read-only technical spikes (record exact findings before starting Phase 1):**
   - **Spike 1 — Antigravity Desktop App:**
     - Inspect `%USERPROFILE%\.gemini\antigravity`: confirm presence and schema of `conversation_summaries.db` (especially `workspace_uris` format such as `file:///c:/...`), `conversations/<id>.db` (`steps` table `idx`, `status`), and `brain/<id>/.system_generated/logs/transcript.jsonl`.
     - Identify the exact Windows executable path of Antigravity's hub language server using `Get-CimInstance Win32_Process | Select-Object Name,ExecutablePath` (**never** read or log command-line arguments, which may hold secrets per `src/collector/adapters/antigravity/app/hubProcess.ts`).
   - **Spike 2 — Claude Code Desktop App:**
     - Check whether Claude Desktop's Claude Code sessions write to `%USERPROFILE%\.claude\sessions\<pid>.json` (inspect exact fields: `entrypoint`, `procStart`, `startedAt`, `cwd`) or another path under `%APPDATA%\Claude\`.
     - Verify how Claude Code on Windows invokes `PermissionRequest` command hooks from `hooks.json` (PowerShell vs. `cmd.exe` vs. Git Bash) and whether Claude Desktop triggers `~/.claude` hooks.
   - **Spike 3 — Codex Desktop App:**
     - Inspect `%USERPROFILE%\.codex` (`sessions/`, `thread-writer-locks/`, `session_index.jsonl`) and verify what `originator`, `source`, and `cwd` (checking specifically for Rust `\\?\C:\...` verbatim paths) the Windows Codex desktop app writes.
   - **Spike 4 — `node:sqlite` and PowerShell latency:**
     - Test built-in `node:sqlite` (`DatabaseSync`) on local Node opening a temporary WAL-mode SQLite database using `file:///C:/...?mode=ro&immutable=1` and `mode=ro&readonly_shm=1` plus `PRAGMA trusted_schema=OFF` (verify zero file modifications, check bundled SQLite version, note any `ExperimentalWarning` stderr output).
     - Benchmark `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -Command ...` querying `Win32_Process`.

**Verification:** Baseline checks pass and all four spike results are recorded.

---

## Phase 1 — Windows Process Inspection Layer

**Goal:** Replace the Windows `runPs` no-op with a fast, cached, read-only Windows process provider behind the existing process seams, unblocking Antigravity hub detection, PID-reuse protection, Stop confirmation, and Editor/Terminal Jump.

- **New subfolder:** `src/collector/processes/windows/` _(required subfolder — `src/collector/processes/` already has 8 code files, the hard limit enforced by `scripts/check-layout.mjs`)_:
  - `windowsProcesses.ts`: executes `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` directly via `execFile` (never through a shell, stdin closed, `windowsHide: true`, timeout `<= 4000ms`, static fixed script string with zero interpolated values) to read `ProcessId`, `ParentProcessId`, `Name`, `ExecutablePath`, and `CreationDate` (UTC epoch ms). **Never use `wmic.exe`** (removed in Windows 11 24H2+). Keep `CommandLine` out of the general query for privacy.
  - `processCache.ts`: short-TTL shared cache (e.g., 5–10 seconds) so concurrent adapter polls share a single process snapshot instead of spawning multiple PowerShell processes per 2-second poll.
- **Minimal wiring in existing modules:**
  - `src/collector/processes/processParents.ts` and `src/collector/processes/processTable.ts`: delegate to the Windows process provider when `process.platform === "win32"`.
  - `src/collector/processes/processStart.ts`: support comparing Windows `CreationDate` values (and fallback comparison against `startedAt` if Spike 2 shows Claude Code omits `procStart` on Windows).
  - `src/collector/adapters/antigravity/app/hubProcess.ts` and `src/collector/adapters/antigravity/app/index.ts`: enable `win32` hub detection matching the Spike 1 executable path suffix (case-insensitive, never reading command-line args) so closing Antigravity Desktop marks its chats `finished`.
  - `src/collector/adapters/claude-code/index.ts`: wire Windows process start/reuse checks so stale registry files from crashed sessions are dropped when Windows reuses a PID.
- **Verification:**
  - Mirrored unit tests under `tests/unit/collector/processes/windows/` (JSON parsing, malformed output handling, timeout fallback, cache coalescing, case-insensitive path matching).
  - Windows integration test confirming real `process.pid` -> `process.ppid` parent chains and valid `CreationDate` timestamps.

---

## Phase 2 — Windows Read-Only SQLite Layer & Priority Agent Fixes

**Goal:** Enable full **Antigravity Desktop App** support on Windows (workspace folders, real-time `needs-you` approval waits, `finished` on app close) and fix any Windows-specific gaps in **Codex Desktop App** and **Claude Code Desktop App**.

- **New subfolder:** `src/collector/sqlite/`:
  - `sqliteUri.ts`: cross-platform SQLite `file:` URI builder handling Windows drive paths (`C:\Users\...\file.db` -> `file:///C:/Users/.../file.db?mode=ro&immutable=1` or `mode=ro&readonly_shm=1`) and UNC paths cleanly.
  - `windowsSqlite.ts`: read-only SQLite execution on Windows matching the existing `RunSqlite` contract:
    - **Primary (if Spike 4 passes):** built-in `node:sqlite` (`DatabaseSync`) executed inside a `worker_threads` worker so queries stay off the main event loop and enforce `SQLITE_TIMEOUT_MS`, always setting `PRAGMA trusted_schema=OFF` and read-only URI flags.
    - **Fallback (if `node:sqlite` cannot safely handle WAL reads):** locate `sqlite3.exe` at fixed paths (plus optional `AGENT_LOOKOUT_SQLITE_BIN`) and pass `-init NUL` instead of `-init /dev/null`.
- **Priority agent updates:**
  1. **Antigravity Desktop App (`src/collector/adapters/antigravity/app/`):**
     - `summaries.ts`: remove the `if (platform === "win32") return { state: "not-on-windows", folders: NONE }` gate, use `sqliteUri`, and fix `folderOfUris` (currently hardcodes `fileURLToPath(uri, { windows: false })` and `path.posix.isAbsolute(folder)`, which drops Windows `file:///C:/...` workspace URIs).
     - `waits.ts`: remove the `platform === "win32"` early return and read `steps` via the Windows SQLite reader so approval prompts appear in **Needs you**.
     - `index.ts`: update `platform === "win32"` capability and health wording (`foldersRead`, `waitsRead`, `commandRun`, `waitsKnown`).
  2. **Codex Desktop App (`src/collector/adapters/codex/` and `src/core/mapping/codexMapping.ts`):**
     - Apply any Windows fixes identified in Spike 3 (for example, normalizing `\\?\C:\...` verbatim Windows paths if emitted by Rust so `projectOf`, `tildify`, and `branchFinder` work cleanly, and confirming `CODEX_DESKTOP_ORIGINATOR` and `thread-writer-locks` behavior on Windows).
  3. **Claude Code Desktop App (`src/collector/adapters/claude-code/`):**
     - Apply any Windows session path, `entrypoint`, or transcript path fixes identified in Spike 2, and confirm `waitingTexts`, `lastMessages`, and `lastUsage` work with Windows paths.
  4. **Other 6 SQLite adapters (`opencode`, `kilo-code`, `mimo-code`, `hermes-agent`, `goose`, `crush`):**
     - Leave deferred in this pass unless explicitly requested later, avoiding speculative assumptions about unverified Windows `%APPDATA%` layouts and keeping upstream merge conflicts low.
- **Verification:**
  - Mirrored unit and integration tests under `tests/unit/collector/sqlite/` and `tests/integration/collector/adapters/antigravity/app/` against real temporary WAL-mode SQLite databases on Windows, asserting zero writes or modifications to DB, `-wal`, or `-shm` files.
  - Live browser smoke test: start `npm start`, open `http://127.0.0.1:4777`, and verify live Antigravity, Codex, and Claude Code desktop sessions appear with accurate folders, git branches, statuses, token counts, last messages, and Antigravity `needs-you` waits.

---

## Phase 3 — Resume, Stop, Jump & Standalone Windows Notifications

**Goal:** Enable interactive browser-app session actions and standalone Windows desktop notifications.

1. **Resume (`src/core/mapping/claudeCodeResume.ts`):**
   - Accept Windows absolute paths (`^[A-Za-z]:\\`) alongside POSIX `/` paths.
   - Generate PowerShell 5.1 + PowerShell 7 compatible commands:
     `Set-Location -LiteralPath '<folder-with-single-quotes-doubled>'; if ($?) { claude --resume <ID> }`
     _(Do not use `&&` because Windows PowerShell 5.1 does not support it; single quotes neutralize `$`, backticks, `;`, and backslashes.)_
   - Keep strict rejection of control characters, newlines, and Unicode bidi marks.
2. **Stop & Left running (`src/collector/collector.ts`, `src/collector/actions/stopSession.ts`):**
   - Note that `stopSession.ts` intentionally refuses `surface === "desktop"` even on macOS; Stop covers Claude Code terminal, VS Code, and background jobs.
   - Enable `stopsOn` on Windows once Phase 1 ancestor checks (`ancestorsOf`) and process identity confirmation succeed:
     - Background jobs (`claude stop <jobId>`): invokes `claude.exe` directly.
     - Interactive / VS Code sessions: add `src/collector/actions/windows/` with a verified graceful termination helper. **Never** call `process.kill(pid, "SIGTERM")` blindly on Windows (Node maps `SIGTERM` to `TerminateProcess`, a hard kill like `SIGKILL` that violates `AGENTS.md`). If no reliable graceful console exit works across Windows surfaces, scope Windows Stop strictly to background jobs (`claude stop`) rather than hard-killing processes.
3. **Jump (`src/collector/editor/`, `src/collector/terminal/`):**
   - Keep `vscode://` links working.
   - Add `src/collector/editor/windows/` to detect `Code.exe` / `Code - Insiders.exe` from the Phase 1 process table and raise/focus via `Code.exe --reuse-window <cwd>` (never `code.cmd`).
   - Add `src/collector/terminal/windows/` to detect `WindowsTerminal.exe`, `pwsh.exe`, `powershell.exe`, and `cmd.exe` in parent chains and bring the window forward via Win32 `SetForegroundWindow`.
4. **Standalone Windows Toast Notifications (`src/collector/notifications/`):**
   - Add `src/collector/notifications/windowsNotifier.ts` showing Windows 10/11 WinRT Toast notifications via PowerShell (`Windows.UI.Notifications.ToastNotificationManager`, strictly XML-escaped, zero external deps, fixed timeout) and return `true` from `systemNotificationsShownOn("win32")` in `systemNotifier.ts`.

- **Verification:**
  - Unit tests for Windows Resume quoting (spaces, single quotes, `$`, backticks, control characters, UNC paths), XML escaping in `windowsNotifier`, and Windows editor/terminal process detection.
  - Un-skip and pass Windows integration tests for `stopRoute`, `cleanUpRoute`, and `jumpRoute`.

---

## Phase 4 — Allow / Deny & Permission Rules (Windows Named Pipe + Plugin Hook)

**Goal:** Allow answering Claude Code permission prompts (and auto-answering via Permission Rules) from the browser dashboard on Windows.

- **New subfolder:** `src/collector/answers/windows/` _(required subfolder — `src/collector/answers/` already has 8 code files)_:
  - `namedPipe.ts`: generates a per-user Windows Named Pipe path (`\\.\pipe\agent-lookout-<sha256-of-homedir>`) and handles Windows single-instance exclusivity (`ANOTHER_COPY`).
  - Named pipes are used instead of AF_UNIX socket files because Node.js/libuv `http.createServer().listen()` on Windows creates named pipes under `\\.\pipe\`, cleans them up automatically when the process exits, and keeps them completely unreachable from browser pages.
- **Minimal wiring in existing modules:**
  - `src/collector/answers/answerSettings.ts`: enable `win32` with the default named pipe path (still honoring `AGENT_LOOKOUT_ANSWER=off` and `AGENT_LOOKOUT_ANSWER_SOCKET` for test isolation).
  - `src/collector/answers/hookSocket.ts`: skip POSIX `lstat` / `chmod 0o700` / `uid` folder checks on `win32` named pipes and listen with `{ path, readableAll: false, writableAll: false }`.
  - `src/core/answers/pluginInstall.ts`: update `PLUGIN_MARKETPLACE` to `"aerogeek217/agent-lookout"` so install instructions point to the fork's Windows-capable plugin.
- **Claude Code Plugin (`plugins/agent-lookout/`):**
  - Keep `hooks/ask-agent-lookout.sh` intact for macOS and Linux.
  - Add `hooks/ask-agent-lookout.ps1` using `.NET System.IO.Pipes.NamedPipeClientStream` to send the exact `POST /hooks/permission-request` HTTP/1.1 request (`X-Agent-Lookout-Hook: permission-request`, strict timeout, and strict allowlist of only the exact two Allow/Deny JSON outputs — zero external dependencies).
  - Wire `hooks/hooks.json` according to Spike 2's verified Windows hook invocation behavior.
- **Verification:**
  - Integration tests under `tests/integration/collector/answers/` and `tests/integration/plugins/agent-lookout/` piping real permission payloads through the Windows hook into a test named pipe (covering Allow, Deny, rule auto-answer, timeout/drop, invalid response filtering, oversized body rejection, and `ANOTHER_COPY`).
  - Live Windows verification with Claude Code: install the plugin from `aerogeek217/agent-lookout`, trigger a permission prompt, and answer with Allow/Deny from the dashboard.

---

## Phase 5 — Deferred (Native Windows Desktop App)

Explicitly out of scope for this port; revisit in a follow-up effort once the browser app is solid on Windows:

- Electron main process Windows window chrome (`titleBarOverlay`), `setAppUserModelId`, and Windows application menu (`src/desktop/`)
- System tray (`build/tray/`), click-to-open behavior, and taskbar `setOverlayIcon` count badge
- Windows platform-aware Settings UI wording ("System tray", "Keep this computer awake")
- Windows auto-updater (`latest.yml`, silent NSIS `/S` or portable swap) and packaging (`dist:win`, `build/icon.ico`, `.github/workflows/release-win.yml` in `electron-builder.ts`)

---

## Phase 6 — Full Checks, Privacy Audit, Docs & CI

**Goal:** Keep all repo invariants, tests, doc-sync assertions, and CI checks green across Windows and Linux.

1. **Tests:** Review and un-skip `skipIf(process.platform === "win32")` cases across `tests/unit/`, `tests/integration/`, and `tests/component/` for every feature enabled in Phases 1–4; ensure every new source file has a mirrored test file.
2. **Documentation & Privacy (`AGENTS.md` and `tests/integration/collector/adapters/adapter.test.ts`):**
   - Update `PRIVACY.md` for every new Windows command, pipe, or file read (`powershell.exe` `Win32_Process`, `node:sqlite`, Windows Named Pipe, WinRT toast).
   - Update `README.md`, `docs/GUIDE.md`, `docs/INSTALL.md`, and `CHANGELOG.md` so capabilities tables, command strings, and Windows sections match the updated adapters (required by `adapter.test.ts`).
3. **Final verification suite:**
   - `npm run check` (`check:layout` + `typecheck` + `lint` + `format:check` + `test`)
   - `npm run build`
   - `npm run start:check`

---

## Key Repo Constraints & Windows Pitfalls

- **8-files-per-folder cap (`scripts/check-layout.mjs`):** `src/collector/processes/` and `src/collector/answers/` are already at 8/8 code files. Every new module must go in a kebab-case subfolder (`processes/windows/`, `answers/windows/`, `sqlite/`, `actions/windows/`, `editor/windows/`, `terminal/windows/`).
- **Mirrored test paths:** Every test in `tests/{unit,integration,component}/` must mirror a real source module path in `src/`, `plugins/`, or `tests/support/`.
- **Import discipline:** Use relative paths with `.ts` extensions in `src/core/`, `src/collector/`, and `src/cli/`; use `@core`, `@collector`, `@dashboard`, and `@tests` aliases in `src/dashboard/` and `tests/`; never import Node or DOM APIs in `src/core/`.
- **No test pollution:** Any test that builds a collector must set `AGENT_LOOKOUT_HISTORY=off` (or a temp dir), `AGENT_LOOKOUT_SETTINGS_FILE=NO_SETTINGS_FILE` (`tests/support/node/tempFiles.ts`), and `AGENT_LOOKOUT_ANSWER_SOCKET` to an isolated pipe name (or `AGENT_LOOKOUT_ANSWER=off`).
- **Windows traps:**
  - `wmic.exe` is removed in Windows 11 24H2+; do not use it.
  - `process.kill(pid, "SIGTERM")` on Windows maps to `TerminateProcess` (hard kill).
  - Node/libuv `server.listen(path)` on Windows creates Named Pipes (`\\.\pipe\...`), not AF_UNIX files, and Windows `curl.exe --unix-socket` cannot connect to named pipes.
  - Windows PowerShell 5.1 does not support `&&`.
  - Never invoke `.cmd`/`.bat` scripts via a shell; always invoke `.exe` directly with `execFile`, `windowsHide: true`, stdin closed, and a timeout.

---

## Re-plan Triggers

Pause implementation and re-plan if any of these occur:

- **Spike 1** shows Antigravity Desktop on Windows stores chats or databases outside `%USERPROFILE%\.gemini\antigravity`, uses an incompatible SQLite schema, or has no stable hub executable path.
- **Spike 2** shows Claude Desktop on Windows runs Claude Code inside a VM/container, writes session files outside `%USERPROFILE%\.claude\sessions`, or does not execute `PermissionRequest` hooks.
- **Spike 3** shows Codex Desktop on Windows stores rollouts outside `%USERPROFILE%\.codex` or uses an incompatible lock/format.
- **Spike 4** shows `node:sqlite` fails read-only WAL reads on Windows (requiring `sqlite3.exe` fallback instead) or PowerShell `Win32_Process` latency exceeds ~1.5s under normal load.
- **Phase 3** testing shows Windows has no reliable graceful termination mechanism for interactive Claude Code processes (scope Windows Stop to background jobs only rather than using `TerminateProcess`).
