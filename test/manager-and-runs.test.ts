import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getPackageInfo,
  loadConfig,
  readRuntimeMetadata,
  resolveAgyPluginDir,
  resolveCodexHome,
  saveConfig,
  syncRuntimeShim,
} from "../src/config.js";
import { getPluginStatus, installPlugin, uninstallPlugin } from "../src/plugins.js";
import { RunTracker } from "../src/runs.js";
import { buildSetupItems, runSetupWizard, updatePath } from "../src/setup-tui.js";
import { SessionStore } from "../src/store.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("config & stable runtime shim", () => {
  it("persists config.json and respects env > config > default precedence", () => {
    const dataDir = makeTempDir("awa-cfg-");
    const customAgy = path.join(dataDir, "custom-agy");
    const customCodex = path.join(dataDir, "custom-codex");

    saveConfig(
      {
        agyBin: "  /usr/local/bin/agy  ",
        agyPluginDir: customAgy,
        codexHome: customCodex,
      },
      dataDir
    );

    const loaded = loadConfig(dataDir);
    expect(loaded.agyBin).toBe("/usr/local/bin/agy");
    expect(loaded.codexBin).toBeUndefined();

    const origAgyEnv = process.env.AWA_AGY_PLUGIN_DIR;
    const origCodexEnv = process.env.CODEX_HOME;
    try {
      delete process.env.AWA_AGY_PLUGIN_DIR;
      delete process.env.CODEX_HOME;
      expect(resolveAgyPluginDir(dataDir)).toBe(path.resolve(customAgy));
      expect(resolveCodexHome(dataDir)).toBe(path.resolve(customCodex));

      const envOverride = path.join(dataDir, "env-codex");
      process.env.CODEX_HOME = envOverride;
      expect(resolveCodexHome(dataDir)).toBe(path.resolve(envOverride));
    } finally {
      if (origAgyEnv !== undefined) process.env.AWA_AGY_PLUGIN_DIR = origAgyEnv;
      else delete process.env.AWA_AGY_PLUGIN_DIR;
      if (origCodexEnv !== undefined) process.env.CODEX_HOME = origCodexEnv;
      else delete process.env.CODEX_HOME;
    }
  });

  it("writes runtime.json + awa-bridge.mjs and forwards commands to target cliPath", () => {
    const dataDir = makeTempDir("awa-shim-");
    const fakeCli = path.join(dataDir, "fake-cli.mjs");
    fs.writeFileSync(
      fakeCli,
      `console.log("SHIM_OK:" + process.argv.slice(2).join(","));\n`,
      "utf8"
    );

    const bridge = syncRuntimeShim(dataDir, { cliPath: fakeCli });
    const meta = readRuntimeMetadata(dataDir);
    expect(meta?.cliPath).toBe(fakeCli);
    expect(fs.existsSync(bridge.shimPath)).toBe(true);

    const out = execFileSync(
      process.execPath,
      [path.join(dataDir, "bin", "awa-bridge.mjs"), "hello", "world"],
      { encoding: "utf8" }
    ).trim();
    expect(out).toBe("SHIM_OK:hello,world");
  });
});

describe("thin plugin lifecycle (AGY & Codex)", () => {
  it("installs, detects outdated/installed states, and safely uninstalls AGY plugin while preserving data", () => {
    const dataDir = makeTempDir("awa-plugin-agy-");
    const targetAgyDir = path.join(dataDir, "agy-target");
    const store = new SessionStore(dataDir);
    const now = new Date().toISOString();
    store.save({
      id: "sess-keep",
      agent: "codex",
      cwd: dataDir,
      lastMode: "run",
      createdAt: now,
      updatedAt: now,
    });

    // Ensure dist/cli.js exists (from build) or create a stub only if missing
    const pkg = getPackageInfo();
    expect(fs.existsSync(pkg.cliPath)).toBe(true);

    const before = getPluginStatus("agy", { dataDir, agyPluginDir: targetAgyDir });
    expect(before.state).toBe("not_installed");

    const installed = installPlugin("agy", { dataDir, agyPluginDir: targetAgyDir });
    expect(installed.status.state).toBe("installed");
    expect(installed.status.usesStableShim).toBe(true);

    const originalMcp = fs.readFileSync(path.join(targetAgyDir, "mcp_config.json"));
    // Simulate legacy mcp_config pointing directly to repo dist/cli.js -> should mark outdated
    fs.writeFileSync(
      path.join(targetAgyDir, "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "another-work-agent-bridge": { command: process.execPath, args: [pkg.cliPath, "mcp"] },
        },
      }),
      "utf8"
    );
    const outdated = getPluginStatus("agy", { dataDir, agyPluginDir: targetAgyDir });
    expect(outdated.state).toBe("outdated");
    expect(outdated.usesStableShim).toBe(false);

    fs.writeFileSync(path.join(targetAgyDir, "mcp_config.json"), originalMcp);
    const uninstalled = uninstallPlugin("agy", { dataDir, agyPluginDir: targetAgyDir });
    expect(uninstalled.status.state).toBe("not_installed");
    // Local session data must remain intact
    expect(store.get("sess-keep")?.id).toBe("sess-keep");
  });

  it("installs and uninstalls Codex plugin against a mock codex binary in isolated CODEX_HOME", () => {
    const dataDir = makeTempDir("awa-plugin-codex-");
    const codexHome = path.join(dataDir, "codex-home");
    const logFile = path.join(dataDir, "mock-codex.log");
    const mockCodex =
      process.platform === "win32"
        ? path.join(dataDir, "mock-codex.cmd")
        : path.join(dataDir, "mock-codex.sh");

    if (process.platform === "win32") {
      fs.writeFileSync(mockCodex, `@echo off\r\necho %CODEX_HOME% %*>>"${logFile}"\r\nexit /b 0\r\n`, "utf8");
    } else {
      fs.writeFileSync(mockCodex, `#!/usr/bin/env sh\necho "$CODEX_HOME" "$@" >> "${logFile}"\nexit 0\n`, "utf8");
      fs.chmodSync(mockCodex, 0o755);
    }

    saveConfig({ codexBin: mockCodex, codexHome }, dataDir);

    const origCodexBinEnv = process.env.AWA_CODEX_BIN;
    const origCodexHomeEnv = process.env.CODEX_HOME;
    try {
      delete process.env.AWA_CODEX_BIN;
      delete process.env.CODEX_HOME;

      const before = getPluginStatus("codex", { dataDir });
      expect(before.state).toBe("not_installed");
      expect(before.cliAvailable).toBe(true);

      const installed = installPlugin("codex", { dataDir });
      expect(installed.status.state).toBe("installed");
      expect(installed.status.usesStableShim).toBe(true);
      expect(fs.existsSync(path.join(codexHome, "agents", "awa.toml"))).toBe(true);

      const logContent = fs.readFileSync(logFile, "utf8");
      expect(logContent).toContain(codexHome);
      expect(logContent).toContain("plugin marketplace add");
      expect(logContent).toContain("plugin add another-work-agent@another-work-agent");

      const uninstalled = uninstallPlugin("codex", { dataDir });
      expect(uninstalled.status.state).toBe("not_installed");
      expect(fs.existsSync(path.join(codexHome, "agents", "awa.toml"))).toBe(false);
    } finally {
      if (origCodexBinEnv !== undefined) process.env.AWA_CODEX_BIN = origCodexBinEnv;
      else delete process.env.AWA_CODEX_BIN;
      if (origCodexHomeEnv !== undefined) process.env.CODEX_HOME = origCodexHomeEnv;
      else delete process.env.CODEX_HOME;
    }
  });
});

describe("RunTracker (lightweight background agent monitor)", () => {
  it("tracks running/finished runs, reconciles dead PIDs to orphaned, and prunes old records", () => {
    const dataDir = makeTempDir("awa-runs-");
    const tracker = new RunTracker(dataDir);

    const active = tracker.start({
      mode: "run",
      agent: "codex",
      originAgent: "agy",
      cwd: dataDir,
      summary: "Implement feature A",
    });
    tracker.setPid(active.id, process.pid);

    const dead = tracker.start({
      mode: "run",
      agent: "agy",
      originAgent: "codex",
      cwd: dataDir,
      summary: "Crashed run",
      hostPid: 99999999,
    });
    tracker.setPid(dead.id, 99999999);

    const list1 = tracker.list(30);
    const activeFound = list1.find((r) => r.id === active.id);
    const deadFound = list1.find((r) => r.id === dead.id);
    expect(activeFound?.status).toBe("running");
    expect(deadFound?.status).toBe("orphaned");
    // Running records sort first
    expect(list1[0].id).toBe(active.id);

    tracker.finish(active.id, {
      status: "done",
      exitCode: 0,
      sessionId: "sess-123",
      outputSummary: "All tests passed.",
    });

    // Create 35 finished runs -> should auto-prune to 30
    for (let i = 0; i < 35; i++) {
      const r = tracker.start({
        mode: "run",
        agent: "codex",
        cwd: dataDir,
        summary: `Batch task ${i}`,
      });
      tracker.finish(r.id, { status: "done", exitCode: 0 });
    }
    expect(tracker.list(100).length).toBe(30);

    const cleared = tracker.clearFinished();
    expect(cleared).toBe(30);
    expect(tracker.list(30)).toHaveLength(0);
  });
});

describe("Interactive Setup TUI wizard (awa setup)", () => {
  it("keeps shortcuts opt-in and installs the selected plugin", async () => {
    const dataDir = makeTempDir("awa-setup-test-");
    updatePath(dataDir, "agyPluginDir", path.join(dataDir, "agy-plugin"));
    const items = buildSetupItems(dataDir);
    expect(items.map(i => i.id)).toEqual(expect.arrayContaining(["install-agy", "install-codex", "command"]));
    expect(items.filter(i => !i.id.startsWith("install-")).every(i => !i.checked)).toBe(true);
    const res = await runSetupWizard({ dataDir, selectedIds: ["install-agy"] });
    expect(res.outcomes).toEqual([expect.objectContaining({ id: "install-agy", ok: true })]);
    expect(getPluginStatus("agy", { dataDir }).state).toBe("installed");
    expect(fs.existsSync(path.join(dataDir, "setup.json"))).toBe(true);
    expect(() => updatePath(dataDir, "codexHome", "./unsafe")).toThrow();
    expect(updatePath(dataDir, "agyBin", "test-agy").agyBin).toBe("test-agy");
    expect(updatePath(dataDir, "agyBin", "").agyBin).toBeUndefined();
  });
});
