import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const idx = process.argv.indexOf("--out");
if (idx !== -1 && !process.argv[idx + 1]) throw new Error("Missing --out directory");
const out = idx < 0 ? path.join(root, "release", "v" + version) : path.resolve(process.argv[idx + 1]);
const portable = path.join(out, "portable");
const bundle = path.join(root, "dist", "awa.mjs");

if (!fs.existsSync(bundle)) throw new Error("Run npm run build first.");
fs.mkdirSync(out, { recursive: true });
// Build from a clean staging area. Never clear --out or include old local files in an archive.
const staging = fs.mkdtempSync(path.join(out, ".awa-build-"));
try {
  const dir = path.join(staging, "portable");
  fs.mkdirSync(dir);
  fs.copyFileSync(bundle, path.join(dir, "awa.mjs"));
  fs.cpSync(path.join(root, "plugins"), path.join(dir, "plugins"), { recursive: true });
  for (const script of ["install.ps1", "install.sh"]) {
    const body = fs.readFileSync(path.join(root, "installers", script), "utf8");
    fs.writeFileSync(path.join(dir, script), body.replaceAll("\r\n", "\n"), { mode: 0o755 });
  }
  fs.copyFileSync(path.join(root, "README.md"), path.join(dir, "README.md"));
  const base = "another-work-agent-v" + version + "-portable";
  const zip = base + ".zip";
  const tgz = base + ".tar.gz";
  const options = { cwd: staging, stdio: "inherit" };
  if (process.platform === "win32") {
    execFileSync("tar.exe", ["-a", "-cf", zip, "portable"], options);
  } else {
    execFileSync("zip", ["-qr", zip, "portable"], options);
  }
  execFileSync("tar", ["-czf", tgz, "portable"], options);
  for (const archive of [zip, tgz]) {
    fs.copyFileSync(path.join(staging, archive), path.join(out, archive));
  }
  fs.cpSync(dir, portable, { recursive: true });
  console.log("[pack:release] " + portable + "\n" + zip + "\n" + tgz);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
