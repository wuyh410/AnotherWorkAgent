import fs from "node:fs";
import path from "node:path";
import {
  type AwaConfig, getPackageInfo, loadConfig, resolveDataDir, runtimeContext, saveConfig, syncRuntimeShim,
} from "./config.js";
import { getAllPluginStatuses, installPlugin, uninstallPlugin, type PluginHostId } from "./plugins.js";
import { Shortcuts, type Entry, type EntryState } from "./shortcuts.js";
import { fit, showScreen, style } from "./tui/screen.js";
import { watch } from "./tui/watch.js";

export type SetupItemId = "install-agy" | "install-codex" | Entry;
export interface SetupItem {
  id: SetupItemId;
  label: string;
  hint: string;
  checked: boolean;
}

export interface SetupWizardOptions {
  dataDir?: string;
  yes?: boolean;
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
}

const entryLabels = {
  monitor: process.platform === "win32" ? "开始菜单 · AWA Monitor" : "应用菜单 · AWA Monitor",
  command: process.platform === "win32" ? "终端命令 awa · 用户 PATH" : "终端命令 awa · ~/.local/bin",
};
const stateLabels: Record<EntryState, string> = {
  enabled: "已启用", disabled: "未启用", conflict: "已占用，保留原入口", unsupported: "当前环境不支持",
};
const paths: Record<keyof AwaConfig, string> = {
  agyBin: "AGY 可执行文件", codexBin: "Codex 可执行文件",
  agyPluginDir: "AGY 插件目录", codexHome: "CODEX_HOME",
};
const envKeys = {
  agyBin: "AWA_AGY_BIN", codexBin: "AWA_CODEX_BIN", agyPluginDir: "AWA_AGY_PLUGIN_DIR", codexHome: "CODEX_HOME",
};

export function buildSetupItems(dataDir?: string): SetupItem[] {
  const items: SetupItem[] = getAllPluginStatuses({ dataDir }).map(p => ({
    id: p.host === "agy" ? "install-agy" : "install-codex",
    label: "安装 / 更新 " + p.displayName,
    hint: (p.cliAvailable ? "CLI 已就绪" : "未检测到 CLI") + " · " + p.details,
    checked: p.cliAvailable || (p.host === "agy" && p.state !== "not_installed"),
  }));
  for (const id of ["monitor", "command"] as const) {
    if (id === "monitor" && process.platform !== "win32" &&
        !(process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY))) continue;
    items.push({ id, label: entryLabels[id], checked: false, hint: "可选 · 仅当前用户，可在设置中撤销" });
  }
  return items;
}

interface Choice<T> {
  id: T;
  label: string;
  hint?: string;
  checked?: boolean;
}

async function menu<T>(title: string, items: Choice<T>[], checklist = false, initial = 0): Promise<T | null> {
  let cursor = initial;
  return showScreen<T>({
    draw(cols, rows) {
      const height = rows - 4;
      const offset = Math.max(0, cursor - height + 1);
      const lines = items.slice(offset, offset + height).map((item, n) => {
        const selected = n + offset === cursor;
        const prefix = checklist ? (item.checked ? "[✓] " : "[ ] ") : "";
        const line = fit((selected ? "› " : "  ") + prefix + item.label, cols);
        return selected ? style.selected(line) : line;
      });
      return [style.title(fit(title, cols)), "", ...lines,
        fit(items[cursor].hint || "", cols),
        style.dim(fit(checklist ? "↑↓ 移动  空格 勾选  Enter 安装  Q 取消" : "↑↓ 移动  Enter 选择  Esc/Q 返回", cols))];
    },
    input(_, key) {
      if (key.name === "q" || key.name === "escape") return null;
      if (key.name === "up") cursor = (cursor + items.length - 1) % items.length;
      if (key.name === "down") cursor = (cursor + 1) % items.length;
      if (checklist && key.name === "space") items[cursor].checked = !items[cursor].checked;
      if (key.name === "return") return items[cursor].id;
    },
  });
}

async function confirm(message: string): Promise<boolean> {
  return await menu(message, [{ id: false, label: "取消" }, { id: true, label: "确认" }]) === true;
}

export function updatePath(root: string, key: keyof AwaConfig, value: string): AwaConfig {
  const text = value.trim().replace(/^"(.*)"$/, "$1");
  if (text && !path.isAbsolute(text) && (key === "agyPluginDir" || key === "codexHome" || /[\\/]/.test(text))) {
    throw new Error("目录或文件路径请使用绝对路径");
  }
  return saveConfig({ ...loadConfig(root), [key]: text || undefined }, root);
}

async function editPaths(root: string) {
  const keys = Object.keys(paths) as (keyof AwaConfig)[];
  while (true) {
    const ctx = runtimeContext(root);
    const key = await menu<keyof AwaConfig | "reset">("路径配置 · " + root, [
      ...keys.map(id => ({
        id, label: paths[id] + "  " + ctx[id],
        hint: process.env[envKeys[id]] ? "环境变量 " + envKeys[id] + " 优先于配置文件" : "Enter 编辑，留空恢复默认值",
      })),
      { id: "reset", label: "恢复全部默认值" },
    ]);
    if (!key) return;
    if (key === "reset") {
      if (await confirm("清除四项自定义路径？环境变量仍然生效。")) saveConfig({}, root);
      continue;
    }
    let text = loadConfig(root)[key] || "";
    const result = await showScreen<string>({
      draw(cols) {
        let tail = text;
        while (tail && fit(tail, cols - 4) !== tail) tail = tail.slice(1);
        return [style.title(paths[key]), fit("当前生效  " + ctx[key], cols), "",
          "> " + tail + "▏", style.dim(fit("Enter 保存  Ctrl+U 清空  Esc 取消", cols))];
      },
      input(ch, press) {
        if (press.name === "escape") return null;
        if (press.name === "return") return text;
        if (press.ctrl && press.name === "u") text = "";
        else if (press.name === "backspace") text = Array.from(text).slice(0, -1).join("");
        else if (ch && !press.ctrl && !press.meta && !/[\x00-\x1f\x7f-\x9f]/.test(ch)) text += ch;
      },
    });
    if (result !== null) updatePath(root, key, result);
  }
}

async function manage(root: string, shortcuts: Shortcuts) {
  let message = "数据目录 " + root;
  let cursor = 0;
  while (true) {
    const plugins = getAllPluginStatuses({ dataDir: root });
    const entries = (["monitor", "command"] as const).flatMap(id => {
      try {
        const state = shortcuts.state(id);
        return state === "unsupported" ? [] : [{ id, label: entryLabels[id] + "  ·  " + stateLabels[state] }];
      } catch { return [{ id, label: entryLabels[id] + "  ·  无法读取" }]; }
    });
    const options: Choice<PluginHostId | Entry | "config" | "watch" | "exit">[] = [
      ...plugins.map(p => ({ id: p.host, label: p.displayName + "  ·  " + p.details + (p.cliAvailable ? "" : "  ·  未检测到 CLI") })),
      ...entries, { id: "config", label: "路径配置" }, { id: "watch", label: "打开实时看板" },
      { id: "exit", label: "退出" },
    ];
    const action = await menu("Another Work Agent  /  设置  v" + getPackageInfo().version,
      options.map(item => ({ ...item, hint: message })), false, cursor);
    if (!action || action === "exit") return;
    cursor = options.findIndex(o => o.id === action);
    message = "数据目录 " + root;
    try {
      if (action === "watch") await watch(root);
      else if (action === "config") await editPaths(root);
      else if (action === "command" || action === "monitor") {
        const enable = shortcuts.state(action) !== "enabled";
        if (await confirm((enable ? "启用 " : "撤销 ") + entryLabels[action] + "？")) {
          shortcuts.set(action, enable);
          message = entryMessage(action, enable);
        }
      } else {
        const plugin = plugins.find(p => p.host === action)!;
        const op = await menu(plugin.displayName, [
          { id: "install", label: "安装 / 更新", hint: plugin.targetDir },
          { id: "remove", label: "卸载插件", hint: plugin.targetDir },
        ]);
        if (op === "install") message = installPlugin(action, { dataDir: root }).message;
        if (op === "remove" && await confirm("确认卸载 " + plugin.displayName + " 的 AWA 插件？")) {
          message = uninstallPlugin(action, { dataDir: root }).message;
        }
      }
    } catch (err) { message = String(err); }
  }
}

function entryMessage(id: Entry, enable: boolean) {
  const hint = id !== "command" ? "" : process.platform === "win32"
    ? "（重新登录后生效）" : "（请确认 ~/.local/bin 已在 PATH 中）";
  return entryLabels[id] + (enable ? " 已启用" : " 已撤销") + hint;
}

export async function runSetupWizard(options: SetupWizardOptions = {}): Promise<SetupWizardResult> {
  const root = resolveDataDir(options.dataDir);
  const shortcuts = new Shortcuts(root);
  const interactive = !options.yes && !options.selectedIds && process.stdin.isTTY && process.stdout.isTTY;
  const marker = path.join(root, "setup.json");
  const outcomes: SetupStepOutcome[] = [];
  if (interactive && (fs.existsSync(marker) || getAllPluginStatuses({ dataDir: root }).some(p => p.state === "installed"))) {
    syncRuntimeShim(root);
    await manage(root, shortcuts);
    return { cancelled: false, outcomes };
  }
  const items = buildSetupItems(root);
  if (interactive && !(await menu("Another Work Agent  /  安装与更新", items, true))) {
    return { cancelled: true, outcomes };
  }

  syncRuntimeShim(root);
  for (const item of items) {
    const { id } = item;
    if (options.yes && (id === "command" || id === "monitor")) continue;
    if (options.selectedIds ? !options.selectedIds.includes(id) : !item.checked) continue;
    try {
      let message: string;
      if (id === "monitor" || id === "command") {
        shortcuts.set(id, true);
        message = entryMessage(id, true);
      } else {
        message = installPlugin(id === "install-agy" ? "agy" : "codex", { dataDir: root }).message;
      }
      outcomes.push({ id, ok: true, message });
      console.log("✓ " + message);
    } catch (err) {
      outcomes.push({ id, ok: false, message: String(err) });
      console.error("✗ " + String(err));
    }
  }
  fs.writeFileSync(marker, JSON.stringify({ version: getPackageInfo().version }) + "\n");
  console.log("查询 /awa-status 或 $awa-status    监控 /awa-watch 或 $awa-watch");
  console.log("终端入口 " + path.join(root, "bin", process.platform === "win32" ? "awa.cmd" : "awa") + " setup");
  return { cancelled: false, outcomes };
}
