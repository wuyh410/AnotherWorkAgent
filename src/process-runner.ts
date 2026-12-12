import { spawn } from "node:child_process";
import type { HeadlessRunRequest, CliCommand } from "./types.js";

interface ProcessResult {
  exitCode: number | null;
  stdoutRaw: string;
  stderrRaw: string;
  timedOut: boolean;
}

/** Run one non-interactive CLI. Only signal the child started by this call. */
export function runProcess(
  command: CliCommand,
  request: Pick<HeadlessRunRequest, "timeoutMs" | "onSpawn">,
  input?: string
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, {
      cwd: command.cwd,
      env: { ...process.env, ...command.env },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    let stdoutRaw = "";
    let stderrRaw = "";
    let timedOut = false;
    let force: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      force = setTimeout(() => child.kill("SIGKILL"), 2000);
    }, request.timeoutMs ?? 900_000);
    const clear = () => {
      clearTimeout(timer);
      clearTimeout(force);
    };
    child.stdout.setEncoding("utf8").on("data", chunk => { stdoutRaw += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderrRaw += chunk; });
    child.once("error", err => {
      clear();
      reject(new Error("CLI process failed (" + command.command + "): " + err.message));
    });
    child.once("close", exitCode => {
      clear();
      resolve({ exitCode, stdoutRaw, stderrRaw, timedOut });
    });
    // A CLI may close stdin before consuming it (e.g. invalid command flags).
    child.stdin.on("error", err => {
      if ((err as NodeJS.ErrnoException).code !== "EPIPE") reject(err);
    });
    try {
      if (child.pid) request.onSpawn?.(child.pid);
      child.stdin.end(input);
    } catch (err) {
      child.kill();
      reject(err);
    }
  });
}
