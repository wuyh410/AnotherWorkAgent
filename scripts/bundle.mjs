import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const uiPublicDir = path.join(repoRoot, "src", "ui", "public");

const embeddedUi = {};
if (fs.existsSync(uiPublicDir)) {
  for (const entry of fs.readdirSync(uiPublicDir, { withFileTypes: true })) {
    if (entry.isFile()) {
      embeddedUi[entry.name] = fs.readFileSync(path.join(uiPublicDir, entry.name), "utf8");
    }
  }
}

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
    __AWA_EMBEDDED_UI__: JSON.stringify(embeddedUi),
  },
  logLevel: "warning",
});

if (process.platform !== "win32") {
  fs.chmodSync(outFile, 0o755);
}

const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
console.log(`[bundle] Built standalone single-file CLI: dist/awa.mjs (${sizeKb} KB, zero node_modules)`);
