import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function copyDir(src: string, dst: string): void {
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Zero-npm standalone single-file bundle (dist/awa.mjs)", () => {
  it("runs cleanly with zero node_modules, serves embedded Web UI, and installs AGY plugin", async () => {
    const bundleSrc = path.join(repoRoot, "dist", "awa.mjs");
    expect(fs.existsSync(bundleSrc)).toBe(true);

    // Copy ONLY awa.mjs + plugins/ into an isolated directory with no node_modules, no package.json, no ui/public
    const isolatedRoot = makeTempDir("awa-standalone-");
    const appDir = path.join(isolatedRoot, "app");
    const dataDir = path.join(isolatedRoot, "data");
    const agyTargetDir = path.join(isolatedRoot, "agy-installed");
    fs.mkdirSync(appDir, { recursive: true });

    const standaloneCli = path.join(appDir, "awa.mjs");
    fs.copyFileSync(bundleSrc, standaloneCli);
    copyDir(path.join(repoRoot, "plugins"), path.join(appDir, "plugins"));

    // 1. Version comes from embedded constant without package.json
    const ver = execFileSync(process.execPath, [standaloneCli, "--version"], {
      cwd: isolatedRoot,
      encoding: "utf8",
    }).trim();
    expect(ver).toBe(JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")).version);

    // 2. Sync stable shim pointing directly at isolated app/awa.mjs
    execFileSync(process.execPath, [standaloneCli, "sync", "--data-dir", dataDir], {
      cwd: isolatedRoot,
      encoding: "utf8",
    });
    const runtimeJson = JSON.parse(
      fs.readFileSync(path.join(dataDir, "runtime.json"), "utf8")
    ) as { cliPath: string };
    expect(path.resolve(runtimeJson.cliPath)).toBe(path.resolve(standaloneCli));

    // 3. Launch detached single-instance daemon from standalone bundle and verify embedded HTML/CSS/JS + plugin install
    const openRaw = execFileSync(
      process.execPath,
      [standaloneCli, "open", "--no-open", "--json", "--data-dir", dataDir],
      { cwd: isolatedRoot, encoding: "utf8" }
    );
    const daemon = JSON.parse(openRaw) as {
      pid: number;
      port: number;
      token: string;
      url: string;
    };

    try {
      const base = `http://127.0.0.1:${daemon.port}`;
      const htmlRes = await fetch(`${base}/`);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain("后台 Agent 运行状态");

      const logo = await fetch(base + "/awa-logo.svg");
      expect(logo.headers.get("content-type")).toBe("image/svg+xml");
      expect(await logo.text()).toContain("<svg");

      const cssRes = await fetch(`${base}/styles.css`);
      expect(cssRes.status).toBe(200);
      expect(await cssRes.text()).toContain("--accent");

      const jsRes = await fetch(`${base}/app.js`);
      expect(jsRes.status).toBe(200);
      expect(await jsRes.text()).toContain("X-AWA-Token");

      // Configure isolated AGY plugin target & install via Web API
      const putCfg = await fetch(`${base}/api/config`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-AWA-Token": daemon.token,
        },
        body: JSON.stringify({ agyPluginDir: agyTargetDir }),
      });
      expect(putCfg.status).toBe(200);

      const inst = await fetch(`${base}/api/plugins/agy/install`, {
        method: "POST",
        headers: { "X-AWA-Token": daemon.token },
      });
      expect(inst.status).toBe(200);
      expect(fs.existsSync(path.join(agyTargetDir, "skills", "awa-ui", "SKILL.md"))).toBe(true);
    } finally {
      execFileSync(process.execPath, [standaloneCli, "stop", "--data-dir", dataDir], {
        cwd: isolatedRoot,
        encoding: "utf8",
      });
    }
  });

  it("exports one portable bundle and preserves other files in the output directory", () => {
    const outDir = makeTempDir("awa-release-");
    fs.writeFileSync(path.join(outDir, "keep"), "keep");
    execFileSync(process.execPath, [path.join(repoRoot, "scripts", "pack-release.mjs"), "--out", outDir], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    expect(fs.existsSync(path.join(outDir, "portable", "awa.mjs"))).toBe(true);
    expect(fs.existsSync(path.join(outDir, "portable", "install.ps1"))).toBe(true);
    expect(fs.existsSync(path.join(outDir, "portable", "install.sh"))).toBe(true);
    expect(fs.existsSync(path.join(outDir, "portable", "plugins", "agy", "skills", "awa-ui", "SKILL.md"))).toBe(true);

    expect(fs.existsSync(path.join(outDir, "plugins"))).toBe(false);
    expect(fs.readFileSync(path.join(outDir, "keep"), "utf8")).toBe("keep");
    const archives = fs.readdirSync(outDir).filter(f => /\.(zip|tar\.gz)$/.test(f));
    expect(archives).toHaveLength(2);
    for (const file of archives) {
      const useUnzip = process.platform !== "win32" && file.endsWith(".zip");
      const files = execFileSync(useUnzip ? "unzip" : "tar", [useUnzip ? "-Z1" : "-tf", path.join(outDir, file)], { encoding: "utf8" });
      expect(files).toContain("portable/plugins/codex/.codex-plugin/plugin.json");
      expect(files).toContain("portable/install.ps1");
      expect(files).toContain("portable/install.sh");
    }
  });
});
