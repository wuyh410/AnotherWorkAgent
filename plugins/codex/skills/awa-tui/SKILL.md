---
name: awa-tui
description: Manually hand off a structured task brief (or existing taskId/session) from Codex to an interactive Antigravity (AGY) CLI TUI terminal window and return immediately.
disable-model-invocation: true
---

# `$awa-tui` — Manual Interactive AGY TUI Handoff

Triggered **only** by explicit user `$awa-tui` invocation. Launch immediately without asking for a redundant pre-launch confirmation.

## Procedure

1. **New Task vs Existing `taskId`**:
   - If taking over an existing task/session in AGY TUI, pass its `taskId` (call `awa_list_tasks` with `cwd` if unspecified and ambiguous, then ask the user to pick).
   - Otherwise assemble a full Structured Task Brief (`title`, `goal`, `background`, `relevantFiles`, `constraints`, `acceptanceCriteria`, `verificationCommands`). Keep `useWorktree: false` unless the user explicitly asked for isolation.
2. **Launch AGY TUI via MCP Relay**:
   - Call `awa_handoff_tui` with `target: "agy"`, `originAgent: "codex"`, `cwd`, and either `taskId` or the structured brief.
3. **Return Immediately**:
   - Report `taskId`, `handoffFile`, `resumingSessionId` (if any), and `worktreePath` (if isolated).
   - Remind the user of the two explicit review commands once done in AGY:
     - Inside AGY: `/awa-review 交给 codex 验收`
     - Back in Codex: `$awa-review 从 agy 验收`
