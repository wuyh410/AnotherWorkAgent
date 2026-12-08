import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AdapterMeta,
  CliAgentAdapter,
  HeadlessRunRequest,
  HeadlessRunResult,
  SandboxMode,
  TuiCommandSpec,
} from "../types.js";

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export interface ParsedCodexOutput {
  sessionId?: string;
  agentMessages: string[];
  errors: string[];
  eventsCount: number;
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") {
        parts.push(part);
      } else {
        const rec = asRecord(part);
        if (rec && typeof rec.text === "string") {
          parts.push(rec.text);
        }
      }
    }
    return parts.join("\n").trim();
  }
  return "";
}

export function parseCodexJsonl(rawStdout: string): ParsedCodexOutput {
  const lines = rawStdout.split(/\r?\n/);
  let sessionId: string | undefined;
  const agentMessages: string[] = [];
  const errors: string[] = [];
  let eventsCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith("{")) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const obj = asRecord(parsed);
    if (!obj) {
      continue;
    }
    eventsCount += 1;

    if (!sessionId) {
      const candidates = [
        obj.thread_id,
        obj.session_id,
        obj.threadId,
        obj.sessionId,
        asRecord(obj.thread)?.id,
        asRecord(obj.session)?.id,
      ];
      for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.trim().length > 0) {
          sessionId = candidate.trim();
          break;
        }
      }
    }

    const eventType = typeof obj.type === "string" ? obj.type : "";
    const item = asRecord(obj.item);

    if (
      item &&
      (item.type === "agent_message" || item.type === "assistant_message" || item.type === "message")
    ) {
      const text =
        (typeof item.text === "string" && item.text) ||
        extractTextFromContent(item.content) ||
        (typeof item.message === "string" ? item.message : "");
      if (text.trim()) {
        agentMessages.push(text.trim());
      }
    } else if (eventType === "agent_message" || eventType === "message") {
      const text =
        (typeof obj.text === "string" && obj.text) ||
        (typeof obj.message === "string" && obj.message) ||
        extractTextFromContent(obj.content);
      if (text.trim()) {
        agentMessages.push(text.trim());
      }
    }

    if (eventType === "error" || eventType === "turn.failed") {
      const msg =
        (typeof obj.message === "string" && obj.message) ||
        (typeof asRecord(obj.error)?.message === "string" &&
          String(asRecord(obj.error)?.message)) ||
        JSON.stringify(obj);
      errors.push(msg);
    }
  }

  return { sessionId, agentMessages, errors, eventsCount };
}

function getCodexSessionsDir(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "sessions");
}

function listSessionFilesRecursive(dir: string, out: Map<string, number>): void {
  if (!fs.existsSync(dir)) {
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listSessionFilesRecursive(full, out);
    } else if (entry.isFile() && (entry.name.endsWith(".jsonl") || entry.name.endsWith(".json"))) {
      try {
        out.set(full, fs.statSync(full).mtimeMs);
      } catch {
        // ignore transient file errors
      }
    }
  }
}

export function extractSessionIdFromFilePath(filePath: string): string | undefined {
  const match = path.basename(filePath).match(UUID_RE);
  if (match) {
    return match[0];
  }
  try {
    const head = fs.readFileSync(filePath, "utf8").slice(0, 4096);
    const firstLine = head.split(/\r?\n/)[0];
    if (firstLine) {
      const parsed = JSON.parse(firstLine) as Record<string, unknown>;
      const payload = asRecord(parsed.payload);
      const candidates = [parsed.id, parsed.session_id, parsed.thread_id, payload?.id];
      for (const c of candidates) {
        if (typeof c === "string" && UUID_RE.test(c)) {
          return c.match(UUID_RE)?.[0];
        }
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

export class CodexAdapter implements CliAgentAdapter {
  readonly meta: AdapterMeta = {
    name: "codex",
    displayName: "OpenAI Codex CLI",
    description: "OpenAI Codex CLI (codex exec / resume / interactive TUI).",
  };

  resolveBinary(): string {
    if (process.env.AWA_CODEX_BIN && process.env.AWA_CODEX_BIN.trim().length > 0) {
      return process.env.AWA_CODEX_BIN.trim();
    }
    if (process.platform === "win32") {
      const candidates = [
        path.join(
          process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
          "Programs",
          "OpenAI",
          "Codex",
          "bin",
          "codex.exe"
        ),
        path.join(os.homedir(), ".cargo", "bin", "codex.exe"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
    return "codex";
  }

  buildHeadlessArgs(req: HeadlessRunRequest): string[] {
    const sandboxMode: SandboxMode = req.sandboxMode ?? "workspace-write";
    const args: string[] = ["exec"];

    if (req.sessionId) {
      args.push("resume", "--json", "--skip-git-repo-check");
      if (req.model) {
        args.push("-m", req.model);
      }
      if (req.lastMessageFile) {
        args.push("-o", req.lastMessageFile);
      }
      if (req.extraArgs?.length) {
        args.push(...req.extraArgs);
      }
      args.push(req.sessionId, "-");
      return args;
    }

    args.push("--json", "--skip-git-repo-check", "-C", req.cwd, "-s", sandboxMode);
    if (req.model) {
      args.push("-m", req.model);
    }
    if (req.lastMessageFile) {
      args.push("-o", req.lastMessageFile);
    }
    if (req.extraArgs?.length) {
      args.push(...req.extraArgs);
    }
    args.push("-");
    return args;
  }

  async runHeadless(req: HeadlessRunRequest): Promise<HeadlessRunResult> {
    const bin = this.resolveBinary();
    const args = this.buildHeadlessArgs(req);
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return await new Promise<HeadlessRunResult>((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: req.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      });

      let stdoutRaw = "";
      let stderrRaw = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }, timeoutMs);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutRaw += chunk;
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrRaw += chunk;
      });

      child.on("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`Failed to spawn Codex CLI (${bin}): ${err.message}`));
      });

      child.on("close", (exitCode) => {
        clearTimeout(timer);
        const parsed = parseCodexJsonl(stdoutRaw);

        let lastMessage = "";
        if (req.lastMessageFile && fs.existsSync(req.lastMessageFile)) {
          try {
            lastMessage = fs.readFileSync(req.lastMessageFile, "utf8").trim();
          } catch {
            // fallback to parsed JSONL
          }
        }
        if (!lastMessage && parsed.agentMessages.length > 0) {
          lastMessage = parsed.agentMessages[parsed.agentMessages.length - 1];
        }
        if (!lastMessage && parsed.errors.length > 0) {
          lastMessage = `Codex error: ${parsed.errors.join("\n")}`;
        }
        if (!lastMessage) {
          lastMessage = stdoutRaw.trim() || stderrRaw.trim();
        }

        resolve({
          exitCode,
          sessionId: parsed.sessionId || req.sessionId,
          lastMessage,
          stdoutRaw,
          stderrRaw,
          timedOut,
          eventsCount: parsed.eventsCount,
        });
      });

      child.stdin.write(req.prompt, "utf8");
      child.stdin.end();
    });
  }

  buildTuiCommand(params: {
    prompt?: string;
    cwd: string;
    sandboxMode?: SandboxMode;
    model?: string;
    sessionId?: string;
    extraArgs?: string[];
    promptFile?: string;
  }): TuiCommandSpec {
    const bin = this.resolveBinary();
    const sandboxMode: SandboxMode = params.sandboxMode ?? "workspace-write";
    const args: string[] = [];

    if (params.sessionId) {
      args.push("resume", "--include-non-interactive");
      if (params.model) {
        args.push("-m", params.model);
      }
      args.push("-C", params.cwd, "-s", sandboxMode);
      if (params.extraArgs?.length) {
        args.push(...params.extraArgs);
      }
      args.push(params.sessionId);
      if (params.prompt && params.prompt.trim().length > 0) {
        args.push(this.formatTuiPrompt(params.prompt, params.promptFile));
      }
    } else {
      args.push("-C", params.cwd, "-s", sandboxMode);
      if (params.model) {
        args.push("-m", params.model);
      }
      if (params.extraArgs?.length) {
        args.push(...params.extraArgs);
      }
      if (params.prompt && params.prompt.trim().length > 0) {
        args.push(this.formatTuiPrompt(params.prompt, params.promptFile));
      }
    }

    return { command: bin, args, cwd: params.cwd };
  }

  private formatTuiPrompt(prompt: string, promptFile?: string): string {
    if (promptFile && prompt.length > 1200) {
      return `Read the full instructions in "${promptFile}" and proceed. Summary: ${prompt.slice(0, 300).replace(/\s+/g, " ")}...`;
    }
    return prompt;
  }

  async snapshotSessionState(): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    listSessionFilesRecursive(getCodexSessionsDir(), map);
    return map;
  }

  async detectNewSessionId(beforeSnapshot: unknown): Promise<string | undefined> {
    const before =
      beforeSnapshot instanceof Map ? (beforeSnapshot as Map<string, number>) : new Map<string, number>();
    const after = new Map<string, number>();
    listSessionFilesRecursive(getCodexSessionsDir(), after);

    let newestFile: string | undefined;
    let newestMtime = -1;
    for (const [filePath, mtime] of after.entries()) {
      const prev = before.get(filePath);
      if (prev === undefined || mtime > prev) {
        if (mtime > newestMtime) {
          newestMtime = mtime;
          newestFile = filePath;
        }
      }
    }
    return newestFile ? extractSessionIdFromFilePath(newestFile) : undefined;
  }
}
