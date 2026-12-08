# AnotherWorkAgent — 极简多 CLI 中继与通用 Subagent 规格说明书（SPEC v0.4）

> 核心定位：**极薄、可扩展的多 CLI 中继 + 通用原生 Subagent 代理**  
> 彻底去除 Git/diff 收集、任务评审状态机与模板负担，回归纯粹的跨 CLI 调用与 TUI 移交。

---

## 一、核心架构

```text
  任意宿主（AGY / Codex）
    ├── 2 条严格手动命令：/awa-run、/awa-tui（Codex 侧 $awa-run、$awa-tui）
    ├── 1 个通用原生 Subagent：awa（AGY: agents/awa.md；Codex: ~/.codex/agents/awa.toml）
    └── 共享 MCP 中继：another-work-agent-bridge（3 个原子工具）
            ├── awa_run(agent, prompt, cwd, sessionId?, ...)
            ├── awa_tui(agent, cwd, prompt?, sessionId?, ...)
            └── awa_sessions(cwd?, agent?, limit?)
                    │
                    ▼
        Adapter Registry (Map<string, CliAgentAdapter>)
            ├── codex  -> src/adapters/codex.ts
            ├── agy    -> src/adapters/agy.ts
            └── 未来扩展 -> 新增 1 个 adapter 文件并在 registry.ts 注册即可
```

### 设计原则
1. **无 Git / 无 diff / 无评审状态机**：宿主 Agent 本身就能查看文件、运行 `git diff` 和测试；中继层只负责可靠执行目标 CLI、透传 `prompt`/`sessionId`/`extraArgs` 并返回原始输出。
2. **动态 `agent` 参数**：`agent` 为字符串并按 `AdapterRegistry` 动态解析，调用 `awa_sessions` 即可获取当前全部已注册的 `availableAgents`。未来扩展任何新 CLI Agent 时，AGY 与 Codex 两端插件和通用 `awa` Subagent 无需修改。
3. **严格用户显式控制**：
   - AGY 侧 2 条命令均设 `disable-model-invocation: true`，`rules/AGENTS.md` 禁止模型隐式调用 `awa` 或 `awa_*`。
   - Codex 侧 2 条命令均设 `disable-model-invocation: true` + `agents/openai.yaml`（`allow_implicit_invocation: false`）。
   - 失败绝不自动重试，交由用户决定下一步。
4. **共享极薄会话索引**：统一存于 `~/.another-work-agent/sessions/`（支持 `AWA_DATA_DIR` 覆盖），只记录 `{ id, agent, cwd, sessionId, originAgent, originSessionId, label, lastMode, updatedAt }`，方便跨端续跑或 TUI 结束后回到原会话。

---

## 二、3 个 MCP 原子工具

| 工具名 | 核心参数 | 返回内容 |
| :--- | :--- | :--- |
| `awa_run` | `agent`, `prompt`, `cwd`, `sessionId?`, `model?`, `sandboxMode?`, `originAgent?`, `originSessionId?`, `label?`, `extraArgs?`, `timeoutSeconds?` | `{ recordId, agent, sessionId, exitCode, timedOut, output, stderrTail }` |
| `awa_tui` | `agent`, `cwd`, `prompt?`, `sessionId?`, `model?`, `sandboxMode?`, `originAgent?`, `originSessionId?`, `label?`, `extraArgs?` | `{ recordId, agent, resumingSessionId, originAgent, originSessionId, terminal }` |
| `awa_sessions` | `cwd?`, `agent?`, `limit?` | `{ availableAgents, dataDir, count, sessions[] }` |

---

## 三、2 条对称显式命令 & 通用 `awa` Subagent

| 入口（AGY / Codex） | 作用 |
| :--- | :--- |
| `/awa-run` / `$awa-run` | 通过通用原生 `awa` Subagent 调用指定 `agent`（串行续跑 `sessionId`、并行多开多个 `awa` Subagent、或向原会话 `originSessionId` 发送后续/验收指令） |
| `/awa-tui` / `$awa-tui` | 立即唤起指定 `agent` 的交互式 TUI 终端窗口（全新任务或按 `sessionId` 接管），退出时静默记录新 `sessionId` |

---

## 四、扩展新的 CLI 适配器

只需两步即可接入任意新的 CLI Agent：
1. 在 `src/adapters/<name>.ts` 实现 `CliAgentAdapter` 接口（`meta`、`resolveBinary()`、`runHeadless()`、`buildTuiCommand()`，以及可选的会话 ID 探测方法）。
2. 在 `src/adapters/registry.ts` 中调用 `registerAdapter(new YourAdapter())`。
