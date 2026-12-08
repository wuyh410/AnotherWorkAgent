import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { AgentTarget, TaskRecord, TaskStatus } from "./types.js";

export const REVIEWABLE_STATUSES: TaskStatus[] = [
  "ready_for_review",
  "awaiting_review",
  "tui_ended",
  "tui_active",
];

/**
 * Unified cross-CLI data directory shared by both AGY and Codex plugins.
 * Defaults to ~/.another-work-agent so both sides always see the exact same task queue.
 */
export function getDataDir(): string {
  const fromEnv = process.env.AWA_DATA_DIR;
  if (fromEnv && fromEnv.trim().length > 0) {
    return path.resolve(fromEnv.trim());
  }
  return path.join(os.homedir(), ".another-work-agent");
}

export function normalizePathKey(p: string): string {
  const resolved = path.resolve(p).replace(/\\/g, "/");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function generateTaskId(target: AgentTarget): string {
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `${target}-${ts}-${rand}`;
}

export function renderStructuredTaskMarkdown(task: TaskRecord): string {
  const brief = task.brief;
  const lines: string[] = [
    `# Task Brief: ${brief.title || task.title || task.taskId}`,
    "",
    `- **Task ID**: \`${task.taskId}\``,
    ...(task.batchId ? [`- **Batch ID**: \`${task.batchId}\``] : []),
    `- **Origin Agent**: \`${task.origin.agent}\``,
    ...(task.origin.conversationId
      ? [`- **Origin Conversation ID**: \`${task.origin.conversationId}\``]
      : []),
    `- **Target Agent**: \`${task.target}\``,
    `- **Workspace**: \`${task.cwd}\``,
    ...(task.useWorktree && task.worktreePath
      ? [
          `- **Isolated Worktree**: \`${task.worktreePath}\` (branch: \`${task.worktreeBranch || ""}\`)`,
        ]
      : []),
    ...(task.baseCommit ? [`- **Base Git Commit**: \`${task.baseCommit}\``] : []),
    "",
    "## Goal",
    "",
    brief.goal || task.prompt,
    "",
  ];

  if (brief.background && brief.background.trim().length > 0) {
    lines.push("## Background & Prior Decisions", "", brief.background.trim(), "");
  }

  if (brief.relevantFiles.length > 0) {
    lines.push("## Relevant Files", "");
    for (const file of brief.relevantFiles) {
      lines.push(`- \`${file}\``);
    }
    lines.push("");
  }

  if (brief.constraints.length > 0) {
    lines.push("## Constraints & Non-Goals", "");
    for (const constraint of brief.constraints) {
      lines.push(`- ${constraint}`);
    }
    lines.push("");
  }

  if (brief.acceptanceCriteria.length > 0) {
    lines.push("## Acceptance Criteria", "");
    for (const criterion of brief.acceptanceCriteria) {
      lines.push(`- [ ] ${criterion}`);
    }
    lines.push("");
  }

  if (brief.verificationCommands.length > 0) {
    lines.push("## Verification Commands", "");
    for (const cmd of brief.verificationCommands) {
      lines.push(`- \`${cmd}\``);
    }
    lines.push("");
  }

  const targetReviewCmd = task.target === "codex" ? "$awa-review" : "/awa-review";
  const originReviewCmd = task.origin.agent === "codex" ? "$awa-review" : "/awa-review";

  lines.push(
    "## Explicit Review Commands",
    "",
    `- In \`${task.target}\`: run \`${targetReviewCmd} 交给 ${task.origin.agent} 验收\` (task \`${task.taskId}\`) to ask \`${task.origin.agent}\` to review immediately.`,
    `- In \`${task.origin.agent}\`: run \`${originReviewCmd} 从 ${task.target} 验收\` (task \`${task.taskId}\`) to verify locally.`,
    ""
  );

  return lines.join("\n");
}

export class TaskStore {
  readonly rootDir: string;
  readonly tasksDir: string;
  readonly promptsDir: string;
  readonly tmpDir: string;
  readonly worktreesDir: string;

  constructor(rootDir?: string) {
    this.rootDir = rootDir ? path.resolve(rootDir) : getDataDir();
    this.tasksDir = path.join(this.rootDir, "tasks");
    this.promptsDir = path.join(this.rootDir, "prompts");
    this.tmpDir = path.join(this.rootDir, "tmp");
    this.worktreesDir = path.join(this.rootDir, "worktrees");
  }

  ensureDirs(): void {
    fs.mkdirSync(this.tasksDir, { recursive: true });
    fs.mkdirSync(this.promptsDir, { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
    fs.mkdirSync(this.worktreesDir, { recursive: true });
  }

  private taskPath(taskId: string): string {
    const safeId = taskId.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.tasksDir, `${safeId}.json`);
  }

  save(task: TaskRecord): TaskRecord {
    this.ensureDirs();
    const updated: TaskRecord = {
      ...task,
      updatedAt: new Date().toISOString(),
    };
    const filePath = this.taskPath(updated.taskId);
    const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(updated, null, 2), "utf8");
    fs.renameSync(tmpFile, filePath);
    return updated;
  }

  update(taskId: string, updater: (current: TaskRecord) => TaskRecord): TaskRecord {
    const existing = this.get(taskId);
    if (!existing) {
      throw new Error(`Task not found: ${taskId}`);
    }
    const next = updater(existing);
    next.revision = (existing.revision ?? 0) + 1;
    return this.save(next);
  }

  get(taskId: string): TaskRecord | undefined {
    const filePath = this.taskPath(taskId);
    if (!fs.existsSync(filePath)) {
      return undefined;
    }
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      return JSON.parse(raw) as TaskRecord;
    } catch {
      return undefined;
    }
  }

  list(filters?: {
    conversationId?: string;
    cwd?: string;
    batchId?: string;
    status?: TaskStatus | TaskStatus[];
    target?: AgentTarget;
    limit?: number;
  }): TaskRecord[] {
    if (!fs.existsSync(this.tasksDir)) {
      return [];
    }
    const files = fs.readdirSync(this.tasksDir).filter((f) => f.endsWith(".json"));
    const records: TaskRecord[] = [];
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(this.tasksDir, file), "utf8");
        records.push(JSON.parse(raw) as TaskRecord);
      } catch {
        // Ignore malformed files
      }
    }

    let filtered = records;
    if (filters?.conversationId) {
      filtered = filtered.filter((t) => t.origin?.conversationId === filters.conversationId);
    }
    if (filters?.cwd) {
      const targetKey = normalizePathKey(filters.cwd);
      filtered = filtered.filter(
        (t) =>
          normalizePathKey(t.cwd) === targetKey ||
          normalizePathKey(t.executionCwd || t.cwd) === targetKey
      );
    }
    if (filters?.batchId) {
      filtered = filtered.filter((t) => t.batchId === filters.batchId);
    }
    if (filters?.status) {
      const allowed = Array.isArray(filters.status) ? filters.status : [filters.status];
      filtered = filtered.filter((t) => allowed.includes(t.status));
    }
    if (filters?.target) {
      filtered = filtered.filter((t) => t.target === filters.target);
    }

    filtered.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    if (filters?.limit && filters.limit > 0) {
      return filtered.slice(0, filters.limit);
    }
    return filtered;
  }

  writeHandoffPrompt(task: TaskRecord): string {
    this.ensureDirs();
    const filePath = path.join(this.promptsDir, `${task.taskId}.md`);
    fs.writeFileSync(filePath, renderStructuredTaskMarkdown(task), "utf8");
    return filePath;
  }
}

export function findReviewCandidates(
  store: TaskStore,
  filters: { conversationId?: string; cwd?: string }
): TaskRecord[] {
  return store.list({
    conversationId: filters.conversationId,
    cwd: filters.cwd,
    status: REVIEWABLE_STATUSES,
    limit: 20,
  });
}
