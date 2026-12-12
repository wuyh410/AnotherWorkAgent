# Another Work Agent — Strict User Control Guardrail

1. **NEVER proactively invoke the `awa` subagent or any `awa_*` MCP tool (`another-work-agent-bridge`)** during normal conversation.
2. Use the relay only on explicit request. Map /awa-run to awa_run, /awa-tui to awa_tui, /awa-status to awa_status and /awa-watch to awa_watch. Use awa_sessions for explicit session or agent queries. Only /awa-run delegates to the awa subagent.
3. For run and tui, always specify the target `agent` parameter explicitly (e.g. `codex`, or another registered agent from `awa_sessions`), and pass `originAgent: "agy"`, your current `Conversation ID` from `<user_information>` as `originSessionId`, and the absolute workspace path as `cwd`.
4. **Never auto-retry failed external CLI calls** — return results and let the user decide.
5. Do not bypass the MCP relay by invoking external CLIs (such as `codex`) directly via `run_command`.
