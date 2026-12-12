import path from "node:path";
import type { RunRecord, RunStatus, RunTracker } from "./runs.js";

export const labels: Record<RunStatus, string> = {
  starting: "启动中", running: "运行中", done: "已完成",
  failed: "失败", timed_out: "超时", orphaned: "已中断",
};

export function elapsed(run: RunRecord, now: number): number {
  const ms = (run.finishedAt ? Date.parse(run.finishedAt) : now) - Date.parse(run.startedAt);
  return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
}

export function duration(seconds: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ":" : "") + pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60);
}

// CLI output can contain terminal control codes or embedded newlines.
export function clean(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ");
}

export function snapshot(tracker: RunTracker, recent = false, now = Date.now()) {
  const runs = tracker.list(5);
  const active = runs.filter(r => r.status === "starting" || r.status === "running");
  const startingCount = active.filter(r => r.status === "starting").length;
  const finished = recent ? runs.slice(active.length) : [];
  const describe = (run: RunRecord) => ({
    ...run,
    project: path.basename(run.cwd) || run.cwd,
    elapsedSeconds: elapsed(run, now),
  });
  return {
    activeRunsCount: active.length,
    runningCount: active.length - startingCount,
    startingCount,
    activeRuns: active.map(describe),
    recentRuns: finished.map(describe),
  };
}

export type Snapshot = ReturnType<typeof snapshot>;
export type Task = Snapshot["activeRuns"][number];

export function route(run: RunRecord): string {
  return (run.originAgent ? run.originAgent + " → " : "") + run.agent;
}

export function counts(view: Snapshot): string {
  return view.runningCount + " 运行中  ·  " + view.startingCount + " 启动中";
}

export function formatSnapshot(view: Snapshot): string {
  const row = (r: Task) => clean([labels[r.status], route(r), r.project, r.mode,
    duration(r.elapsedSeconds), r.summary].join("  |  "));
  const lines = ["AWA  ·  " + counts(view), ...view.activeRuns.map(row)];
  if (!view.activeRunsCount) lines.push("当前没有经 AWA 启动的活跃任务。");
  if (view.recentRuns.length) lines.push("", "最近结束", ...view.recentRuns.map(row));
  return lines.join("\n");
}

// Keep local-only details (output, PID, session ID) out of the chat snapshot.
export function chatSnapshot(view: Snapshot) {
  function brief(r: Task) {
    return { id: r.id, originAgent: r.originAgent, agent: r.agent, mode: r.mode,
      project: r.project, status: r.status, summary: clean(r.summary),
      startedAt: r.startedAt, elapsedSeconds: r.elapsedSeconds };
  }
  return { ...view, activeRuns: view.activeRuns.map(brief), recentRuns: view.recentRuns.map(brief) };
}
