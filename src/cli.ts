#!/usr/bin/env node
import { collectGitDiff } from "./git-diff.js";
import { startMcpServer } from "./mcp/server.js";
import { TaskStore } from "./store.js";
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
      const taskId = argv[1];
      if (!taskId) {
        console.error("Usage: awa tui-run <taskId> [--data-dir <dir>]");
        process.exit(1);
      }
      const code = await runTuiTaskWrapper(taskId, dataDir);
      process.exit(code);
    }

    case "return": {
      const taskId = argv[1] || process.env.AWA_TASK_ID;
      if (!taskId) {
        console.error("Usage: awa return <taskId> [--note <message>] [--data-dir <dir>]");
        process.exit(1);
      }
      const note =
        parseFlag(argv, "--note") ||
        argv
          .slice(2)
          .filter((a) => !a.startsWith("--"))
          .join(" ");
      const store = new TaskStore(dataDir);
      const task = store.get(taskId);
      if (!task) {
        console.error(`Task not found: ${taskId}`);
        process.exit(1);
      }
      const diff = collectGitDiff(task.executionCwd || task.cwd, task.baseCommit, 2000);
      store.update(taskId, (cur) => ({
        ...cur,
        status: "ready_for_review",
        handbackNote: note || cur.handbackNote,
        lastSummary:
          note ||
          (diff.isGitRepo
            ? `Returned for review (${diff.modifiedFiles.length} modified, ${diff.untrackedFiles.length} untracked).`
            : "Returned for review."),
      }));
      console.log(`Task ${taskId} marked as ready_for_review.`);
      return;
    }

    case "status": {
      const store = new TaskStore(dataDir);
      const tasks = store.list({ limit: 20 });
      if (tasks.length === 0) {
        console.log(`No tasks recorded in ${store.rootDir}.`);
        return;
      }
      for (const t of tasks) {
        console.log(
          `${t.taskId} | ${t.origin.agent}->${t.target} | ${t.mode} | ${t.status} | session=${t.externalSessionId || "-"} | ${t.executionCwd || t.cwd}`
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
          "  awa tui-run <taskId> [--data-dir <dir>]  Run the silent TUI handoff session wrapper",
          "  awa return <taskId> [--note <text>]      Mark a task ready for acceptance review",
          "  awa status [--data-dir <dir>]            List recent cross-CLI tasks",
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
