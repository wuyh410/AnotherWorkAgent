import readline from "node:readline";
import { clean } from "../status.js";

const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });

function width(char: string): number {
  if (/^\p{Mark}/u.test(char)) return 0;
  return /^[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\ufe0f/u.test(char) ? 2 : 1;
}

export function wrap(text: string, columns: number, truncate = false): string[] {
  const lines: string[] = [];
  let line = "", cells = 0, previous = "";
  for (const { segment } of graphemes.segment(clean(text))) {
    const size = width(segment);
    if (cells + size > columns) {
      if (truncate) return [(cells === columns ? previous : line) + "…"];
      lines.push(line);
      line = "";
      cells = 0;
    }
    previous = line;
    line += segment;
    cells += size;
  }
  return [...lines, line];
}

export function fit(text: string, cols: number): string {
  return wrap(text, cols, true)[0];
}

export function column(text: string, cols: number): string {
  const clipped = fit(text, cols);
  let used = 0;
  for (const { segment } of graphemes.segment(clipped)) used += width(segment);
  return clipped + " ".repeat(Math.max(0, cols - used));
}

export const style = {
  title: (s: string) => "\x1b[1;36m" + s + "\x1b[0m",
  dim: (s: string) => "\x1b[2m" + s + "\x1b[0m",
  selected: (s: string) => "\x1b[7m" + s + "\x1b[0m",
};

export interface Screen<T> {
  draw: (cols: number, rows: number) => string[];
  input: (text: string, key: readline.Key) => T | null | undefined;
  refreshMs?: number;
}

/** One foreground terminal owner at a time. Always restore the previous terminal state. */
export async function showScreen<T>(screen: Screen<T>): Promise<T | null> {
  const input = process.stdin, output = process.stdout;
  const raw = !!input.isRaw;
  const paused = input.isPaused();
  const tooSmall = () => (output.columns || 80) < 25 || (output.rows || 24) < 6;
  let timer: NodeJS.Timeout | undefined;
  let finish: (value: T | null) => void;
  let fail: (err: unknown) => void;
  const result = new Promise<T | null>((resolve, reject) => { finish = resolve; fail = reject; });
  const quit = () => finish(null);
  const render = () => {
    try {
      const cols = Math.max(1, (output.columns || 80) - 1);
      const rows = Math.max(1, output.rows || 24);
      const lines = tooSmall() ? [fit("请放大终端 · Q 退出", cols)]
        : screen.draw(cols, rows).slice(0, rows);
      output.write("\x1b[H" + lines.join("\x1b[K\r\n") + "\x1b[K\x1b[J");
    } catch (err) { fail(err); }
  };
  const onKey = (text: string, key: readline.Key) => {
    if (!key) return;
    if (key.ctrl && (key.name === "c" || key.name === "d")) return quit();
    if (tooSmall()) {
      if (key.name === "q" || key.name === "escape") quit();
      return;
    }
    try {
      const value = screen.input(text, key);
      if (value === undefined) render();
      else finish(value);
    } catch (err) { fail(err); }
  };
  readline.emitKeypressEvents(input);
  try {
    input.setRawMode(true);
    input.on("keypress", onKey).once("end", quit).resume();
    output.on("resize", render);
    process.once("SIGINT", quit);
    process.once("SIGTERM", quit);
    process.once("SIGHUP", quit);
    output.write("\x1b[?1049h\x1b[?25l");
    if (screen.refreshMs) timer = setInterval(render, screen.refreshMs);
    render();
    return await result;
  } finally {
    clearInterval(timer);
    input.off("keypress", onKey).off("end", quit);
    output.off("resize", render);
    process.off("SIGINT", quit).off("SIGTERM", quit).off("SIGHUP", quit);
    output.write("\x1b[0m\x1b[?25h\x1b[?1049l");
    input.setRawMode(raw);
    if (paused || !raw) input.pause();
  }
}
