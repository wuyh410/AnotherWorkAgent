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

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

export class AgyAdapter implements CliAgentAdapter {
  readonly meta: AdapterMeta = {
    name: "agy",
    displayName: "Google Antigravity CLI",
    description: "Antigravity CLI (agy -p --output-format json / --resume / -i interactive TUI).",
  };

  resolveBinary(): string {
    if (process.env.AWA_AGY_BIN && process.env.AWA_AGY_BIN.trim().length > 0) {
      return process.env.AWA_AGY_BIN.trim();
    }
    if (process.platform === "win32") {
      const candidate = path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
        "agy",
        "bin",
        "agy.exe"
      );
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return "agy";
  }

  private mapSandboxToMode(sandboxMode?: SandboxMode): string {
    switch (sandboxMode) {
      case "read-only":
        return "plan";
      case "danger-full-access":
      case "workspace-write":
      default:
        return "auto";
    }
  }

  async runHeadless(req: HeadlessRunRequest): Promise<HeadlessRunResult> {
    const bin = this.resolveBinary();
    const args: string[] = [
      "-p",
      req.prompt,
      "--output-format",
      "json",
      "--mode",
      this.mapSandboxToMode(req.sandboxMode),
    ];
    if (req.sessionId) {
      args.push("--resume", req.sessionId);
    }
    if (req.model) {
      args.push("--model", req.model);
    }
    if (req.sandboxMode !== "danger-full-access") {
      args.push("--sandbox");
    }
    if (req.extraArgs?.length) {
      args.push(...req.extraArgs);
    }

    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return await new Promise<HeadlessRunResult>((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: req.cwd,
        stdio: ["ignore", "pipe", "pipe"],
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
        reject(new Error(`Failed to spawn AGY CLI (${bin}): ${err.message}`));
      });

      child.on("close", (exitCode) => {
        clearTimeout(timer);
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
        resolve({
          exitCode,
          sessionId,
          lastMessage: lastMessage || stderrRaw.trim(),
          stdoutRaw,
          stderrRaw,
          timedOut,
          eventsCount: 1,
        });
      });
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
    const args: string[] = ["--mode", this.mapSandboxToMode(params.sandboxMode)];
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
    return { command: bin, args, cwd: params.cwd };
  }
}
