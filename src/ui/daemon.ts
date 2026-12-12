import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getPackageInfo, resolveDataDir } from "../config.js";
import { isPidAlive } from "../runs.js";
import { openUrlInBrowser } from "./server.js";

export interface UiDaemonState {
  pid: number;
  port: number;
  token: string;
  url: string;
  startedAt: string;
}

export interface EnsureUiDaemonOptions {
  dataDir?: string;
  port?: number;
  openBrowser?: boolean;
  startupTimeoutMs?: number;
}

export interface EnsureUiDaemonResult extends UiDaemonState {
  alreadyRunning: boolean;
  browserOpened: boolean;
}

export interface StopUiDaemonResult {
  stopped: boolean;
  pid?: number;
  reason?: string;
}

export function getUiDaemonStatePath(dataDir?: string): string {
  return path.join(resolveDataDir(dataDir), "ui-daemon.json");
}

function getLockPath(dataDir?: string): string {
  return path.join(resolveDataDir(dataDir), "ui-daemon.lock");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readStateFile(statePath: string): UiDaemonState | undefined {
  if (!fs.existsSync(statePath)) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<UiDaemonState>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.port === "number" &&
      typeof parsed.token === "string" &&
      typeof parsed.url === "string"
    ) {
      return {
        pid: parsed.pid,
        port: parsed.port,
        token: parsed.token,
        url: parsed.url,
        startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function isDaemonHealthy(state: UiDaemonState): Promise<boolean> {
  if (!isPidAlive(state.pid)) {
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`http://127.0.0.1:${state.port}/api/health`, {
      headers: { "X-AWA-Token": state.token },
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const body = await res.json() as { ok?: boolean; pid?: number; port?: number };
    return body.ok === true && body.pid === state.pid && body.port === state.port;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks whether the background single-instance Web UI daemon is currently running and healthy.
 * Automatically cleans up stale state files from exited processes.
 */
export async function getUiDaemonStatus(dataDir?: string): Promise<UiDaemonState | undefined> {
  const statePath = getUiDaemonStatePath(dataDir);
  const state = readStateFile(statePath);
  if (!state) {
    return undefined;
  }
  if (await isDaemonHealthy(state)) {
    return state;
  }
  // Remove stale state file if process is gone
  if (!isPidAlive(state.pid)) {
    try {
      fs.rmSync(statePath, { force: true });
    } catch {
      // ignore
    }
  }
  return undefined;
}

function tryAcquireLock(lockPath: string): number | undefined {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  try {
    return fs.openSync(lockPath, "wx");
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EEXIST") {
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 10_000) {
          fs.rmSync(lockPath, { force: true });
          return fs.openSync(lockPath, "wx");
        }
      } catch {
        // another process beat us to it
      }
      return undefined;
    }
    throw err;
  }
}

function releaseLock(fd: number | undefined, lockPath: string): void {
  if (fd !== undefined) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Ensures the single-instance background Web UI daemon is running, spawning it detached (windowless)
 * on demand if needed, and optionally opens the browser URL.
 */
export async function ensureUiDaemon(
  options: EnsureUiDaemonOptions = {}
): Promise<EnsureUiDaemonResult> {
  const dataRoot = resolveDataDir(options.dataDir);
  const existing = await getUiDaemonStatus(dataRoot);
  if (existing) {
    const browserOpened = options.openBrowser ? openUrlInBrowser(existing.url) : false;
    return {
      ...existing,
      alreadyRunning: true,
      browserOpened,
    };
  }

  const lockPath = getLockPath(dataRoot);
  const timeoutMs = options.startupTimeoutMs ?? 6000;
  const deadline = Date.now() + timeoutMs;

  let lockFd = tryAcquireLock(lockPath);
  while (lockFd === undefined && Date.now() < deadline) {
    await sleep(120);
    const ready = await getUiDaemonStatus(dataRoot);
    if (ready) {
      const browserOpened = options.openBrowser ? openUrlInBrowser(ready.url) : false;
      return {
        ...ready,
        alreadyRunning: true,
        browserOpened,
      };
    }
    lockFd = tryAcquireLock(lockPath);
  }

  if (lockFd === undefined) throw new Error("Timed out acquiring Web UI startup lock");
  if (Date.now() >= deadline) {
    releaseLock(lockFd, lockPath);
    throw new Error("Web UI startup deadline exceeded");
  }
  try {
    // Re-check inside lock
    const rechecked = await getUiDaemonStatus(dataRoot);
    if (rechecked) {
      const browserOpened = options.openBrowser ? openUrlInBrowser(rechecked.url) : false;
      return {
        ...rechecked,
        alreadyRunning: true,
        browserOpened,
      };
    }

    const pkg = getPackageInfo();
    if (!fs.existsSync(pkg.cliPath)) {
      throw new Error(`Build output missing: ${pkg.cliPath}. Run "npm run build" first.`);
    }

    const args = [pkg.cliPath, "ui-daemon", "--data-dir", dataRoot];
    if (options.port && options.port > 0) {
      args.push("--port", String(options.port));
    }

    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();

    const statePath = getUiDaemonStatePath(dataRoot);
    while (Date.now() < deadline) {
      await sleep(100);
      const state = readStateFile(statePath);
      if (state && (!child.pid || state.pid === child.pid) && (await isDaemonHealthy(state))) {
        const browserOpened = options.openBrowser ? openUrlInBrowser(state.url) : false;
        return {
          ...state,
          alreadyRunning: false,
          browserOpened,
        };
      }
      if (child.pid && !isPidAlive(child.pid)) {
        break;
      }
    }

    throw new Error("Timed out waiting for background Web UI daemon to start.");
  } finally {
    releaseLock(lockFd, lockPath);
  }
}

export async function stopUiDaemon(dataDir?: string): Promise<StopUiDaemonResult> {
  const dataRoot = resolveDataDir(dataDir);
  const statePath = getUiDaemonStatePath(dataRoot);
  const state = readStateFile(statePath);

  if (!state) {
    return { stopped: false, reason: "not_running" };
  }

  if (!isPidAlive(state.pid)) {
    try {
      fs.rmSync(statePath, { force: true });
    } catch {
      // ignore
    }
    return { stopped: false, pid: state.pid, reason: "already_exited" };
  }

  // A stale PID can be reassigned. Only the authenticated daemon may stop itself.
  if (!(await isDaemonHealthy(state))) {
    return { stopped: false, pid: state.pid, reason: "identity_unverified" };
  }
  try {
    const res = await fetch(`http://127.0.0.1:${state.port}/api/shutdown`, {
      method: "POST",
      headers: { "X-AWA-Token": state.token },
      signal: AbortSignal.timeout(1500),
      redirect: "error",
    });
    if (!res.ok) throw new Error("Shutdown rejected");
  } catch {
    return { stopped: false, pid: state.pid, reason: "shutdown_failed" };
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && isPidAlive(state.pid)) await sleep(80);
  if (isPidAlive(state.pid)) return { stopped: false, pid: state.pid, reason: "shutdown_timeout" };
  if (readStateFile(statePath)?.token === state.token) fs.rmSync(statePath, { force: true });
  return { stopped: true, pid: state.pid };
}
