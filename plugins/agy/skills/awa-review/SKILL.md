---
name: awa-review
description: Manually review Codex changes locally in AGY ("从 codex 验收"), or ask Codex to review current AGY changes remotely ("交给 codex 验收"). Never auto-guesses ambiguous tasks or auto-accepts remote reviews.
disable-model-invocation: true
---

# `/awa-review` — Explicit Bidirectional Review

Triggered **only** by explicit user `/awa-review` invocation.

## Direction A: Local Pull Review (e.g., `/awa-review 从 codex 验收`)

1. Call `awa_collect_review` with `taskId` if provided, otherwise pass `conversationId` (your current `Conversation ID`) and `cwd`.
2. **If `ambiguous: true`**: Do NOT guess. Display the returned `candidates` table (`taskId`, `status`, `title`, `worktreeBranch`, `updatedAt`) and ask the user which `taskId` to review.
3. **Perform ONE thorough verification pass**:
   - Check `task.brief` (`goal`, `constraints`, `acceptanceCriteria`, `verificationCommands`).
   - Inspect `diff` inside `task.executionCwd` (read files directly if truncated).
   - Run the commands in `task.brief.verificationCommands`.
4. **Report & Stop**:
   - Present a clear PASS/FAIL checklist and concrete findings.
   - Only call `awa_complete_task` (`accepted` / `rejected` / `cancelled`) when the user explicitly confirms or when all automated criteria cleanly pass in a local acceptance check; never auto-retry Codex or auto-merge worktrees.

## Direction B: Remote Peer Review (e.g., `/awa-review 交给 codex 验收`)

1. Call `awa_request_remote_review`:
   - If reviewing a tracked task handed off from Codex, pass `taskId` (or `cwd` — if `ambiguous: true`, show `candidates` and ask the user to choose).
   - If requesting an ad-hoc cross-review of current AGY work by Codex, pass `cwd`, `standalone: true`, `reviewerTarget: "codex"`, and a concise `handbackNote`.
2. **Display Verbatim & Stop**:
   - Present Codex's raw `reviewOutput`, `reviewerSessionId`, and `diffSummary` verbatim.
   - Do **not** auto-accept the task or auto-apply fixes — wait for the user's explicit instruction.
