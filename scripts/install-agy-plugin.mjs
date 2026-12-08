import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const srcPluginDir = path.join(repoRoot, "plugins", "agy");
const distCliPath = path.join(repoRoot, "dist", "cli.js");
const nodePath = process.execPath;

const targetPluginDir =
  process.argv[2] || path.join(os.homedir(), ".gemini", "config", "plugins", "another-work-agent");

if (!fs.existsSync(distCliPath)) {
  console.error(`[install:agy] Build output missing: ${distCliPath}. Run "npm run build" first.`);
  process.exit(1);
}

// Sync in-place (avoid removing targetPluginDir itself, which may be locked as cwd on Windows)
fs.mkdirSync(targetPluginDir, { recursive: true });
const staleEntries = [
  path.join(targetPluginDir, "hooks.json"),
  path.join(targetPluginDir, "agents", "codex.md"),
  path.join(targetPluginDir, "skills", "codex-subagent"),
  path.join(targetPluginDir, "skills", "codex-handoff"),
  path.join(targetPluginDir, "skills", "awa-delegate"),
  path.join(targetPluginDir, "skills", "awa-handoff"),
  path.join(targetPluginDir, "skills", "awa-request-review"),
  path.join(targetPluginDir, "skills", "awa-review"),
  path.join(targetPluginDir, "skills", "awa-status"),
];
for (const stale of staleEntries) {
  if (fs.existsSync(stale)) {
    fs.rmSync(stale, { recursive: true, force: true });
  }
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

copyDirRecursive(srcPluginDir, targetPluginDir);

const mcpConfig = {
  mcpServers: {
    "another-work-agent-bridge": {
      command: nodePath,
      args: [distCliPath, "mcp"],
    },
  },
};
fs.writeFileSync(
  path.join(targetPluginDir, "mcp_config.json"),
  JSON.stringify(mcpConfig, null, 2) + "\n",
  "utf8"
);

console.log(
  `[install:agy] Installed AGY plugin (v0.4: universal awa subagent + /awa-run, /awa-tui) to: ${targetPluginDir}`
);
console.log(`[install:agy] Node runtime : ${nodePath}`);
console.log(`[install:agy] Bridge CLI   : ${distCliPath}`);
