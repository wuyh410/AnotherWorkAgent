---
name: awa-run
description: Manually invoke a registered external CLI agent (e.g. agy, or any other registered agent) via the universal native awa subagent, serially or in parallel, or send a follow-up/review prompt back to an origin session.
disable-model-invocation: true
---

# `$awa-run` — Manual External CLI Subagent Execution

Triggered **only** by explicit user `$awa-run` invocation. Dispatch immediately without asking for a redundant pre-dispatch confirmation.

## Procedure

1. **Resolve Target `agent` & Optional `sessionId`**:
   - Extract the requested target CLI `agent` from the user's message (default `"agy"` if unspecified; call `awa_sessions` if you need to check available registered agents or look up `originSessionId` / previous `sessionId` for `cwd`).
   - If the user asks to hand back or ask the origin AGY conversation to verify changes (e.g. `$awa-run agy 验收刚做的改动`), check `AWA_ORIGIN_SESSION_ID` or `awa_sessions(cwd)` to pass `sessionId` so it continues directly in the origin conversation.
2. **Dispatch via Universal `awa` Subagent**:
   - **Single task / Serial steps**:
     - Spawn `awa` subagent (`spawn_agent` with `agent_type: "awa"`) passing `agent`, `cwd`, `originAgent: "codex"`, clear `prompt`, and `sessionId` if continuing a prior session.
     - For sequential multi-step plan execution, continue passing the returned `sessionId` so the external CLI keeps its session context.
   - **Parallel fan-out (multiple subagents)**:
     - Spawn multiple `awa` subagents in parallel (passing `extraArgs` if CLI-level worktree isolation is desired, or partitioning disjoint files), wait for all of them to finish, and summarize each result.
3. **Report & Stop**:
   - **Never auto-retry** on failure — present `agent`, `sessionId`, `output`, and any errors clearly and let the user decide next steps.
