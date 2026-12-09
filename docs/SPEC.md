# AnotherWorkAgent — 零 `npm` 单文件自包含多 CLI 中继与运行看板规格说明书（SPEC v0.5）

> 核心定位：**单文件自包含 `awa.mjs` + 按需便携 Node 自举 + 薄封装插件 + 按需单实例后台运行看板**  
> 彻底摆脱用户侧 `npm`、`node_modules` 与 `PATH` 修改，日常操作全部在 AGY / Codex 对话内完成。

---

## 一、核心架构

```text
  分发与零 npm 安装入口（Windows / Linux，不修改系统 PATH）
    ├── release/portable/ (awa.mjs + plugins/ + installers/install.{ps1,sh})
    ├── release/plugins/{agy-plugin,codex-plugin}/ (内嵌 runtime/awa.mjs 的独立自包含插件包)
    └── install.ps1 / install.sh
          ├─ 优先复用系统 node >= 20；缺失时下载 Node 22 LTS 便携版 + SHA-256 校验 -> ~/.another-work-agent/runtime/
          ├─ 部署 awa.mjs + plugins/ -> ~/.another-work-agent/app/
          └─ 刷新稳定垫片后直入 `awa setup` 键盘勾选 TUI

  单文件主程序 `awa.mjs`（esbuild 打包，内联 Web 前端资源，零 node_modules）
    ├── 交互向导与按需后台单实例看板
    │     ├── setup      -> 原生零依赖键盘勾选 TUI（自动探测 AGY/Codex CLI）
    │     ├── open / ui  -> 按需静默拉起/复用后台单实例 Web 控制台
    │     └── stop       -> 优雅关闭后台 Web 控制台
    └── 共享 MCP 中继：another-work-agent-bridge（4 个原子工具）
            ├── awa_run(agent, prompt, cwd, sessionId?, ...)
            ├── awa_tui(agent, cwd, prompt?, sessionId?, ...)
            ├── awa_sessions(cwd?, agent?, limit?)
            └── awa_ui(action?: "open" | "status" | "stop", openBrowser?)
                    │
                    ▼
        Adapter Registry (Map<string, CliAgentAdapter>)
            ├── codex  -> src/adapters/codex.ts
            ├── agy    -> src/adapters/agy.ts
            └── 未来扩展 -> 新增 1 个 adapter 文件并在 registry.ts 注册即可

  共享数据目录 ~/.another-work-agent（AWA_DATA_DIR 可覆盖）
    ├── app/                 -> awa.mjs + plugins/（单文件主程序，零 node_modules）
    ├── runtime/             -> 按需自动自举的便携版 Node 22 LTS（不污染系统 PATH）
    ├── config.json          -> 轻量路径配置（环境变量优先级高于配置文件）
    ├── runtime.json         -> 当前主程序 awa.mjs 与 node 路径指针
    ├── bin/awa-bridge*      -> 稳定桥接垫片（薄插件固定绑定此处，升级无需重装插件）
    ├── ui-daemon.json       -> 后台单实例 Web 控制台 PID/端口/Token 指针
    ├── runs/*.json          -> 轻量后台运行记录（最多保留最近 30 条已完成记录，自动检测 PID 存活）
    └── sessions/*.json      -> 跨端会话索引
```

### 设计原则
1. **彻底零 `npm`、不侵入系统环境**：单文件 `awa.mjs` 内联全部运行时依赖与 Web 静态页面；无全局 `node >= 20` 时隔离下载便携 Node 到 `~/.another-work-agent/runtime/`，绝不篡改用户系统 `PATH`。
2. **按需后台单实例看板**：每次 `awa_run` 与 `awa_tui` 独立将轻量状态写入 `runs/*.json`；用户随时在宿主敲 `/awa-ui` / `$awa-ui` 即可静默唤出单实例 Web 查看全部运行中 Agent，用完点击网页“停止服务”或 `/awa-ui stop` 即可关闭。
3. **严格用户显式控制**：
   - AGY 侧 `/awa-run`、`/awa-tui`、`/awa-ui` 均设 `disable-model-invocation: true`，`rules/AGENTS.md` 禁止模型隐式调用 `awa` 或 `awa_*`。
   - Codex 侧 `$awa-run`、`$awa-tui`、`$awa-ui` 均设 `disable-model-invocation: true` + `agents/openai.yaml`（`allow_implicit_invocation: false`）。
   - 失败绝不自动重试，交由用户决定下一步。

---

## 二、4 个 MCP 原子工具

| 工具名 | 核心参数 | 返回内容 |
| :--- | :--- | :--- |
| `awa_run` | `agent`, `prompt`, `cwd`, `sessionId?`, `model?`, `originAgent?`, `originSessionId?`, `label?`, `extraArgs?`, `timeoutSeconds?` | `{ recordId, agent, sessionId, exitCode, timedOut, output, stderrTail? }` |
| `awa_tui` | `agent`, `cwd`, `prompt?`, `sessionId?`, `model?`, `originAgent?`, `originSessionId?`, `label?`, `extraArgs?` | `{ recordId, agent, resumingSessionId, originAgent, originSessionId, terminal }` |
| `awa_sessions` | `cwd?`, `agent?`, `limit?` | `{ availableAgents, dataDir, count, sessions[] }` |
| `awa_ui` | `action?: "open" \| "status" \| "stop"`, `openBrowser?` | `{ action, running, alreadyRunning?, url, port, pid, activeRunsCount, activeRuns }` |

---

## 三、3 条对称显式命令 & 通用 `awa` Subagent

| 入口（AGY / Codex） | 作用 |
| :--- | :--- |
| `/awa-run` / `$awa-run` | 通过通用原生 `awa` Subagent 调用指定 `agent`（串行续跑 `sessionId`、并行多开多个 `awa` Subagent、或向原会话 `originSessionId` 发送后续/验收指令） |
| `/awa-tui` / `$awa-tui` | 立即唤起指定 `agent` 的交互式 TUI 终端窗口（全新任务或按 `sessionId` 接管），退出时静默记录新 `sessionId` |
| `/awa-ui` / `$awa-ui` | 唤出、查询或停止本地后台单实例 Web 控制台，直观查看当前后台运行的 Agent 与管理插件 |

---

## 四、扩展新的 CLI 适配器

只需两步即可接入任意新的 CLI Agent：
1. 在 `src/adapters/<name>.ts` 实现 `CliAgentAdapter` 接口（`meta`、`resolveBinary()`、`runHeadless()`、`buildTuiCommand()`，以及可选的会话 ID 探测方法）。
2. 在 `src/adapters/registry.ts` 中调用 `registerAdapter(new YourAdapter())`。
