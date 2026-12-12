import { spawn } from "node:child_process";
import { getAdapter } from "../adapters/registry.js";
import { runtimeContext } from "../config.js";
import { RunTracker, STARTUP_TIMEOUT_MS } from "../runs.js";
import { normalizePathKey, removeTemporaryFile, SessionStore } from "../store.js";

/** The launch ID belongs to this invocation, even when two TUIs resume the same record. */
export async function runTuiTaskWrapper(launchId: string, dataDir?: string): Promise<number> {
  const ctx = runtimeContext(dataDir);
  const store = new SessionStore(ctx.dataDir);
  const tracker = new RunTracker(ctx.dataDir);
  const spec = store.readTuiLaunchSpec(launchId);
  if (!spec || spec.runId !== launchId) {
    if (tracker.get(launchId)?.status === "starting") {
      tracker.finish(launchId, { status: "failed", outputSummary: "Missing or invalid launch request" });
    }
    console.error("[AnotherWorkAgent] Missing TUI launch request:", launchId);
    return 1;
  }
  const { runId, recordId, sessionId, cwd, prompt } = spec;
  const run = tracker.get(runId);
  store.removeLaunchSpec(launchId);
  if (!run || run.status !== "starting") return 1;
  let promptFile: string | undefined;
  try {
    if (Date.now() - Date.parse(run.startedAt) > STARTUP_TIMEOUT_MS) {
      throw new Error("TUI launch request expired");
    }
    const adapter = getAdapter(spec.agent, ctx);
    if (prompt && prompt.length > 1200) promptFile = store.writeTransientPromptFile(runId, prompt);
    const before = sessionId ? undefined : await adapter.snapshotSessionState?.().catch(() => undefined);
    const command = adapter.buildTuiCommand({ ...spec, promptFile });
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(command.command, command.args, {
        cwd,
        stdio: "inherit",
        shell: false,
        env: {
          ...process.env,
          ...command.env,
          AWA_RECORD_ID: recordId,
          AWA_DATA_DIR: ctx.dataDir,
          ...(spec.originAgent ? { AWA_ORIGIN_AGENT: spec.originAgent } : {}),
          ...(spec.originSessionId ? { AWA_ORIGIN_SESSION_ID: spec.originSessionId } : {}),
        },
      });
      child.once("error", reject);
      child.once("close", code => resolve(code ?? 1));
      if (child.pid) tracker.setPid(runId, child.pid, process.pid);
    });

    let detected = sessionId;
    // A second AWA launch may still be writing its session. A single visible file
    // is insufficient evidence when two new interactive runs overlap.
    const overlaps = !sessionId && before !== undefined && tracker.list(0, runId).some(other =>
      other.id !== runId && other.mode === "tui" && other.agent === spec.agent &&
      normalizePathKey(other.cwd) === normalizePathKey(cwd) &&
      (!other.finishedAt || other.finishedAt >= run.startedAt)
    );
    if (exitCode === 0 && !sessionId && before !== undefined && !overlaps) {
      detected = await adapter.detectNewSessionId?.(before, cwd).catch(() => undefined);
      const record = store.get(recordId);
      if (record && !record.sessionId && detected && !store.findBySessionId(spec.agent, detected)) {
        store.save({ ...record, sessionId: detected });
      } else {
        detected = undefined;
      }
    }
    tracker.finish(runId, { status: exitCode === 0 ? "done" : "failed", exitCode, sessionId: detected });
    return exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[AnotherWorkAgent]", message);
    tracker.finish(runId, { status: "failed", exitCode: 1, outputSummary: message });
    return 1;
  } finally {
    removeTemporaryFile(promptFile);
  }
}
