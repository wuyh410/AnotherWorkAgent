---
name: awa-review
description: Manually ask AGY to review current Codex changes ("交给 agy 验收"), or locally review AGY changes inside Codex ("从 agy 验收"). Never auto-guesses ambiguous tasks or auto-accepts remote reviews.
disable-model-invocation: true
---

# `$awa-review` — Explicit Bidirectional Review

Triggered **only** by explicit user `$awa-review` invocation.

## Direction A: Remote Peer Review (e.g., `$awa-review 交给 agy 验收`)

1. Call `awa_request_remote_review`:
   - If reviewing a tracked task handed off from AGY (or active in `cwd`), pass `taskId` (or `cwd`; if `ambiguous: true`, display `candidates` and ask the user to choose).
   - If requesting an ad-hoc cross-review of standalone Codex work by AGY, pass `cwd`, `standalone: true`, `reviewerTarget: "agy"`, and a concise `handbackNote`.
2. **Display Verbatim & Stop**:
   - Present AGY's raw `reviewOutput`, `reviewerSessionId`, and `diffSummary` verbatim.
   - Do **not** auto-accept the task or auto-apply fixes — wait for the user's explicit instruction.

## Direction B: Local Pull Review (e.g., `$awa-review 从 agy 验收`)

1. Call `awa_collect_review` with `taskId` if provided, otherwise pass `cwd`.
2. **If `ambiguous: true`**: Do NOT guess. Display the returned `candidates` table and ask the user which `taskId` to review.
3. **Perform ONE thorough verification pass**:
   - Inspect `task.brief`, `diff` inside `task.executionCwd`, and run `task.brief.verificationCommands`.
4. **Report & Stop**:
   - Present a clear PASS/FAIL checklist and concrete findings; never auto-retry AGY or auto-merge worktrees.
