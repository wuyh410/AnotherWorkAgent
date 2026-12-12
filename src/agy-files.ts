import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const retired = "skills/awa-ui/SKILL.md";
const marker = ".awa-install.json";
const plugin = "another-work-agent";

function hash(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function bundledFiles(root: string, prefix = ""): string[] {
  return fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return bundledFiles(root, name + "/");
    return entry.isFile() ? [name] : [];
  });
}

// Only the bundled file list supplies paths. Never follow a link within the target.
function checkTarget(dir: string, files: string[]): void {
  const root = path.resolve(dir);
  if ([path.parse(root).root, os.homedir(), process.cwd()].some(p => !path.relative(p, root))
      || fs.existsSync(path.join(root, ".git"))) {
    throw new Error("Refusing to manage a root, home or workspace directory: " + root);
  }
  for (const file of [marker, ...files]) {
    let current = root;
    for (const part of ["", ...file.split("/")]) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink > 1)) {
        throw new Error("Refusing linked plugin path: " + current);
      }
    }
  }
}

function ownership(dir: string): Record<string, string> | undefined {
  const manifestPath = path.join(dir, "plugin.json");
  if (!fs.existsSync(manifestPath)) throw new Error("未找到 AWA 插件标识，请检查 AGY 插件目录 " + dir);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.name !== plugin) throw new Error("Not an AWA plugin directory: " + dir);
  const file = path.join(dir, marker);
  if (!fs.existsSync(file)) {
    // Legacy v0.5.0: require both identifiers before an in-place upgrade.
    const mcp = JSON.parse(fs.readFileSync(path.join(dir, "mcp_config.json"), "utf8"));
    if (!mcp.mcpServers?.["another-work-agent-bridge"]) throw new Error("Unrecognized legacy plugin");
    return undefined;
  }
  const receipt = JSON.parse(fs.readFileSync(file, "utf8"));
  if (receipt.name !== plugin || !receipt.files || typeof receipt.files !== "object") {
    throw new Error("Invalid AWA installation receipt");
  }
  return receipt.files;
}

export function installAgyFiles(source: string, dir: string, mcp: string): void {
  const files = bundledFiles(source);
  checkTarget(dir, [...files, retired]);
  let previous: Record<string, string> | undefined;
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    previous = ownership(dir);
    if (previous) {
      for (const file of files) {
        const target = path.join(dir, file);
        if (fs.existsSync(target) && previous[file] !== hash(fs.readFileSync(target))) {
          throw new Error("Preserving modified plugin file. Move it before updating: " + target);
        }
      }
    }
  }
  const hashes: Record<string, string> = {};
  for (const file of files) {
    const bytes = file === "mcp_config.json" ? Buffer.from(mcp) : fs.readFileSync(path.join(source, file));
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    hashes[file] = hash(bytes);
  }
  const old = path.join(dir, retired);
  if (!files.includes(retired) && fs.existsSync(old)) {
    if (previous?.[retired] === hash(fs.readFileSync(old))) {
      fs.unlinkSync(old);
      try { fs.rmdirSync(path.dirname(old)); } catch { /* Keep other files. */ }
    } else console.warn("保留无法确认归属或已修改的旧技能 " + old);
  }
  fs.writeFileSync(path.join(dir, marker), JSON.stringify({ name: plugin, files: hashes }, null, 2));
}

export function uninstallAgyFiles(source: string, dir: string): void {
  dir = path.resolve(dir);
  const files = [...new Set([...bundledFiles(source), retired])];
  checkTarget(dir, files);
  if (!fs.existsSync(dir) || !fs.readdirSync(dir).length) return;
  const receipt = ownership(dir);
  if (!receipt) throw new Error("旧版 AGY 插件没有安装清单，请先用当前版本更新插件再卸载。");
  const dirs = new Set<string>();
  const owned = files.filter(file => {
    const target = path.join(dir, file);
    if (!fs.existsSync(target)) return false;
    if (receipt[file] === hash(fs.readFileSync(target))) return true;
    if (file === "plugin.json" || file === "mcp_config.json") {
      throw new Error("Preserving modified plugin metadata: " + target);
    }
    return false;
  });
  for (const file of owned) {
    const target = path.join(dir, file);
    fs.unlinkSync(target);
    for (let p = path.dirname(target); p !== dir; p = path.dirname(p)) dirs.add(p);
  }
  fs.unlinkSync(path.join(dir, marker));
  for (const p of [...dirs, dir].sort((a, b) => b.length - a.length)) {
    try { fs.rmdirSync(p); } catch { /* Keep nonempty or locked directories. */ }
  }
}
