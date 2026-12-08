---
name: awa-run
description: Manually invoke a registered external CLI agent (e.g. codex, or any other registered agent) via the universal native awa subagent, serially or in parallel.
disable-model-invocation: true
---

# `/awa-run` — Manual External CLI Subagent Execution

Triggered **only** by explicit user `/awa-run` invocation. Dispatch immediately without asking for a redundant pre-dispatch confirmation.

## Procedure

1. **Resolve Target `agent`**:
   - Extract the requested target CLI `agent` from the user's message (default `"codex"` if unspecified; call `awa_sessions` if you need to inspect registered agents or look up a previous `sessionId` / `originSessionId`).
2. **Dispatch via Universal `awa` Subagent**:
   - **Single task / Serial steps**:
     - Invoke `invoke_subagent(TypeName="awa", Role="CLI Agent (<agent>)", Prompt=...)` passing `agent`, `cwd`, `originAgent: "agy"`, `originSessionId` (your current `Conversation ID`), clear task `prompt`, and `sessionId` if continuing a prior session.
     - For sequential multi-step plan execution, reuse the **same** `awa` subagent via `send_message` with the returned `sessionId` so the external CLI keeps its session context.
   - **Parallel fan-out (multiple subagents)**:
     - Spawn multiple `awa` subagents in parallel (`invoke_subagent(TypeName="awa", Role="CLI Agent (<agent>) #1", Workspace="share", ...)` when parallel file edits are needed, or `Workspace="inherit"` for read-only tasks), wait for all of them to finish, and summarize each result.
3. **Report & Stop**:
   - Inspect/verify the workspace using your own normal tools if the user asked for verification or plan step checks.
   - **Never auto-retry** on failure — report `agent`, `sessionId`, `output`, and any errors clearly and let the user decide next steps.
