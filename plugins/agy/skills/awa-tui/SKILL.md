---
name: awa-tui
description: Manually launch an interactive TUI terminal window for a specified registered external CLI agent (e.g. codex, or any future registered agent) and return immediately.
disable-model-invocation: true
---

# `/awa-tui` — Manual Interactive CLI TUI Handoff

Triggered **only** by explicit user `/awa-tui` invocation. Launch immediately without asking for a redundant pre-launch confirmation.

## Procedure

1. **Resolve Target `agent` & Optional `sessionId`**:
   - Extract the target `agent` from the user's message (default `"codex"` if unspecified; call `awa_sessions` if resuming a prior session and the user didn't paste the `sessionId`).
2. **Launch TUI via MCP Relay**:
   - Call `awa_tui` with `agent`, `cwd` (absolute workspace path), `originAgent: "agy"`, `originSessionId` (your current `Conversation ID`), optional `prompt`, optional `sessionId`, `model`, `sandboxMode`, or `extraArgs`.
3. **Return Immediately**:
   - Confirm the terminal window was opened and report `recordId`, `agent`, `resumingSessionId`, and `terminal`.
   - Note that inside the launched CLI, the user can later call `$awa-run agy ...` (or `/awa-run`) using `originSessionId` if they want to send a follow-up or review request back to this AGY conversation.
