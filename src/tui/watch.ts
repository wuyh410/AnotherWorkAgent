import { getPackageInfo } from "../config.js";
import { RunTracker } from "../runs.js";
import { counts, duration, formatSnapshot, labels, route, snapshot, type Task } from "../status.js";
import { column, fit, showScreen, style, wrap, type Screen } from "./screen.js";

function taskRow(task: Task, cols: number): string {
  const elapsed = duration(task.elapsedSeconds);
  const status = column(labels[task.status], 6);
  const fixed = status + "  " + elapsed + "  ";
  if (cols < 64) return fit(fixed + route(task) + "  " + task.project + "  " + task.summary, cols);
  const projectWidth = Math.min(28, Math.floor(cols / 4));
  return fit(fixed + column(route(task), 16) + "  " + column(task.project, projectWidth)
    + "  " + column(task.mode, 3) + "  " + task.summary, cols);
}

function details(task: Task, cols: number): string[] {
  const lines = [
    route(task) + "  ·  " + task.mode + "  ·  " + labels[task.status] + "  " + duration(task.elapsedSeconds),
    "工作目录  " + task.cwd,
    "开始时间  " + new Date(task.startedAt).toLocaleString(),
    "进程 PID  " + (task.pid ?? "—"),
    "会话 ID   " + (task.sessionId || "—"),
    "运行 ID   " + task.id,
    "任务摘要  " + task.summary,
    "输出摘要  " + (task.outputSummary || "—"),
  ];
  return lines.flatMap(line => wrap(line, cols));
}

export function watchScreen(tracker: RunTracker): Screen<boolean> {
  const version = getPackageInfo().version;
  let tasks: Task[] = [];
  let selected = 0, offset = 0, scroll = 0;
  let detail: Task | undefined;
  return {
    refreshMs: 1000,
    input(_, key) {
      if (key.name === "q") return true;
      if (key.name === "escape") {
        if (!detail) return true;
        detail = undefined;
      }
      if (key.name === "return" && !detail) {
        detail = tasks[selected];
        scroll = 0;
      }
      const delta = key.name === "up" ? -1 : key.name === "down" ? 1 : 0;
      if (detail) scroll += delta;
      else selected = Math.max(0, Math.min(tasks.length - 1, selected + delta));
      // R and other non-navigation keys also trigger an immediate refresh.
    },
    draw(cols, rows) {
      const view = snapshot(tracker, true);
      const previous = tasks[selected]?.id;
      tasks = [...view.activeRuns, ...view.recentRuns];
      const index = tasks.findIndex(t => t.id === previous);
      selected = index < 0 ? 0 : index;
      const title = cols >= 65 ? " AWA  /  Another Work Agent  v" + version : " AWA";
      const top = [
        style.title(fit(title + "   " + new Date().toLocaleTimeString("zh-CN", { hour12: false }), cols)),
        fit(" " + counts(view) + "     全部项目", cols),
      ];
      const height = rows - top.length - 1;
      if (detail) {
        detail = tasks.find(t => t.id === detail?.id);
        if (detail) {
          const content = details(detail, cols);
          scroll = Math.max(0, Math.min(scroll, content.length - height));
          return [...top, ...content.slice(scroll, scroll + height),
            style.dim(fit(" ↑↓ 滚动    Esc 返回    Q 退出", cols))];
        }
      }
      const lines: string[] = [];
      let cursor = 0;
      for (const [i, task] of tasks.entries()) {
        if (i === 0 && view.activeRunsCount) lines.push(style.dim(" 当前任务"));
        if (i === view.activeRunsCount) lines.push(style.dim(" 最近结束"));
        const row = (i === selected ? "› " : "  ") + taskRow(task, cols - 2);
        if (i === selected) cursor = lines.length;
        lines.push(i === selected ? style.selected(row) : row);
      }
      if (!tasks.length) lines.push("", fit(" 暂无任务，等待新的 AWA 调用…", cols));
      offset = Math.max(0, Math.min(offset, cursor, lines.length - height), cursor - height + 1);
      const position = tasks.length ? (selected + 1) + "/" + tasks.length + "  " : "";
      return [...top, ...lines.slice(offset, offset + height),
        style.dim(fit(" " + position + "↑↓ 选择    Enter 详情    R 刷新    Q 退出", cols))];
    },
  };
}

export async function watch(dataDir?: string): Promise<void> {
  const tracker = new RunTracker(dataDir);
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(formatSnapshot(snapshot(tracker, true)));
    return;
  }
  await showScreen(watchScreen(tracker));
}
