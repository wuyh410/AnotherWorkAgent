# AnotherWorkAgent (`awa`)

[![Version](https://img.shields.io/badge/version-0.6.0-6366f1.svg)](#)
[![Node](https://img.shields.io/badge/node-%3E%3D20-22c55e.svg)](#环境要求)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-38bdf8.svg)](#快速开始)
[![Protocol](https://img.shields.io/badge/MCP-4%20Tools-0ea5e9.svg)](#mcp-原子工具)

> **让 Antigravity (AGY)、Codex CLI 等多个本地 AI 编程 Agent 互相调用、交接与协作的极简中继和本地控制台。**

在日常开发中，你可能习惯用 **AGY** 做整体规划与验收，同时把大块编码或重构任务交给 **Codex CLI** 执行；或者在 Codex 里写完代码后，直接发回原来的 AGY 会话做审查。`AnotherWorkAgent` 通过一层极薄的共享 MCP 中继、两端原生薄封装插件和按需启动的本地 Web 看板，把不同 CLI Agent 无缝串在一起。

---

## 核心特性

- **双向原生 Subagent 协作**：在 AGY 中通过 `/awa-run` 调用 Codex（支持串行续跑同一会话与并行多开多个子代理），也可以在 Codex 中通过 `$awa-run` 反向调用 AGY。
- **一键 TUI 交互接管**：通过 `/awa-tui` 或 `$awa-tui` 随时唤起目标 CLI 的原生交互终端（自动支持 Windows Terminal / PowerShell / tmux / macOS Terminal / Linux 常见终端），已有会话沿用原 ID。新会话在正常退出且能唯一识别时回填 ID。
- **按需后台运行看板（`/awa-ui` / `$awa-ui`）**：在任意宿主对话中直接输入命令，即可在后台静默拉起单实例本地 Web 控制台，实时查看正在后台运行的 Agent、最近调用记录、一键安装/更新/卸载插件以及管理本地路径配置。
- **交互式安装向导**：内置原生键盘勾选 TUI（方向键 + 空格勾选 + 回车一键完成），自动探测本机 AGY 与 Codex 环境，无需记忆繁琐参数。
- **手动调用**：插件技能关闭隐式触发，默认由用户明确指定目标和任务。MCP 工具的调用权限仍由宿主管理。失败后交给用户决定是否重试。
- **稳定垫片 + 极易扩展**：薄插件固定绑定本地稳定桥接入口，升级主程序无需重装插件；接入任何新的 CLI Agent 只需新增一个 Adapter 文件并注册一行，两端插件零改动。

---

## 架构概览

```mermaid
flowchart LR
    subgraph Hosts["宿主 Agent（薄封装插件）"]
        AGY["Antigravity (AGY)<br/>/awa-run · /awa-tui · /awa-ui<br/>通用 awa Subagent"]
        CDX["OpenAI Codex CLI<br/>$awa-run · $awa-tui · $awa-ui<br/>通用 awa Subagent"]
    end

    subgraph Core["主程序 (~/.another-work-agent/app/awa.mjs)"]
        SHIM["稳定桥接垫片<br/>~/.another-work-agent/bin/"]
        MCP["MCP 中继服务<br/>awa_run · awa_tui · awa_sessions · awa_ui"]
        REG["Adapter Registry<br/>codex · agy · 未来扩展 CLI"]
        WEB["按需单实例 Web 控制台<br/>后台运行状态 · 插件管理 · 路径配置"]
    end

    subgraph Data["共享本地状态 (~/.another-work-agent)"]
        RUNS["runs/*.json（运行状态与 PID）"]
        SESS["sessions/*.json（跨端会话索引）"]
        CFG["config.json（路径覆盖配置）"]
    end

    AGY -->|"stdio MCP"| SHIM
    CDX -->|"stdio MCP"| SHIM
    SHIM --> MCP
    MCP --> REG
    MCP --> RUNS
    MCP --> SESS
    MCP -.->|"按需唤出"| WEB
    WEB --> RUNS
    WEB --> CFG
```

---

## 快速开始

### 环境要求

- **Node.js >= 20**
- 至少安装一个目标 CLI（如 `agy` 或 `codex`）

### 下载并安装

从 [GitHub Releases](https://github.com/wuyh410/AnotherWorkAgent/releases) 下载对应版本的便携包。Windows 选 `.zip`，Linux 或 macOS 选 `.tar.gz`。解压后进入 `portable` 目录。以下命令适用于 v0.6.0 起的目录结构。使用 v0.5.0 时，安装脚本位于 `installers/` 子目录。

**Windows PowerShell**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

**Linux / macOS**

```bash
sh ./install.sh
```

用方向键选择项目，空格勾选，回车安装。重启对应宿主后，在 AGY 中输入 `/awa-ui` 或在 Codex 中输入 `$awa-ui` 打开看板。安装过程不修改 PATH。

| 选项 | Windows | Linux / macOS |
|---|---|---|
| 指定数据目录 | `-DataDir <目录>` | `--data-dir <目录>` |
| 仅部署主程序 | `-NoSetup` | `--no-setup` |
| 自动使用默认选项 | `-Yes` | `--yes` |

再次配置时，Windows 运行 `& "$HOME\.another-work-agent\bin\awa.cmd" setup`，Linux / macOS 运行 `~/.another-work-agent/bin/awa setup`。如果安装时指定了目录，请使用该目录下的入口。

### 从 v0.5.0 升级

先在旧控制台点击“停止服务”，然后将新版本安装到同一数据目录，勾选已安装的插件进行更新。会话索引和配置会保留。升级前如曾手动修改插件模板，请先备份。旧版 AGY 插件需要更新一次才能生成卸载清单。

## 使用指南

安装完成后，日常协作与监控全部可以直接在 **AGY** 或 **Codex** 对话内完成：

### 命令速查

| 场景 | AGY 命令 | Codex 命令 | 说明 |
| :--- | :--- | :--- | :--- |
| 派发子代理任务 | `... /awa-run` | `$awa-run agy ...` | 通过通用 `awa` Subagent 执行外部 CLI（支持串行续跑与并行多开） |
| 唤起交互式终端交接 | `/awa-tui ...` | `$awa-tui agy ...` | 弹出原生终端接管任务，仅在唯一匹配时记录新会话 ID |
| 打开后台监控 Web 看板 | `/awa-ui` | `$awa-ui` | 按需后台启动/复用单实例本地 Web 控制台并打开浏览器 |
| 查看或关闭 Web 控制台 | `/awa-ui status` / `/awa-ui stop` | `$awa-ui status` / `$awa-ui stop` | 查询后台服务状态或优雅停止服务（也可在网页右上角直接停止） |

### 实战示例

- **在 AGY 中将编码任务交给 Codex**：
  ```text
  开始执行重构计划，核心代码改动交由 codex 处理 /awa-run
  ```
- **在 AGY 中并行启动多个 Codex Subagent**：
  ```text
  并行分发多个 codex subagent 分别重构 auth、billing 和 tests 模块 /awa-run
  ```
- **在 AGY 中切到 Codex 原生 TUI 亲自交互**：
  ```text
  /awa-tui 用 codex 接管当前排查，继续修复剩余测试
  ```
- **在 Codex 中反向调用 AGY 验收改动**：
  ```text
  $awa-run agy 验收我刚完成的改动并检查边界条件
  ```
- **随时查看有哪些 Agent 正在后台运行**：
  ```text
  /awa-ui
  ```

---

### 会话识别的边界

优先传入目标 CLI 给出的 `sessionId`。Codex 新建 TUI 依赖本地 JSONL 的会话元数据，AGY 依赖新增的 CLI 历史和会话文件。缺少记录、目录不匹配、同目录并发或有多个候选时，ID 可能留空。此时请从宿主获取 ID 后显式续跑。

## 本地 Web 控制台

输入 `/awa-ui` 或 `$awa-ui` 后，会在 `127.0.0.1` 的随机空闲端口启动带随机会话 Token 校验的单实例本地控制台（仅限本机访问）：

1. **后台 Agent 运行状态**：每 2 秒自动刷新，展示当前正在后台运行的 Agent 及最近 30 条已结束记录（来源 → 目标、模式 `run/tui`、工作目录、任务摘要、实时耗时、PID 存活检测），点击任意条目可展开查看 PID、Session ID 与输出摘要。
2. **薄封装插件管理**：实时显示 AGY 与 Codex 的 CLI 探测状态与已装插件版本，支持一键安装、更新或卸载（卸载默认保留历史会话与配置）。
3. **基础路径配置**：可视化覆盖 `agy` / `codex` 可执行文件路径、AGY 插件目录与 `CODEX_HOME`，保存至 `~/.another-work-agent/config.json`。

---

## MCP 原子工具

所有宿主插件共享同一个本地 MCP 服务 `another-work-agent-bridge`，共提供 4 个极简工具：

| 工具名 | 作用 |
| :--- | :--- |
| `awa_run` | 以 headless 模式调用或续跑指定 CLI Agent，返回 `recordId`、`sessionId`、`exitCode` 与最终输出 |
| `awa_tui` | 立即打开指定 CLI Agent 的交互式 TUI 终端窗口，在退出时尝试识别新会话 ID |
| `awa_sessions` | 查询当前已注册的全部可用 Agent 列表以及跨端会话映射记录 |
| `awa_ui` | 打开（`open`）、查询（`status`）或停止（`stop`）本地单实例 Web 控制台，并返回当前活跃任务数 |

---

## 配置与数据目录

所有宿主共用同一份本地数据目录 `~/.another-work-agent`（可通过环境变量 `AWA_DATA_DIR` 覆盖）：

```text
~/.another-work-agent/
├── app/                 # 单文件主程序 awa.mjs 与内置插件模板
├── bin/                 # 稳定桥接垫片（awa-bridge / awa-bridge.mjs / awa.cmd）
├── config.json          # 可选路径配置（优先级：环境变量 > config.json > 自动探测）
├── runtime.json         # 当前主程序与 Node 路径指针
├── ui-daemon.json       # 单实例后台 Web 服务运行状态
├── runs/                # 轻量后台运行记录（全部未结束任务及最近 30 条已结束任务）
└── sessions/            # 跨端会话映射索引
```

常用环境变量（优先级高于 `config.json`）：

| 变量名 | 说明 |
| :--- | :--- |
| `AWA_DATA_DIR` | 覆盖共享数据目录（默认 `~/.another-work-agent`） |
| `AWA_AGY_BIN` | 指定 `agy` 可执行文件路径 |
| `AWA_CODEX_BIN` | 指定 `codex` 可执行文件路径 |
| `AWA_AGY_PLUGIN_DIR` | 覆盖 AGY 插件安装目录（默认 `~/.gemini/config/plugins/another-work-agent`） |
| `CODEX_HOME` | 覆盖 Codex 配置目录（默认 `~/.codex`） |

---

## 扩展新的 CLI Agent

无需修改 AGY 或 Codex 插件，仅需两步即可接入任意新的 CLI Agent（例如 Claude Code、Gemini CLI 等）：

1. 在 `src/adapters/<name>.ts` 中实现 `CliAgentAdapter` 接口（`meta`、`resolveBinary()`、`runHeadless()`、`buildTuiCommand()` 以及可选的会话探测钩子）。
2. 在 [src/adapters/registry.ts](src/adapters/registry.ts) 中注册一行：
   ```ts
   registerAdapter("your-cli", ctx => new YourCliAdapter(ctx));
   ```

重新执行 `npm run build` 后，所有宿主即可通过 `/awa-run <name>` 与 `/awa-tui <name>` 直接调用。

---

## 本地开发与构建

Windows 构建需要系统 tar.exe，Linux / macOS 构建与测试需要 tar、zip 和 unzip。请在仓库根目录执行以下命令。

```bash
npm ci                  # 安装开发与构建依赖
npm run build           # 编译 TypeScript 并打包单文件 dist/awa.mjs
npm test                # 运行全部单元测试与独立打包集成测试
npm run pack:release    # 导出 release/v0.6.0/portable/ 和 ZIP、tar.gz 压缩包
npm run setup           # 本地运行交互式安装向导 TUI
npm run ui              # 本地启动/唤出后台单实例 Web 控制台
```

更多架构与协议细节请参阅 [docs/SPEC.md](docs/SPEC.md)。
