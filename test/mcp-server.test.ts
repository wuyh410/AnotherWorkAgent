import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createMcpServer } from "../src/mcp/server.js";
import { TaskStore } from "../src/store.js";
import type { TaskRecord } from "../src/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSampleTask(
  overrides: Partial<TaskRecord> & { taskId: string; cwd: string }
): TaskRecord {
  const now = new Date().toISOString();
  return {
    target: "codex",
    mode: "tui",
    status: "tui_ended",
    title: "Add health endpoint",
    prompt: "Add /healthz endpoint",
    brief: {
      title: "Add health endpoint",
      goal: "Add /healthz endpoint",
      background: "Needed for readiness probe",
      relevantFiles: ["src/server.ts"],
      constraints: ["No external dependencies"],
      acceptanceCriteria: ["Returns 200 OK"],
      verificationCommands: ["npm test"],
    },
    executionCwd: overrides.cwd,
    useWorktree: false,
    sandboxMode: "workspace-write",
    origin: {
      agent: "agy",
      conversationId: "conv-xyz",
      workspaceDir: overrides.cwd,
    },
    revision: 1,
    createdAt: now,
    updatedAt: now,
    turns: [],
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("MCP server tools (v0.3)", () => {
  it("supports unambiguous review lookup, flags ambiguity when >1 open task matches, and filters by batchId", async () => {
    const dataDir = makeTempDir("awa-mcp-data-");
    const workspaceDir = makeTempDir("awa-mcp-ws-");
    const store = new TaskStore(dataDir);

    store.save(
      makeSampleTask({
        taskId: "codex-test-001",
        batchId: "batch-alpha",
        cwd: workspaceDir,
      })
    );

    const server = createMcpServer(dataDir);
    const client = new Client({ name: "test-client", version: "0.3.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const listedTools = await client.listTools();
      const toolNames = listedTools.tools.map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          "awa_delegate_task",
          "awa_resume_task",
          "awa_handoff_tui",
          "awa_collect_review",
          "awa_request_remote_review",
          "awa_complete_task",
          "awa_submit_for_review",
          "awa_list_tasks",
        ])
      );

      // Single open candidate -> resolves unambiguously
      const singleReview = await client.callTool({
        name: "awa_collect_review",
        arguments: { conversationId: "conv-xyz" },
      });
      const singleJson = JSON.parse((singleReview.content as Array<{ text: string }>)[0].text);
      expect(singleJson.found).toBe(true);
      expect(singleJson.ambiguous).toBe(false);
      expect(singleJson.task.taskId).toBe("codex-test-001");

      // Add a second open candidate in same conversation/workspace
      store.save(
        makeSampleTask({
          taskId: "codex-test-002",
          batchId: "batch-alpha",
          cwd: workspaceDir,
          title: "Add metrics endpoint",
        })
      );

      // Omitting taskId must now report ambiguous: true instead of guessing
      const ambiguousReview = await client.callTool({
        name: "awa_collect_review",
        arguments: { conversationId: "conv-xyz" },
      });
      const ambiguousJson = JSON.parse(
        (ambiguousReview.content as Array<{ text: string }>)[0].text
      );
      expect(ambiguousJson.found).toBe(false);
      expect(ambiguousJson.ambiguous).toBe(true);
      expect(ambiguousJson.candidates).toHaveLength(2);

      // Same ambiguity safety in awa_request_remote_review when taskId is omitted & !standalone
      const ambiguousRemote = await client.callTool({
        name: "awa_request_remote_review",
        arguments: { cwd: workspaceDir },
      });
      const ambiguousRemoteJson = JSON.parse(
        (ambiguousRemote.content as Array<{ text: string }>)[0].text
      );
      expect(ambiguousRemoteJson.found).toBe(false);
      expect(ambiguousRemoteJson.ambiguous).toBe(true);
      expect(ambiguousRemoteJson.candidates).toHaveLength(2);

      // Listing by batchId returns both parallel tasks
      const batchList = await client.callTool({
        name: "awa_list_tasks",
        arguments: { batchId: "batch-alpha" },
      });
      const batchListJson = JSON.parse((batchList.content as Array<{ text: string }>)[0].text);
      expect(batchListJson.count).toBe(2);

      // Explicit completion removes task from open candidates
      const completeRes = await client.callTool({
        name: "awa_complete_task",
        arguments: {
          taskId: "codex-test-001",
          verdict: "accepted",
          reviewNotes: "Verified",
        },
      });
      const completeJson = JSON.parse((completeRes.content as Array<{ text: string }>)[0].text);
      expect(completeJson.status).toBe("accepted");

      // Now only codex-test-002 remains open -> resolves unambiguously
      const resolvedAfter = await client.callTool({
        name: "awa_collect_review",
        arguments: { conversationId: "conv-xyz" },
      });
      const resolvedAfterJson = JSON.parse(
        (resolvedAfter.content as Array<{ text: string }>)[0].text
      );
      expect(resolvedAfterJson.found).toBe(true);
      expect(resolvedAfterJson.task.taskId).toBe("codex-test-002");
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("v0.3 plugin bundle manual-only & bidirectional subagent contracts", () => {
  const commands = ["awa-run", "awa-tui", "awa-review"];

  it("enforces disable-model-invocation: true on all 3 AGY skills and ships native codex subagent", () => {
    for (const cmd of commands) {
      const skillPath = path.join(repoRoot, "plugins", "agy", "skills", cmd, "SKILL.md");
      expect(fs.existsSync(skillPath)).toBe(true);
      const text = fs.readFileSync(skillPath, "utf8");
      expect(text).toContain("disable-model-invocation: true");
    }

    const codexAgentPath = path.join(repoRoot, "plugins", "agy", "agents", "codex.md");
    expect(fs.existsSync(codexAgentPath)).toBe(true);
    const agentText = fs.readFileSync(codexAgentPath, "utf8");
    expect(agentText).toContain("name: codex");
    expect(agentText).toContain("subagent: true");
    expect(agentText).toContain("mainAgent: false");
  });

  it("enforces allow_implicit_invocation: false on all 3 Codex skills and ships native agy subagent TOML", () => {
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
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.existsSync(policyPath)).toBe(true);
      expect(fs.readFileSync(skillPath, "utf8")).toContain("disable-model-invocation: true");
      expect(fs.readFileSync(policyPath, "utf8")).toContain("allow_implicit_invocation: false");
    }

    const agyAgentPath = path.join(repoRoot, "plugins", "codex", "agents", "agy.toml");
    expect(fs.existsSync(agyAgentPath)).toBe(true);
    const toml = fs.readFileSync(agyAgentPath, "utf8");
    expect(toml).toContain('name = "agy"');
    expect(toml).toContain("awa_delegate_task");
  });
});
