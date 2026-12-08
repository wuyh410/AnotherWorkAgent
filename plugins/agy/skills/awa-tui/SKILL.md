---
name: awa-tui
description: Manually hand off a structured task brief (or existing taskId/session) to an interactive Codex CLI TUI terminal window and return immediately.
disable-model-invocation: true
---

# `/awa-tui` — Manual Interactive Codex TUI Handoff

Triggered **only** by explicit user `/awa-tui` invocation. Launch immediately without asking for a redundant pre-launch confirmation.

## Procedure

1. **New Task vs Existing `taskId`**:
   - If the user wants to take over an existing task/session in TUI, pass its `taskId` (if unspecified and ambiguous, call `awa_list_tasks` with `cwd` and ask the user to pick).
   - Otherwise assemble a full Structured Task Brief (`title`, `goal`, `background`, `relevantFiles`, `constraints`, `acceptanceCriteria`, `verificationCommands`). Keep `useWorktree: false` unless the user explicitly requested isolation.
2. **Launch TUI via MCP Relay**:
   - Call `awa_handoff_tui` with `target: "codex"`, `originAgent: "agy"`, `originConversationId` (your current `Conversation ID`), `cwd`, and either `taskId` or the structured brief.
3. **Return Immediately (No Blocking)**:
   - Report `taskId`, `handoffFile`, `resumingSessionId` (if any), and `worktreePath` (if isolated).
   - Remind the user of the two explicit review commands once done in Codex:
     - Inside Codex TUI: `$awa-review 交给 agy 验收`
     - Back in AGY: `/awa-review 从 codex 验收`
