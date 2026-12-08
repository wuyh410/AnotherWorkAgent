import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const srcCodexPluginDir = path.join(repoRoot, "plugins", "codex");
const srcAgentsDir = path.join(srcCodexPluginDir, "agents");
const distCliPath = path.join(repoRoot, "dist", "cli.js");
const nodePath = process.execPath;

const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const targetSkillsDir = path.join(codexHome, "skills");
const targetAgentsDir = path.join(codexHome, "agents");

const dataRoot =
  process.env.AWA_DATA_DIR && process.env.AWA_DATA_DIR.trim().length > 0
    ? path.resolve(process.env.AWA_DATA_DIR.trim())
    : path.join(os.homedir(), ".another-work-agent");
const marketplaceRoot = path.join(dataRoot, "codex-marketplace");
const stagedPluginDir = path.join(marketplaceRoot, "plugins", "another-work-agent");

if (!fs.existsSync(distCliPath)) {
  console.error(`[install:codex] Build output missing: ${distCliPath}. Run "npm run build" first.`);
  process.exit(1);
}

function resolveCodexBin() {
  if (process.env.AWA_CODEX_BIN && process.env.AWA_CODEX_BIN.trim().length > 0) {
    return process.env.AWA_CODEX_BIN.trim();
  }
  if (process.platform === "win32") {
    const candidate = path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
      "Programs",
      "OpenAI",
      "Codex",
      "bin",
      "codex.exe"
    );
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "codex";
}

function copyDirRecursive(src, dst) {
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

function runCodexQuiet(codexBin, args) {
  try {
    execFileSync(codexBin, args, { stdio: "ignore", windowsHide: true });
  } catch {
    // ignore if entry didn't exist
  }
}

const codexBin = resolveCodexBin();

// 1. Stage a clean local Codex Marketplace bundle with resolved absolute paths in .mcp.json
if (fs.existsSync(marketplaceRoot)) {
  fs.rmSync(marketplaceRoot, { recursive: true, force: true });
}
fs.mkdirSync(path.join(marketplaceRoot, ".agents", "plugins"), { recursive: true });
copyDirRecursive(srcCodexPluginDir, stagedPluginDir);

const resolvedMcp = {
  mcpServers: {
    "another-work-agent-bridge": {
      command: nodePath,
      args: [distCliPath, "mcp"],
    },
  },
};
fs.writeFileSync(
  path.join(stagedPluginDir, ".mcp.json"),
  JSON.stringify(resolvedMcp, null, 2) + "\n",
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

// 2. Clean up any legacy loose skills, old agent TOMLs, and duplicate global MCP entries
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
runCodexQuiet(codexBin, ["mcp", "remove", "another-work-agent-bridge"]);

// 3. Re-register local marketplace and install plugin `another-work-agent@another-work-agent`
runCodexQuiet(codexBin, ["plugin", "remove", "another-work-agent@another-work-agent"]);
runCodexQuiet(codexBin, ["plugin", "marketplace", "remove", "another-work-agent"]);

execFileSync(codexBin, ["plugin", "marketplace", "add", marketplaceRoot], {
  stdio: "inherit",
  windowsHide: true,
});

execFileSync(codexBin, ["plugin", "add", "another-work-agent@another-work-agent"], {
  stdio: "inherit",
  windowsHide: true,
});

// 4. Install universal Codex custom subagent (awa.toml) into ~/.codex/agents/
fs.mkdirSync(targetAgentsDir, { recursive: true });
const installedAgents = [];
if (fs.existsSync(srcAgentsDir)) {
  for (const entry of fs.readdirSync(srcAgentsDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".toml")) {
      fs.copyFileSync(path.join(srcAgentsDir, entry.name), path.join(targetAgentsDir, entry.name));
      installedAgents.push(entry.name);
    }
  }
}

console.log(`[install:codex] Staged local marketplace : ${marketplaceRoot}`);
console.log(`[install:codex] Installed Codex plugin   : another-work-agent@another-work-agent (v0.4)`);
console.log(`[install:codex] Installed Codex subagent : ${installedAgents.join(", ")} -> ${targetAgentsDir}`);
console.log(`[install:codex] Node runtime             : ${nodePath}`);
console.log(`[install:codex] Bridge CLI               : ${distCliPath}`);
