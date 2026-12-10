# AnotherWorkAgent (`another-work-agent`)

极简、可扩展的多 CLI 中继服务、自包含薄封装插件与按需后台运行看板（v0.5）：
- **零 `npm`、零 `node_modules`、不污染系统 `PATH`**：构建产物为单文件自包含 `awa.mjs`（内联 Web 控制台与全部依赖）；安装仅要求本机已安装 **Node.js >= 20**，一键脚本直接部署至 `~/.another-work-agent/app/`，不管理 Node 运行时、也不修改系统 `PATH`。
- **一键脚本直入键盘交互 TUI**：安装后自动进入方向键 + 空格勾选向导，一键装好 AGY / Codex 薄插件，平时无需再打开终端操作。
- **宿主内斜杠命令秒开 Web 看板**：
  - 在 AGY 中输入 **`/awa-ui`**（或 `/awa-ui stop`），在 Codex 中输入 **`$awa-ui`**（或 `$awa-ui stop`），按需后台静默拉起/复用单实例 Web 控制台，直观查看后台正在运行的 Agent 并管理插件。
- **4 个 MCP 原子工具**：`awa_run`、`awa_tui`、`awa_sessions`、`awa_ui`。
- **1 个通用原生 Subagent（`awa`）与 3 条严格手动命令**：AGY 侧 `/awa-run`、`/awa-tui`、`/awa-ui`；Codex 侧 `$awa-run`、`$awa-tui`、`$awa-ui`（均关闭模型隐式触发）。

完整设计见 [docs/SPEC.md](docs/SPEC.md)。

---

## 零 `npm` 安装入口（Windows & Linux）

前置要求：**Node.js >= 20**（无需 `npm`，无需管理员权限，不会修改系统或 Shell `PATH`）。

### Windows (PowerShell)

```powershell
# 从便携包 / 已构建源码目录直接安装并进入交互 TUI 向导
powershell -ExecutionPolicy Bypass -File .\installers\install.ps1

# 指定压缩包或 Release URL 安装
powershell -ExecutionPolicy Bypass -File .\installers\install.ps1 -Source .\another-work-agent-portable.zip

# 免交互自动按探测结果安装
powershell -ExecutionPolicy Bypass -File .\installers\install.ps1 -Yes
```

### Linux / macOS (Shell)

```bash
# 从便携包 / 已构建源码目录直接安装并进入交互 TUI 向导（支持 curl | sh 管道下 /dev/tty 交互）
sh ./installers/install.sh

# 指定压缩包或 Release URL 安装
sh ./installers/install.sh --source ./another-work-agent-portable.tar.gz

# 免交互自动按探测结果安装
sh ./installers/install.sh --yes
```

---

## 日常使用（全部在 AGY / Codex 内完成）

| 场景 | AGY 命令 | Codex 命令 | 说明 |
| :--- | :--- | :--- | :--- |
| 派发后台/子代理任务 | `... /awa-run` | `$awa-run agy ...` | 通过通用 `awa` Subagent 调用外部 CLI（支持串行续跑与并行多开） |
| 唤起交互式 TUI 交接 | `/awa-tui ...` | `$awa-tui agy ...` | 打开交互式终端接管任务，退出自动回填 `sessionId` |
| 查看后台运行的 Agent / 管理插件 | `/awa-ui` | `$awa-ui` | 按需静默启动单实例后台 Web 控制台并打开浏览器 |
| 关闭后台 Web 服务 | `/awa-ui stop` | `$awa-ui stop` | 优雅停止后台 Web 服务（也可直接在网页右上角点“停止服务”） |

---

## 开发者构建与导出独立分发包

```bash
npm install
npm run build           # 编译 TS + 生成单文件零依赖 dist/awa.mjs
npm test                # 运行全部单元测试与无 node_modules 独立运行测试
npm run pack:release    # 导出 release/portable/ 与独立自包含插件包 release/plugins/{agy,codex}-plugin/
```

导出产物说明：
- `release/portable/`：零 `npm` 便携安装包（`awa.mjs` + `plugins/` + `installers/`），可直接打包分发给 Windows/Linux 用户。
- `release/plugins/agy-plugin/` & `release/plugins/codex-plugin/`：内嵌 `runtime/awa.mjs` 的独立自包含插件包，装好单端即可通过 `/awa-ui` 在网页一键部署另一端。

两端共用同一份本地数据目录 `~/.another-work-agent`（可用 `AWA_DATA_DIR` 覆盖）。
