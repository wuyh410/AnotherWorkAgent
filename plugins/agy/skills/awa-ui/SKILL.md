---
name: awa-ui
description: Manually open, inspect, or stop the local AnotherWorkAgent Web console to view background running agents and manage plugins.
disable-model-invocation: true
---

# `/awa-ui` — Local Web Console & Background Agent Monitor

Triggered **only** by explicit user `/awa-ui` invocation. Execute immediately without extra confirmation.

## Procedure

1. **Determine Action**:
   - If the user says `stop` / `关闭` / `停止`, call `awa_ui` with `{ action: "stop" }`.
   - If the user says `status` / `状态`, call `awa_ui` with `{ action: "status" }`.
   - Otherwise, call `awa_ui` with `{ action: "open", openBrowser: true }` (use `openBrowser: false` if the user asks for URL only / headless / SSH).
2. **Report Concisely**:
   - Share the clickable console `url` (if running) and summarize `activeRunsCount` (plus brief active agent routes if any are currently running).
   - Remind the user they can stop the background console anytime via `/awa-ui stop`, `awa stop`, or the Stop button in the Web UI.
