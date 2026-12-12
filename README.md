# AnotherWorkAgent (`awa`)

[![Version](https://img.shields.io/badge/version-0.7.0-6366f1.svg)](#)
[![Node](https://img.shields.io/badge/node-%3E%3D20-22c55e.svg)](#环境要求)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-38bdf8.svg)](#快速开始)
[![Protocol](https://img.shields.io/badge/MCP-5%20Tools-0ea5e9.svg)](#mcp-原子工具)

**Another Work Agent** 让 Antigravity（AGY）和 Codex 互相分派任务、续跑会话，并在原生终端接管交互。两端共用名称、图标、简介和本地运行记录。技能只在明确调用时使用，失败后由用户决定是否重试。

## 在对话中查看任务

| 目的 | AGY | Codex |
|---|---|---|
| 查看所有项目中正在启动或运行的任务 | `/awa-status` | `$awa-status` |
| 同时查看最近五条结束记录 | `/awa-status recent` | `$awa-status recent` |
| 在独立终端实时查看 | `/awa-watch` | `$awa-watch` |
| 分派任务给另一个助手 | `/awa-run codex 检查这次改动` | `$awa-run agy 检查这次改动` |
| 接管交互式会话 | `/awa-tui codex` | `$awa-tui agy` |

**只统计经 AWA 启动、共享同一数据目录的任务。** 状态查询直接在对话中返回来源、目标、项目、模式、任务摘要和耗时。摘要可能含有提示词片段，使用时请留意敏感信息。仅在本机详情中查看完整工作目录、PID、会话 ID、开始时间和输出摘要。

实时看板每秒刷新，列出全部活跃任务和最近五条结束记录。用 ↑↓ 选择或滚动，Enter 展开详情，Esc 返回，R 刷新，Q 或 Ctrl+C 退出。关闭看板不影响已派发任务。无需浏览器，也没有常驻监控进程或监听端口。

独立终端支持 Windows Terminal、PowerShell、tmux、macOS Terminal 及常见 Linux 图形终端。如果在 SSH 或无图形环境中无法打开新窗口，请直接在当前终端运行 `awa watch`。输入或输出重定向时仅打印一次快照。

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

首次进入向导时用 ↑↓ 选择、空格勾选、Enter 安装。默认根据已检测的 CLI 和插件选择安装项。快捷入口默认关闭。安装后重启相应宿主，让它加载新技能和 MCP 工具。

| 选项 | Windows | Linux / macOS |
|---|---|---|
| 指定数据目录 | `-DataDir <目录>` | `--data-dir <目录>` |
| 仅部署主程序 | `-NoSetup` | `--no-setup` |
| 自动安装或更新默认插件，跳过快捷入口 | `-Yes` | `--yes` |

### 再次配置

使用 `awa setup` 管理插件、编辑或重置路径、打开看板和撤销快捷入口。卸载插件需要在菜单中确认，会话、配置和运行记录保留。未启用终端命令时可使用完整路径，指定过数据目录时替换下方默认目录。

- Windows PowerShell 运行 `& "$HOME\.another-work-agent\bin\awa.cmd" setup`。
- Linux / macOS 运行 `~/.another-work-agent/bin/awa setup`。

Windows 可选开始菜单 **AWA Monitor** 和用户 PATH。修改用户 PATH 后重新登录生效。Linux 图形桌面可添加 **AWA Monitor** 应用菜单项。Linux / macOS 可在 `~/.local/bin` 创建 `awa` 符号链接，需确保该目录在 PATH 中。遇到已有同名入口时会提示冲突。撤销只处理由当前安装创建且仍匹配的入口，不修改系统 PATH。

### 从旧版本升级

将新包安装到原数据目录，并更新使用中的两端插件。检测到 v0.6.0 看板状态文件时，安装脚本在覆盖程序前调用旧版的认证停止流程。验证或停止失败会中止升级，请先在旧版检查服务。v0.5.0 用户请先在旧控制台关闭服务。避免直接覆盖正在使用的程序文件。

v0.7.0 移除了 Web 控制台和 `awa-ui` 技能。旧的 `awa open`、`awa ui`、`awa ui-daemon`、`awa stop` 会给出迁移提示。更新 AGY 时只自动移除与安装清单哈希相符的旧技能。若曾编辑它或缺少清单，请自行检查保留的文件。

## 终端命令

| 命令 | 用途 |
|---|---|
| `awa status [--recent] [--json]` | 显示当前任务、版本、插件和桥接路径，可选最近五条结果 |
| `awa watch` | 在当前终端打开实时看板 |
| `awa setup [--yes]` | 交互管理，或按默认选择安装插件 |
| `awa install agy\|codex\|all` | 安装或更新指定插件 |
| `awa uninstall agy\|codex\|all` | 卸载指定插件，保留本地数据 |
| `awa runs [--json]` | 所有活跃任务和最近 30 条结束记录 |
| `awa runs --clear` | 仅清除已结束任务的记录 |
| `awa sessions` | 列出已注册助手和最近会话 |
| `awa sync` | 更新本地桥接入口 |

## MCP 原子工具

两端通过 `another-work-agent-bridge` 使用五个 stdio 工具。`awa_run` 执行或续跑无头任务，`awa_tui` 启动目标助手的交互会话，`awa_sessions` 查询助手与会话。`awa_status` 返回一次快照，`awa_watch` 请求打开单独的终端后立即返回。MCP 权限由宿主管理。

### 会话识别的边界

优先传入目标 CLI 给出的 `sessionId`。Codex 新建交互会话依赖本地 JSONL 元数据，AGY 依赖新增的 CLI 历史和会话文件。缺少记录、目录不匹配、同目录并发或有多个候选时，ID 可能留空。此时请从宿主获取 ID 后显式续跑。

## 配置与数据目录

默认目录 `~/.another-work-agent` 下，`app/` 保存主程序和插件模板，`bin/` 通过 `runtime.json` 定位主程序。运行记录在 `runs/`，会话索引在 `sessions/`。路径配置保存在 `config.json`，可在设置中编辑 `agyBin`、`codexBin`、`agyPluginDir`、`codexHome`，留空恢复默认值。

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
npm run pack:release    # 导出 release/v0.7.0/portable/ 和 ZIP、tar.gz 压缩包
npm run setup           # 本地运行交互式安装向导 TUI
npm run watch           # 在当前终端查看任务
```

更多架构与协议细节请参阅 [docs/SPEC.md](docs/SPEC.md)。
