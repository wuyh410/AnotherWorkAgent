#!/usr/bin/env node
import { listRegisteredAgents } from "./adapters/registry.js";
import { startMcpServer } from "./mcp/server.js";
import { SessionStore } from "./store.js";
import { runTuiTaskWrapper } from "./tui/runner.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const subcommand = argv[0];
  const dataDir = parseFlag(argv, "--data-dir");

  switch (subcommand) {
    case "mcp": {
      await startMcpServer(dataDir);
      return;
    }

    case "tui-run": {
      const recordId = argv[1];
      if (!recordId) {
        console.error("Usage: awa tui-run <recordId> [--data-dir <dir>]");
        process.exit(1);
      }
      const code = await runTuiTaskWrapper(recordId, dataDir);
      process.exit(code);
    }

    case "sessions": {
      const store = new SessionStore(dataDir);
      const agents = listRegisteredAgents().map((a) => a.name);
      console.log(`Available agents: ${agents.join(", ")}`);
      const sessions = store.list({ limit: 20 });
      if (sessions.length === 0) {
        console.log(`No sessions recorded in ${store.rootDir}.`);
        return;
      }
      for (const s of sessions) {
        console.log(
          `${s.id} | ${s.agent} | ${s.lastMode} | session=${s.sessionId || "-"} | origin=${s.originAgent || "-"}:${s.originSessionId || "-"} | ${s.cwd}`
        );
      }
      return;
    }

    default: {
      console.error(
        [
          "AnotherWorkAgent CLI (awa)",
          "",
          "Commands:",
          "  awa mcp [--data-dir <dir>]               Start the shared MCP relay server (stdio)",
          "  awa tui-run <recordId> [--data-dir <dir>] Run a silent TUI launch wrapper",
          "  awa sessions [--data-dir <dir>]          List registered agents and recent sessions",
        ].join("\n")
      );
      process.exit(subcommand ? 1 : 0);
    }
  }
}

main().catch((err) => {
  console.error("[AnotherWorkAgent] Fatal error:", err);
  process.exit(1);
});
