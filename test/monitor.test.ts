import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RunTracker } from "../src/runs.js";
import { duration, snapshot } from "../src/status.js";
import { column, fit, wrap } from "../src/tui/screen.js";
import { watchScreen } from "../src/tui/watch.js";
import { Shortcuts, type EntryHost } from "../src/shortcuts.js";
import { runSetupWizard } from "../src/setup-tui.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "awa monitor ")); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("handles CJK, emoji, combining marks and untrusted terminal controls", () => {
  expect(fit("任务abc", 5)).toBe("任务…");
  expect(column("中a", 5)).toBe("中a  ");
  expect(wrap("a\u0301中👩‍💻ab", 3)).toEqual(["a\u0301中", "👩‍💻a", "b"]);
  expect(fit("hello\x1b[2J\nworld", 40)).toBe("hello [2J world");
  expect(duration(3610)).toBe("1:00:10");
});

it("refreshes in place, tracks selection by id, scrolls and never stops the selected task", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const tracker = new RunTracker(root);
  const screen = watchScreen(tracker);
  const draw = (cols = 120, rows = 15) => screen.draw(cols, rows).join("\n");
  const key = (name: string) => screen.input("", { name });
  expect(screen.refreshMs).toBe(1000);
  expect(draw()).toContain("暂无任务");
  const input = { agent: "codex", originAgent: "agy", mode: "run" as const, cwd: root, summary: "排查任务" };
  const task = tracker.start({ ...input, sessionId: "session-one" });
  tracker.setPid(task.id, process.pid);
  expect(draw()).toContain("运行中");
  vi.setSystemTime(Date.now() + 5000);
  tracker.start({ ...input, summary: "another task" });
  expect(draw()).toContain("00:05");
  key("return");
  const detail = draw().replaceAll("\n", "");
  for (const value of [root, "session-one", task.id, String(process.pid), input.summary]) {
    expect(detail).toContain(value);
  }
  key("escape");
  draw();
  key("up");
  draw();
  key("return");
  expect(draw()).toContain("another task");
  key("escape");
  tracker.finish(task.id, { status: "done", outputSummary: "结束\n\x1b[2J" });
  vi.setSystemTime(Date.now() + 12000);
  expect(snapshot(tracker, true).recentRuns[0].elapsedSeconds).toBe(5);
  expect(draw()).toContain("最近结束");
  key("down");
  draw(26, 6);
  key("return");
  for (let i = 0; i < 40; i++) key("down");
  const compact = draw(26, 6);
  expect(compact.split("\n").length).toBeLessThanOrEqual(6);
  expect(compact).toContain("结束");
  expect(compact).not.toContain("\x1b[2J");
  expect(key("q")).toBe(true);
  expect(snapshot(tracker).startingCount).toBe(1);
});

function host(platform: string): EntryHost {
  let userPath = "%USERPROFILE%\\Old;Other Folder";
  return {
    platform, home: root, dataHome: root, desktop: true, searchPath: [],
    programs: () => path.join(root, "Programs"),
    createLink: (file, bridge) => fs.writeFileSync(file, bridge + " watch", { flag: "wx" }),
    userPath: () => userPath,
    changePath(old, next) { expect(old).toBe(userPath); userPath = next; },
  };
}

it.each(["win32", "linux"])("only removes owned, unmodified %s monitor entries", platform => {
  const env = host(platform);
  const shortcuts = new Shortcuts(root, env);
  const file = platform === "win32" ? path.join(env.programs(), "AWA Monitor.lnk")
    : path.join(env.dataHome, "applications", "awa-monitor.desktop");
  shortcuts.set("monitor", true);
  expect(shortcuts.state("monitor")).toBe("enabled");
  expect(fs.readFileSync(file, "utf8")).toContain(" watch");
  shortcuts.set("monitor", false);
  expect(fs.existsSync(file)).toBe(false);
  shortcuts.set("monitor", true);
  fs.writeFileSync(file, "mine");
  expect(shortcuts.state("monitor")).toBe("conflict");
  expect(() => shortcuts.set("monitor", false)).toThrow();
  expect(() => shortcuts.set("monitor", true)).toThrow();
  expect(fs.readFileSync(file, "utf8")).toBe("mine");
});

it("preserves raw Windows user PATH and entries added later", () => {
  const env = host("win32");
  const shortcuts = new Shortcuts(root, env);
  const initial = env.userPath();
  shortcuts.set("command", true);
  shortcuts.set("command", true);
  expect(env.userPath()).toBe(initial + ";" + path.join(root, "bin"));
  env.changePath(env.userPath(), env.userPath() + ";New");
  shortcuts.set("command", false);
  expect(env.userPath()).toBe(initial + ";New");
  env.changePath(env.userPath(), path.join(root, "bin"));
  expect(() => shortcuts.set("command", false)).toThrow();
});

it.each(["win32", "linux"])("refuses an existing %s command", platform => {
  const env = host(platform);
  env.searchPath = [root];
  fs.writeFileSync(path.join(root, platform === "win32" ? "awa.cmd" : "awa"), "other");
  const shortcuts = new Shortcuts(root, env);
  expect(shortcuts.state("command")).toBe("conflict");
  expect(() => shortcuts.set("command", true)).toThrow(/占用/);
});

it.skipIf(process.platform === "win32")("creates a reversible user symlink on headless Linux", () => {
  const shortcuts = new Shortcuts(root, { ...host("linux"), desktop: false });
  expect(shortcuts.state("monitor")).toBe("unsupported");
  shortcuts.set("command", true);
  const file = path.join(root, ".local", "bin", "awa");
  expect(fs.readlinkSync(file)).toBe(path.join(root, "bin", "awa"));
  shortcuts.set("command", false);
  expect(fs.lstatSync(file, { throwIfNoEntry: false })).toBeUndefined();
});

it("never enables optional entries during unattended setup", async () => {
  vi.stubEnv("AWA_AGY_BIN", process.execPath);
  vi.stubEnv("AWA_AGY_PLUGIN_DIR", path.join(root, "agy-plugin"));
  vi.stubEnv("AWA_CODEX_BIN", path.join(root, "missing"));
  vi.stubEnv("CODEX_HOME", path.join(root, "codex"));
  const set = vi.spyOn(Shortcuts.prototype, "set").mockImplementation(() => {});
  const result = await runSetupWizard({ dataDir: root, yes: true });
  expect(result.outcomes.map(item => item.id)).toEqual(["install-agy"]);
  expect(set).not.toHaveBeenCalled();
});
