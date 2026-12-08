# AnotherWorkAgent — 使用场景、功能与业务规格说明书（SPEC）

> 版本：v0.3（双向原生 Subagent + 严格显式命令控制）  
> 核心形态：**共享 MCP 中继服务 + 双向原生自定义 Subagent + 3 条严格手动命令（`/awa-run` / `/awa-tui` / `/awa-review`）**

---

## 一、核心使用场景（Why）

**异构能力双向互补**：在同一个工程工作区里，让 AGY 与 Codex 各自发挥所长，且一切跨 CLI 调度完全由用户显式命令控制、尽量减少自动处理和决定：

1. **AGY 做计划 → 原生 `codex` Subagent 执行（串行或并行）**：
   - 用户在 AGY 中 `/plan` 产出实施方案后，显式触发 `/awa-run`（如 `"开始执行计划，编码任务交由 codex /awa-run"`）。
   - AGY 通过原生自定义 Subagent `codex`（`plugins/agy/agents/codex.md`）按步串行执行或并行分发多个子 Agent；每步验证通过则推进，不通过立刻停止交由用户拍板。
2. **Codex 做计划 → 原生 `agy` Subagent 执行（串行或并行）**：
   - 用户在 Codex 中制定方案后，显式触发 `$awa-run`。
   - Codex 通过原生自定义 Subagent `agy`（`~/.codex/agents/agy.toml`）按步串行执行或并行分发多个子 Agent，规则完全对称。
3. **TUI 移交 + 双向显式验收**：
   - 用户通过 `/awa-tui`（Codex 侧 `$awa-tui`）一键携带结构化任务单（或接管已有 `taskId` 会话）唤起对端 CLI 的 TUI 终端窗口，主端立即脱手。
   - 完成后两端均可显式调用验收：
     - 在 Codex CLI 中输入 `"$awa-review 交给 agy 验收"` → 中继调用 `agy --resume <originConversationId> -p` 立刻验收并原样回显 AGY 验收意见；
     - 在 AGY 中输入 `"/awa-review 从 codex 验收"` → AGY 拉取任务单与实时 diff 在本端验收（反向亦然）。

---

## 二、核心设计约束（严格用户控制、零自动越权）

1. **禁止模型隐式自触发**：
   - **AGY 侧**：3 个 Skill 全部声明 `disable-model-invocation: true`，且 `rules/AGENTS.md` 设为严格负面约束——除非用户本轮显式调用 `/awa-run`、`/awa-tui`、`/awa-review`（或明确提出请求），模型不得主动调 `codex` subagent 或任何 `awa_*` MCP 工具。
   - **Codex 侧**：3 个 Skill 全部配备 `agents/openai.yaml`（`policy.allow_implicit_invocation: false`）+ `SKILL.md` 的 `disable-model-invocation: true`，仅当用户显式输入 `$awa-run`、`$awa-tui`、`$awa-review`（或在 `/skills` 中选择）时生效。
2. **零自动循环返工**：`awa_delegate_task` / `/awa-run` 不再维护自动返工重试循环。单步验证失败时立刻停下汇报详情，由用户决定下一步（继续 `/awa-run` 返工、切 `/awa-tui` 人工接管、或本端亲自修复）。
3. **零正则自动改状态**：`awa_request_remote_review` 仅原样返回对端 CLI 的验收输出，绝不用正则猜测并自动将任务改为 `accepted`。
4. **零静默猜测任务**：当 `/awa-review` 未指定 `taskId` 且工作区/会话存在超过 1 条未闭环的候选任务时，中继返回 `ambiguous: true` 与候选清单，由用户选择；仅当唯一命中 1 条候选任务时直接选中。
5. **显式命令即刻派发**：用户已显式输入 `/awa-run` 或 `/awa-tui` 时直接按结构化任务单派发/唤起，不做多余的派前二次确认；返回结果中始终附上落盘的任务单路径。
6. **跨工具统一状态目录**：默认统一读写 `~/.another-work-agent/`（支持 `AWA_DATA_DIR` 覆盖），两端实时共享同一份任务队列、批次信息与结构化任务单。

---

## 三、双向原生 Subagent 与串/并行执行规则

| 维度 | 串行执行（默认） | 并行分发多个子 Agent |
| :--- | :--- | :--- |
| **工作区策略** | 共享当前工作区（`useWorktree: false`，基于 `baseCommit` 收集 diff） | **强制隔离**：每个并行子 Agent 必须 `useWorktree: true`（独占 `worktree` 与 `awa/<taskId>` 分支）；非 Git 目录拒绝并行写，自动退回串行 |
| **会话策略** | 同计划前后依赖步骤复用同一个 Subagent 实例与同一个对端会话（Step 1 `awa_delegate_task`，Step 2+ `awa_resume_task`） | 每个子 Agent 独立 `taskId` 与独立对端会话，通过共同的 `batchId` 归组 |
| **验证与推进** | 每完成一步，主端执行一轮验收（diff + `verificationCommands`）：**通过则推进下一步，不通过立刻停止** | **等本批全部跑完**（不强杀健康兄弟任务），逐项执行一轮验收后汇总 PASS/FAIL 表格停下汇报 |
| **合并与返工** | 直接在当前工作区生效；失败项由用户决定返工/TUI/本端修 | **绝不自动 `git merge`**、绝不自动重试失败项；由用户决定先合入哪些通过分支以及如何处理失败项 |

---

## 四、结构化任务交接单（Structured Task Brief）

无论后台派单还是唤起 TUI，均自动沉淀结构化任务单并落盘到 `~/.another-work-agent/prompts/<taskId>.md`：
- `title`：任务标题
- `goal`（别名 `prompt`）：明确目标与交付物
- `background`：主端已完成的调研结论与设计决策
- `relevantFiles`：关键文件路径清单
- `constraints`：约束与禁止触碰的边界
- `acceptanceCriteria`：逐条可核对的验收标准
- `verificationCommands`：验收需运行的构建/测试/lint 命令

---

## 五、3 条双向对称显式命令

| 命令（AGY / Codex） | 触发策略 | 职责 |
| :--- | :--- | :--- |
| `/awa-run` / `$awa-run` | 仅手动触发 | 派发单步任务或按计划通过原生对端 Subagent（`codex` / `agy`）串行或并行执行；单轮验收，过则推进，不过立刻停下交用户决策 |
| `/awa-tui` / `$awa-tui` | 仅手动触发 | 立即携带结构化任务单（或接管已有 `taskId`）唤起对端 CLI 的 TUI 终端窗口并返回；TUI 退出时静默记录 session 与状态 |
| `/awa-review` / `$awa-review` | 仅手动触发 | 双向显式验收：支持本端拉取验收（`从 codex 验收` / `从 agy 验收`）与远端呼叫对端验收（`交给 agy 验收` / `交给 codex 验收`）；多候选不猜测、远端不自动改 `accepted` |

---

## 六、MCP 中继工具清单（`another-work-agent-bridge` v0.3）

| 工具名 | 作用 |
| :--- | :--- |
| `awa_delegate_task` | 非交互派发结构化任务单（支持 `useWorktree`、`batchId`、`stepTitle`），返回 `taskId`、`externalSessionId`、`handoffFile`、`worktreePath` 与实时 `diff` |
| `awa_resume_task` | 向已有 `taskId` 对应会话续跑计划下一步（`stepTitle` + `prompt`）或发送显式返工反馈（`feedback`） |
| `awa_handoff_tui` | 唤起对端 CLI 交互式 TUI 窗口（新建任务单或无缝接管已有 `taskId`） |
| `awa_collect_review` | 拉取本端验收包；未传 `taskId` 且存在多个未闭环候选任务时返回 `ambiguous: true` + `candidates[]` |
| `awa_request_remote_review` | 呼叫对端 CLI（默认绑定原 `originConversationId`）执行远端验收并原样返回输出，不自动改 `accepted`；未传 `taskId` 且非 `standalone` 时同样做歧义保护 |
| `awa_complete_task` | 显式记录最终结论（`accepted` / `rejected` / `cancelled`）与验收备注 |
| `awa_submit_for_review` | 显式将任务标记为 `ready_for_review` 并附上备注 |
| `awa_list_tasks` | 按 `conversationId`、`cwd`、`batchId`、`status`、`target` 查询共享任务库 |
