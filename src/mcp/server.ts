import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getAdapter, listRegisteredAgents } from "../adapters/registry.js";
import { runtimeContext } from "../config.js";
import { RunTracker } from "../runs.js";
import { generateRecordId, removeTemporaryFile, SessionStore } from "../store.js";
import { launchTuiWindow } from "../tui/launcher.js";
import type { SessionRecord } from "../types.js";
import { ensureUiDaemon, getUiDaemonStatus, stopUiDaemon } from "../ui/daemon.js";

function ensureDirExists(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Working directory does not exist: ${resolved}`);
  }
  return resolved;
}

function formatJsonResult(payload: unknown): {
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function createMcpServer(dataDir?: string): McpServer {
  const store = new SessionStore(dataDir);
  const runTracker = new RunTracker(store.rootDir);
  runTracker.pruneFinished();
  store.cleanupExpired(runTracker);
  const pkg = runtimeContext(store.rootDir);
  const cliEntryPath = pkg.cliPath;

  const server = new McpServer({
    name: "another-work-agent-bridge",
    version: pkg.version,
  });

  // 1. Run or continue any registered external CLI agent headlessly
  server.tool(
    "awa_run",
    "Run or continue a registered external CLI agent (e.g. 'codex', 'agy', or future adapters) headlessly and return its output and sessionId. Call awa_sessions first if you need to check available agents or previous sessionIds.",
    {
      agent: z
        .string()
        .min(1)
        .describe("Target CLI agent name registered in AnotherWorkAgent (e.g. 'codex', 'agy')."),
      prompt: z.string().min(1).describe("Prompt / instructions to send to the target CLI."),
      cwd: z.string().min(1).describe("Absolute path to the working directory."),
      sessionId: z
        .string()
        .optional()
        .describe("Optional external session/conversation ID to resume an existing session."),
      model: z.string().optional().describe("Optional model override for the target CLI."),
      originAgent: z.string().optional().describe("Optional calling host agent name (e.g. 'agy', 'codex')."),
      originSessionId: z
        .string()
        .optional()
        .describe("Optional calling host conversation/session ID for easy handback."),
      label: z.string().optional().describe("Optional short human-readable label for this session."),
      extraArgs: z
        .array(z.string())
        .optional()
        .describe("Optional extra CLI flags forwarded directly to the target adapter."),
      timeoutSeconds: z
        .number()
        .int()
        .min(10)
        .max(3600)
        .optional()
        .describe("Optional timeout in seconds (default: 900)."),
    },
    async (args) => {
      const cwd = ensureDirExists(args.cwd);
      const adapter = getAdapter(args.agent, runtimeContext(store.rootDir));
      const agentName = adapter.meta.name;
      store.ensureDirs();

      const existing = args.sessionId
        ? store.findBySessionId(agentName, args.sessionId)
        : undefined;
      const recordId = existing?.id || generateRecordId(agentName);
      const runRecord = runTracker.start({
        mode: "run",
        agent: agentName,
        originAgent: args.originAgent || existing?.originAgent,
        sessionId: args.sessionId || existing?.sessionId,
        cwd,
        summary: args.label || args.prompt,
      });

      const lastMessageFile = path.join(store.tmpDir, "last-" + runRecord.id + ".txt");
      let runResult;
      try {
        runResult = await adapter.runHeadless({
          prompt: args.prompt,
          cwd,
          model: args.model,
          sessionId: args.sessionId,
          extraArgs: args.extraArgs,
          timeoutMs: args.timeoutSeconds ? args.timeoutSeconds * 1000 : undefined,
          lastMessageFile,
          onSpawn: (pid) => {
            runTracker.setPid(runRecord.id, pid);
          },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        runTracker.finish(runRecord.id, {
          status: "failed",
          outputSummary: msg,
        });
        throw err;
      } finally {
        removeTemporaryFile(lastMessageFile);
      }

      const now = new Date().toISOString();
      const saved = store.save({
        id: recordId,
        agent: agentName,
        cwd,
        sessionId: runResult.sessionId || args.sessionId || existing?.sessionId,
        originAgent: args.originAgent || existing?.originAgent,
        originSessionId: args.originSessionId || existing?.originSessionId,
        label: args.label || existing?.label || args.prompt.slice(0, 80),
        lastMode: "run",
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });

      const failed = runResult.timedOut || runResult.exitCode !== 0;
      runTracker.finish(runRecord.id, {
        status: runResult.timedOut ? "timed_out" : runResult.exitCode === 0 ? "done" : "failed",
        exitCode: runResult.exitCode,
        sessionId: saved.sessionId,
        outputSummary: runResult.lastMessage || runResult.stderrRaw,
      });
      return formatJsonResult({
        recordId: saved.id,
        agent: agentName,
        sessionId: saved.sessionId || null,
        exitCode: runResult.exitCode,
        timedOut: runResult.timedOut,
        output: runResult.lastMessage,
        ...(failed && runResult.stderrRaw ? { stderrTail: runResult.stderrRaw.slice(-1200) } : {}),
      });
    }
  );

  // 2. Launch an interactive TUI window for any registered CLI agent
  server.tool(
    "awa_tui",
    "Launch an interactive TUI terminal window for a registered external CLI agent (fresh or resuming an existing sessionId) and return immediately.",
    {
      agent: z
        .string()
        .min(1)
        .describe("Target CLI agent name registered in AnotherWorkAgent (e.g. 'codex', 'agy')."),
      cwd: z.string().min(1).describe("Absolute path to the working directory."),
      prompt: z.string().optional().describe("Optional initial prompt/instructions for the TUI."),
      sessionId: z
        .string()
        .optional()
        .describe("Optional external session/conversation ID to resume inside TUI."),
      model: z.string().optional(),
      originAgent: z.string().optional(),
      originSessionId: z.string().optional(),
      label: z.string().optional(),
      extraArgs: z.array(z.string()).optional(),
    },
    async (args) => {
      const cwd = ensureDirExists(args.cwd);
      const adapter = getAdapter(args.agent, runtimeContext(store.rootDir));
      const agentName = adapter.meta.name;

      const existing = args.sessionId
        ? store.findBySessionId(agentName, args.sessionId)
        : undefined;
      const recordId = existing?.id || generateRecordId(agentName);
      const now = new Date().toISOString();

      const saved: SessionRecord = store.save({
        id: recordId,
        agent: agentName,
        cwd,
        sessionId: args.sessionId || existing?.sessionId,
        originAgent: args.originAgent || existing?.originAgent,
        originSessionId: args.originSessionId || existing?.originSessionId,
        label: args.label || existing?.label || args.prompt?.slice(0, 80) || `${agentName} TUI`,
        lastMode: "tui",
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });

      const runRecord = runTracker.start({
        mode: "tui",
        agent: agentName,
        originAgent: saved.originAgent,
        sessionId: saved.sessionId,
        cwd,
        summary: saved.label || `${agentName} TUI`,
      });

      let launch;
      try {
        store.writeTuiLaunchSpec({
          recordId: saved.id,
          runId: runRecord.id,
          agent: agentName,
          cwd,
          prompt: args.prompt,
          sessionId: args.sessionId,
          model: args.model,
          extraArgs: args.extraArgs,
          originAgent: saved.originAgent,
          originSessionId: saved.originSessionId,
        });
        launch = await launchTuiWindow({
          taskId: runRecord.id,
          target: agentName,
          cwd,
          dataDir: store.rootDir,
          cliEntryPath,
        });
      } catch (err: unknown) {
        store.removeLaunchSpec(runRecord.id);
        const msg = err instanceof Error ? err.message : String(err);
        runTracker.finish(runRecord.id, {
          status: "failed",
          outputSummary: msg,
        });
        throw err;
      }

      return formatJsonResult({
        recordId: saved.id,
        agent: agentName,
        resumingSessionId: saved.sessionId || null,
        originAgent: saved.originAgent || null,
        originSessionId: saved.originSessionId || null,
        terminal: launch.terminal,
      });
    }
  );

  // 3. List registered CLI agents and thin session index
  server.tool(
    "awa_sessions",
    "List available registered CLI agents and recent session mappings (agent, cwd, sessionId, originAgent, originSessionId) for resuming or handing back to an origin session.",
    {
      cwd: z.string().optional().describe("Optional filter by workspace directory."),
      agent: z.string().optional().describe("Optional filter by agent name."),
      limit: z.number().int().min(1).max(100).optional(),
    },
    async (args) => {
      const sessions = store.list({
        cwd: args.cwd,
        agent: args.agent,
        limit: args.limit ?? 20,
      });

      return formatJsonResult({
        availableAgents: listRegisteredAgents(runtimeContext(store.rootDir)),
        dataDir: store.rootDir,
        count: sessions.length,
        sessions,
      });
    }
  );

  // 4. Open, inspect, or stop the single-instance background Web console
  server.tool(
    "awa_ui",
    "Open, check status of, or stop the local single-instance AnotherWorkAgent Web console (shows background running agents, plugin management, and settings).",
    {
      action: z
        .enum(["open", "status", "stop"])
        .optional()
        .describe('Action to perform: "open" (default), "status", or "stop".'),
      openBrowser: z
        .boolean()
        .optional()
        .describe("Whether to open the local URL in the default browser when action is 'open' (default: true)."),
    },
    async (args) => {
      const action = args.action ?? "open";
      const runs = runTracker.list(30);
      const activeRuns = runs
        .filter((r) => r.status === "running")
        .map((r) => ({
          id: r.id,
          mode: r.mode,
          agent: r.agent,
          originAgent: r.originAgent || null,
          cwd: r.cwd,
          summary: r.summary,
          startedAt: r.startedAt,
        }));

      if (action === "stop") {
        const stopped = await stopUiDaemon(store.rootDir);
        return formatJsonResult({
          action: "stop",
          stopped: stopped.stopped,
          pid: stopped.pid ?? null,
          reason: stopped.reason ?? null,
          activeRunsCount: activeRuns.length,
        });
      }

      if (action === "status") {
        const daemon = await getUiDaemonStatus(store.rootDir);
        return formatJsonResult({
          action: "status",
          running: Boolean(daemon),
          url: daemon?.url ?? null,
          port: daemon?.port ?? null,
          pid: daemon?.pid ?? null,
          activeRunsCount: activeRuns.length,
          activeRuns,
        });
      }

      const daemon = await ensureUiDaemon({
        dataDir: store.rootDir,
        openBrowser: args.openBrowser ?? true,
      });

      return formatJsonResult({
        action: "open",
        running: true,
        alreadyRunning: daemon.alreadyRunning,
        browserOpened: daemon.browserOpened,
        url: daemon.url,
        port: daemon.port,
        pid: daemon.pid,
        activeRunsCount: activeRuns.length,
        activeRuns,
      });
    }
  );

  return server;
}

export async function startMcpServer(dataDir?: string): Promise<void> {
  const server = createMcpServer(dataDir);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
