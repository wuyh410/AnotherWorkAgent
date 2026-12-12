import { runProcess } from "../process-runner.js";
import os from "node:os";
import path from "node:path";
import { runtimeContext, type RuntimeContext } from "../config.js";
import { detectAgy, snapshotAgy } from "./session-detection.js";
import type {
  AdapterMeta,
  CliAgentAdapter,
  HeadlessRunRequest,
  HeadlessRunResult,
  CliCommand,
  TuiCommandRequest,
} from "../types.js";


export class AgyAdapter implements CliAgentAdapter {
  readonly meta: AdapterMeta = {
    name: "agy",
    displayName: "Google Antigravity CLI",
    description: "Antigravity CLI (agy -p --output-format json / --resume / -i interactive TUI).",
  };

  constructor(private readonly ctx: RuntimeContext = runtimeContext()) {}

  resolveBinary(): string {
    return this.ctx.agyBin;
  }

  private readonly historyRoot = path.join(os.homedir(), ".gemini", "antigravity-cli");

  async snapshotSessionState() {
    return snapshotAgy(this.historyRoot);
  }

  async detectNewSessionId(before: ReturnType<typeof snapshotAgy>, cwd: string) {
    return detectAgy(this.historyRoot, before, cwd);
  }

  async runHeadless(req: HeadlessRunRequest): Promise<HeadlessRunResult> {
    const bin = this.resolveBinary();
    const args: string[] = ["-p", req.prompt, "--output-format", "json"];
    if (req.sessionId) {
      args.push("--resume", req.sessionId);
    }
    if (req.model) {
      args.push("--model", req.model);
    }
    if (req.extraArgs?.length) {
      args.push(...req.extraArgs);
    }

    const result = await runProcess({
      command: bin, args, cwd: req.cwd,
      env: { AWA_DATA_DIR: this.ctx.dataDir },
    }, req);
    const { stdoutRaw, stderrRaw } = result;
    let sessionId = req.sessionId;
    let lastMessage = stdoutRaw.trim();
    try {
      const parsed = JSON.parse(stdoutRaw) as Record<string, unknown>;
      if (typeof parsed.conversation_id === "string" && parsed.conversation_id.trim().length > 0) {
        sessionId = parsed.conversation_id.trim();
      } else if (
        typeof parsed.conversationId === "string" &&
        parsed.conversationId.trim().length > 0
      ) {
        sessionId = parsed.conversationId.trim();
      }
      if (typeof parsed.response === "string" && parsed.response.trim().length > 0) {
        lastMessage = parsed.response.trim();
      } else if (typeof parsed.result === "string" && parsed.result.trim().length > 0) {
        lastMessage = parsed.result.trim();
      } else if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
        lastMessage = `AGY error: ${parsed.error.trim()}`;
      }
    } catch {
      // keep raw stdout
    }
    return {
      ...result,
      sessionId,
      lastMessage: lastMessage || stderrRaw.trim(),
      eventsCount: 1,
    };
  }

  buildTuiCommand(params: TuiCommandRequest): CliCommand {
    const bin = this.resolveBinary();
    const args: string[] = [];
    if (params.model) {
      args.push("--model", params.model);
    }
    if (params.sessionId) {
      args.push("--resume", params.sessionId);
    }
    if (params.extraArgs?.length) {
      args.push(...params.extraArgs);
    }
    if (params.prompt && params.prompt.trim().length > 0) {
      const text =
        params.promptFile && params.prompt.length > 1200
          ? `Read the full instructions in "${params.promptFile}" and proceed.`
          : params.prompt;
      args.push("-i", text);
    }
    return { command: bin, args, cwd: params.cwd, env: { AWA_DATA_DIR: this.ctx.dataDir } };
  }
}
