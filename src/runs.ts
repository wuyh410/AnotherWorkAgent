import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveDataDir } from "./config.js";

export type RunStatus = "running" | "done" | "failed" | "timed_out" | "orphaned";

export interface RunRecord {
  id: string;
  mode: "run" | "tui";
  agent: string;
  originAgent?: string;
  sessionId?: string;
  cwd: string;
  summary: string;
  status: RunStatus;
  pid?: number;
  hostPid?: number;
  exitCode?: number | null;
  outputSummary?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface StartRunInput {
  mode: "run" | "tui";
  agent: string;
  originAgent?: string;
  sessionId?: string;
  cwd: string;
  summary: string;
  hostPid?: number;
}

const MAX_FINISHED_RUNS = 30;

export function isPidAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // EPERM means the process exists but belongs to another user/privilege level.
    return code === "EPERM";
  }
}

export function generateRunId(agent: string): string {
  const safe = agent.toLowerCase().replace(/[^a-z0-9_-]/g, "") || "agent";
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `run-${safe}-${ts}-${rand}`;
}

function truncateText(text: string | undefined, maxLen: number): string | undefined {
  if (!text) return undefined;
  const normalized = text.trim();
  if (!normalized) return undefined;
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen)}…` : normalized;
}

export class RunTracker {
  readonly rootDir: string;
  readonly runsDir: string;

  constructor(dataDir?: string) {
    this.rootDir = resolveDataDir(dataDir);
    this.runsDir = path.join(this.rootDir, "runs");
  }

  private ensureDir(): void {
    fs.mkdirSync(this.runsDir, { recursive: true });
  }

  private filePath(id: string): string {
    const safeId = id.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.runsDir, `${safeId}.json`);
  }

  private writeRecord(record: RunRecord): RunRecord {
    this.ensureDir();
    const target = this.filePath(record.id);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), "utf8");
    fs.renameSync(tmp, target);
    return record;
  }

  get(id: string): RunRecord | undefined {
    const target = this.filePath(id);
    if (!fs.existsSync(target)) {
      return undefined;
    }
    try {
      return JSON.parse(fs.readFileSync(target, "utf8")) as RunRecord;
    } catch {
      return undefined;
    }
  }

  start(input: StartRunInput): RunRecord {
    const record: RunRecord = {
      id: generateRunId(input.agent),
      mode: input.mode,
      agent: input.agent,
      originAgent: input.originAgent,
      sessionId: input.sessionId,
      cwd: input.cwd,
      summary: truncateText(input.summary, 120) || `${input.agent} ${input.mode}`,
      status: "running",
      hostPid: input.hostPid ?? process.pid,
      startedAt: new Date().toISOString(),
    };
    return this.writeRecord(record);
  }

  setPid(id: string, pid: number, hostPid?: number): RunRecord | undefined {
    const current = this.get(id);
    if (!current) return undefined;
    return this.writeRecord({
      ...current,
      pid,
      ...(hostPid !== undefined ? { hostPid } : {}),
    });
  }

  finish(
    id: string,
    patch: {
      status: Exclude<RunStatus, "running">;
      exitCode?: number | null;
      sessionId?: string;
      outputSummary?: string;
    }
  ): RunRecord | undefined {
    const current = this.get(id);
    if (!current) return undefined;
    const updated = this.writeRecord({
      ...current,
      status: patch.status,
      exitCode: patch.exitCode,
      sessionId: patch.sessionId || current.sessionId,
      outputSummary: truncateText(patch.outputSummary, 500),
      finishedAt: new Date().toISOString(),
    });
    this.pruneFinished();
    return updated;
  }

  /**
   * Lists runs (active running tasks first, then newest startedAt first).
   * Automatically reconciles stale "running" records whose child PID & host PID are no longer alive.
   */
  list(limit = MAX_FINISHED_RUNS): RunRecord[] {
    if (!fs.existsSync(this.runsDir)) {
      return [];
    }
    const files = fs.readdirSync(this.runsDir).filter((f) => f.endsWith(".json"));
    const records: RunRecord[] = [];

    for (const file of files) {
      const fullPath = path.join(this.runsDir, file);
      let rec: RunRecord;
      try {
        rec = JSON.parse(fs.readFileSync(fullPath, "utf8")) as RunRecord;
      } catch {
        continue;
      }

      if (rec.status === "running") {
        const pidChecked = rec.pid !== undefined ? isPidAlive(rec.pid) : undefined;
        const hostAlive = rec.hostPid !== undefined ? isPidAlive(rec.hostPid) : false;
        const stillAlive = pidChecked !== undefined ? pidChecked : hostAlive;
        if (!stillAlive) {
          rec = this.writeRecord({
            ...rec,
            status: "orphaned",
            finishedAt: rec.finishedAt || new Date().toISOString(),
          });
        }
      }
      records.push(rec);
    }

    records.sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (a.status !== "running" && b.status === "running") return 1;
      return (b.startedAt || "").localeCompare(a.startedAt || "");
    });

    if (limit > 0) {
      return records.slice(0, limit);
    }
    return records;
  }

  clearFinished(): number {
    if (!fs.existsSync(this.runsDir)) {
      return 0;
    }
    const all = this.list(0);
    let removed = 0;
    for (const rec of all) {
      if (rec.status !== "running") {
        const target = this.filePath(rec.id);
        if (fs.existsSync(target)) {
          fs.rmSync(target, { force: true });
          removed += 1;
        }
      }
    }
    return removed;
  }

  pruneFinished(maxFinished = MAX_FINISHED_RUNS): void {
    if (!fs.existsSync(this.runsDir)) {
      return;
    }
    const finished = this.list(0).filter((r) => r.status !== "running");
    if (finished.length <= maxFinished) {
      return;
    }
    for (const old of finished.slice(maxFinished)) {
      const target = this.filePath(old.id);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
      }
    }
  }
}
