import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDataDir } from "./store.js";

export interface AwaConfig {
  agyBin?: string;
  codexBin?: string;
  agyPluginDir?: string;
  codexHome?: string;
}

export interface RuntimeMetadata {
  version: string;
  nodePath: string;
  cliPath: string;
  packageRoot: string;
  updatedAt: string;
}

export interface McpBridgeSpec {
  command: string;
  args: string[];
  shimPath: string;
  runtimePath: string;
}

export interface PackageInfo {
  name: string;
  version: string;
  packageRoot: string;
  cliPath: string;
  pluginsDir: string;
}

declare const __AWA_BUNDLED_VERSION__: string | undefined;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function getPackageInfo(): PackageInfo {
  const isSingleBundle = path.basename(__filename).toLowerCase() === "awa.mjs";

  let packageRoot: string;
  let cliPath: string;
  let pluginsDir: string;

  if (isSingleBundle) {
    cliPath = __filename;
    const siblingPlugins = path.join(__dirname, "plugins");
    const parentPlugins = path.resolve(__dirname, "..", "plugins");
    if (fs.existsSync(siblingPlugins)) {
      pluginsDir = siblingPlugins;
      packageRoot = __dirname;
    } else {
      pluginsDir = parentPlugins;
      packageRoot = path.resolve(__dirname, "..");
    }
  } else {
    // Running from dist/config.js or src/config.ts (vitest)
    packageRoot = path.resolve(__dirname, "..");
    cliPath = path.join(packageRoot, "dist", "cli.js");
    pluginsDir = path.join(packageRoot, "plugins");
  }

  const pkgPath = path.join(packageRoot, "package.json");
  let name = "another-work-agent";
  let version =
    typeof __AWA_BUNDLED_VERSION__ === "string" && __AWA_BUNDLED_VERSION__.length > 0
      ? __AWA_BUNDLED_VERSION__
      : "0.7.0";

  if (fs.existsSync(pkgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        name?: string;
        version?: string;
      };
      if (parsed.name) name = parsed.name;
      if (parsed.version) version = parsed.version;
    } catch {
      // keep defaults
    }
  }

  return {
    name,
    version,
    packageRoot,
    cliPath,
    pluginsDir,
  };
}

export function resolveDataDir(explicitDataDir?: string): string {
  return explicitDataDir && explicitDataDir.trim().length > 0
    ? path.resolve(explicitDataDir.trim())
    : getDataDir();
}

export function getConfigPath(dataDir?: string): string {
  return path.join(resolveDataDir(dataDir), "config.json");
}

function sanitizeOptionalString(val: unknown): string | undefined {
  if (typeof val !== "string") {
    return undefined;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function loadConfig(dataDir?: string): AwaConfig {
  const filePath = getConfigPath(dataDir);
  if (!fs.existsSync(filePath)) {
    return {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    return {
      agyBin: sanitizeOptionalString(raw.agyBin),
      codexBin: sanitizeOptionalString(raw.codexBin),
      agyPluginDir: sanitizeOptionalString(raw.agyPluginDir),
      codexHome: sanitizeOptionalString(raw.codexHome),
    };
  } catch {
    return {};
  }
}

export function saveConfig(patch: AwaConfig, dataDir?: string): AwaConfig {
  const root = resolveDataDir(dataDir);
  fs.mkdirSync(root, { recursive: true });
  const cleaned: AwaConfig = {};
  const agyBin = sanitizeOptionalString(patch.agyBin);
  const codexBin = sanitizeOptionalString(patch.codexBin);
  const agyPluginDir = sanitizeOptionalString(patch.agyPluginDir);
  const codexHome = sanitizeOptionalString(patch.codexHome);
  if (agyBin) cleaned.agyBin = agyBin;
  if (codexBin) cleaned.codexBin = codexBin;
  if (agyPluginDir) cleaned.agyPluginDir = agyPluginDir;
  if (codexHome) cleaned.codexHome = codexHome;

  const filePath = getConfigPath(root);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(cleaned, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
  return cleaned;
}

export function resolveAgyPluginDir(dataDir?: string, explicitDir?: string, cfg = loadConfig(dataDir)): string {
  if (explicitDir && explicitDir.trim().length > 0) {
    return path.resolve(explicitDir.trim());
  }
  const envDir = sanitizeOptionalString(process.env.AWA_AGY_PLUGIN_DIR);
  if (envDir) {
    return path.resolve(envDir);
  }
  if (cfg.agyPluginDir) {
    return path.resolve(cfg.agyPluginDir);
  }
  return path.join(os.homedir(), ".gemini", "config", "plugins", "another-work-agent");
}

export function resolveCodexHome(dataDir?: string, explicitDir?: string, cfg = loadConfig(dataDir)): string {
  if (explicitDir && explicitDir.trim().length > 0) {
    return path.resolve(explicitDir.trim());
  }
  const envDir = sanitizeOptionalString(process.env.CODEX_HOME);
  if (envDir) {
    return path.resolve(envDir);
  }
  if (cfg.codexHome) {
    return path.resolve(cfg.codexHome);
  }
  return path.join(os.homedir(), ".codex");
}

export interface RuntimeContext extends PackageInfo {
  dataDir: string;
  agyPluginDir: string;
  codexHome: string;
  agyBin: string;
  codexBin: string;
}

function resolveBinary(name: string, override: string | undefined, candidates: string[]): string {
  if (override) return override;
  return (process.platform === "win32" && candidates.find(candidate => fs.existsSync(candidate))) || name;
}

// Capture one configuration per operation so long-running MCP servers see setup edits.
export function runtimeContext(dataDir?: string): RuntimeContext {
  const root = resolveDataDir(dataDir);
  const cfg = loadConfig(root);
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return {
    ...getPackageInfo(),
    dataDir: root,
    agyPluginDir: resolveAgyPluginDir(root, undefined, cfg),
    codexHome: resolveCodexHome(root, undefined, cfg),
    agyBin: resolveBinary("agy", sanitizeOptionalString(process.env.AWA_AGY_BIN) || cfg.agyBin, [
      path.join(local, "agy", "bin", "agy.exe"),
    ]),
    codexBin: resolveBinary("codex", sanitizeOptionalString(process.env.AWA_CODEX_BIN) || cfg.codexBin, [
      path.join(local, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
      path.join(os.homedir(), ".cargo", "bin", "codex.exe"),
    ]),
  };
}

const BRIDGE_MJS_SOURCE = `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const runtimeFile = path.resolve(__dirname, "..", "runtime.json");

let runtime;
try {
  runtime = JSON.parse(fs.readFileSync(runtimeFile, "utf8"));
} catch (err) {
  console.error("[AnotherWorkAgent] Failed to read runtime.json at " + runtimeFile + ": " + err.message);
  console.error('[AnotherWorkAgent] Re-run "awa install" or "awa sync" to refresh the runtime bridge.');
  process.exit(1);
}

const cliPath = runtime && typeof runtime.cliPath === "string" ? runtime.cliPath : "";
if (!cliPath || !fs.existsSync(cliPath)) {
  console.error("[AnotherWorkAgent] Bridge target CLI not found: " + (cliPath || "(empty)"));
  console.error('[AnotherWorkAgent] Re-run "awa install" or "awa sync" to refresh the runtime bridge.');
  process.exit(1);
}

process.env.AWA_DATA_DIR = path.dirname(runtimeFile);
await import(pathToFileURL(cliPath).href);
`;

function buildPosixBridgeShell(runtimePath: string, bridgeMjsPath: string): string {
  const esc = (s: string) => s.replace(/'/g, `'\\''`);
  return `#!/usr/bin/env sh
set -eu
RUNTIME_FILE='${esc(runtimePath)}'
BRIDGE_MJS='${esc(bridgeMjsPath)}'
NODE_BIN=""
if [ -f "$RUNTIME_FILE" ]; then
  SAVED_NODE=$(sed -n 's/.*"nodePath"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$RUNTIME_FILE" | head -n 1 || true)
  if [ -n "$SAVED_NODE" ] && [ -x "$SAVED_NODE" ]; then
    NODE_BIN="$SAVED_NODE"
  fi
fi
if [ -z "$NODE_BIN" ]; then
  if command -v node >/dev/null 2>&1; then
    NODE_BIN=$(command -v node)
  elif [ -x "$HOME/.volta/bin/node" ]; then
    NODE_BIN="$HOME/.volta/bin/node"
  fi
fi
if [ -z "$NODE_BIN" ]; then
  echo "[AnotherWorkAgent] Could not locate Node.js runtime. Re-run 'awa install' or add node to PATH." >&2
  exit 1
fi
exec "$NODE_BIN" "$BRIDGE_MJS" "$@"
`;
}

export function readRuntimeMetadata(dataDir?: string): RuntimeMetadata | undefined {
  const runtimePath = path.join(resolveDataDir(dataDir), "runtime.json");
  if (!fs.existsSync(runtimePath)) {
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(runtimePath, "utf8")) as RuntimeMetadata;
  } catch {
    return undefined;
  }
}

/**
 * Writes ~/.another-work-agent/runtime.json and stable bridge shim files under ~/.another-work-agent/bin/.
 * Thin plugins bind to this stable shim so upgrading the main package does not require reinstalling plugins.
 */
export function syncRuntimeShim(dataDir?: string, overrides?: { cliPath?: string; nodePath?: string }): McpBridgeSpec {
  const root = resolveDataDir(dataDir);
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir, { recursive: true });

  const pkg = getPackageInfo();
  const runtimePath = path.join(root, "runtime.json");
  const bridgeMjsPath = path.join(binDir, "awa-bridge.mjs");
  const posixShimPath = path.join(binDir, "awa-bridge");

  const nodePath = overrides?.nodePath || process.execPath;
  const cliPath = overrides?.cliPath || pkg.cliPath;

  const metadata: RuntimeMetadata = {
    version: pkg.version,
    nodePath,
    cliPath,
    packageRoot: pkg.packageRoot,
    updatedAt: new Date().toISOString(),
  };

  const tmpRuntime = `${runtimePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpRuntime, JSON.stringify(metadata, null, 2) + "\n", "utf8");
  fs.renameSync(tmpRuntime, runtimePath);

  fs.writeFileSync(bridgeMjsPath, BRIDGE_MJS_SOURCE, "utf8");

  if (process.platform === "win32") {
    const cmdPath = path.join(binDir, "awa.cmd");
    fs.writeFileSync(
      cmdPath,
      `@echo off\r\n"${nodePath}" "${bridgeMjsPath}" %*\r\n`,
      "utf8"
    );
  } else {
    const posixShell = buildPosixBridgeShell(runtimePath, bridgeMjsPath);
    fs.writeFileSync(posixShimPath, posixShell, "utf8");
    fs.chmodSync(posixShimPath, 0o755);
    const awaBinPath = path.join(binDir, "awa");
    fs.writeFileSync(awaBinPath, posixShell, "utf8");
    fs.chmodSync(awaBinPath, 0o755);
    fs.chmodSync(bridgeMjsPath, 0o755);
  }

  return getMcpBridgeSpec(root, nodePath);
}

export function getMcpBridgeSpec(dataDir?: string, explicitNodePath?: string): McpBridgeSpec {
  const root = resolveDataDir(dataDir);
  const runtimePath = path.join(root, "runtime.json");
  const bridgeMjsPath = path.join(root, "bin", "awa-bridge.mjs");
  const posixShimPath = path.join(root, "bin", "awa-bridge");

  if (process.platform === "win32") {
    const nodePath = explicitNodePath || readRuntimeMetadata(root)?.nodePath || process.execPath;
    return {
      command: nodePath,
      args: [bridgeMjsPath, "mcp"],
      shimPath: bridgeMjsPath,
      runtimePath,
    };
  }

  return {
    command: posixShimPath,
    args: ["mcp"],
    shimPath: posixShimPath,
    runtimePath,
  };
}
