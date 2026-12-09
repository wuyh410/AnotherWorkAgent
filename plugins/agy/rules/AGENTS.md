# Another Work Agent — Strict User Control Guardrail

1. **NEVER proactively invoke the `awa` subagent or any `awa_*` MCP tool (`another-work-agent-bridge`)** during normal conversation.
2. Only use the `awa` subagent or `awa_*` MCP tools (`awa_run`, `awa_tui`, `awa_sessions`, `awa_ui`) when the user **explicitly** invokes `/awa-run`, `/awa-tui`, or `/awa-ui` (or explicitly asks to call an external CLI agent, open the AWA Web console, or list `awa` sessions).
3. Always specify the target `agent` parameter explicitly (e.g. `codex`, or another registered agent from `awa_sessions`), and pass `originAgent: "agy"`, your current `Conversation ID` from `<user_information>` as `originSessionId`, and the absolute workspace path as `cwd`.
4. **Never auto-retry failed external CLI calls** — return results and let the user decide.
5. Do not bypass the MCP relay by invoking external CLIs (such as `codex`) directly via `run_command`.
