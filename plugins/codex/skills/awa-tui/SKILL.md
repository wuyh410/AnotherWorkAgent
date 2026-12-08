---
name: awa-tui
description: Manually launch an interactive TUI terminal window for a specified registered external CLI agent (e.g. agy, or any future registered agent) and return immediately.
disable-model-invocation: true
---

# `$awa-tui` — Manual Interactive CLI TUI Handoff

Triggered **only** by explicit user `$awa-tui` invocation. Launch immediately without asking for a redundant pre-launch confirmation.

## Procedure

1. **Resolve Target `agent` & Optional `sessionId`**:
   - Extract the target `agent` from the user's message (default `"agy"` if unspecified; call `awa_sessions` if resuming a prior session).
2. **Launch TUI via MCP Relay**:
   - Call `awa_tui` with `agent`, `cwd` (absolute workspace path), `originAgent: "codex"`, optional `prompt`, optional `sessionId`, `model`, `sandboxMode`, or `extraArgs`.
3. **Return Immediately**:
   - Confirm the terminal window was opened and report `recordId`, `agent`, `resumingSessionId`, and `terminal`.
