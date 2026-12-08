import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findReviewCandidates, generateTaskId, getDataDir, TaskStore } from "../src/store.js";
import type { TaskRecord } from "../src/types.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awa-store-test-"));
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

describe("TaskStore", () => {
  it("defaults getDataDir to shared ~/.another-work-agent independent of PLUGIN_DATA", () => {
    const origAwa = process.env.AWA_DATA_DIR;
    const origPlugin = process.env.PLUGIN_DATA;
    try {
      delete process.env.AWA_DATA_DIR;
      process.env.PLUGIN_DATA = path.join(os.tmpdir(), "agy-private-plugin-data");
      expect(getDataDir()).toBe(path.join(os.homedir(), ".another-work-agent"));
    } finally {
      if (origAwa !== undefined) process.env.AWA_DATA_DIR = origAwa;
      else delete process.env.AWA_DATA_DIR;
      if (origPlugin !== undefined) process.env.PLUGIN_DATA = origPlugin;
      else delete process.env.PLUGIN_DATA;
    }
  });

  it("saves, updates, filters by batchId, and renders a structured Task Brief with v0.3 review commands", () => {
    const store = new TaskStore(makeTempDir());
    const taskId = generateTaskId("codex");
    const now = new Date().toISOString();

    const record: TaskRecord = {
      taskId,
      batchId: "batch-001",
      target: "codex",
      mode: "headless",
      status: "running",
      title: "Refactor auth",
      prompt: "Refactor auth middleware",
      brief: {
        title: "Refactor auth",
        goal: "Refactor auth middleware to support refresh token rotation",
        background: "Analyzed token store; decided to keep stateless JWT access tokens.",
        relevantFiles: ["src/auth/middleware.ts", "test/auth.test.ts"],
        constraints: ["Do not break existing /v1/login response shape"],
        acceptanceCriteria: ["Refresh tokens rotate on every use", "Unit tests pass"],
        verificationCommands: ["npm test"],
      },
      cwd: "C:\\workspace\\demo",
      executionCwd: "C:\\workspace\\demo",
      useWorktree: false,
      sandboxMode: "workspace-write",
      origin: {
        agent: "agy",
        conversationId: "conv-123",
        workspaceDir: "C:\\workspace\\demo",
      },
      revision: 1,
      createdAt: now,
      updatedAt: now,
      turns: [],
    };

    store.save(record);
    const loaded = store.get(taskId);
    expect(loaded?.taskId).toBe(taskId);
    expect(loaded?.batchId).toBe("batch-001");

    const updated = store.update(taskId, (cur) => ({
      ...cur,
      status: "ready_for_review",
      externalSessionId: "11111111-2222-3333-4444-555555555555",
      handbackNote: "Finished refactor",
    }));

    expect(updated.revision).toBe(2);
    expect(store.list({ batchId: "batch-001" })).toHaveLength(1);
    expect(findReviewCandidates(store, { conversationId: "conv-123" })).toHaveLength(1);

    const handoffFile = store.writeHandoffPrompt(updated);
    expect(fs.existsSync(handoffFile)).toBe(true);
    const content = fs.readFileSync(handoffFile, "utf8");
    expect(content).toContain("## Background & Prior Decisions");
    expect(content).toContain("src/auth/middleware.ts");
    expect(content).toContain("Do not break existing /v1/login response shape");
    expect(content).toContain("`npm test`");
    expect(content).toContain("$awa-review 交给 agy 验收");
    expect(content).toContain("/awa-review 从 codex 验收");
  });
});
