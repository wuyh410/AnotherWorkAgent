# Another Work Agent — Strict User Control Guardrail

1. **NEVER proactively invoke the `codex` subagent or any `awa_*` MCP tool (`another-work-agent-bridge`)** during normal conversation.
2. Only use the `codex` subagent or `awa_*` MCP tools when the user **explicitly** invokes `/awa-run`, `/awa-tui`, or `/awa-review` (or explicitly asks to delegate to Codex, open Codex TUI, review Codex work, or inspect `awa` task status).
3. Whenever calling `awa_*` MCP tools, always pass `originAgent: "agy"`, your current `Conversation ID` from `<user_information>` as `originConversationId`, and the absolute workspace path as `cwd`.
4. **Never auto-retry failed external CLI runs** and **never auto-merge worktrees** — stop and let the user decide.
5. Do not bypass the MCP relay by invoking `codex` directly via `run_command`.
