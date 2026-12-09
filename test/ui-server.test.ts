import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunTracker } from "../src/runs.js";
import {
  ensureUiDaemon,
  getUiDaemonStatePath,
  getUiDaemonStatus,
  stopUiDaemon,
} from "../src/ui/daemon.js";
import { type RunningUiServer, startUiServer } from "../src/ui/server.js";

const tempDirs: string[] = [];
const activeServers: RunningUiServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close().catch(() => {});
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Local Web UI Server (awa ui)", () => {
  it("enforces session token auth, serves static UI, and exposes runs/plugins/config APIs", async () => {
    const dataDir = makeTempDir("awa-ui-test-");
    const tracker = new RunTracker(dataDir);
    const activeRun = tracker.start({
      mode: "run",
      agent: "codex",
      originAgent: "agy",
      cwd: dataDir,
      summary: "Background refactoring task",
    });
    tracker.setPid(activeRun.id, process.pid);

    const ui = await startUiServer({ dataDir, openBrowser: false });
    activeServers.push(ui);
    const base = `http://127.0.0.1:${ui.port}`;

    // Static page loads without auth
    const htmlRes = await fetch(`${base}/`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("AnotherWorkAgent");
    expect(html).toContain("后台 Agent 运行状态");

    // API without token is rejected with 401
    const unauth = await fetch(`${base}/api/runs`);
    expect(unauth.status).toBe(401);

    // Foreign origin rejected with 403
    const badOrigin = await fetch(`${base}/api/runs`, {
      headers: {
        "X-AWA-Token": ui.token,
        Origin: "https://evil.example",
      },
    });
    expect(badOrigin.status).toBe(403);

    // Valid token returns active runs
    const runsRes = await fetch(`${base}/api/runs`, {
      headers: { "X-AWA-Token": ui.token },
    });
    expect(runsRes.status).toBe(200);
    const runsJson = (await runsRes.json()) as {
      activeCount: number;
      runs: Array<{ id: string; status: string; agent: string }>;
    };
    expect(runsJson.activeCount).toBe(1);
    expect(runsJson.runs[0].id).toBe(activeRun.id);
    expect(runsJson.runs[0].status).toBe("running");

    // Config save + read roundtrip
    const customAgyDir = path.join(dataDir, "agy-custom");
    const putCfg = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-AWA-Token": ui.token,
      },
      body: JSON.stringify({ agyPluginDir: customAgyDir }),
    });
    expect(putCfg.status).toBe(200);

    const getCfg = await fetch(`${base}/api/config`, {
      headers: { "X-AWA-Token": ui.token },
    });
    const cfgJson = (await getCfg.json()) as { config: { agyPluginDir?: string } };
    expect(cfgJson.config.agyPluginDir).toBe(customAgyDir);

    // Install & uninstall AGY plugin via Web API into isolated customAgyDir
    const installRes = await fetch(`${base}/api/plugins/agy/install`, {
      method: "POST",
      headers: { "X-AWA-Token": ui.token },
    });
    expect(installRes.status).toBe(200);
    const installJson = (await installRes.json()) as { status: { state: string } };
    expect(installJson.status.state).toBe("installed");

    const uninstallRes = await fetch(`${base}/api/plugins/agy/uninstall`, {
      method: "POST",
      headers: { "X-AWA-Token": ui.token },
    });
    expect(uninstallRes.status).toBe(200);
    const uninstallJson = (await uninstallRes.json()) as { status: { state: string } };
    expect(uninstallJson.status.state).toBe("not_installed");
  });

  it("launches a single-instance background daemon on demand, reuses it, and stops cleanly", async () => {
    const dataDir = makeTempDir("awa-daemon-test-");
    expect(await getUiDaemonStatus(dataDir)).toBeUndefined();

    const first = await ensureUiDaemon({ dataDir, openBrowser: false });
    try {
      expect(first.alreadyRunning).toBe(false);
      expect(first.pid).toBeGreaterThan(0);
      expect(fs.existsSync(getUiDaemonStatePath(dataDir))).toBe(true);

      const second = await ensureUiDaemon({ dataDir, openBrowser: false });
      expect(second.alreadyRunning).toBe(true);
      expect(second.pid).toBe(first.pid);
      expect(second.port).toBe(first.port);

      const healthRes = await fetch(`http://127.0.0.1:${first.port}/api/health`, {
        headers: { "X-AWA-Token": first.token },
      });
      expect(healthRes.status).toBe(200);
    } finally {
      const stopRes = await stopUiDaemon(dataDir);
      expect(stopRes.stopped).toBe(true);
    }

    expect(await getUiDaemonStatus(dataDir)).toBeUndefined();
    expect(fs.existsSync(getUiDaemonStatePath(dataDir))).toBe(false);
  });
});
