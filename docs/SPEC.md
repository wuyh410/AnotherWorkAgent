# AnotherWorkAgent v0.7.0

## 交付和运行

用户需自行安装 Node.js ≥ 20。执行 `npm run pack:release` 后，`release/v0.7.0/` 中包含 `portable/` 目录和内容相同的 ZIP、tar.gz 压缩包。安装脚本、`awa.mjs`、`plugins/` 与 README 位于便携包根目录。构建脚本不清空其他版本的发布目录。

```text
AGY / Codex 薄插件
  └── bin/awa-bridge → runtime.json → app/awa.mjs mcp
        ├── awa_run      → Adapter → runProcess → 外部 CLI
        ├── awa_tui      → 终端 → tui-run → 外部 CLI
        ├── awa_sessions → sessions/*.json
        ├── awa_status   → runs/*.json → 对话快照
        └── awa_watch    → 独立终端 → awa watch → runs/*.json
```

每个宿主可独立启动 stdio MCP 进程。宿主间通过数据目录共享运行记录和会话索引。看板按需启动，任务执行不要求看板在线。插件通过手动调用的技能提供交互入口，MCP 本身不验证用户是否输入了斜杠命令。

## 配置和文件归属

- 数据目录由显式 `--data-dir`、安装入口所在目录、直接运行时的 `AWA_DATA_DIR` 或用户主目录下的 `.another-work-agent` 确定。入口明确绑定其所属安装目录。
- `runtimeContext()` 在每次执行时读取配置。可执行文件和插件路径优先使用环境变量，其次为 `config.json` 和系统默认值。Codex 的安装、卸载和执行子进程使用相同的 `CODEX_HOME`。
- AGY 安装时记录 `.awa-install.json`，卸载只处理模板列表和清单中共同存在、且内容哈希一致的文件。修改过的普通文件与额外文件保留。元数据被改动时停止卸载。旧版本需先更新以建立清单。
- Codex 通过本地 marketplace 安装。仅在 `agents/awa.toml` 与已部署模板一致时卸载该文件。设置菜单的安装状态依据本地模板、桥接配置及代理文件判断。
- `tmp/` 下启动请求按运行 ID 隔离，包装器读取后删除。长提示文件和最终消息文件在调用结束后清理。MCP 启动时清理超过 24 小时的遗留文件，跳过仍在执行的任务。

## MCP 接口

| 工具 | 输入 | 主要返回值 |
|---|---|---|
| `awa_run` | agent、cwd、prompt，可选 sessionId、model、originAgent、originSessionId、label、extraArgs、timeoutSeconds | recordId、agent、sessionId、exitCode、timedOut、output，失败时可有 stderrTail |
| `awa_tui` | agent、cwd，其余与 run 相同，prompt 可选，无 timeoutSeconds | recordId、agent、resumingSessionId、originAgent、originSessionId、terminal |
| `awa_sessions` | 可选 cwd、agent、limit | availableAgents、dataDir、count、sessions |
| `awa_status` | 可选 recent 布尔值，默认 false | activeRunsCount、runningCount、startingCount、activeRuns、recentRuns |
| `awa_watch` | 空对象 | requested、terminal，表示已向终端发起启动请求 |

`awa_status` 不按当前工作目录过滤。任务包含 id、originAgent（可选）、agent、project（目录名）、mode、status、summary、startedAt 和 elapsedSeconds。仅在 recent 为 true 时附上最近五条结束记录。不会返回完整路径、进程号、会话 ID 或输出摘要。终端 `awa status --json` 保留本地任务详情，另含 version、dataDir、shimPath、plugins。

无活跃任务时的快照如下。

```json
{"activeRunsCount":0,"runningCount":0,"startingCount":0,"activeRuns":[],"recentRuns":[]}
```

## 任务生命周期

每次调用有独立的 `runId`。同一个会话的多次调用可以复用 `recordId`。外部 CLI 的 `sessionId` 用于续跑。

1. 启动请求进入 `starting`，获得 CLI PID 后进入 `running`。启动器返回表示已经请求打开终端。60 秒内未获得 PID 的请求在下次检查时标记为 `failed`。
2. 任务结束后写入 `done`、`failed` 或 `timed_out`。子进程消失却没有退出记录时可标记为 `orphaned`。无头执行默认超时 900 秒。
3. 保留全部未结束的任务及最近 30 条已结束记录。活跃计数为 startingCount 与 runningCount 之和。清除历史不影响未结束任务。
4. 新建 TUI 正常退出后，Codex 只考虑快照后新增、时间和工作目录匹配的会话元数据。AGY 交叉检查 `~/.gemini/antigravity-cli/history.jsonl` 的新增条目和 `conversations/*.db` 的文件名。无法唯一识别时不回填。显式续跑直接复用 ID。

## 看板

看板与状态查询共用 RunTracker 的排序和存活检测。看板每秒刷新，按任务 ID 保持选中状态，显示全部活跃任务和最近五条结果。按 Enter 查看详情，↑↓ 滚动，Esc 返回，Q 或 Ctrl+C 退出。终端恢复原显示缓冲区和输入模式。非 TTY 输出一次文本快照后退出。

## 设置与迁移

首次设置提供插件与可选快捷入口清单，完成后写入 `setup.json`。后续交互式 `awa setup` 可管理插件、路径、快捷入口和看板。无人值守模式不启用入口。Windows 仅修改用户 PATH，Linux/macOS 可建立用户符号链接。菜单项使用 Windows .lnk 或 Linux .desktop。入口归属记录在 `entry-*.json`，撤销时检查目标和内容。

升级时，安装脚本在替换主程序前用 v0.6.0 的 stop 验证并关闭旧服务。失败则中止，不直接终止记录中的 PID。只清理 AGY 清单中哈希匹配的旧 `skills/awa-ui/SKILL.md`。主程序不再提供 HTTP 服务。

## 扩展

为新 CLI 实现 `CliAgentAdapter`，在 `src/adapters/registry.ts` 中通过 `registerAdapter("name", ctx => new Adapter(ctx))` 注册。适配器负责命令、结果解析和可选会话识别。公共执行逻辑位于 `src/process-runner.ts`。Windows 和 Linux 构建、测试及解压安装验证由 `.github/workflows/ci.yml` 定义。
