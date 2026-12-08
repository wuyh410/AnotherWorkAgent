---
name: awa-run
description: Manually execute a coding task or multi-step implementation plan by delegating coding steps to the native codex subagent (serially reusing one session, or in parallel with isolated git worktrees), verifying each step once, advancing on pass, and stopping immediately on failure for user decision.
disable-model-invocation: true
---

# `/awa-run` — Manual Execution via Native `codex` Subagent

Triggered **only** by explicit user `/awa-run` invocation. Dispatch immediately without asking for a redundant pre-dispatch confirmation.

## Choose Execution Mode

- **Single task / Explicit rework**:
  - If the user references an existing `taskId` (rework/follow-up), send a follow-up to the existing `codex` subagent (or call `awa_resume_task`) with the user's feedback, then perform **one** verification pass and stop.
  - Otherwise, dispatch a single `codex` subagent (`invoke_subagent(TypeName="codex", Role="Codex Coder", ...)`).
- **Serial multi-step plan (default when executing a plan)**:
  - Keep `useWorktree: false` (shared workspace).
  - Step 1: Call `invoke_subagent(TypeName="codex", Role="Codex Coder", Prompt=...)` passing `originConversationId`, `cwd`, and the full Structured Task Brief (`title`, `stepTitle`, `goal`, `background`, `relevantFiles`, `constraints`, `acceptanceCriteria`, `verificationCommands`).
  - Step 2+: Reuse the **same** `codex` subagent via `send_message` with the returned `taskId` + next `stepTitle` + step instructions so Codex reuses the same session (`awa_resume_task`).
  - **Verification & pacing**: After each step returns, perform **one** verification pass (inspect diff + run `verificationCommands` + check `acceptanceCriteria`).
    - **PASS** → advance to the next step of the plan.
    - **FAIL** → **STOP immediately (zero auto-retry!)**. Report exact findings, `taskId`, `externalSessionId`, and `handoffFile`, and let the user decide: (1) send rework via `/awa-run`, (2) take over interactively in Codex via `/awa-tui`, or (3) let AGY fix locally.
- **Parallel multi-subagent fan-out** (when the user explicitly requests parallel execution or plan steps touch independent files/modules):
  - Generate a shared `batchId` (e.g., `batch-<timestamp>`).
  - **Mandatory worktree isolation**: Set `useWorktree: true` on EVERY parallel `codex` subagent call. If the workspace is not a Git repository, do **not** run parallel writes — inform the user and fall back to serial execution.
  - Spawn all N `codex` subagents in parallel (`invoke_subagent(TypeName="codex", Role="Codex Worker 1", ...)` ... `N`), then wait for **all N** to complete (never kill healthy siblings if one fails).
  - Run **one** verification pass inside each subagent's `worktreePath`.
  - Present a consolidated PASS/FAIL table (`taskId`, `stepTitle`, `status`, `worktreeBranch`, `worktreePath`, `externalSessionId`, verification summary) and **STOP** — never auto-merge worktrees and never auto-retry failed tasks. Let the user decide which passing branches to merge and how to handle any failed items.
