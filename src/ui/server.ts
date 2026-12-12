import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AwaConfig,
  getMcpBridgeSpec,
  getPackageInfo,
  loadConfig,
  resolveAgyPluginDir,
  resolveCodexHome,
  resolveDataDir,
  saveConfig,
  syncRuntimeShim,
} from "../config.js";
import {
  getAllPluginStatuses,
  installPlugin,
  type PluginHostId,
  uninstallPlugin,
} from "../plugins.js";
import { RunTracker } from "../runs.js";
import { getEmbeddedUiAsset } from "./embedded-assets.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface UiServerOptions {
  port?: number;
  dataDir?: string;
  openBrowser?: boolean;
  daemonStateFile?: string;
  onShutdown?: () => void;
}

export interface RunningUiServer {
  server: http.Server;
  port: number;
  token: string;
  url: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

function resolvePublicDir(): string {
  const localPublic = path.join(__dirname, "public");
  if (fs.existsSync(localPublic)) {
    return localPublic;
  }
  const fallback = path.resolve(__dirname, "..", "..", "src", "ui", "public");
  return fallback;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 256 * 1024) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) {
    return {};
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object");
  }
  return parsed as Record<string, unknown>;
}

export function openUrlInBrowser(url: string): boolean {
  try {
    if (process.platform === "win32") {
      const child = spawn("cmd.exe", ["/d", "/s", "/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      return true;
    }
    if (process.platform === "darwin") {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.unref();
      return true;
    }
    const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function isAllowedOrigin(origin: string | undefined, port: number): boolean {
  if (!origin) {
    return true;
  }
  return (
    origin === `http://127.0.0.1:${port}` ||
    origin === `http://localhost:${port}`
  );
}

export async function startUiServer(options: UiServerOptions = {}): Promise<RunningUiServer> {
  const dataRoot = resolveDataDir(options.dataDir);
  const pkg = getPackageInfo();
  const publicDir = resolvePublicDir();
  const runTracker = new RunTracker(dataRoot);
  const token = crypto.randomBytes(24).toString("hex");

  // Refresh stable runtime shim when built CLI exists so upgraded installs stay synced automatically.
  if (fs.existsSync(pkg.cliPath)) {
    try {
      syncRuntimeShim(dataRoot);
    } catch {
      // non-fatal
    }
  }

  let boundPort = options.port ?? 0;

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${boundPort || 80}`);
      const pathname = reqUrl.pathname;
      const method = (req.method || "GET").toUpperCase();

      // Static frontend assets (prefer embedded assets when running as single-file awa.mjs)
      if (method === "GET" && !pathname.startsWith("/api/")) {
        const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
        const ext = path.extname(safePath).toLowerCase();
        const embedded = getEmbeddedUiAsset(safePath);
        if (embedded !== undefined) {
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Cache-Control": "no-store",
          });
          res.end(embedded);
          return;
        }
        const fullPath = path.join(publicDir, safePath);
        if (!fullPath.startsWith(publicDir) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
          "Cache-Control": "no-store",
        });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }

      // API authorization & CSRF protection
      if (!isAllowedOrigin(req.headers.origin, boundPort)) {
        sendJson(res, 403, { error: "Forbidden origin" });
        return;
      }

      const headerToken =
        typeof req.headers["x-awa-token"] === "string"
          ? req.headers["x-awa-token"]
          : reqUrl.searchParams.get("token");
      if (!headerToken || headerToken !== token) {
        sendJson(res, 401, { error: "Unauthorized: invalid or missing session token" });
        return;
      }

      // 0. Health check (used by daemon manager)
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, { ok: true, pid: process.pid, port: boundPort, version: pkg.version });
        return;
      }

      // 1. Background runs
      if (method === "GET" && pathname === "/api/runs") {
        const runs = runTracker.list(30);
        const activeCount = runs.filter((r) => r.status === "running").length;
        sendJson(res, 200, {
          version: pkg.version,
          dataDir: dataRoot,
          platform: process.platform,
          activeCount,
          serverTime: new Date().toISOString(),
          runs,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/runs/clear") {
        const removed = runTracker.clearFinished();
        sendJson(res, 200, { removed });
        return;
      }

      // 2. Thin plugins management
      if (method === "GET" && pathname === "/api/plugins") {
        const bridge = getMcpBridgeSpec(dataRoot);
        sendJson(res, 200, {
          version: pkg.version,
          dataDir: dataRoot,
          platform: process.platform,
          shimPath: bridge.shimPath,
          plugins: getAllPluginStatuses({ dataDir: dataRoot }),
        });
        return;
      }

      const pluginMatch = pathname.match(/^\/api\/plugins\/(agy|codex)\/(install|uninstall)$/);
      if (method === "POST" && pluginMatch) {
        const host = pluginMatch[1] as PluginHostId;
        const action = pluginMatch[2];
        const result =
          action === "install"
            ? installPlugin(host, { dataDir: dataRoot })
            : uninstallPlugin(host, { dataDir: dataRoot });
        sendJson(res, 200, result);
        return;
      }

      // 3. Lightweight config
      if (method === "GET" && pathname === "/api/config") {
        const config = loadConfig(dataRoot);
        sendJson(res, 200, {
          config,
          defaults: {
            dataDir: dataRoot,
            agyPluginDir: resolveAgyPluginDir(dataRoot),
            codexHome: resolveCodexHome(dataRoot),
          },
        });
        return;
      }

      if (method === "PUT" && pathname === "/api/config") {
        const body = await readJsonBody(req);
        const next: AwaConfig = {
          agyBin: typeof body.agyBin === "string" ? body.agyBin : undefined,
          codexBin: typeof body.codexBin === "string" ? body.codexBin : undefined,
          agyPluginDir: typeof body.agyPluginDir === "string" ? body.agyPluginDir : undefined,
          codexHome: typeof body.codexHome === "string" ? body.codexHome : undefined,
        };
        const saved = saveConfig(next, dataRoot);
        sendJson(res, 200, {
          config: saved,
          plugins: getAllPluginStatuses({ dataDir: dataRoot }),
        });
        return;
      }

      // 4. Graceful shutdown
      if (method === "POST" && pathname === "/api/shutdown") {
        sendJson(res, 200, { ok: true });
        setTimeout(() => {
          server.close(() => {
            options.onShutdown?.();
          });
        }, 120);
        return;
      }

      sendJson(res, 404, { error: "API route not found" });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(boundPort, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const addr = server.address() as AddressInfo;
      boundPort = addr.port;
      resolve();
    });
  });

  const url = `http://127.0.0.1:${boundPort}/?token=${token}`;

  const cleanupDaemonState = () => {
    if (!options.daemonStateFile || !fs.existsSync(options.daemonStateFile)) {
      return;
    }
    try {
      const current = JSON.parse(fs.readFileSync(options.daemonStateFile, "utf8")) as {
        pid?: number;
      };
      if (current.pid === process.pid) {
        fs.rmSync(options.daemonStateFile, { force: true });
      }
    } catch {
      // ignore
    }
  };

  if (options.daemonStateFile) {
    fs.mkdirSync(path.dirname(options.daemonStateFile), { recursive: true });
    const tmpState = `${options.daemonStateFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(
      tmpState,
      JSON.stringify(
        {
          pid: process.pid,
          port: boundPort,
          token,
          url,
          startedAt: new Date().toISOString(),
        },
        null,
        2
      ) + "\n",
      { mode: 0o600 }
    );
    fs.renameSync(tmpState, options.daemonStateFile);
    server.on("close", cleanupDaemonState);
  }

  if (options.openBrowser) {
    openUrlInBrowser(url);
  }

  return {
    server,
    port: boundPort,
    token,
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          cleanupDaemonState();
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
