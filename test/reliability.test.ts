import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerAdapter } from "../src/adapters/registry.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { detectAgy, detectCodex, snapshot, snapshotAgy } from "../src/adapters/session-detection.js";
import { runtimeContext, saveConfig, syncRuntimeShim } from "../src/config.js";
import { installPlugin, uninstallPlugin } from "../src/plugins.js";
import { RunTracker, STARTUP_TIMEOUT_MS } from "../src/runs.js";
import { SessionStore } from "../src/store.js";
import { runTuiTaskWrapper } from "../src/tui/runner.js";
import { getUiDaemonStatePath, stopUiDaemon } from "../src/ui/daemon.js";

let root: string;
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const c = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "awa-reliability-"));
  for (const key of ["AWA_AGY_BIN", "AWA_CODEX_BIN", "CODEX_HOME", "AWA_AGY_PLUGIN_DIR"]) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("refuses an unrelated directory and never recursively deletes extra or edited files", () => {
  const dir = path.join(root, "plugin");
  const options = { dataDir: root, agyPluginDir: dir };
  fs.mkdirSync(dir);
  const extra = path.join(dir, "notes.md");
  fs.writeFileSync(extra, "keep");
  expect(() => uninstallPlugin("agy", options)).toThrow();
  expect(() => installPlugin("agy", options)).toThrow();
  expect(fs.readFileSync(extra, "utf8")).toBe("keep");
  fs.unlinkSync(extra);
  installPlugin("agy", options);
  fs.writeFileSync(extra, "keep");
  const skill = path.join(dir, "skills", "awa-run", "SKILL.md");
  fs.writeFileSync(skill, "edited");
  const marker = path.join(dir, ".awa-install.json");
  const receipt = JSON.parse(fs.readFileSync(marker, "utf8"));
  receipt.files["notes.md"] = "irrelevant";
  fs.writeFileSync(marker, JSON.stringify(receipt));
  uninstallPlugin("agy", options);
  expect(fs.readFileSync(extra, "utf8")).toBe("keep");
  expect(fs.readFileSync(skill, "utf8")).toBe("edited");
  expect(fs.existsSync(path.join(dir, "plugin.json"))).toBe(false);
});

it("migrates a previously installed AWA plugin before allowing removal", () => {
  const dir = path.join(root, "legacy");
  const opts = { dataDir: root, agyPluginDir: dir };
  installPlugin("agy", opts);
  fs.unlinkSync(path.join(dir, ".awa-install.json"));
  expect(() => uninstallPlugin("agy", opts)).toThrow(/安装清单/);
  installPlugin("agy", opts);
  uninstallPlugin("agy", opts);
  expect(fs.existsSync(dir)).toBe(false);
});

it.each(["unauthorized", "wrong pid", "shutdown denied"])("rejects daemon stop on %s and never signals the PID", async reason => {
  const statePath = getUiDaemonStatePath(root);
  const state = { pid: 4321, port: 9876, token: "test", url: "http://127.0.0.1:9876" };
  fs.writeFileSync(statePath, JSON.stringify(state));
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const fetch = vi.fn(async (url: string) => {
    if (reason === "unauthorized" || url.endsWith("shutdown")) return new Response(null, { status: 401 });
    return Response.json({ ok: true, port: state.port, pid: reason === "wrong pid" ? 123 : state.pid });
  });
  vi.stubGlobal("fetch", fetch);
  expect((await stopUiDaemon(root)).stopped).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(reason === "shutdown denied" ? 2 : 1);
  expect(kill.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
  expect(fs.existsSync(statePath)).toBe(true);
});

it("uses the bridge's own data directory and respects explicit CLI overrides", () => {
  const custom = path.join(root, "custom");
  syncRuntimeShim(custom, { cliPath: path.resolve("dist/awa.mjs") });
  const shim = path.join(custom, "bin", "awa-bridge.mjs");
  const status = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [shim, "status", "--json", ...args],
    { encoding: "utf8", env: { ...process.env, AWA_DATA_DIR: root } }));
  expect(status().dataDir).toBe(custom);
  expect(status("--data-dir", root).dataDir).toBe(root);
});

it("filters existing, unrelated, stale, non-interactive and ambiguous Codex sessions", () => {
  const file = (id: string, cwd: string, source = "cli", time = Date.now()) => {
    fs.writeFileSync(path.join(root, id + ".jsonl"), JSON.stringify({
      type: "session_meta", payload: { id, cwd, source, timestamp: new Date(time).toISOString() },
    }) + "\n");
  };
  file(a, root);
  const before = snapshot(root, ".jsonl");
  file(a, root);
  file(b, root, "cli", 1);
  file(c, path.join(root, "other"));
  expect(detectCodex(root, before, root)).toBeUndefined();
  file(b, root, "exec");
  expect(detectCodex(root, before, root)).toBeUndefined();
  file(b, root);
  expect(detectCodex(root, before, root)).toBe(b);
  file(c, root);
  expect(detectCodex(root, before, root)).toBeUndefined();
});

it("requires a new AGY database and a unique matching history entry", () => {
  const dir = path.join(root, "conversations");
  fs.mkdirSync(dir);
  const add = (id: string, workspace: string) => {
    fs.writeFileSync(path.join(dir, id + ".db"), "");
    fs.appendFileSync(path.join(root, "history.jsonl"), JSON.stringify({
      conversationId: id, workspace, timestamp: Date.now(),
    }) + "\n");
  };
  add(a, root);
  const before = snapshotAgy(root);
  add(a, root);
  add(b, path.join(root, "other"));
  expect(detectAgy(root, before, root)).toBeUndefined();
  add(c, root);
  expect(detectAgy(root, before, root)).toBe(c);
  add(b, root);
  expect(detectAgy(root, before, root)).toBeUndefined();
});

it("shows all active runs, including pending launches, and expires abandoned requests", () => {
  const tracker = new RunTracker(root);
  const input = { mode: "tui" as const, agent: "agy", summary: "launch", cwd: root };
  const pending = tracker.start(input);
  for (let i = 0; i < 31; i++) tracker.setPid(tracker.start(input).id, process.pid);
  tracker.finish(tracker.start(input).id, { status: "done" });
  expect(tracker.list(1)).toHaveLength(33);
  expect(tracker.clearFinished()).toBe(1);
  expect(tracker.get(pending.id)?.status).toBe("starting");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + STARTUP_TIMEOUT_MS + 1000);
  expect(tracker.list().filter(r => r.status === "running")).toHaveLength(31);
  expect(tracker.get(pending.id)?.status).toBe("failed");
});

it("isolates concurrent launch specs and cleans long prompts after a failed TUI spawn", async () => {
  const store = new SessionStore(root);
  const tracker = new RunTracker(root);
  saveConfig({ agyBin: path.join(root, "missing-executable") }, root);
  expect(runtimeContext(root).agyBin).toContain("missing-executable");
  const launch = (prompt: string) => {
    const run = tracker.start({ agent: "agy", cwd: root, mode: "tui", summary: "test" });
    store.writeTuiLaunchSpec({ runId: run.id, recordId: "shared", cwd: root, agent: "agy", sessionId: a, prompt });
    return run.id;
  };
  const first = launch("x".repeat(1300));
  const second = launch("second");
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await runTuiTaskWrapper(first, root)).toBe(1);
  expect(tracker.get(first)?.status).toBe("failed");
  expect(store.readTuiLaunchSpec(second)?.prompt).toBe("second");
  expect(fs.readdirSync(store.tmpDir)).toEqual(["tui-launch-" + second + ".json"]);
});

it("sweeps only expired AWA temporary files and leaves live tasks alone", () => {
  const store = new SessionStore(root);
  const tracker = new RunTracker(root);
  const run = tracker.start({ agent: "agy", cwd: root, mode: "tui", summary: "live" });
  tracker.setPid(run.id, process.pid);
  const live = store.writeTransientPromptFile(run.id, "test");
  const expired = store.writeTransientPromptFile("run-agy-20260101120000-aabbcc", "test");
  const other = store.writeTransientPromptFile("personal", "test");
  for (const file of [live, expired, other]) fs.utimesSync(file, 1, 1);
  store.cleanupExpired(tracker);
  expect(fs.existsSync(expired)).toBe(false);
  expect(fs.existsSync(other)).toBe(true);
  expect(fs.existsSync(live)).toBe(true);
});

it("records a successful simulated TUI session but skips concurrent launches in the same project", async () => {
  const store = new SessionStore(root);
  const tracker = new RunTracker(root);
  const home = path.join(root, "codex");
  saveConfig({ codexHome: home }, root);
  const dir = path.join(home, "sessions");
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(root, "session.cjs");
  fs.writeFileSync(script, [
    "const id = process.argv[2];",
    "const payload = { id, cwd: process.cwd(), source: 'cli', timestamp: new Date().toISOString() };",
    "const file = require('path').join(process.env.CODEX_HOME,'sessions',id+'.jsonl');",
    "require('fs').writeFileSync(file, JSON.stringify({type:'session_meta',payload}));",
  ].join("\n"));
  class FakeTui extends CodexAdapter {
    override buildTuiCommand(params: { cwd: string; prompt?: string }) {
      return { ...super.buildTuiCommand(params), command: process.execPath, args: [script, params.prompt!] };
    }
  }
  const agent = "fake-tui";
  registerAdapter(agent, ctx => new FakeTui(ctx));
  const start = (prompt: string) => {
    const now = new Date().toISOString();
    const run = tracker.start({ agent, cwd: root, mode: "tui", summary: prompt });
    store.save({ id: prompt, agent, cwd: root, lastMode: "tui", createdAt: now, updatedAt: now });
    store.writeTuiLaunchSpec({ agent, cwd: root, prompt, recordId: prompt, runId: run.id });
    return run.id;
  };
  expect(await runTuiTaskWrapper(start(a), root)).toBe(0);
  expect(store.get(a)?.sessionId).toBe(a);
  const left = start(b);
  const right = start(c);
  expect(await runTuiTaskWrapper(left, root)).toBe(0);
  expect(await runTuiTaskWrapper(right, root)).toBe(0);
  expect(store.get(b)?.sessionId).toBeUndefined();
  expect(store.get(c)?.sessionId).toBeUndefined();
  expect(fs.readdirSync(store.tmpDir)).toEqual([]);
});
