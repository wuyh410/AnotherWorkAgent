import { spawn } from "node:child_process";
import { getAdapter } from "../adapters/registry.js";
import { RunTracker } from "../runs.js";
import { SessionStore } from "../store.js";

/**
 * Silent TUI launch wrapper:
 * Reads the transient TuiLaunchSpec, spawns the target CLI interactively,
 * updates lightweight background RunTracker status, and silently records any newly created sessionId upon exit.
 */
export async function runTuiTaskWrapper(recordId: string, dataDir?: string): Promise<number> {
  const store = new SessionStore(dataDir);
  const runTracker = new RunTracker(store.rootDir);
  const spec = store.readTuiLaunchSpec(recordId);
  const record = store.get(recordId);

  if (!spec && !record) {
    console.error(`[AnotherWorkAgent] Launch record not found: ${recordId} (dataDir: ${store.rootDir})`);
    return 1;
  }

  const agent = spec?.agent || record!.agent;
  const cwd = spec?.cwd || record!.cwd;
  const sessionId = spec?.sessionId || record?.sessionId;
  const prompt = spec?.prompt;
  const adapter = getAdapter(agent);

  const runId =
    spec?.runId && runTracker.get(spec.runId)
      ? spec.runId
      : runTracker.start({
          mode: "tui",
          agent,
          originAgent: spec?.originAgent || record?.originAgent,
          sessionId,
          cwd,
          summary: record?.label || prompt || `${agent} TUI`,
          hostPid: process.pid,
        }).id;

  const promptFile =
    prompt && prompt.length > 1200 ? store.writeTransientPromptFile(recordId, prompt) : undefined;

  const beforeSnapshot = adapter.snapshotSessionState
    ? await adapter.snapshotSessionState()
    : undefined;

  const tuiSpec = adapter.buildTuiCommand({
    prompt,
    cwd,
    model: spec?.model,
    sessionId,
    extraArgs: spec?.extraArgs,
    promptFile,
  });

  const spawnResult = await new Promise<{ status: number | null; error?: Error }>((resolve) => {
    const child = spawn(tuiSpec.command, tuiSpec.args, {
      cwd: tuiSpec.cwd,
      stdio: "inherit",
      shell: false,
      env: {
        ...process.env,
        ...(tuiSpec.env ?? {}),
        AWA_RECORD_ID: recordId,
        AWA_DATA_DIR: store.rootDir,
        ...(spec?.originAgent ? { AWA_ORIGIN_AGENT: spec.originAgent } : {}),
        ...(spec?.originSessionId ? { AWA_ORIGIN_SESSION_ID: spec.originSessionId } : {}),
      },
    });

    if (child.pid) {
      runTracker.setPid(runId, child.pid, process.pid);
    }

    child.on("error", (error) => {
      resolve({ status: 1, error });
    });

    child.on("close", (code) => {
      resolve({ status: code });
    });
  });

  if (spawnResult.error) {
    console.error(
      `[AnotherWorkAgent] Failed to launch ${tuiSpec.command}: ${spawnResult.error.message}`
    );
    runTracker.finish(runId, {
      status: "failed",
      exitCode: 1,
      outputSummary: spawnResult.error.message,
    });
    return 1;
  }

  let detectedSessionId = sessionId;
  if (!detectedSessionId && adapter.detectNewSessionId) {
    try {
      detectedSessionId = await adapter.detectNewSessionId(beforeSnapshot, cwd);
    } catch {
      // non-fatal
    }
  }

  if (record && detectedSessionId && detectedSessionId !== record.sessionId) {
    store.save({
      ...record,
      sessionId: detectedSessionId,
    });
  }

  const exitCode = spawnResult.status ?? 0;
  runTracker.finish(runId, {
    status: exitCode === 0 ? "done" : "failed",
    exitCode,
    sessionId: detectedSessionId,
  });

  return exitCode;
}
