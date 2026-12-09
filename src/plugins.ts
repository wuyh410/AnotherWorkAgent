import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { AgyAdapter } from "./adapters/agy.js";
import { CodexAdapter } from "./adapters/codex.js";
import {
  getMcpBridgeSpec,
  getPackageInfo,
  resolveAgyPluginDir,
  resolveCodexHome,
  resolveDataDir,
  syncRuntimeShim,
} from "./config.js";

export type PluginHostId = "agy" | "codex";
export type PluginStatusState = "not_installed" | "installed" | "outdated";

export interface PluginStatusInfo {
  host: PluginHostId;
  displayName: string;
  state: PluginStatusState;
  cliBinary: string;
  cliAvailable: boolean;
  targetDir: string;
  installedVersion?: string;
  bundledVersion: string;
  usesStableShim: boolean;
  details: string;
}

export interface PluginActionOptions {
  dataDir?: string;
  agyPluginDir?: string;
  codexHome?: string;
}

export interface PluginActionResult {
  host: PluginHostId;
  action: "install" | "uninstall";
  targetDir: string;
  message: string;
  status: PluginStatusInfo;
}

function copyDirRecursive(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function existsOrReparsePoint(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function isBinaryAvailable(bin: string): boolean {
  if (!bin || !bin.trim()) {
    return false;
  }
  if (bin.includes("/") || bin.includes("\\") || path.isAbsolute(bin)) {
    return existsOrReparsePoint(bin);
  }
  try {
    const locator = process.platform === "win32" ? "where.exe" : "which";
    execFileSync(locator, [bin], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

function execExternalCli(
  bin: string,
  args: string[],
  options: { ignoreErrors?: boolean; inheritStdio?: boolean } = {}
): void {
  const isWindowsBatch =
    process.platform === "win32" && /\.(cmd|bat)$/i.test(bin.trim());
  const cmd = isWindowsBatch ? "cmd.exe" : bin;
  const cmdArgs = isWindowsBatch ? ["/d", "/s", "/c", bin, ...args] : args;
  try {
    execFileSync(cmd, cmdArgs, {
      stdio: options.inheritStdio ? "inherit" : "pipe",
      windowsHide: true,
      shell: false,
    });
  } catch (err) {
    if (!options.ignoreErrors) {
      throw err;
    }
  }
}

function readJsonVersion(filePath: string): string | undefined {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

function checkUsesStableShim(mcpFilePath: string, expectedShimPath: string): boolean {
  if (!fs.existsSync(mcpFilePath)) {
    return false;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(mcpFilePath, "utf8")) as {
      mcpServers?: Record<string, { command?: string; args?: string[] }>;
    };
    const bridge = parsed.mcpServers?.["another-work-agent-bridge"];
    if (!bridge) return false;
    const norm = (p: string) => path.resolve(p).replace(/\\/g, "/").toLowerCase();
    const expected = norm(expectedShimPath);
    if (bridge.command && norm(bridge.command) === expected) {
      return true;
    }
    if (Array.isArray(bridge.args) && bridge.args.some((a) => norm(a) === expected)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function resolveCliBin(host: PluginHostId, dataDir?: string): string {
  const prev = process.env.AWA_DATA_DIR;
  if (dataDir) {
    process.env.AWA_DATA_DIR = resolveDataDir(dataDir);
  }
  try {
    return host === "agy" ? new AgyAdapter().resolveBinary() : new CodexAdapter().resolveBinary();
  } finally {
    if (dataDir) {
      if (prev === undefined) delete process.env.AWA_DATA_DIR;
      else process.env.AWA_DATA_DIR = prev;
    }
  }
}

export function getPluginStatus(host: PluginHostId, opts: PluginActionOptions = {}): PluginStatusInfo {
  const pkg = getPackageInfo();
  const dataRoot = resolveDataDir(opts.dataDir);
  const bridge = getMcpBridgeSpec(dataRoot);
  const cliBinary = resolveCliBin(host, dataRoot);
  const cliAvailable = isBinaryAvailable(cliBinary);

  if (host === "agy") {
    const targetDir = resolveAgyPluginDir(dataRoot, opts.agyPluginDir);
    const manifestPath = path.join(targetDir, "plugin.json");
    const mcpPath = path.join(targetDir, "mcp_config.json");
    const installedVersion = readJsonVersion(manifestPath);
    const usesStableShim = checkUsesStableShim(mcpPath, bridge.shimPath);

    let state: PluginStatusState = "not_installed";
    let details = "尚未安装 AGY 薄插件";
    if (installedVersion) {
      if (installedVersion === pkg.version && usesStableShim) {
        state = "installed";
        details = `已安装 v${installedVersion}（已绑定稳定垫片）`;
      } else {
        state = "outdated";
        details = !usesStableShim
          ? `已安装 v${installedVersion}，仍使用旧版路径绑定，建议点击更新`
          : `已安装 v${installedVersion}，可更新至 v${pkg.version}`;
      }
    }

    return {
      host: "agy",
      displayName: "Antigravity (AGY)",
      state,
      cliBinary,
      cliAvailable,
      targetDir,
      installedVersion,
      bundledVersion: pkg.version,
      usesStableShim,
      details,
    };
  }

  // Codex
  const codexHome = resolveCodexHome(dataRoot, opts.codexHome);
  const marketplaceRoot = path.join(dataRoot, "codex-marketplace");
  const stagedPluginDir = path.join(marketplaceRoot, "plugins", "another-work-agent");
  const manifestPath = path.join(stagedPluginDir, ".codex-plugin", "plugin.json");
  const mcpPath = path.join(stagedPluginDir, ".mcp.json");
  const awaAgentPath = path.join(codexHome, "agents", "awa.toml");

  const installedVersion = readJsonVersion(manifestPath);
  const hasAgent = fs.existsSync(awaAgentPath);
  const usesStableShim = checkUsesStableShim(mcpPath, bridge.shimPath);

  let state: PluginStatusState = "not_installed";
  let details = "尚未安装 Codex 薄插件";
  if (installedVersion && hasAgent) {
    if (installedVersion === pkg.version && usesStableShim) {
      state = "installed";
      details = `已安装 v${installedVersion}（已绑定稳定垫片）`;
    } else {
      state = "outdated";
      details = !usesStableShim
        ? `已安装 v${installedVersion}，仍使用旧版路径绑定，建议点击更新`
        : `已安装 v${installedVersion}，可更新至 v${pkg.version}`;
    }
  } else if (installedVersion || hasAgent) {
    state = "outdated";
    details = "插件文件不完整，建议重新安装修复";
  }

  return {
    host: "codex",
    displayName: "OpenAI Codex CLI",
    state,
    cliBinary,
    cliAvailable,
    targetDir: codexHome,
    installedVersion,
    bundledVersion: pkg.version,
    usesStableShim,
    details,
  };
}

export function getAllPluginStatuses(opts: PluginActionOptions = {}): PluginStatusInfo[] {
  return [getPluginStatus("agy", opts), getPluginStatus("codex", opts)];
}

export function installPlugin(
  host: PluginHostId,
  opts: PluginActionOptions & { inheritStdio?: boolean } = {}
): PluginActionResult {
  const pkg = getPackageInfo();
  const dataRoot = resolveDataDir(opts.dataDir);
  if (!fs.existsSync(pkg.cliPath)) {
    throw new Error(`Build output missing: ${pkg.cliPath}. Run "npm run build" first.`);
  }

  const bridge = syncRuntimeShim(dataRoot);
  const mcpPayload = {
    mcpServers: {
      "another-work-agent-bridge": {
        command: bridge.command,
        args: bridge.args,
      },
    },
  };

  if (host === "agy") {
    const srcPluginDir = path.join(pkg.pluginsDir, "agy");
    const targetDir = resolveAgyPluginDir(dataRoot, opts.agyPluginDir);

    // Sync in-place to avoid removing locked targetDir on Windows
    fs.mkdirSync(targetDir, { recursive: true });
    const staleEntries = [
      path.join(targetDir, "hooks.json"),
      path.join(targetDir, "agents", "codex.md"),
      path.join(targetDir, "skills", "codex-subagent"),
      path.join(targetDir, "skills", "codex-handoff"),
      path.join(targetDir, "skills", "awa-delegate"),
      path.join(targetDir, "skills", "awa-handoff"),
      path.join(targetDir, "skills", "awa-request-review"),
      path.join(targetDir, "skills", "awa-review"),
      path.join(targetDir, "skills", "awa-status"),
    ];
    for (const stale of staleEntries) {
      if (fs.existsSync(stale)) {
        fs.rmSync(stale, { recursive: true, force: true });
      }
    }

    copyDirRecursive(srcPluginDir, targetDir);
    fs.writeFileSync(
      path.join(targetDir, "mcp_config.json"),
      JSON.stringify(mcpPayload, null, 2) + "\n",
      "utf8"
    );

    const status = getPluginStatus("agy", opts);
    return {
      host: "agy",
      action: "install",
      targetDir,
      message: `AGY 插件 v${pkg.version} 已安装到 ${targetDir}`,
      status,
    };
  }

  // Codex installation
  const srcCodexPluginDir = path.join(pkg.pluginsDir, "codex");
  const srcAgentsDir = path.join(srcCodexPluginDir, "agents");
  const codexHome = resolveCodexHome(dataRoot, opts.codexHome);
  const targetSkillsDir = path.join(codexHome, "skills");
  const targetAgentsDir = path.join(codexHome, "agents");
  const marketplaceRoot = path.join(dataRoot, "codex-marketplace");
  const stagedPluginDir = path.join(marketplaceRoot, "plugins", "another-work-agent");
  const codexBin = resolveCliBin("codex", dataRoot);

  if (!isBinaryAvailable(codexBin)) {
    throw new Error(
      `未找到 Codex CLI（当前路径: ${codexBin}）。请先安装 Codex CLI 或在配置中填写正确的 codex 路径。`
    );
  }

  if (fs.existsSync(marketplaceRoot)) {
    fs.rmSync(marketplaceRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(marketplaceRoot, ".agents", "plugins"), { recursive: true });
  copyDirRecursive(srcCodexPluginDir, stagedPluginDir);

  fs.writeFileSync(
    path.join(stagedPluginDir, ".mcp.json"),
    JSON.stringify(mcpPayload, null, 2) + "\n",
    "utf8"
  );

  const marketplaceManifest = {
    name: "another-work-agent",
    interface: {
      displayName: "Another Work Agent",
    },
    plugins: [
      {
        name: "another-work-agent",
        source: {
          source: "local",
          path: "./plugins/another-work-agent",
        },
        policy: {
          installation: "AVAILABLE",
          authentication: "ON_INSTALL",
        },
        category: "Developer Tools",
      },
    ],
  };
  fs.writeFileSync(
    path.join(marketplaceRoot, ".agents", "plugins", "marketplace.json"),
    JSON.stringify(marketplaceManifest, null, 2) + "\n",
    "utf8"
  );

  // Clean legacy loose skills / old agent TOMLs / duplicate MCP entries
  for (const looseSkill of [
    "awa-delegate",
    "awa-handoff",
    "awa-request-review",
    "awa-status",
    "awa-run",
    "awa-tui",
    "awa-review",
  ]) {
    const p = path.join(targetSkillsDir, looseSkill);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
    }
  }
  const oldAgyAgent = path.join(targetAgentsDir, "agy.toml");
  if (fs.existsSync(oldAgyAgent)) {
    fs.rmSync(oldAgyAgent, { force: true });
  }

  execExternalCli(codexBin, ["mcp", "remove", "another-work-agent-bridge"], { ignoreErrors: true });
  execExternalCli(codexBin, ["plugin", "remove", "another-work-agent@another-work-agent"], {
    ignoreErrors: true,
  });
  execExternalCli(codexBin, ["plugin", "marketplace", "remove", "another-work-agent"], {
    ignoreErrors: true,
  });

  execExternalCli(codexBin, ["plugin", "marketplace", "add", marketplaceRoot], {
    inheritStdio: opts.inheritStdio,
  });
  execExternalCli(codexBin, ["plugin", "add", "another-work-agent@another-work-agent"], {
    inheritStdio: opts.inheritStdio,
  });

  fs.mkdirSync(targetAgentsDir, { recursive: true });
  if (fs.existsSync(srcAgentsDir)) {
    for (const entry of fs.readdirSync(srcAgentsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".toml")) {
        fs.copyFileSync(path.join(srcAgentsDir, entry.name), path.join(targetAgentsDir, entry.name));
      }
    }
  }

  const status = getPluginStatus("codex", opts);
  return {
    host: "codex",
    action: "install",
    targetDir: codexHome,
    message: `Codex 插件 v${pkg.version} 已安装到 ${codexHome}`,
    status,
  };
}

function removeDirBestEffort(targetDir: string): void {
  if (!fs.existsSync(targetDir)) {
    return;
  }
  try {
    fs.rmSync(targetDir, { recursive: true, force: true });
    return;
  } catch {
    // On Windows, a running host IDE may hold an open watcher handle on a subdirectory.
    // Recursively remove all files and unlocked subdirectories so the plugin is cleanly disabled.
  }
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    const full = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      removeDirBestEffort(full);
    } else {
      try {
        fs.rmSync(full, { force: true });
      } catch {
        // ignore locked file
      }
    }
  }
  try {
    fs.rmdirSync(targetDir);
  } catch {
    // directory handle still held by running host
  }
}

export function uninstallPlugin(
  host: PluginHostId,
  opts: PluginActionOptions = {}
): PluginActionResult {
  const dataRoot = resolveDataDir(opts.dataDir);

  if (host === "agy") {
    const targetDir = resolveAgyPluginDir(dataRoot, opts.agyPluginDir);
    removeDirBestEffort(targetDir);
    const status = getPluginStatus("agy", opts);
    return {
      host: "agy",
      action: "uninstall",
      targetDir,
      message: `已卸载 AGY 插件（${targetDir}），本地会话与配置已保留`,
      status,
    };
  }

  // Codex uninstall
  const codexHome = resolveCodexHome(dataRoot, opts.codexHome);
  const marketplaceRoot = path.join(dataRoot, "codex-marketplace");
  const awaAgentPath = path.join(codexHome, "agents", "awa.toml");
  const codexBin = resolveCliBin("codex", dataRoot);

  if (isBinaryAvailable(codexBin)) {
    execExternalCli(codexBin, ["plugin", "remove", "another-work-agent@another-work-agent"], {
      ignoreErrors: true,
    });
    execExternalCli(codexBin, ["plugin", "marketplace", "remove", "another-work-agent"], {
      ignoreErrors: true,
    });
  }

  if (fs.existsSync(awaAgentPath)) {
    fs.rmSync(awaAgentPath, { force: true });
  }
  if (fs.existsSync(marketplaceRoot)) {
    fs.rmSync(marketplaceRoot, { recursive: true, force: true });
  }

  const status = getPluginStatus("codex", opts);
  return {
    host: "codex",
    action: "uninstall",
    targetDir: codexHome,
    message: `已卸载 Codex 插件（${codexHome}），本地会话与配置已保留`,
    status,
  };
}
