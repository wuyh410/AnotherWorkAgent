# AnotherWorkAgent (`another-work-agent`)

面向 **AGY ↔ Codex CLI** 的双向原生 Subagent 与 MCP 中继插件套件：
- **严格用户显式控制**：3 条对称手动命令（AGY: `/awa-run`、`/awa-tui`、`/awa-review`；Codex: `$awa-run`、`$awa-tui`、`$awa-review`），均关闭模型隐式自触发。
- **双向原生 Subagent**：
  - AGY 插件内置原生 Subagent `codex`（[plugins/agy/agents/codex.md](plugins/agy/agents/codex.md)）
  - Codex 插件内置原生 Subagent `agy`（[plugins/codex/agents/agy.toml](plugins/codex/agents/agy.toml) → `~/.codex/agents/agy.toml`）
- **串行 & 并行分发**：串行默认共享工作区并复用同一对端会话；并行分发多个子 Agent 时强制按子任务创建独立 `git worktree` 隔离，整批跑完后汇总报告由用户确认合并。
- **零自动越权**：无隐式 Hook、无 TUI 退出弹窗、无自动循环返工、无正则自动 `accepted` 改状态、多候选任务不静默猜测。

完整规格与状态流转见 [docs/SPEC.md](docs/SPEC.md)。

## 典型用法

- **场景 1（AGY 做计划 → Codex Subagent 执行）**：
  - 在 AGY 中 `/plan` 确认计划后输入：`开始执行计划，编码任务交由 codex /awa-run`（支持串行逐步推进，或显式要求并行分发多个 `codex` subagent）。
- **场景 2（Codex 做计划 → AGY Subagent 执行）**：
  - 在 Codex 中制定计划后输入：`按计划执行，任务交由 agy $awa-run`（支持串行或并行分发多个 `agy` subagent）。
- **场景 3（TUI 移交 + 双向显式验收）**：
  - 在 AGY 中输入：`/awa-tui 使用 codex tui 处理` → 在 Windows Terminal 的 Codex TUI 中交互开发；
  - 完成后：在 Codex 中输入 `$awa-review 交给 agy 验收`（立刻呼叫原 AGY 会话验收并原样回显），或切回 AGY 输入 `/awa-review 从 codex 验收`。

## 安装与部署

```bash
npm install
npm run build
npm test
npm run install:agy
npm run install:codex
```

两端共用同一份本地中继任务目录 `~/.another-work-agent`（可用 `AWA_DATA_DIR` 覆盖）。
