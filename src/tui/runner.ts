import { spawnSync } from "node:child_process";
import { getAdapter } from "../adapters/registry.js";
import { collectGitDiff } from "../git-diff.js";
import { TaskStore } from "../store.js";

/**
 * Silent TUI handoff wrapper:
 * Launches the target CLI TUI interactively, then silently records any newly created
 * session ID and git summary on exit without interrupting the user with extra prompts.
 */
export async function runTuiTaskWrapper(taskId: string, dataDir?: string): Promise<number> {
  const store = new TaskStore(dataDir);
  const task = store.get(taskId);
  if (!task) {
    console.error(`[AnotherWorkAgent] Task not found: ${taskId} (dataDir: ${store.rootDir})`);
    return 1;
  }

  const adapter = getAdapter(task.target);
  const handoffFile = task.handoffFile || store.writeHandoffPrompt(task);
  const runCwd = task.executionCwd || task.cwd;

  console.log("============================================================");
  console.log(`[AnotherWorkAgent] TUI Handoff`);
  console.log(`  Task ID   : ${task.taskId}`);
  console.log(`  Target    : ${task.target}`);
  console.log(`  Workspace : ${runCwd}`);
  if (task.origin.conversationId) {
    console.log(`  Origin    : ${task.origin.agent} (${task.origin.conversationId})`);
  }
  if (task.externalSessionId) {
    console.log(`  Resuming  : ${task.externalSessionId}`);
  }
  console.log(`  Task Brief: ${handoffFile}`);
  console.log("============================================================\n");

  const startedAt = new Date().toISOString();
  const beforeSnapshot = adapter.snapshotSessionState
    ? await adapter.snapshotSessionState()
    : undefined;

  const initialPrompt = task.externalSessionId
    ? undefined
    : `Please read the structured task brief at "${handoffFile}" and proceed. Task ID: ${task.taskId}. Goal: ${task.brief.goal}`;

  const tuiSpec = adapter.buildTuiCommand({
    prompt: initialPrompt,
    cwd: runCwd,
    sandboxMode: task.sandboxMode,
    model: task.model,
    sessionId: task.externalSessionId,
    handoffFile,
  });

  store.update(taskId, (cur) => ({
    ...cur,
    mode: "tui",
    status: "tui_active",
    handoffFile,
    turns: [
      ...cur.turns,
      {
        index: cur.turns.length + 1,
        mode: "tui",
        prompt: cur.externalSessionId ? `(TUI resume ${cur.externalSessionId})` : cur.brief.goal,
        startedAt,
      },
    ],
  }));

  const res = spawnSync(tuiSpec.command, tuiSpec.args, {
    cwd: tuiSpec.cwd,
    stdio: "inherit",
    shell: false,
    env: {
      ...process.env,
      ...(tuiSpec.env ?? {}),
      AWA_TASK_ID: task.taskId,
      AWA_DATA_DIR: store.rootDir,
      ...(task.origin.conversationId
        ? { AWA_ORIGIN_CONVERSATION_ID: task.origin.conversationId }
        : {}),
    },
  });

  const completedAt = new Date().toISOString();
  const exitCode = res.status;

  if (res.error) {
    console.error(`\n[AnotherWorkAgent] Failed to launch ${tuiSpec.command}: ${res.error.message}`);
    store.update(taskId, (cur) => ({
      ...cur,
      status: "failed",
      lastError: res.error?.message,
    }));
    return 1;
  }

  let detectedSessionId = task.externalSessionId;
  if (!detectedSessionId && adapter.detectNewSessionId) {
    try {
      detectedSessionId = await adapter.detectNewSessionId(beforeSnapshot, runCwd);
    } catch {
      // non-fatal
    }
  }

  const diff = collectGitDiff(runCwd, task.baseCommit, 4000);
  const changedCount = diff.modifiedFiles.length + diff.untrackedFiles.length;

  // Preserve status if the user already submitted/completed via review command inside TUI
  const latest = store.get(taskId);
  const keepExistingStatus =
    latest &&
    (latest.status === "ready_for_review" ||
      latest.status === "accepted" ||
      latest.status === "rejected" ||
      latest.status === "cancelled");

  store.update(taskId, (cur) => {
    const turns = [...cur.turns];
    if (turns.length > 0) {
      turns[turns.length - 1] = {
        ...turns[turns.length - 1],
        completedAt,
        exitCode,
        summary: `TUI session ended (exit ${exitCode ?? "null"}, ${changedCount} changed/untracked files)`,
      };
    }
    return {
      ...cur,
      externalSessionId: detectedSessionId || cur.externalSessionId,
      status: keepExistingStatus ? cur.status : "tui_ended",
      lastSummary:
        cur.handbackNote ||
        (diff.isGitRepo
          ? `TUI ended with ${diff.modifiedFiles.length} modified and ${diff.untrackedFiles.length} untracked files.`
          : "TUI session ended."),
      turns,
    };
  });

  const originCmd = task.origin.agent === "codex" ? "$awa-review" : "/awa-review";
  console.log(
    `\n[AnotherWorkAgent] ${task.target} TUI closed (task: ${taskId}${
      detectedSessionId ? `, session: ${detectedSessionId}` : ""
    }). Run "${originCmd} 从 ${task.target} 验收" in ${task.origin.agent.toUpperCase()} whenever you want to verify.`
  );

  return exitCode ?? 0;
}
