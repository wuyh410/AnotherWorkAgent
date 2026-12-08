import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateRecordId, getDataDir, SessionStore } from "../src/store.js";
import type { SessionRecord } from "../src/types.js";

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

describe("SessionStore", () => {
  it("defaults getDataDir to shared ~/.another-work-agent independent of PLUGIN_DATA", () => {
    const origAwa = process.env.AWA_DATA_DIR;
    const origPlugin = process.env.PLUGIN_DATA;
    try {
      delete process.env.AWA_DATA_DIR;
      process.env.PLUGIN_DATA = path.join(os.tmpdir(), "private-plugin-data");
      expect(getDataDir()).toBe(path.join(os.homedir(), ".another-work-agent"));
    } finally {
      if (origAwa !== undefined) process.env.AWA_DATA_DIR = origAwa;
      else delete process.env.AWA_DATA_DIR;
      if (origPlugin !== undefined) process.env.PLUGIN_DATA = origPlugin;
      else delete process.env.PLUGIN_DATA;
    }
  });

  it("saves, looks up by sessionId, filters by agent/cwd, and stores transient TUI launch specs", () => {
    const store = new SessionStore(makeTempDir());
    const id = generateRecordId("codex");
    const now = new Date().toISOString();

    const record: SessionRecord = {
      id,
      agent: "codex",
      cwd: "C:\\workspace\\demo",
      sessionId: "11111111-2222-3333-4444-555555555555",
      originAgent: "agy",
      originSessionId: "conv-123",
      label: "Refactor auth",
      lastMode: "run",
      createdAt: now,
      updatedAt: now,
    };

    store.save(record);
    expect(store.get(id)?.originSessionId).toBe("conv-123");
    expect(store.findBySessionId("codex", "11111111-2222-3333-4444-555555555555")?.id).toBe(id);
    expect(store.list({ agent: "codex", cwd: "C:\\workspace\\demo" })).toHaveLength(1);
    expect(store.list({ agent: "agy" })).toHaveLength(0);

    store.writeTuiLaunchSpec({
      recordId: id,
      agent: "codex",
      cwd: "C:\\workspace\\demo",
      prompt: "Continue in TUI",
      originAgent: "agy",
      originSessionId: "conv-123",
    });
    const spec = store.readTuiLaunchSpec(id);
    expect(spec?.prompt).toBe("Continue in TUI");
    expect(spec?.originSessionId).toBe("conv-123");
  });
});
