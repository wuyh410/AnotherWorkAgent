import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { getAdapter, listRegisteredAgents, registerAdapter } from "../src/adapters/registry.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { saveConfig } from "../src/config.js";
import { RunTracker } from "../src/runs.js";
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
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("MCP server (minimal 4-tool relay)", () => {
  it("exposes awa_run, awa_tui, awa_sessions, and awa_ui, dynamically lists agents, and manages Web UI daemon", async () => {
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
      expect(toolNames).toEqual(["awa_run", "awa_sessions", "awa_tui", "awa_ui"]);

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

      // Test awa_ui status -> open (no browser) -> reuse -> stop
      const uiBefore = JSON.parse(
        ((await client.callTool({ name: "awa_ui", arguments: { action: "status" } })).content as Array<{ text: string }>)[0].text
      );
      expect(uiBefore.running).toBe(false);

      const uiOpen1 = JSON.parse(
        (
          (await client.callTool({
            name: "awa_ui",
            arguments: { action: "open", openBrowser: false },
          })).content as Array<{ text: string }>
        )[0].text
      );
      expect(uiOpen1.running).toBe(true);
      expect(uiOpen1.alreadyRunning).toBe(false);
      expect(uiOpen1.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=/);

      const uiOpen2 = JSON.parse(
        (
          (await client.callTool({
            name: "awa_ui",
            arguments: { action: "open", openBrowser: false },
          })).content as Array<{ text: string }>
        )[0].text
      );
      expect(uiOpen2.alreadyRunning).toBe(true);
      expect(uiOpen2.pid).toBe(uiOpen1.pid);

      const uiStop = JSON.parse(
        ((await client.callTool({ name: "awa_ui", arguments: { action: "stop" } })).content as Array<{ text: string }>)[0].text
      );
      expect(uiStop.stopped).toBe(true);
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

describe("plugin bundle contracts (universal awa subagent + 3 manual commands)", () => {
  const commands = ["awa-run", "awa-tui", "awa-ui"];

  it("ships universal awa.md subagent and 3 manual-only skills in AGY plugin", () => {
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

  it("ships universal awa.toml subagent and 3 manual-only skills with SVG icons in Codex plugin", () => {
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
