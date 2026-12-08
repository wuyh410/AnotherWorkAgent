---
name: awa-run
description: Manually execute a task or multi-step plan from Codex by spawning native agy subagent(s) (serially reusing one AGY conversation, or in parallel with isolated git worktrees), verifying each step once, advancing on pass, and stopping immediately on failure for user decision.
disable-model-invocation: true
---

# `$awa-run` — Manual Execution via Native `agy` Subagent

Triggered **only** by explicit user `$awa-run` invocation. Dispatch immediately without asking for a redundant pre-dispatch confirmation.

## Choose Execution Mode

- **Single task / Explicit rework**:
  - If the user references an existing `taskId` for follow-up/rework, pass it to the `agy` subagent (or call `awa_resume_task`) with the user's feedback, then perform **one** verification pass and stop.
  - Otherwise, spawn a single `agy` subagent (`spawn_agent` with `agent_type: "agy"`).
- **Serial multi-step plan (default when executing a plan)**:
  - Keep `useWorktree: false` (shared workspace).
  - Step 1: Spawn `agy` subagent passing `cwd` and the full Structured Task Brief (`title`, `stepTitle`, `goal`, `background`, `relevantFiles`, `constraints`, `acceptanceCriteria`, `verificationCommands`).
  - Step 2+: Continue on the **same** `agy` subagent / `taskId` (`awa_resume_task`) with the next `stepTitle` and step instructions so AGY reuses the same conversation.
  - **Verification & pacing**: After each step returns, perform **one** verification pass (inspect diff + run `verificationCommands` + check `acceptanceCriteria`).
    - **PASS** → advance to the next step of the plan.
    - **FAIL** → **STOP immediately (zero auto-retry!)**. Report exact findings, `taskId`, `externalSessionId`, and `handoffFile`, and let the user decide: (1) send rework via `$awa-run`, (2) open AGY TUI via `$awa-tui`, or (3) let Codex fix locally.
- **Parallel multi-subagent fan-out** (when the user explicitly requests parallel execution or plan steps touch independent files/modules):
  - Generate a shared `batchId` (e.g., `batch-<timestamp>`).
  - **Mandatory worktree isolation**: Set `useWorktree: true` on EVERY parallel `agy` subagent. If the workspace is not a Git repository, do **not** run parallel writes — inform the user and fall back to serial execution.
  - Spawn all N `agy` subagents in parallel and wait for **all N** to complete (never kill healthy siblings if one fails).
  - Run **one** verification pass inside each subagent's `worktreePath`.
  - Present a consolidated PASS/FAIL table (`taskId`, `stepTitle`, `status`, `worktreeBranch`, `worktreePath`, `externalSessionId`, verification summary) and **STOP** — never auto-merge worktrees and never auto-retry failed tasks. Let the user decide which passing branches to merge and how to handle any failures.
