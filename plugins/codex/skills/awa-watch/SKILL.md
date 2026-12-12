---
name: awa-watch
description: 在独立终端打开 AWA 实时任务看板。
disable-model-invocation: true
---

# $awa-watch

Use only on explicit user invocation. Call the another-work-agent-bridge tool directly.
Call awa_watch once with {} and report the terminal request. Do not start an agent, poll or wait for the monitor to close.
Mention Enter for details, Esc to return and Q to close the monitor without stopping tasks. If no terminal is available, suggest awa watch in the user's terminal or $awa-status in chat. Do not retry automatically.
