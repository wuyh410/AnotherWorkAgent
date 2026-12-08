import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getAdapter } from "../adapters/registry.js";
import { collectGitDiff, createTaskWorktree, getGitHeadCommit } from "../git-diff.js";
import {
  findReviewCandidates,
  generateTaskId,
  renderStructuredTaskMarkdown,
  TaskStore,
} from "../store.js";
import { launchTuiWindow } from "../tui/launcher.js";
import type { AgentTarget, SandboxMode, TaskBrief, TaskRecord, TaskStatus } from "../types.js";

const TargetSchema = z.enum(["codex", "agy"]).default("codex");
const SandboxSchema = z
  .enum(["read-only", "workspace-write", "danger-full-access"])
  .default("workspace-write");
const StatusSchema = z.enum([
  "running",
  "awaiting_review",
  "tui_active",
  "tui_ended",
  "ready_for_review",
  "accepted",
  "rejected",
  "failed",
  "cancelled",
]);

function resolveCliEntryPath(): string {
  const thisFile = fileURLToPath(import.meta.url);
  // dist/mcp/server.js -> dist/cli.js
  return path.resolve(path.dirname(thisFile), "..", "cli.js");
}

function buildHeadlessSubagentPrompt(task: TaskRecord, handoffFile: string): string {
  return [
    renderStructuredTaskMarkdown(task),
    "---",
    `Task brief file saved at: ${handoffFile}`,
    "Execute this task carefully within the constraints above.",
    "When finished, report: (1) summary of changes, (2) files modified, (3) verification commands you ran and their results.",
  ].join("\n");
}

function buildRemoteReviewPrompt(
  task: TaskRecord | undefined,
  diff: ReturnType<typeof collectGitDiff>,
  handbackNote?: string,
  extraInstructions?: string
): string {
  const lines: string[] = ["# AnotherWorkAgent Acceptance Review Request", ""];

  if (task) {
    lines.push(
      `- **Task ID**: \`${task.taskId}\``,
      ...(task.batchId ? [`- **Batch ID**: \`${task.batchId}\``] : []),
      `- **Worker CLI**: \`${task.target}\`${task.externalSessionId ? ` (session: \`${task.externalSessionId}\`)` : ""}`,
      `- **Workspace**: \`${task.executionCwd || task.cwd}\``,
      ...(task.useWorktree && task.worktreePath
        ? [`- **Worktree**: \`${task.worktreePath}\` (branch: \`${task.worktreeBranch || ""}\`)`]
        : []),
      `- **Task Brief File**: \`${task.handoffFile || "(inline below)"}\``,
      "",
      "## Original Task Brief",
      "",
      `### Goal\n${task.brief.goal}`,
      ""
    );
    if (task.brief.background) {
      lines.push(`### Background & Decisions\n${task.brief.background}`, "");
    }
    if (task.brief.constraints.length > 0) {
      lines.push("### Constraints", ...task.brief.constraints.map((c) => `- ${c}`), "");
    }
    if (task.brief.acceptanceCriteria.length > 0) {
      lines.push(
        "### Acceptance Criteria",
        ...task.brief.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`),
        ""
      );
    }
    if (task.brief.verificationCommands.length > 0) {
      lines.push(
        "### Verification Commands to Run",
        ...task.brief.verificationCommands.map((c) => `- \`${c}\``),
        ""
      );
    }
  }

  if (handbackNote) {
    lines.push("## Worker Handback Note", "", handbackNote, "");
  }
  if (extraInstructions) {
    lines.push("## Additional Review Focus", "", extraInstructions, "");
  }

  lines.push("## Workspace Diff Summary", "");
  if (diff.isGitRepo) {
    lines.push(
      `- Base commit: \`${diff.baseCommit || "HEAD"}\``,
      `- Modified files: ${diff.modifiedFiles.length > 0 ? diff.modifiedFiles.join(", ") : "(none)"}`,
      `- Untracked files: ${diff.untrackedFiles.length > 0 ? diff.untrackedFiles.join(", ") : "(none)"}`,
      ""
    );
    if (diff.diffStat) {
      lines.push("```text", diff.diffStat, "```", "");
    }
    if (diff.patch) {
      lines.push("### Diff Patch", "```diff", diff.patch, "```", "");
    }
  } else {
    lines.push("Workspace is not a Git repository; inspect the relevant files directly.", "");
  }

  lines.push(
    "## Required Review Output",
    "Please inspect the changes, run any listed verification commands if appropriate, check every acceptance criterion, and respond clearly with:",
    "1. **VERDICT**: `ACCEPTED` or `CHANGES_REQUESTED`",
    "2. **Checklist**: pass/fail for each acceptance criterion & verification command",
    "3. **Findings**: concrete issues (file + line + fix suggestion) if `CHANGES_REQUESTED`, or concise acceptance confirmation if `ACCEPTED`."
  );

  return lines.join("\n");
}

function summarizeCandidate(t: TaskRecord) {
  return {
    taskId: t.taskId,
    batchId: t.batchId || null,
    target: t.target,
    mode: t.mode,
    status: t.status,
    title: t.title || t.brief?.goal?.slice(0, 80) || t.prompt.slice(0, 80),
    originAgent: t.origin.agent,
    originConversationId: t.origin.conversationId || null,
    externalSessionId: t.externalSessionId || null,
    worktreeBranch: t.worktreeBranch || null,
    updatedAt: t.updatedAt,
  };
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

function ensureDirExists(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Working directory does not exist: ${resolved}`);
  }
  return resolved;
}

function buildBrief(input: {
  title?: string;
  goal?: string;
  prompt?: string;
  background?: string;
  relevantFiles?: string[];
  constraints?: string[];
  acceptanceCriteria?: string[];
  verificationCommands?: string[];
}): TaskBrief {
  const goal = (input.goal || input.prompt || "").trim();
  if (!goal) {
    throw new Error("Either `goal` or `prompt` must be provided.");
  }
  return {
    title: input.title,
    goal,
    background: input.background,
    relevantFiles: input.relevantFiles ?? [],
    constraints: input.constraints ?? [],
    acceptanceCriteria: input.acceptanceCriteria ?? [],
    verificationCommands: input.verificationCommands ?? [],
  };
}

function resolveOriginAgent(target: AgentTarget, explicit?: AgentTarget): AgentTarget {
  if (explicit) {
    return explicit;
  }
  return target === "codex" ? "agy" : "codex";
}

export function createMcpServer(dataDir?: string): McpServer {
  const store = new TaskStore(dataDir);
  const cliEntryPath = resolveCliEntryPath();

  const server = new McpServer({
    name: "another-work-agent-bridge",
    version: "0.3.0",
  });

  // 1. Delegate headless subagent task
  server.tool(
    "awa_delegate_task",
    "Delegate a structured task brief to an external CLI agent (Codex or AGY) in headless mode. Supports optional git worktree isolation (mandatory for parallel fan-out) and batchId grouping. Returns session ID, summary, handoffFile, and git diff for a single verification pass (never auto-retries).",
    {
      target: TargetSchema.describe("Target CLI agent to run ('codex' or 'agy')."),
      cwd: z.string().min(1).describe("Absolute path to the workspace directory."),
      title: z.string().optional().describe("Short human-readable task title."),
      stepTitle: z.string().optional().describe("Optional step label when executing a multi-step plan."),
      batchId: z
        .string()
        .optional()
        .describe("Optional batch identifier shared across parallel subagent tasks."),
      goal: z.string().optional().describe("Primary task objective (alias: prompt)."),
      prompt: z.string().optional().describe("Primary task objective (alias: goal)."),
      background: z
        .string()
        .optional()
        .describe("Prior research findings and design decisions from the host conversation."),
      relevantFiles: z
        .array(z.string())
        .optional()
        .describe("Key file paths relevant to this task."),
      constraints: z
        .array(z.string())
        .optional()
        .describe("Boundaries, non-goals, or rules the worker must not violate."),
      acceptanceCriteria: z
        .array(z.string())
        .optional()
        .describe("Verifiable checklist items used for single-pass acceptance verification."),
      verificationCommands: z
        .array(z.string())
        .optional()
        .describe("Build/test/lint commands to verify the task."),
      useWorktree: z
        .boolean()
        .optional()
        .describe(
          "If true, isolate execution in a managed git worktree (default: false for serial; required for parallel fan-out)."
        ),
      sandboxMode: SandboxSchema.describe(
        "Sandbox policy for the external CLI (default: workspace-write)."
      ),
      model: z.string().optional().describe("Optional model override for the target CLI."),
      originConversationId: z
        .string()
        .optional()
        .describe("Current host conversation/session ID for traceability and remote review."),
      originAgent: z
        .enum(["codex", "agy"])
        .optional()
        .describe("Calling host agent (inferred as opposite of target if omitted)."),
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
      const target: AgentTarget = args.target ?? "codex";
      const originAgent = resolveOriginAgent(target, args.originAgent);
      const sandboxMode: SandboxMode = args.sandboxMode ?? "workspace-write";
      const brief = buildBrief(args);
      const adapter = getAdapter(target);
      const taskId = generateTaskId(target);
      const useWorktree = Boolean(args.useWorktree);

      store.ensureDirs();

      let executionCwd = cwd;
      let worktreePath: string | undefined;
      let worktreeBranch: string | undefined;
      let baseCommit = getGitHeadCommit(cwd);

      if (useWorktree) {
        const wt = createTaskWorktree(cwd, taskId, store.worktreesDir);
        executionCwd = wt.worktreePath;
        worktreePath = wt.worktreePath;
        worktreeBranch = wt.branchName;
        baseCommit = wt.baseCommit;
      }

      const startedAt = new Date().toISOString();
      const lastMessageFile = path.join(store.tmpDir, `${taskId}-turn1.txt`);

      let task: TaskRecord = {
        taskId,
        batchId: args.batchId,
        target,
        mode: "headless",
        status: "running",
        title: brief.title,
        prompt: brief.goal,
        brief,
        cwd,
        executionCwd,
        useWorktree,
        worktreePath,
        worktreeBranch,
        sandboxMode,
        model: args.model,
        origin: {
          agent: originAgent,
          conversationId: args.originConversationId,
          workspaceDir: cwd,
        },
        baseCommit,
        revision: 1,
        createdAt: startedAt,
        updatedAt: startedAt,
        turns: [
          {
            index: 1,
            mode: "headless",
            stepTitle: args.stepTitle || brief.title,
            stepBaseCommit: baseCommit,
            prompt: brief.goal,
            startedAt,
          },
        ],
      };

      const handoffFile = store.writeHandoffPrompt(task);
      task = store.save({ ...task, handoffFile });

      const effectivePrompt = buildHeadlessSubagentPrompt(task, handoffFile);
      const runResult = await adapter.runHeadless({
        prompt: effectivePrompt,
        cwd: executionCwd,
        sandboxMode,
        model: args.model,
        timeoutMs: args.timeoutSeconds ? args.timeoutSeconds * 1000 : undefined,
        lastMessageFile,
      });

      const completedAt = new Date().toISOString();
      const succeeded = !runResult.timedOut && runResult.exitCode === 0;
      const diff = collectGitDiff(executionCwd, baseCommit);

      const finalTask = store.update(taskId, (cur) => {
        const turns = [...cur.turns];
        turns[turns.length - 1] = {
          ...turns[turns.length - 1],
          completedAt,
          exitCode: runResult.exitCode,
          summary: runResult.lastMessage,
          stderrTail: runResult.stderrRaw.slice(-2000),
        };
        return {
          ...cur,
          status: succeeded ? "awaiting_review" : "failed",
          externalSessionId: runResult.sessionId || cur.externalSessionId,
          lastSummary: runResult.lastMessage,
          lastError: succeeded
            ? undefined
            : runResult.timedOut
              ? "Execution timed out"
              : `Exited with code ${runResult.exitCode}`,
          turns,
        };
      });

      return formatJsonResult({
        taskId: finalTask.taskId,
        batchId: finalTask.batchId || null,
        target: finalTask.target,
        status: finalTask.status,
        externalSessionId: finalTask.externalSessionId || null,
        handoffFile,
        executionCwd,
        worktreePath: worktreePath || null,
        worktreeBranch: worktreeBranch || null,
        exitCode: runResult.exitCode,
        timedOut: runResult.timedOut,
        summary: runResult.lastMessage,
        stderrTail: runResult.stderrRaw ? runResult.stderrRaw.slice(-1500) : "",
        brief: finalTask.brief,
        diff,
        nextAction: succeeded
          ? "Perform ONE verification pass (inspect diff against brief.acceptanceCriteria and run brief.verificationCommands). If PASS in a multi-step plan, advance to the next step; if FAIL, STOP immediately without auto-retrying and report exact findings for user decision."
          : "STOP without auto-retrying. Report lastError/stderrTail to the user so they can decide whether to retry, switch to TUI, or fix locally.",
      });
    }
  );

  // 2. Resume headless session (for next plan step reusing same session, or explicit user-approved rework)
  server.tool(
    "awa_resume_task",
    "Send the next sequential plan step or explicit user-requested follow-up feedback to an existing CLI subagent session (headless), reusing the same peer session.",
    {
      taskId: z.string().min(1).describe("Existing task ID."),
      stepTitle: z.string().optional().describe("Optional title for the next plan step."),
      prompt: z.string().optional().describe("Next step instructions or feedback (alias: feedback)."),
      feedback: z.string().optional().describe("Explicit review feedback or follow-up (alias: prompt)."),
      model: z.string().optional().describe("Optional model override."),
      timeoutSeconds: z.number().int().min(10).max(3600).optional(),
    },
    async (args) => {
      const message = (args.prompt || args.feedback || "").trim();
      if (!message) {
        throw new Error("Either `prompt` or `feedback` must be provided.");
      }
      const task = store.get(args.taskId);
      if (!task) {
        throw new Error(`Task not found: ${args.taskId}`);
      }
      if (!task.externalSessionId) {
        throw new Error(
          `Task ${args.taskId} does not have a recorded externalSessionId yet. Use awa_delegate_task to start a new headless session or awa_handoff_tui to open TUI.`
        );
      }

      const adapter = getAdapter(task.target);
      const turnIdx = task.turns.length + 1;
      const startedAt = new Date().toISOString();
      const executionCwd = task.executionCwd || task.cwd;
      const stepBaseCommit = getGitHeadCommit(executionCwd);
      store.ensureDirs();
      const lastMessageFile = path.join(store.tmpDir, `${task.taskId}-turn${turnIdx}.txt`);

      store.update(task.taskId, (cur) => ({
        ...cur,
        mode: "headless",
        status: "running",
        turns: [
          ...cur.turns,
          {
            index: turnIdx,
            mode: "headless",
            stepTitle: args.stepTitle,
            stepBaseCommit,
            prompt: message,
            startedAt,
          },
        ],
      }));

      const runResult = await adapter.runHeadless({
        prompt: message,
        cwd: executionCwd,
        sandboxMode: task.sandboxMode,
        model: args.model || task.model,
        sessionId: task.externalSessionId,
        timeoutMs: args.timeoutSeconds ? args.timeoutSeconds * 1000 : undefined,
        lastMessageFile,
      });

      const completedAt = new Date().toISOString();
      const succeeded = !runResult.timedOut && runResult.exitCode === 0;
      const diff = collectGitDiff(executionCwd, task.baseCommit);

      const updated = store.update(task.taskId, (cur) => {
        const turns = [...cur.turns];
        turns[turns.length - 1] = {
          ...turns[turns.length - 1],
          completedAt,
          exitCode: runResult.exitCode,
          summary: runResult.lastMessage,
          stderrTail: runResult.stderrRaw.slice(-2000),
        };
        return {
          ...cur,
          status: succeeded ? "awaiting_review" : "failed",
          externalSessionId: runResult.sessionId || cur.externalSessionId,
          lastSummary: runResult.lastMessage,
          lastError: succeeded
            ? undefined
            : runResult.timedOut
              ? "Execution timed out"
              : `Exited with code ${runResult.exitCode}`,
          turns,
        };
      });

      return formatJsonResult({
        taskId: updated.taskId,
        batchId: updated.batchId || null,
        target: updated.target,
        turn: turnIdx,
        stepTitle: args.stepTitle || null,
        status: updated.status,
        externalSessionId: updated.externalSessionId || null,
        executionCwd,
        worktreePath: updated.worktreePath || null,
        worktreeBranch: updated.worktreeBranch || null,
        exitCode: runResult.exitCode,
        timedOut: runResult.timedOut,
        summary: runResult.lastMessage,
        stderrTail: runResult.stderrRaw ? runResult.stderrRaw.slice(-1500) : "",
        diff,
      });
    }
  );

  // 3. Handoff to interactive TUI window
  server.tool(
    "awa_handoff_tui",
    "Hand off a structured task brief (or escalate an existing taskId/session) to an interactive CLI TUI window (Codex or AGY). Launches the terminal window and returns immediately.",
    {
      taskId: z
        .string()
        .optional()
        .describe("Optional existing taskId to escalate/resume inside interactive TUI."),
      target: TargetSchema.describe("Target CLI agent for TUI ('codex' or 'agy')."),
      cwd: z
        .string()
        .optional()
        .describe("Absolute workspace path (required if taskId is omitted)."),
      batchId: z.string().optional(),
      title: z.string().optional(),
      goal: z.string().optional().describe("Primary objective (alias: prompt)."),
      prompt: z.string().optional().describe("Primary objective (alias: goal)."),
      background: z.string().optional(),
      relevantFiles: z.array(z.string()).optional(),
      constraints: z.array(z.string()).optional(),
      acceptanceCriteria: z.array(z.string()).optional(),
      verificationCommands: z.array(z.string()).optional(),
      useWorktree: z
        .boolean()
        .optional()
        .describe("If true on a new task, isolate in a managed git worktree."),
      sandboxMode: SandboxSchema,
      model: z.string().optional(),
      originConversationId: z.string().optional().describe("Current host conversation/session ID."),
      originAgent: z.enum(["codex", "agy"]).optional(),
    },
    async (args) => {
      let task: TaskRecord;

      if (args.taskId) {
        const existing = store.get(args.taskId);
        if (!existing) {
          throw new Error(`Task not found: ${args.taskId}`);
        }
        const extraNote = (args.goal || args.prompt || "").trim();
        task = store.update(existing.taskId, (cur) => ({
          ...cur,
          mode: "tui",
          status: "tui_active",
          prompt: extraNote ? `${cur.prompt}\n\nAdditional handoff note:\n${extraNote}` : cur.prompt,
          brief: {
            ...cur.brief,
            goal: extraNote
              ? `${cur.brief.goal}\n\nAdditional handoff note:\n${extraNote}`
              : cur.brief.goal,
            background: args.background || cur.brief.background,
            relevantFiles: args.relevantFiles?.length
              ? args.relevantFiles
              : cur.brief.relevantFiles,
            constraints: args.constraints?.length ? args.constraints : cur.brief.constraints,
            acceptanceCriteria: args.acceptanceCriteria?.length
              ? args.acceptanceCriteria
              : cur.brief.acceptanceCriteria,
            verificationCommands: args.verificationCommands?.length
              ? args.verificationCommands
              : cur.brief.verificationCommands,
          },
          model: args.model || cur.model,
          sandboxMode: args.sandboxMode || cur.sandboxMode,
          origin: {
            ...cur.origin,
            conversationId: args.originConversationId || cur.origin.conversationId,
          },
        }));
      } else {
        if (!args.cwd || (!args.goal && !args.prompt)) {
          throw new Error(
            "Both `cwd` and `goal` (or `prompt`) are required when creating a new TUI handoff task."
          );
        }
        const cwd = ensureDirExists(args.cwd);
        const target: AgentTarget = args.target ?? "codex";
        const originAgent = resolveOriginAgent(target, args.originAgent);
        const brief = buildBrief(args);
        const taskId = generateTaskId(target);
        const useWorktree = Boolean(args.useWorktree);
        store.ensureDirs();

        let executionCwd = cwd;
        let worktreePath: string | undefined;
        let worktreeBranch: string | undefined;
        let baseCommit = getGitHeadCommit(cwd);

        if (useWorktree) {
          const wt = createTaskWorktree(cwd, taskId, store.worktreesDir);
          executionCwd = wt.worktreePath;
          worktreePath = wt.worktreePath;
          worktreeBranch = wt.branchName;
          baseCommit = wt.baseCommit;
        }

        const now = new Date().toISOString();
        task = store.save({
          taskId,
          batchId: args.batchId,
          target,
          mode: "tui",
          status: "tui_active",
          title: brief.title,
          prompt: brief.goal,
          brief,
          cwd,
          executionCwd,
          useWorktree,
          worktreePath,
          worktreeBranch,
          sandboxMode: args.sandboxMode ?? "workspace-write",
          model: args.model,
          origin: {
            agent: originAgent,
            conversationId: args.originConversationId,
            workspaceDir: cwd,
          },
          baseCommit,
          revision: 1,
          createdAt: now,
          updatedAt: now,
          turns: [],
        });
      }

      const handoffFile = store.writeHandoffPrompt(task);
      task = store.update(task.taskId, (cur) => ({
        ...cur,
        handoffFile,
      }));

      const launch = launchTuiWindow({
        taskId: task.taskId,
        target: task.target,
        cwd: task.executionCwd || task.cwd,
        dataDir: store.rootDir,
        cliEntryPath,
      });

      const targetReviewCmd = task.target === "codex" ? "$awa-review" : "/awa-review";
      const originReviewCmd = task.origin.agent === "codex" ? "$awa-review" : "/awa-review";

      return formatJsonResult({
        taskId: task.taskId,
        batchId: task.batchId || null,
        target: task.target,
        status: task.status,
        resumingSessionId: task.externalSessionId || null,
        terminal: launch.terminal,
        handoffFile,
        executionCwd: task.executionCwd || task.cwd,
        worktreePath: task.worktreePath || null,
        worktreeBranch: task.worktreeBranch || null,
        originConversationId: task.origin.conversationId || null,
        message:
          `Launched ${task.target} interactive TUI in ${launch.terminal}. ` +
          `In ${task.target}: run "${targetReviewCmd} 交给 ${task.origin.agent} 验收"; ` +
          `or back in ${task.origin.agent}: run "${originReviewCmd} 从 ${task.target} 验收" (taskId: "${task.taskId}").`,
      });
    }
  );

  // 4. Collect live review package (ambiguity-safe)
  server.tool(
    "awa_collect_review",
    "Collect a complete acceptance review package (structured task brief, acceptance criteria, verification commands, handback notes, external session ID, and live git diff since baseCommit). If taskId is omitted and multiple open candidate tasks exist, returns ambiguous=true with candidates instead of guessing.",
    {
      taskId: z.string().optional().describe("Specific taskId to inspect."),
      conversationId: z
        .string()
        .optional()
        .describe("Host conversation/session ID to locate the task if taskId is omitted."),
      cwd: z
        .string()
        .optional()
        .describe("Workspace path fallback to locate the task if taskId is omitted."),
      maxPatchChars: z.number().int().min(1000).max(200000).optional(),
    },
    async (args) => {
      let task: TaskRecord | undefined;
      if (args.taskId) {
        task = store.get(args.taskId);
        if (!task) {
          return formatJsonResult({
            found: false,
            ambiguous: false,
            message: `Task not found: ${args.taskId}`,
          });
        }
      } else {
        const candidates = findReviewCandidates(store, {
          conversationId: args.conversationId,
          cwd: args.cwd,
        });
        if (candidates.length === 0) {
          return formatJsonResult({
            found: false,
            ambiguous: false,
            message: "No open/reviewable task found.",
          });
        }
        if (candidates.length > 1) {
          return formatJsonResult({
            found: false,
            ambiguous: true,
            message:
              "Multiple open tasks match this conversation/workspace. Ask the user which taskId to review instead of guessing.",
            candidates: candidates.map(summarizeCandidate),
          });
        }
        task = candidates[0];
      }

      const executionCwd = task.executionCwd || task.cwd;
      const diff = collectGitDiff(executionCwd, task.baseCommit, args.maxPatchChars ?? 32_000);

      return formatJsonResult({
        found: true,
        ambiguous: false,
        task: {
          taskId: task.taskId,
          batchId: task.batchId || null,
          target: task.target,
          mode: task.mode,
          status: task.status,
          title: task.title,
          brief: task.brief,
          cwd: task.cwd,
          executionCwd,
          useWorktree: task.useWorktree,
          worktreePath: task.worktreePath || null,
          worktreeBranch: task.worktreeBranch || null,
          origin: task.origin,
          externalSessionId: task.externalSessionId || null,
          handoffFile: task.handoffFile || null,
          handbackNote: task.handbackNote || null,
          lastSummary: task.lastSummary || null,
          lastError: task.lastError || null,
          verdict: task.verdict || null,
          reviewNotes: task.reviewNotes || null,
          turnsCount: task.turns.length,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        },
        diff,
      });
    }
  );

  // 5. Request remote review from peer CLI (verbatim output, zero regex auto-accept, ambiguity-safe)
  server.tool(
    "awa_request_remote_review",
    "Ask the peer CLI (e.g., AGY from inside Codex TUI, or Codex from inside AGY) to immediately perform a remote acceptance review of current changes and return its verbatim review output. Never auto-mutates task status to accepted.",
    {
      taskId: z
        .string()
        .optional()
        .describe("Task ID to review (defaults to AWA_TASK_ID env or unambiguous open task in cwd)."),
      cwd: z
        .string()
        .optional()
        .describe("Absolute workspace path (used when taskId is omitted or standalone=true)."),
      standalone: z
        .boolean()
        .optional()
        .describe(
          "Set true for an ad-hoc cross-review of cwd without binding to an existing task ticket (default: false)."
        ),
      reviewerTarget: z
        .enum(["codex", "agy"])
        .optional()
        .describe("Peer CLI that should run the review (defaults to task.origin.agent, or 'agy' if standalone)."),
      reviewerSessionId: z
        .string()
        .optional()
        .describe("Optional conversation/session ID on the reviewer CLI (defaults to task.origin.conversationId)."),
      handbackNote: z
        .string()
        .optional()
        .describe("Summary of what was implemented and notes for the reviewer."),
      extraInstructions: z
        .string()
        .optional()
        .describe("Extra review focus or acceptance criteria."),
      model: z.string().optional().describe("Optional model override for the reviewer CLI."),
      timeoutSeconds: z.number().int().min(10).max(3600).optional(),
    },
    async (args) => {
      const effectiveTaskId = args.taskId || (!args.standalone ? process.env.AWA_TASK_ID : undefined);
      let task: TaskRecord | undefined;

      if (effectiveTaskId) {
        task = store.get(effectiveTaskId);
        if (!task) {
          return formatJsonResult({
            found: false,
            ambiguous: false,
            message: `Task not found: ${effectiveTaskId}`,
          });
        }
      } else if (!args.standalone && args.cwd) {
        const candidates = findReviewCandidates(store, { cwd: args.cwd });
        if (candidates.length > 1) {
          return formatJsonResult({
            found: false,
            ambiguous: true,
            message:
              "Multiple open tasks match this workspace. Ask the user which taskId to submit for remote review (or set standalone=true for an ad-hoc cross-review).",
            candidates: candidates.map(summarizeCandidate),
          });
        }
        if (candidates.length === 1) {
          task = candidates[0];
        }
      }

      const reviewCwd = task
        ? task.executionCwd || task.cwd
        : args.cwd
          ? ensureDirExists(args.cwd)
          : undefined;

      if (!reviewCwd) {
        throw new Error("Could not determine workspace directory. Provide either `taskId` or `cwd`.");
      }

      const reviewerTarget: AgentTarget = args.reviewerTarget || task?.origin.agent || "agy";
      const reviewerSessionId =
        args.reviewerSessionId ||
        task?.origin.conversationId ||
        (!args.standalone ? process.env.AWA_ORIGIN_CONVERSATION_ID : undefined);

      if (task) {
        task = store.update(task.taskId, (cur) => ({
          ...cur,
          status: "ready_for_review",
          handbackNote: args.handbackNote || cur.handbackNote,
        }));
      }

      const diff = collectGitDiff(reviewCwd, task?.baseCommit, 28_000);
      const reviewPrompt = buildRemoteReviewPrompt(
        task,
        diff,
        args.handbackNote,
        args.extraInstructions
      );

      const reviewerAdapter = getAdapter(reviewerTarget);
      store.ensureDirs();
      const reviewOutFile = path.join(
        store.tmpDir,
        `remote-review-${task?.taskId || Date.now()}.txt`
      );

      const runResult = await reviewerAdapter.runHeadless({
        prompt: reviewPrompt,
        cwd: reviewCwd,
        sandboxMode: "workspace-write",
        model: args.model,
        sessionId: reviewerSessionId,
        timeoutMs: args.timeoutSeconds ? args.timeoutSeconds * 1000 : undefined,
        lastMessageFile: reviewOutFile,
      });

      // Record reviewNotes verbatim ONLY — never auto-mutate status to accepted
      if (task) {
        store.update(task.taskId, (cur) => ({
          ...cur,
          reviewNotes: runResult.lastMessage,
        }));
      }

      return formatJsonResult({
        found: true,
        ambiguous: false,
        taskId: task?.taskId || null,
        reviewerTarget,
        reviewerSessionId: runResult.sessionId || reviewerSessionId || null,
        exitCode: runResult.exitCode,
        timedOut: runResult.timedOut,
        reviewOutput: runResult.lastMessage,
        stderrTail: runResult.stderrRaw ? runResult.stderrRaw.slice(-1200) : "",
        diffSummary: {
          isGitRepo: diff.isGitRepo,
          modifiedFiles: diff.modifiedFiles,
          untrackedFiles: diff.untrackedFiles,
        },
        note: "Task status was NOT auto-changed to accepted. Display reviewOutput verbatim and let the user decide next steps.",
      });
    }
  );

  // 6. Complete / record explicit acceptance verdict
  server.tool(
    "awa_complete_task",
    "Explicitly record the final acceptance verdict (accepted, rejected, or cancelled) and review notes for a task.",
    {
      taskId: z.string().min(1),
      verdict: z.enum(["accepted", "rejected", "cancelled"]),
      reviewNotes: z.string().optional(),
    },
    async (args) => {
      const updated = store.update(args.taskId, (cur) => ({
        ...cur,
        status: args.verdict,
        verdict: args.verdict,
        reviewNotes: args.reviewNotes || cur.reviewNotes,
      }));
      return formatJsonResult({
        taskId: updated.taskId,
        status: updated.status,
        verdict: updated.verdict,
        reviewNotes: updated.reviewNotes || "",
      });
    }
  );

  // 7. Submit task for review (mark ready_for_review without triggering remote CLI)
  server.tool(
    "awa_submit_for_review",
    "Mark an active task as ready_for_review with an optional summary/handback note.",
    {
      taskId: z.string().min(1),
      summary: z.string().optional(),
      externalSessionId: z.string().optional(),
    },
    async (args) => {
      const updated = store.update(args.taskId, (cur) => ({
        ...cur,
        status: "ready_for_review",
        handbackNote: args.summary || cur.handbackNote,
        lastSummary: args.summary || cur.lastSummary,
        externalSessionId: args.externalSessionId || cur.externalSessionId,
      }));
      return formatJsonResult({
        taskId: updated.taskId,
        status: updated.status,
        originAgent: updated.origin.agent,
        originConversationId: updated.origin.conversationId || null,
        message: "Task marked ready_for_review.",
      });
    }
  );

  // 8. List tasks
  server.tool(
    "awa_list_tasks",
    "List recorded CLI subagent and TUI handoff tasks, optionally filtered by conversationId, cwd, batchId, status, or target.",
    {
      conversationId: z.string().optional(),
      cwd: z.string().optional(),
      batchId: z.string().optional(),
      status: StatusSchema.optional(),
      target: z.enum(["codex", "agy"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    async (args) => {
      const tasks = store.list({
        conversationId: args.conversationId,
        cwd: args.cwd,
        batchId: args.batchId,
        status: args.status as TaskStatus | undefined,
        target: args.target,
        limit: args.limit ?? 20,
      });

      return formatJsonResult({
        count: tasks.length,
        dataDir: store.rootDir,
        tasks: tasks.map((t) => ({
          taskId: t.taskId,
          batchId: t.batchId || null,
          target: t.target,
          mode: t.mode,
          status: t.status,
          title: t.title || t.brief?.goal?.slice(0, 80) || t.prompt.slice(0, 80),
          cwd: t.cwd,
          executionCwd: t.executionCwd || t.cwd,
          useWorktree: t.useWorktree,
          worktreePath: t.worktreePath || null,
          worktreeBranch: t.worktreeBranch || null,
          originAgent: t.origin.agent,
          originConversationId: t.origin.conversationId || null,
          externalSessionId: t.externalSessionId || null,
          turnsCount: t.turns.length,
          handbackNote: t.handbackNote || null,
          updatedAt: t.updatedAt,
        })),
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
