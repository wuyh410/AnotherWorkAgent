import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function parseOutDir(argv) {
  const idx = argv.indexOf("--out");
  if (idx >= 0 && idx + 1 < argv.length) {
    return path.resolve(argv[idx + 1]);
  }
  return path.join(repoRoot, "release");
}

const bundleFile = path.join(repoRoot, "dist", "awa.mjs");
if (!fs.existsSync(bundleFile)) {
  console.error('[pack:release] Missing dist/awa.mjs. Run "npm run build" first.');
  process.exit(1);
}

const outRoot = parseOutDir(process.argv.slice(2));
const portableDir = path.join(outRoot, "portable");
const agyStandaloneDir = path.join(outRoot, "plugins", "agy-plugin");
const codexStandaloneDir = path.join(outRoot, "plugins", "codex-plugin");

if (fs.existsSync(outRoot)) {
  fs.rmSync(outRoot, { recursive: true, force: true });
}

// 1. Portable zero-npm release bundle (awa.mjs + plugins + zero-npm installers)
fs.mkdirSync(portableDir, { recursive: true });
fs.copyFileSync(bundleFile, path.join(portableDir, "awa.mjs"));
copyDir(path.join(repoRoot, "plugins"), path.join(portableDir, "plugins"));
copyDir(path.join(repoRoot, "installers"), path.join(portableDir, "installers"));
fs.copyFileSync(path.join(repoRoot, "README.md"), path.join(portableDir, "README.md"));

// 2. Standalone self-contained AGY plugin pack (embeds runtime/awa.mjs + runtime/plugins + zero-npm installers)
copyDir(path.join(repoRoot, "plugins", "agy"), agyStandaloneDir);
fs.mkdirSync(path.join(agyStandaloneDir, "runtime"), { recursive: true });
fs.copyFileSync(bundleFile, path.join(agyStandaloneDir, "runtime", "awa.mjs"));
copyDir(path.join(repoRoot, "plugins"), path.join(agyStandaloneDir, "runtime", "plugins"));
copyDir(path.join(repoRoot, "installers"), path.join(agyStandaloneDir, "runtime", "installers"));
fs.writeFileSync(
  path.join(agyStandaloneDir, "mcp_config.json"),
  JSON.stringify(
    {
      mcpServers: {
        "another-work-agent-bridge": {
          command: "node",
          args: ["${CLAUDE_PLUGIN_ROOT}/runtime/awa.mjs", "mcp"],
        },
      },
    },
    null,
    2
  ) + "\n",
  "utf8"
);

// 3. Standalone self-contained Codex plugin pack
copyDir(path.join(repoRoot, "plugins", "codex"), codexStandaloneDir);
fs.mkdirSync(path.join(codexStandaloneDir, "runtime"), { recursive: true });
fs.copyFileSync(bundleFile, path.join(codexStandaloneDir, "runtime", "awa.mjs"));
copyDir(path.join(repoRoot, "plugins"), path.join(codexStandaloneDir, "runtime", "plugins"));
copyDir(path.join(repoRoot, "installers"), path.join(codexStandaloneDir, "runtime", "installers"));
fs.writeFileSync(
  path.join(codexStandaloneDir, ".mcp.json"),
  JSON.stringify(
    {
      mcpServers: {
        "another-work-agent-bridge": {
          command: "node",
          args: ["./runtime/awa.mjs", "mcp"],
        },
      },
    },
    null,
    2
  ) + "\n",
  "utf8"
);

console.log(`[pack:release] Portable zero-npm bundle   : ${portableDir}`);
console.log(`[pack:release] Standalone AGY plugin pack : ${agyStandaloneDir}`);
console.log(`[pack:release] Standalone Codex pack      : ${codexStandaloneDir}`);
