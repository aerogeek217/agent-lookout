# Agent Lookout plugin for Claude Code

This plugin lets you answer a Claude Code permission prompt from the [Agent Lookout](https://github.com/aerogeek217/agent-lookout) dashboard, with Allow or Deny. The prompt in the session still works, and whichever you answer first wins.

It is one `PermissionRequest` hook, `hooks/ask-agent-lookout.sh` (which delegates to `hooks/ask-agent-lookout.ps1` on Windows). Claude Code runs it as it is about to ask you for permission, with the request on stdin. On macOS and Linux, the script sends the request with `curl` to Agent Lookout's Unix socket on this computer, `~/.agent-lookout/answer.sock`; on Windows, PowerShell sends the request to Agent Lookout's per-user named pipe under `\\.\pipe\agent-lookout-<hash>`, or the endpoint `AGENT_LOOKOUT_ANSWER_SOCKET` names. It prints the answer when you press Allow or Deny, or when a [permission rule](../../docs/GUIDE.md#permission-rules) you added in Agent Lookout decides it. With no socket or pipe there, as when Agent Lookout is not running, it exits at once and prints nothing, and Claude Code asks as usual. It sends nothing anywhere else and changes nothing on this computer. `AGENT_LOOKOUT_HOOK_MAX_TIME` sets how many seconds the hook waits, 580 unless set, under the 600 seconds Claude Code gives the hook.

## Install

The Agent Lookout Mac app installs it for you the first time it opens. Everywhere else, in Claude Code:

```text
/plugin marketplace add aerogeek217/agent-lookout
/plugin install agent-lookout@agent-lookout
```

To remove it, run `/plugin uninstall agent-lookout@agent-lookout`.

[Answer a permission prompt](../../docs/GUIDE.md#answer-a-permission-prompt) in the guide says what the dashboard shows and when it offers Allow, and [PRIVACY.md](../../PRIVACY.md#the-claude-code-plugin-and-permission-prompts) what the hook sends and what Agent Lookout keeps.
