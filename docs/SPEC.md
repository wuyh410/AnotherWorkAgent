# AnotherWorkAgent v0.6.0

## 交付和运行

用户需自行安装 Node.js ≥ 20。执行 `npm run pack:release` 后，`release/v0.6.0/` 中包含 `portable/` 目录和内容相同的 ZIP、tar.gz 压缩包。安装脚本、`awa.mjs`、`plugins/` 与 README 位于便携包根目录。构建脚本不清空其他版本的发布目录。

```text
AGY / Codex 薄插件
  └── bin/awa-bridge → runtime.json → app/awa.mjs mcp
        ├── awa_run      → Adapter → runProcess → 外部 CLI
        ├── awa_tui      → 终端 → tui-run → 外部 CLI
        ├── awa_sessions → sessions/*.json
        └── awa_ui       → 本机 Web 看板 → runs/*.json、插件、配置
```

每个宿主可独立启动 stdio MCP 进程。宿主间通过数据目录共享运行记录和会话索引。看板按需启动，任务执行不要求看板在线。插件通过手动调用的技能提供交互入口，MCP 本身不验证用户是否输入了斜杠命令。

## 配置和文件归属

- 数据目录由显式 `--data-dir`、安装入口所在目录、直接运行时的 `AWA_DATA_DIR` 或用户主目录下的 `.another-work-agent` 确定。入口明确绑定其所属安装目录。
- `runtimeContext()` 在每次执行时读取配置。可执行文件和插件路径优先使用环境变量，其次为 `config.json` 和系统默认值。Codex 的安装、卸载和执行子进程使用相同的 `CODEX_HOME`。
- AGY 安装时记录 `.awa-install.json`，卸载只处理模板列表和清单中共同存在、且内容哈希一致的文件。修改过的普通文件与额外文件保留。元数据被改动时停止卸载。旧版本需先更新以建立清单。
- Codex 通过本地 marketplace 安装。仅在 `agents/awa.toml` 与已部署模板一致时卸载该文件。控制台的安装状态依据本地模板、桥接配置及代理文件判断。
- `tmp/` 下启动请求按运行 ID 隔离，包装器读取后删除。长提示文件和最终消息文件在调用结束后清理。MCP 启动时清理超过 24 小时的遗留文件，跳过仍在执行的任务。

## MCP 接口

| 工具 | 输入 | 主要返回值 |
|---|---|---|
| `awa_run` | agent、cwd、prompt，可选 sessionId、model、originAgent、originSessionId、label、extraArgs、timeoutSeconds | recordId、agent、sessionId、exitCode、timedOut、output，失败时可有 stderrTail |
| `awa_tui` | agent、cwd，其余与 run 相同，prompt 可选，无 timeoutSeconds | recordId、agent、resumingSessionId、originAgent、originSessionId、terminal |
| `awa_sessions` | 可选 cwd、agent、limit | availableAgents、dataDir、count、sessions |
| `awa_ui` | 可选 action（open、status、stop）和 openBrowser | action、activeRunsCount，打开和查询时返回服务及运行信息，关闭时返回 stopped 和 reason |

## 任务生命周期

每次调用有独立的 `runId`。同一个会话的多次调用可以复用 `recordId`。外部 CLI 的 `sessionId` 用于续跑。

1. 启动请求进入 `starting`，获得 CLI PID 后进入 `running`。启动器返回表示已经请求打开终端。60 秒内未获得 PID 的请求在下次检查时标记为 `failed`。
2. 任务结束后写入 `done`、`failed` 或 `timed_out`。子进程消失却没有退出记录时可标记为 `orphaned`。无头执行默认超时 900 秒。
3. 查询展示所有启动中和运行中的任务，再附加最近 30 条已结束记录。活跃计数只统计已获得 PID 的运行中任务。清除历史不影响未结束任务。
4. 新建 TUI 正常退出后，Codex 只考虑快照后新增、时间和工作目录匹配的会话元数据。AGY 交叉检查 `~/.gemini/antigravity-cli/history.jsonl` 的新增条目和 `conversations/*.db` 的文件名。无法唯一识别时不回填。显式续跑直接复用 ID。

## 看板

服务绑定 `127.0.0.1`，使用随机令牌。浏览器每两秒轮询运行记录。停止操作核对认证响应、PID 和端口后请求服务自行退出。无法确认身份、关闭请求失败或进程仍存活时返回失败，保留状态供后续检查，不向记录中的 PID 发送终止信号。

## 扩展

为新 CLI 实现 `CliAgentAdapter`，在 `src/adapters/registry.ts` 中通过 `registerAdapter("name", ctx => new Adapter(ctx))` 注册。适配器负责命令、结果解析和可选会话识别。公共执行逻辑位于 `src/process-runner.ts`。Windows 和 Linux 构建、测试及解压安装验证由 `.github/workflows/ci.yml` 定义。
