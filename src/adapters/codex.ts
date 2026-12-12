import { runProcess } from "../process-runner.js";
import fs from "node:fs";
import path from "node:path";
import { runtimeContext, type RuntimeContext } from "../config.js";
import { detectCodex, snapshot, type SessionSnapshot } from "./session-detection.js";
import type {
  AdapterMeta,
  CliAgentAdapter,
  HeadlessRunRequest,
  HeadlessRunResult,
  CliCommand,
  TuiCommandRequest,
} from "../types.js";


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

export class CodexAdapter implements CliAgentAdapter {
  readonly meta: AdapterMeta = {
    name: "codex",
    displayName: "OpenAI Codex CLI",
    description: "OpenAI Codex CLI (codex exec / resume / interactive TUI).",
  };

  constructor(private readonly ctx: RuntimeContext = runtimeContext()) {}

  resolveBinary(): string {
    return this.ctx.codexBin;
  }

  buildHeadlessArgs(req: HeadlessRunRequest): string[] {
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

    args.push("--json", "--skip-git-repo-check", "-C", req.cwd);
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
    const result = await runProcess({
      command: bin, args, cwd: req.cwd,
      env: { AWA_DATA_DIR: this.ctx.dataDir, CODEX_HOME: this.ctx.codexHome },
    }, req, req.prompt);
    const { stdoutRaw, stderrRaw } = result;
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

    return {
      ...result,
      sessionId: parsed.sessionId || req.sessionId,
      lastMessage,
      eventsCount: parsed.eventsCount,
    };
  }

  buildTuiCommand(params: TuiCommandRequest): CliCommand {
    const bin = this.resolveBinary();
    const args: string[] = [];

    if (params.sessionId) {
      args.push("resume", "--include-non-interactive");
      if (params.model) {
        args.push("-m", params.model);
      }
      args.push("-C", params.cwd);
      if (params.extraArgs?.length) {
        args.push(...params.extraArgs);
      }
      args.push(params.sessionId);
      if (params.prompt && params.prompt.trim().length > 0) {
        args.push(this.formatTuiPrompt(params.prompt, params.promptFile));
      }
    } else {
      args.push("-C", params.cwd);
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

    return { command: bin, args, cwd: params.cwd, env: { AWA_DATA_DIR: this.ctx.dataDir, CODEX_HOME: this.ctx.codexHome } };
  }

  private formatTuiPrompt(prompt: string, promptFile?: string): string {
    if (promptFile && prompt.length > 1200) {
      return `Read the full instructions in "${promptFile}" and proceed. Summary: ${prompt.slice(0, 300).replace(/\s+/g, " ")}...`;
    }
    return prompt;
  }

  async snapshotSessionState() {
    return snapshot(path.join(this.ctx.codexHome, "sessions"), ".jsonl");
  }

  async detectNewSessionId(before: SessionSnapshot, cwd: string) {
    return detectCodex(path.join(this.ctx.codexHome, "sessions"), before, cwd);
  }
}
