import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type Entry = "monitor" | "command";
export type EntryState = "enabled" | "disabled" | "conflict" | "unsupported";

function powershell(code: string, env: Record<string, string> = {}): string {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from("$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new()\n" + code, "utf16le").toString("base64")],
    { env: { ...process.env, ...env }, encoding: "utf8", windowsHide: true, stdio: "pipe", timeout: 10000 }).trimEnd();
}

// The raw user value must retain %VARIABLE% references. Never persist the merged process PATH.
const readUserPath = (write: boolean) => [
  "$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$" + write + ")",
  "$value=[string]$key.GetValue('Path','',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
].join("\n");

export interface EntryHost {
  platform: string;
  home: string;
  desktop: boolean;
  dataHome: string;
  searchPath: string;
  programs(): string;
  createLink(file: string, bridge: string): void;
  userPath(): string;
  changePath(oldValue: string, newValue: string): void;
}

export function currentHost(): EntryHost {
  const home = os.homedir();
  return {
    home, platform: process.platform,
    desktop: Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
    dataHome: process.env.XDG_DATA_HOME || path.join(home, ".local", "share"),
    searchPath: process.env.PATH || "",
    programs: () => powershell("[Environment]::GetFolderPath('Programs')"),
    createLink(file, bridge) {
      powershell([
        "$w=New-Object -ComObject WScript.Shell",
        "$link=$w.CreateShortcut($env:AWA_SHORTCUT)",
        "$link.TargetPath=$env:AWA_NODE",
        "$link.Arguments='\"'+$env:AWA_BRIDGE+'\" watch'",
        "$link.WorkingDirectory=Split-Path -LiteralPath $env:AWA_BRIDGE",
        "$link.Description='Another Work Agent Monitor'",
        "$link.Save()",
      ].join("\n"), { AWA_SHORTCUT: file, AWA_NODE: process.execPath, AWA_BRIDGE: bridge });
    },
    userPath: () => JSON.parse(powershell(readUserPath(false) + "\nConvertTo-Json -InputObject $value -Compress")),
    changePath(oldValue, newValue) {
      powershell(readUserPath(true) + "\n" + [
        "if ($value -cne [string]$env:AWA_OLD_PATH) { throw 'User PATH changed, please retry' }",
        "$kind=if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }",
        "$key.SetValue('Path',[string]$env:AWA_NEW_PATH,$kind)",
        "$key.Close()",
      ].join("\n"), { AWA_OLD_PATH: oldValue, AWA_NEW_PATH: newValue });
    },
  };
}

function digest(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function desktopEntry(exe: string): string {
  if (/[\r\n]/.test(exe)) throw new Error("Invalid launcher path");
  const quoted = exe.replace(/%/g, "%%").replace(/["\\$\x60]/g, "\\$&").replace(/\\/g, "\\\\");
  return '[Desktop Entry]\nType=Application\nName=AWA Monitor\nTerminal=true\nExec="' + quoted + '" watch\n';
}

export class Shortcuts {
  private readonly bin: string;
  private readonly windows: boolean;
  constructor(private readonly root: string, private readonly host = currentHost()) {
    this.bin = path.join(root, "bin");
    this.windows = host.platform === "win32";
  }

  private target(entry: Entry): string {
    if (entry === "command") return this.windows ? this.bin : path.join(this.host.home, ".local", "bin", "awa");
    if (this.windows) {
      const dir = this.host.programs();
      if (!dir) throw new Error("无法定位开始菜单");
      return path.join(dir, "AWA Monitor.lnk");
    }
    return path.join(this.host.dataHome, "applications", "awa-monitor.desktop");
  }

  private receipt(entry: Entry) {
    return path.join(this.root, "entry-" + entry + ".json");
  }

  private collision(): boolean {
    const names = this.windows ? ["awa.exe", "awa.cmd", "awa.bat", "awa.com", "awa.ps1"] : ["awa"];
    return this.host.searchPath.split(this.windows ? ";" : ":").some(dir =>
      dir && names.some(name => fs.existsSync(path.join(dir.replace(/^"|"$/g, ""), name))));
  }

  state(entry: Entry): EntryState {
    if (entry === "monitor" && !this.windows && !(this.host.platform === "linux" && this.host.desktop)) {
      return "unsupported";
    }
    const target = this.target(entry);
    const receipt = this.receipt(entry);
    const owner = fs.existsSync(receipt) ? JSON.parse(fs.readFileSync(receipt, "utf8")) : undefined;
    if (this.windows && entry === "command") {
      const paths = this.host.userPath().split(";");
      if (paths.includes(target) && owner?.target === target) return "enabled";
      if (paths.some(p => p && !path.win32.relative(p.trim().replace(/^"|"$/g, ""), target))) return "conflict";
    } else {
      const stat = fs.lstatSync(target, { throwIfNoEntry: false });
      if (stat) {
        if (owner?.target !== target) return "conflict";
        const matches = entry === "command"
          ? stat.isSymbolicLink() && fs.readlinkSync(target) === path.join(this.bin, "awa")
          : stat.isFile() && digest(target) === owner.hash;
        return matches ? "enabled" : "conflict";
      }
    }
    return entry === "command" && this.collision() ? "conflict" : "disabled";
  }

  set(entry: Entry, enable: boolean): void {
    const state = this.state(entry);
    if (state === "unsupported" || state === "conflict") throw new Error("入口不可用或已被占用，未修改");
    if ((state === "enabled") === enable) return;
    const target = this.target(entry);
    const receipt = this.receipt(entry);
    fs.mkdirSync(this.root, { recursive: true });
    if (this.windows && entry === "command") {
      if (target.includes(";")) throw new Error("PATH 目录不能包含分号");
      const value = this.host.userPath();
      const dirs = value ? value.split(";") : [];
      if (enable) dirs.push(target);
      else {
        const index = dirs.lastIndexOf(target);
        if (index < 0) throw new Error("PATH 已发生变化，请重试");
        dirs.splice(index, 1);
      }
      this.host.changePath(value, dirs.join(";"));
    } else if (enable) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (this.windows) {
        // WScript overwrites existing shortcuts. Publish the completed file exclusively.
        const tmp = fs.mkdtempSync(path.join(this.root, "link-"));
        const link = path.join(tmp, "AWA Monitor.lnk");
        try {
          this.host.createLink(link, path.join(this.bin, "awa-bridge.mjs"));
          fs.copyFileSync(link, target, fs.constants.COPYFILE_EXCL);
        } finally {
          fs.rmSync(link, { force: true });
          fs.rmdirSync(tmp);
        }
      } else if (entry === "command") fs.symlinkSync(path.join(this.bin, "awa"), target);
      else fs.writeFileSync(target, desktopEntry(path.join(this.bin, "awa")), { flag: "wx", mode: 0o755 });
    } else {
      fs.unlinkSync(target);
    }
    if (enable) {
      fs.writeFileSync(receipt, JSON.stringify({ target, hash: entry === "monitor" ? digest(target) : undefined }));
    } else {
      fs.rmSync(receipt, { force: true });
    }
  }
}
