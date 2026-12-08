import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { getAdapter, listRegisteredAgents } from "../src/adapters/registry.js";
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

describe("MCP server (v0.4 minimal 3-tool relay)", () => {
  it("exposes exactly awa_run, awa_tui, and awa_sessions and dynamically lists registered agents", async () => {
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
      expect(toolNames).toEqual(["awa_run", "awa_sessions", "awa_tui"]);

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

describe("v0.4 plugin bundle contracts (universal awa subagent + 2 manual commands)", () => {
  const commands = ["awa-run", "awa-tui"];

  it("ships universal awa.md subagent and 2 manual-only skills in AGY plugin", () => {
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

  it("ships universal awa.toml subagent and 2 manual-only skills with SVG icons in Codex plugin", () => {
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
