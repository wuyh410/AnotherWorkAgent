import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it("installs the extracted portable archive from a separate working directory", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "awa-install-"));
  try {
    const windows = process.platform === "win32";
    const data = path.join(tmp, "custom data");
    const out = path.join(tmp, "packages");
    const options = { stdio: "pipe" as const, cwd: tmp, encoding: "utf8" as const, env: {
      ...process.env, AWA_INSTALL_SOURCE: "", AWA_DATA_DIR: path.join(tmp, "fallback"),
    }};
    execFileSync(process.execPath, [path.resolve("scripts/pack-release.mjs"), "--out", out], options);
    const archive = fs.readdirSync(out).find(name => name.endsWith(windows ? ".zip" : ".tar.gz"))!;
    execFileSync("tar", ["-xf", path.join(out, archive)], options);
    const dir = path.join(tmp, "portable");
    function install() {
      if (windows) {
        execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
          path.join(dir, "install.ps1"), "-DataDir", data, "-NoSetup"], options);
      } else {
        execFileSync("sh", [path.join(dir, "install.sh"), "--data-dir", data, "--no-setup"], options);
      }
    }
    const runtime = path.join(data, "app", "awa.mjs");
    const legacy = path.join(data, "ui-daemon.json");
    fs.mkdirSync(path.dirname(runtime), { recursive: true });
    const old = [
      'import fs from "node:fs"; import path from "node:path";',
      'if (process.argv[2] === "--version") console.log("0.6.0");',
      'else if (process.argv[2] === "stop" && process.argv[4] === "--data-dir") {',
      '  const state = path.join(process.argv[5], "ui-daemon.json");',
      '  if (fs.readFileSync(state, "utf8") !== "verified") process.exit(1);',
      '  fs.unlinkSync(state);',
      '} else process.exit(2);',
    ].join("\n");
    fs.writeFileSync(runtime, old);
    fs.writeFileSync(legacy, "unverified");
    const config = path.join(data, "config.json");
    fs.writeFileSync(config, "{}");
    expect(install).toThrow(/shutdown failed/);
    expect(fs.readFileSync(runtime, "utf8")).toBe(old);
    fs.writeFileSync(legacy, "verified");
    install();
    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.readFileSync(config, "utf8")).toBe("{}");
    expect(fs.existsSync(path.join(data, "app", "plugins", "codex", ".codex-plugin", "plugin.json"))).toBe(true);
    const status = windows
      ? execFileSync("cmd.exe", ["/d", "/c", "awa.cmd", "status", "--json"], { ...options, cwd: path.join(data, "bin") })
      : execFileSync(path.join(data, "bin", "awa"), ["status", "--json"], options);
    // Windows can report the same directory via a short (8.3) name or its full path.
    expect(fs.realpathSync.native(JSON.parse(status).dataDir)).toBe(fs.realpathSync.native(data));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}, 30000);
