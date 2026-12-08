# AnotherWorkAgent (`another-work-agent`)

极简、可扩展的多 CLI 中继服务与通用 Subagent 插件套件（v0.4）：
- **3 个 MCP 原子工具**：`awa_run`、`awa_tui`、`awa_sessions`（无 Git/diff 依赖、无任务评审状态机，只做纯粹的 CLI 调度与会话索引）。
- **1 个通用原生 Subagent（`awa`）**：AGY 侧 [plugins/agy/agents/awa.md](plugins/agy/agents/awa.md)，Codex 侧 [plugins/codex/agents/awa.toml](plugins/codex/agents/awa.toml)（部署到 `~/.codex/agents/awa.toml`），调用时通过 `agent` 参数指定目标 CLI，支持串行续跑和并行多开。
- **2 条严格手动命令**：AGY 侧 `/awa-run`、`/awa-tui`；Codex 侧 `$awa-run`、`$awa-tui`（均关闭模型隐式触发）。
- **开箱支持 `codex` 与 `agy`，面向未来扩展**：新增任何外部 CLI 只需添加一个 `src/adapters/<name>.ts` 并在 [registry.ts](src/adapters/registry.ts) 注册一行，两端插件无需改动。

完整设计见 [docs/SPEC.md](docs/SPEC.md)。

## 典型用法

- **在 AGY 中调用 Codex 作为 Subagent**：
  - `开始执行任务，编码任务交由 codex /awa-run`
  - `并行分发多个 codex subagent 分别处理这几个模块 /awa-run`
- **在 AGY 中唤起 Codex TUI 交接**：
  - `/awa-tui 使用 codex tui 处理`
- **在 Codex 中调用 AGY（或发回原 AGY 会话）**：
  - `$awa-run agy 验收我刚做的改动`
  - `$awa-tui agy 继续交互处理`

## 安装与部署

```bash
npm install
npm run build
npm test
npm run install:agy
npm run install:codex
```

两端共用同一份本地会话索引目录 `~/.another-work-agent`（可用 `AWA_DATA_DIR` 覆盖）。
