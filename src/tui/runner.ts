import { spawnSync } from "node:child_process";
import { getAdapter } from "../adapters/registry.js";
import { SessionStore } from "../store.js";

/**
 * Silent TUI launch wrapper:
 * Reads the transient TuiLaunchSpec, spawns the target CLI interactively,
 * and silently records any newly created sessionId upon exit.
 */
export async function runTuiTaskWrapper(recordId: string, dataDir?: string): Promise<number> {
  const store = new SessionStore(dataDir);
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

  const promptFile =
    prompt && prompt.length > 1200 ? store.writeTransientPromptFile(recordId, prompt) : undefined;

  const beforeSnapshot = adapter.snapshotSessionState
    ? await adapter.snapshotSessionState()
    : undefined;

  const tuiSpec = adapter.buildTuiCommand({
    prompt,
    cwd,
    sandboxMode: spec?.sandboxMode,
    model: spec?.model,
    sessionId,
    extraArgs: spec?.extraArgs,
    promptFile,
  });

  const res = spawnSync(tuiSpec.command, tuiSpec.args, {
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

  if (res.error) {
    console.error(`[AnotherWorkAgent] Failed to launch ${tuiSpec.command}: ${res.error.message}`);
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

  return res.status ?? 0;
}
