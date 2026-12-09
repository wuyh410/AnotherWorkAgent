import readline from "node:readline";
import { getPackageInfo, resolveDataDir, syncRuntimeShim } from "./config.js";
import { getAllPluginStatuses, installPlugin, type PluginStatusInfo } from "./plugins.js";
import { ensureUiDaemon } from "./ui/daemon.js";

export type SetupItemId = "install-agy" | "install-codex" | "start-ui";

export interface SetupItem {
  id: SetupItemId;
  label: string;
  hint: string;
  checked: boolean;
}

export interface SetupWizardOptions {
  dataDir?: string;
  yes?: boolean;
  openBrowser?: boolean;
  selectedIds?: SetupItemId[];
}

export interface SetupStepOutcome {
  id: SetupItemId;
  ok: boolean;
  message: string;
}

export interface SetupWizardResult {
  cancelled: boolean;
  outcomes: SetupStepOutcome[];
  uiUrl?: string;
}

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  hideCursor: "\x1b[?25l",
  showCursor: "\x1b[?25h",
};

export function hasDesktopDisplay(): boolean {
  if (process.platform === "win32" || process.platform === "darwin") {
    return true;
  }
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

function formatPluginHint(p: PluginStatusInfo): string {
  const cliPart = p.cliAvailable ? `CLI 已就绪` : `未检测到 ${p.host} CLI`;
  if (p.state === "installed") {
    return `${cliPart} · 已安装 v${p.installedVersion}（重新同步）`;
  }
  if (p.state === "outdated") {
    return `${cliPart} · 建议更新至 v${p.bundledVersion}`;
  }
  return `${cliPart} · 未安装`;
}

export function buildSetupItems(dataDir?: string): SetupItem[] {
  const dataRoot = resolveDataDir(dataDir);
  const plugins = getAllPluginStatuses({ dataDir: dataRoot });
  const agy = plugins.find((p) => p.host === "agy")!;
  const codex = plugins.find((p) => p.host === "codex")!;
  const desktop = hasDesktopDisplay();

  return [
    {
      id: "install-agy",
      label: "安装 / 更新 AGY 薄插件（含 /awa-run, /awa-tui, /awa-ui）",
      hint: formatPluginHint(agy),
      checked: agy.cliAvailable || agy.state !== "not_installed",
    },
    {
      id: "install-codex",
      label: "安装 / 更新 Codex 薄插件（含 $awa-run, $awa-tui, $awa-ui）",
      hint: formatPluginHint(codex),
      checked: codex.cliAvailable,
    },
    {
      id: "start-ui",
      label: desktop
        ? "启动后台单实例 Web 控制台并打开浏览器"
        : "启动后台单实例 Web 控制台（无桌面环境，输出链接）",
      hint: desktop
        ? "无黑框后台静默运行，随时可用 /awa-ui 或 awa open 唤出"
        : "SSH 环境可通过端口转发访问，随时可用 awa stop 停止",
      checked: desktop,
    },
  ];
}

async function promptChecklistTui(
  items: SetupItem[],
  version: string,
  dataDir: string
): Promise<SetupItem[] | null> {
  return await new Promise<SetupItem[] | null>((resolve) => {
    let cursor = 0;
    let renderedLines = 0;

    const render = () => {
      if (renderedLines > 0) {
        process.stdout.write(`\x1b[${renderedLines}A\x1b[J`);
      }

      const lines: string[] = [
        `${ANSI.bold}${ANSI.cyan}┌─ AnotherWorkAgent v${version} 安装与管理向导 ─┐${ANSI.reset}`,
        `${ANSI.dim}  数据目录: ${dataDir}${ANSI.reset}`,
        "",
      ];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const focused = i === cursor;
        const pointer = focused ? `${ANSI.cyan}❯${ANSI.reset}` : " ";
        const box = item.checked
          ? `${ANSI.green}[✓]${ANSI.reset}`
          : `${ANSI.dim}[ ]${ANSI.reset}`;
        const label = focused ? `${ANSI.bold}${item.label}${ANSI.reset}` : item.label;
        lines.push(`  ${pointer} ${box} ${label}`);
        lines.push(`        ${ANSI.dim}${item.hint}${ANSI.reset}`);
      }

      lines.push("");
      lines.push(
        `${ANSI.dim}  操作: ↑/↓ 移动  Space 勾选/取消  A 全选/取消  Enter 开始执行  Q 退出${ANSI.reset}`
      );

      const output = lines.join("\n") + "\n";
      renderedLines = lines.length;
      process.stdout.write(output);
    };

    const cleanup = () => {
      process.stdin.off("keypress", onKeypress);
      try {
        if (process.stdin.isTTY) {
          process.stdin.setRawMode(false);
        }
      } catch {
        // ignore
      }
      process.stdin.pause();
      process.stdout.write(ANSI.showCursor);
    };

    const onKeypress = (_str: string, key: readline.Key) => {
      if (!key) return;
      if ((key.ctrl && key.name === "c") || key.name === "escape" || key.name === "q") {
        cleanup();
        resolve(null);
        return;
      }
      if (key.name === "up" || key.name === "k") {
        cursor = (cursor - 1 + items.length) % items.length;
        render();
        return;
      }
      if (key.name === "down" || key.name === "j") {
        cursor = (cursor + 1) % items.length;
        render();
        return;
      }
      if (key.name === "space") {
        items[cursor].checked = !items[cursor].checked;
        render();
        return;
      }
      if (key.name === "a") {
        const allChecked = items.every((item) => item.checked);
        for (const item of items) {
          item.checked = !allChecked;
        }
        render();
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        cleanup();
        resolve(items);
      }
    };

    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdout.write(ANSI.hideCursor);
    render();
    process.stdin.on("keypress", onKeypress);
  });
}

export async function runSetupWizard(
  options: SetupWizardOptions = {}
): Promise<SetupWizardResult> {
  const pkg = getPackageInfo();
  const dataRoot = resolveDataDir(options.dataDir);
  const items = buildSetupItems(dataRoot);

  if (options.selectedIds) {
    const selectedSet = new Set(options.selectedIds);
    for (const item of items) {
      item.checked = selectedSet.has(item.id);
    }
  }

  let chosen: SetupItem[] | null = items;
  const interactive = !options.yes && !options.selectedIds && Boolean(process.stdin.isTTY && process.stdout.isTTY);

  if (interactive) {
    chosen = await promptChecklistTui(items, pkg.version, dataRoot);
    if (!chosen) {
      console.log("\n已取消配置，可随时运行 `awa setup` 再次打开向导。");
      return { cancelled: true, outcomes: [] };
    }
  } else if (!options.yes && !options.selectedIds) {
    console.log(
      `[AnotherWorkAgent] 非交互终端，按自动探测结果执行默认配置（可用 awa install / awa open 单独操作）。`
    );
  }

  const selected = chosen.filter((i) => i.checked);
  const outcomes: SetupStepOutcome[] = [];
  let uiUrl: string | undefined;

  console.log("");
  const bridge = syncRuntimeShim(dataRoot);
  console.log(`${ANSI.green}✓${ANSI.reset} 稳定入口垫片已就绪: ${bridge.shimPath}`);

  if (selected.length === 0) {
    console.log(`${ANSI.yellow}!${ANSI.reset} 未勾选任何操作项，已完成退出。`);
    return { cancelled: false, outcomes };
  }

  for (const item of selected) {
    if (item.id === "install-agy") {
      try {
        const res = installPlugin("agy", { dataDir: dataRoot });
        console.log(`${ANSI.green}✓${ANSI.reset} ${res.message}`);
        outcomes.push({ id: item.id, ok: true, message: res.message });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`${ANSI.red}✗${ANSI.reset} AGY 插件安装失败: ${msg}`);
        outcomes.push({ id: item.id, ok: false, message: msg });
      }
    } else if (item.id === "install-codex") {
      try {
        const res = installPlugin("codex", { dataDir: dataRoot, inheritStdio: false });
        console.log(`${ANSI.green}✓${ANSI.reset} ${res.message}`);
        outcomes.push({ id: item.id, ok: true, message: res.message });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`${ANSI.red}✗${ANSI.reset} Codex 插件安装失败: ${msg}`);
        outcomes.push({ id: item.id, ok: false, message: msg });
      }
    } else if (item.id === "start-ui") {
      try {
        const openBrowser = options.openBrowser ?? hasDesktopDisplay();
        const daemon = await ensureUiDaemon({
          dataDir: dataRoot,
          openBrowser,
        });
        uiUrl = daemon.url;
        const suffix = daemon.alreadyRunning ? "（已复用后台实例）" : "（后台静默启动）";
        const msg = `Web 控制台已就绪 ${suffix}: ${daemon.url}`;
        console.log(`${ANSI.green}✓${ANSI.reset} ${msg}`);
        outcomes.push({ id: item.id, ok: true, message: msg });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`${ANSI.red}✗${ANSI.reset} 启动 Web 控制台失败: ${msg}`);
        outcomes.push({ id: item.id, ok: false, message: msg });
      }
    }
  }

  console.log("");
  console.log(`${ANSI.bold}常用快捷方式：${ANSI.reset}`);
  console.log(`  • 在 AGY 对话中唤出/关闭控制台   : ${ANSI.cyan}/awa-ui${ANSI.reset}  或  ${ANSI.cyan}/awa-ui stop${ANSI.reset}`);
  console.log(`  • 在 Codex 对话中唤出/关闭控制台 : ${ANSI.cyan}$awa-ui${ANSI.reset}  或  ${ANSI.cyan}$awa-ui stop${ANSI.reset}`);
  console.log(`  • 终端随时唤出 / 停止 / 重新配置 : ${ANSI.cyan}awa open${ANSI.reset}  |  ${ANSI.cyan}awa stop${ANSI.reset}  |  ${ANSI.cyan}awa setup${ANSI.reset}`);

  return { cancelled: false, outcomes, uiUrl };
}
