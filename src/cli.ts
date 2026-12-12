#!/usr/bin/env node
import { listRegisteredAgents } from "./adapters/registry.js";
import { runtimeContext, getMcpBridgeSpec, getPackageInfo, resolveDataDir, syncRuntimeShim } from "./config.js";
import { startMcpServer } from "./mcp/server.js";
import {
  getAllPluginStatuses,
  installPlugin,
  type PluginHostId,
  uninstallPlugin,
} from "./plugins.js";
import { RunTracker } from "./runs.js";
import { runSetupWizard } from "./setup-tui.js";
import { SessionStore } from "./store.js";
import { runTuiTaskWrapper } from "./tui/runner.js";
import { clean, formatSnapshot, snapshot } from "./status.js";
import { watch } from "./tui/watch.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function parseHosts(target: string | undefined): PluginHostId[] {
  if (!target || target === "all") {
    return ["agy", "codex"];
  }
  if (target === "agy" || target === "codex") {
    return [target];
  }
  throw new Error(`Unknown plugin target "${target}". Use "agy", "codex", or "all".`);
}

function printHelp(): void {
  const pkg = getPackageInfo();
  console.log(
    [
      `AnotherWorkAgent CLI (awa v${pkg.version})`,
      "",
      "Commands:",
      "  awa setup [--yes] [--data-dir <dir>]                Manage plugins, shortcuts and paths",
      "  awa watch [--data-dir <dir>]                        Monitor tasks in this terminal",
      "  awa status [--recent] [--json] [--data-dir <dir>]   Show tasks and plugin status",
      "  awa install [agy|codex|all] [--data-dir <dir>]      Install or update thin host plugin(s)",
      "  awa uninstall [agy|codex|all] [--data-dir <dir>]    Uninstall thin host plugin(s) (keeps local data)",
      "  awa runs [--clear] [--json] [--data-dir <dir>]      List background & recent Agent runs",
      "  awa sessions [--data-dir <dir>]                     List registered agents and recent sessions",
      "  awa sync [--data-dir <dir>]                         Refresh stable runtime shim (~/.another-work-agent/bin)",
      "  awa mcp [--data-dir <dir>]                          Start the shared MCP relay server (stdio)",
      "  awa tui-run <runId> [--data-dir <dir>]              Run a silent TUI launch wrapper",
    ].join("\n")
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const subcommand = argv[0];
  const dataDir = parseFlag(argv, "--data-dir");
  const jsonOutput = hasFlag(argv, "--json");

  switch (subcommand) {
    case "setup": {
      const yes = hasFlag(argv, "--yes") || hasFlag(argv, "-y");
      const result = await runSetupWizard({ dataDir, yes });
      if (!result.cancelled && result.outcomes.some((o) => !o.ok)) {
        process.exit(1);
      }
      return;
    }

    case "open":
    case "ui":
    case "ui-daemon":
    case "stop":
      console.error("Web 控制台已移除。请用 awa status 查询、awa watch 监控、awa setup 管理插件。");
      process.exitCode = 1;
      return;

    case "watch":
      await watch(dataDir);
      return;

    case "install": {
      const target = argv[1] && !argv[1].startsWith("--") ? argv[1] : "all";
      const hosts = parseHosts(target);
      let hadError = false;
      for (const host of hosts) {
        try {
          const res = installPlugin(host, { dataDir, inheritStdio: true });
          console.log(`[awa install] ${res.message}`);
        } catch (err: unknown) {
          hadError = true;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[awa install:${host}] ${msg}`);
        }
      }
      if (hadError) {
        process.exit(1);
      }
      return;
    }

    case "uninstall": {
      const target = argv[1] && !argv[1].startsWith("--") ? argv[1] : "all";
      const hosts = parseHosts(target);
      let hadError = false;
      for (const host of hosts) {
        try {
          const res = uninstallPlugin(host, { dataDir });
          console.log(`[awa uninstall] ${res.message}`);
        } catch (err: unknown) {
          hadError = true;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[awa uninstall:${host}] ${msg}`);
        }
      }
      if (hadError) {
        process.exit(1);
      }
      return;
    }

    case "sync": {
      const bridge = syncRuntimeShim(dataDir);
      console.log(`[awa sync] Runtime shim updated: ${bridge.shimPath}`);
      return;
    }

    case "status": {
      const pkg = getPackageInfo();
      const root = resolveDataDir(dataDir);
      const bridge = getMcpBridgeSpec(root);
      const plugins = getAllPluginStatuses({ dataDir: root });
      const view = snapshot(new RunTracker(root), hasFlag(argv, "--recent"));
      if (jsonOutput) {
        console.log(JSON.stringify({
          version: pkg.version, dataDir: root, shimPath: bridge.shimPath, plugins, ...view,
        }, null, 2));
        return;
      }
      console.log(formatSnapshot(view));
      console.log("\nAnotherWorkAgent v" + pkg.version + "  ·  " + root);
      console.log("Bridge shim : " + bridge.shimPath);
      for (const p of plugins) {
        const cliBadge = p.cliAvailable ? `ok (${p.cliBinary})` : `missing (${p.cliBinary})`;
        console.log(
          `[${p.host}] state=${p.state} | cli=${cliBadge} | target=${p.targetDir}`
        );
      }
      return;
    }

    case "runs": {
      const tracker = new RunTracker(dataDir);
      if (hasFlag(argv, "--clear")) {
        const removed = tracker.clearFinished();
        console.log(`Cleared ${removed} finished run record(s).`);
        return;
      }
      const runs = tracker.list(30);
      if (jsonOutput) {
        console.log(JSON.stringify(runs, null, 2));
        return;
      }
      if (runs.length === 0) {
        console.log(`No background or recent runs in ${tracker.runsDir}.`);
        return;
      }
      for (const r of runs) {
        const route = r.originAgent ? `${r.originAgent}->${r.agent}` : r.agent;
        console.log(
          clean(`${r.status.padEnd(9)} | ${r.mode.padEnd(3)} | ${route} | pid=${r.pid ?? "-"} | ${r.cwd} | ${r.summary}`)
        );
      }
      return;
    }

    case "mcp": {
      await startMcpServer(dataDir);
      return;
    }

    case "tui-run": {
      const runId = argv[1];
      if (!runId) {
        console.error("Usage: awa tui-run <runId> [--data-dir <dir>]");
        process.exit(1);
      }
      const code = await runTuiTaskWrapper(runId, dataDir);
      process.exit(code);
    }

    case "sessions": {
      const store = new SessionStore(dataDir);
      const agents = listRegisteredAgents(runtimeContext(dataDir)).map((a) => a.name);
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

    case "-v":
    case "--version": {
      console.log(getPackageInfo().version);
      return;
    }

    case "-h":
    case "--help":
    case undefined: {
      printHelp();
      return;
    }

    default: {
      console.error(`Unknown command: ${subcommand}\n`);
      printHelp();
      process.exit(1);
    }
  }
}

main().catch((err) => {
  console.error("[AnotherWorkAgent] Fatal error:", err);
  process.exit(1);
});
