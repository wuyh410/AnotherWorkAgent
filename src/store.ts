import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentName, SessionRecord, TuiLaunchSpec } from "./types.js";

/**
 * Unified cross-CLI data directory shared by all host plugins.
 * Defaults to ~/.another-work-agent (overrideable via AWA_DATA_DIR).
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

export function generateRecordId(agent: AgentName): string {
  const safeAgent = agent.toLowerCase().replace(/[^a-z0-9_-]/g, "") || "cli";
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `${safeAgent}-${ts}-${rand}`;
}

export class SessionStore {
  readonly rootDir: string;
  readonly sessionsDir: string;
  readonly tmpDir: string;

  constructor(rootDir?: string) {
    this.rootDir = rootDir ? path.resolve(rootDir) : getDataDir();
    this.sessionsDir = path.join(this.rootDir, "sessions");
    this.tmpDir = path.join(this.rootDir, "tmp");
  }

  ensureDirs(): void {
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
  }

  private recordPath(id: string): string {
    const safeId = id.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.sessionsDir, `${safeId}.json`);
  }

  private launchSpecPath(recordId: string): string {
    const safeId = recordId.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.tmpDir, `tui-launch-${safeId}.json`);
  }

  save(record: SessionRecord): SessionRecord {
    this.ensureDirs();
    const updated: SessionRecord = {
      ...record,
      updatedAt: new Date().toISOString(),
    };
    const filePath = this.recordPath(updated.id);
    const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(updated, null, 2), "utf8");
    fs.renameSync(tmpFile, filePath);
    return updated;
  }

  get(id: string): SessionRecord | undefined {
    const filePath = this.recordPath(id);
    if (!fs.existsSync(filePath)) {
      return undefined;
    }
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as SessionRecord;
    } catch {
      return undefined;
    }
  }

  findBySessionId(agent: AgentName, sessionId: string): SessionRecord | undefined {
    const normalizedAgent = agent.toLowerCase();
    return this.list({ agent: normalizedAgent, limit: 200 }).find(
      (r) => r.sessionId === sessionId
    );
  }

  list(filters?: { cwd?: string; agent?: AgentName; limit?: number }): SessionRecord[] {
    if (!fs.existsSync(this.sessionsDir)) {
      return [];
    }
    const files = fs.readdirSync(this.sessionsDir).filter((f) => f.endsWith(".json"));
    const records: SessionRecord[] = [];
    for (const file of files) {
      try {
        records.push(
          JSON.parse(fs.readFileSync(path.join(this.sessionsDir, file), "utf8")) as SessionRecord
        );
      } catch {
        // Ignore malformed files
      }
    }

    let filtered = records;
    if (filters?.agent) {
      const targetAgent = filters.agent.toLowerCase();
      filtered = filtered.filter((r) => r.agent.toLowerCase() === targetAgent);
    }
    if (filters?.cwd) {
      const targetKey = normalizePathKey(filters.cwd);
      filtered = filtered.filter((r) => normalizePathKey(r.cwd) === targetKey);
    }

    filtered.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    if (filters?.limit && filters.limit > 0) {
      return filtered.slice(0, filters.limit);
    }
    return filtered;
  }

  writeTuiLaunchSpec(spec: TuiLaunchSpec): string {
    this.ensureDirs();
    const filePath = this.launchSpecPath(spec.recordId);
    fs.writeFileSync(filePath, JSON.stringify(spec, null, 2), "utf8");
    return filePath;
  }

  readTuiLaunchSpec(recordId: string): TuiLaunchSpec | undefined {
    const filePath = this.launchSpecPath(recordId);
    if (!fs.existsSync(filePath)) {
      return undefined;
    }
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as TuiLaunchSpec;
    } catch {
      return undefined;
    }
  }

  writeTransientPromptFile(recordId: string, prompt: string): string {
    this.ensureDirs();
    const safeId = recordId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const filePath = path.join(this.tmpDir, `prompt-${safeId}.md`);
    fs.writeFileSync(filePath, prompt, "utf8");
    return filePath;
  }
}
