import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const { displayName, description } = pkg.plugin;

// Keep checked-in manifests usable by both hosts, even before packaging.
function syncManifest(relativePath, update) {
  const file = path.join(repoRoot, "plugins", relativePath);
  const original = fs.readFileSync(file, "utf8");
  const manifest = JSON.parse(original);
  Object.assign(manifest, { version: pkg.version, description });
  update(manifest);
  const next = JSON.stringify(manifest, null, 2) + "\n";
  if (next !== original.replaceAll("\r\n", "\n")) fs.writeFileSync(file, next);
}

syncManifest("agy/plugin.json", manifest => {
  manifest.displayName = displayName;
});
syncManifest("codex/.codex-plugin/plugin.json", manifest => {
  Object.assign(manifest.interface, { displayName, shortDescription: description });
});

const outFile = path.join(repoRoot, "dist", "awa.mjs");

await esbuild.build({
  entryPoints: [path.join(repoRoot, "src", "cli.ts")],
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  minifySyntax: true,
  banner: {
    js: 'import { createRequire as __awaCreateRequire } from "node:module"; const require = __awaCreateRequire(import.meta.url);',
  },
  define: {
    __AWA_BUNDLED_VERSION__: JSON.stringify(pkg.version),
  },
  logLevel: "warning",
});

if (process.platform !== "win32") {
  fs.chmodSync(outFile, 0o755);
}

const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
console.log(`[bundle] Built standalone single-file CLI: dist/awa.mjs (${sizeKb} KB, zero node_modules)`);
