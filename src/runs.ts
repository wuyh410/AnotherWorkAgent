import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveDataDir } from "./config.js";

export type RunStatus = "starting" | "running" | "done" | "failed" | "timed_out" | "orphaned";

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

export const STARTUP_TIMEOUT_MS = 60_000;

function pending(r: RunRecord): boolean {
  return r.status === "starting" || r.status === "running";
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
      status: "starting",
      hostPid: input.hostPid ?? process.pid,
      startedAt: new Date().toISOString(),
    };
    return this.writeRecord(record);
  }

  setPid(id: string, pid: number, hostPid?: number): RunRecord | undefined {
    const current = this.get(id);
    if (!current || !pending(current)) return undefined;
    return this.writeRecord({
      ...current,
      status: "running",
      pid,
      ...(hostPid !== undefined ? { hostPid } : {}),
    });
  }

  finish(
    id: string,
    patch: {
      status: Exclude<RunStatus, "starting" | "running">;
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

  /** Return every pending run plus at most limit finished runs (0 = unlimited). */
  list(limit = MAX_FINISHED_RUNS, completingId?: string): RunRecord[] {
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

      if (rec.id !== completingId && pending(rec)) {
        const expired = Date.now() - Date.parse(rec.startedAt) > STARTUP_TIMEOUT_MS;
        const starting = rec.status === "starting" || !rec.pid;
        const stale = starting ? expired : !isPidAlive(rec.pid);
        if (stale) {
          // The wrapper may have written its final state during the PID check.
          const latest = this.get(rec.id);
          if (!latest) continue;
          if (latest.status !== rec.status || latest.pid !== rec.pid) {
            rec = latest;
          } else {
            rec = this.writeRecord({
              ...rec,
              status: starting ? "failed" : "orphaned",
              outputSummary: starting ? "CLI did not start within 60 seconds" : undefined,
              finishedAt: new Date().toISOString(),
            });
          }
        }
      }
      records.push(rec);
    }

    records.sort((a, b) => {
      if (pending(a) !== pending(b)) return pending(a) ? -1 : 1;
      return (b.finishedAt || b.startedAt || "").localeCompare(a.finishedAt || a.startedAt || "");
    });

    if (limit > 0) {
      return records.slice(0, records.filter(pending).length + limit);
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
      if (!pending(rec)) {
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
    const finished = this.list(0).filter((r) => !pending(r));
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
