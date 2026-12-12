import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAdapter, listRegisteredAgents, registerAdapter } from "../src/adapters/registry.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { saveConfig } from "../src/config.js";
import { RunTracker } from "../src/runs.js";
import * as launcher from "../src/tui/launcher.js";
import { createMcpServer } from "../src/mcp/server.js";
import { SessionStore } from "../src/store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("MCP server (minimal 5-tool relay)", () => {
  it("reports tasks across projects and launches a monitor only on explicit request", async () => {
    const dataDir = makeTempDir("awa-mcp-data-");
    const workspaceDir = makeTempDir("awa-mcp-ws-");
    const store = new SessionStore(dataDir);

    const now = new Date().toISOString();
    store.save({
      id: "codex-demo-1",
      agent: "codex",
      cwd: workspaceDir,
      sessionId: "0194b1e0-0000-7000-8000-000000000001",
      originAgent: "agy",
      originSessionId: "conv-xyz",
      label: "Demo run",
      lastMode: "run",
      createdAt: now,
      updatedAt: now,
    });

    const server = createMcpServer(dataDir);
    const client = new Client({ name: "test-client", version: "0.4.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const listedTools = await client.listTools();
      const toolNames = listedTools.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual(["awa_run", "awa_sessions", "awa_status", "awa_tui", "awa_watch"]);

      const sessionsRes = await client.callTool({
        name: "awa_sessions",
        arguments: { cwd: workspaceDir },
      });
      const sessionsJson = JSON.parse((sessionsRes.content as Array<{ text: string }>)[0].text);
      expect(sessionsJson.count).toBe(1);
      expect(sessionsJson.sessions[0].originSessionId).toBe("conv-xyz");
      const availableNames = (sessionsJson.availableAgents as Array<{ name: string }>).map(
        (a) => a.name
      );
      expect(availableNames).toEqual(expect.arrayContaining(["codex", "agy"]));

      const launch = vi.spyOn(launcher, "launchWatchWindow").mockResolvedValue({
        terminal: "tmux", commandPreview: "mock",
      });
      async function call(name: string, args = {}) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBeFalsy();
        return JSON.parse((result.content as Array<{ text: string }>)[0].text);
      }
      const tracker = new RunTracker(dataDir);
      const input = { mode: "run" as const, agent: "codex", originAgent: "agy",
        cwd: workspaceDir, summary: "Review tests", sessionId: "private" };
      const run = tracker.start(input);
      tracker.setPid(run.id, process.pid);
      tracker.start({ ...input, mode: "tui", cwd: dataDir });
      for (let i = 0; i < 6; i++) {
        tracker.finish(tracker.start(input).id, { status: "done", outputSummary: "private" });
      }
      const status = await call("awa_status");
      expect(status).toMatchObject({ runningCount: 1, startingCount: 1, activeRunsCount: 2, recentRuns: [] });
      expect(status.activeRuns).toContainEqual(expect.objectContaining({
        id: run.id, agent: "codex", originAgent: "agy", project: path.basename(workspaceDir),
        summary: input.summary, elapsedSeconds: expect.any(Number),
      }));
      const recent = await call("awa_status", { recent: true });
      expect(recent.recentRuns).toHaveLength(5);
      expect(JSON.stringify(recent)).not.toMatch(/private|"pid"|"cwd"/);
      expect(launch).not.toHaveBeenCalled();
      expect(await call("awa_watch")).toEqual({ requested: true, terminal: "tmux" });
      expect(launch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ dataDir }));
      expect(tracker.list().length).toBe(8);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("throws a clear error listing available agents when an unknown agent is requested", () => {
    const registered = listRegisteredAgents().map((a) => a.name);
    expect(registered).toEqual(expect.arrayContaining(["codex", "agy"]));
    expect(() => getAdapter("nonexistent-cli")).toThrow(/Available registered agents:.*codex/);
  });
});

describe("plugin bundle contracts (universal awa subagent + 4 manual commands)", () => {
  const commands = ["awa-run", "awa-tui", "awa-status", "awa-watch"];

  it("uses the same name, summary, version and logo in both plugin lists", () => {
    const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), "utf8");
    const pkg = JSON.parse(read("package.json"));
    const agy = JSON.parse(read("plugins/agy/plugin.json"));
    const codex = JSON.parse(read("plugins/codex/.codex-plugin/plugin.json"));
    for (const manifest of [agy, codex]) {
      expect(manifest.version).toBe(pkg.version);
      expect(manifest.description).toBe(pkg.plugin.description);
    }
    expect(agy.displayName).toBe(pkg.plugin.displayName);
    expect(codex.interface.displayName).toBe(pkg.plugin.displayName);
    expect(codex.interface.shortDescription).toBe(pkg.plugin.description);
    expect(read(path.join("plugins/agy", agy.logo)))
      .toBe(read(path.join("plugins/codex", codex.interface.logo)));
  });

  it("ships universal awa.md subagent and 4 manual-only skills in AGY plugin", () => {
    for (const cmd of commands) {
      const skillPath = path.join(repoRoot, "plugins", "agy", "skills", cmd, "SKILL.md");
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf8")).toContain("disable-model-invocation: true");
    }
    expect(fs.existsSync(path.join(repoRoot, "plugins", "agy", "skills", "awa-review"))).toBe(false);

    const awaAgentPath = path.join(repoRoot, "plugins", "agy", "agents", "awa.md");
    expect(fs.existsSync(awaAgentPath)).toBe(true);
    const agentText = fs.readFileSync(awaAgentPath, "utf8");
    expect(agentText).toContain("name: awa");
    expect(agentText).toContain("subagent: true");
    expect(agentText).toContain("mainAgent: false");
  });

  it("ships universal awa.toml subagent and 4 manual-only skills with SVG icons in Codex plugin", () => {
    for (const cmd of commands) {
      const skillPath = path.join(repoRoot, "plugins", "codex", "skills", cmd, "SKILL.md");
      const policyPath = path.join(
        repoRoot,
        "plugins",
        "codex",
        "skills",
        cmd,
        "agents",
        "openai.yaml"
      );
      const iconPath = path.join(repoRoot, "plugins", "codex", "skills", cmd, "assets", `${cmd}.svg`);
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.existsSync(policyPath)).toBe(true);
      expect(fs.existsSync(iconPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf8")).toContain("disable-model-invocation: true");
      expect(fs.readFileSync(policyPath, "utf8")).toContain("allow_implicit_invocation: false");
    }
    expect(fs.existsSync(path.join(repoRoot, "plugins", "codex", "skills", "awa-review"))).toBe(
      false
    );

    const awaTomlPath = path.join(repoRoot, "plugins", "codex", "agents", "awa.toml");
    expect(fs.existsSync(awaTomlPath)).toBe(true);
    const toml = fs.readFileSync(awaTomlPath, "utf8");
    expect(toml).toContain('name = "awa"');
    expect(toml).toContain("awa_run");
  });
});

it("runs a local test CLI via MCP, refreshes settings and removes last-message files", async () => {
  const dataDir = makeTempDir("awa-run-integration-");
  const store = new SessionStore(dataDir);
  const tracker = new RunTracker(dataDir);
  const server = createMcpServer(dataDir);
  const client = new Client({ name: "test-client", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const script = path.join(dataDir, "fake.cjs");
    fs.writeFileSync(script, [
      "const fs = require('fs');",
      "const input = fs.readFileSync(0, 'utf8');",
      "fs.writeFileSync(process.argv[2], input + ' ' + process.env.CODEX_HOME);",
      "console.log(JSON.stringify({type:'thread.started', thread_id:'example'}));",
    ].join("\n"));
    class FakeCodex extends CodexAdapter {
      override buildHeadlessArgs(req: { cwd: string; lastMessageFile?: string }) {
        return [script, req.lastMessageFile!];
      }
      override resolveBinary() { return process.execPath; }
    }
    registerAdapter("test-codex", ctx => new FakeCodex(ctx));
    for (const name of ["one", "two"]) {
      const codexHome = path.join(dataDir, name);
      saveConfig({ codexHome }, dataDir);
      const response = await client.callTool({
        name: "awa_run",
        arguments: { agent: "test-codex", cwd: dataDir, prompt: "hello" },
      });
      expect(response.isError).toBeFalsy();
      const payload = JSON.parse((response.content as Array<{ text: string }>)[0].text);
      expect(payload.output).toBe("hello " + (process.env.CODEX_HOME || codexHome));
      expect(payload.sessionId).toBe("example");
      expect(store.get(payload.recordId)?.sessionId).toBe("example");
      expect(fs.readdirSync(store.tmpDir)).toEqual([]);
    }
    expect(tracker.list().map(item => item.status)).toEqual(["done", "done"]);
  } finally {
    await client.close();
    await server.close();
  }
});
