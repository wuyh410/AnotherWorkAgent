import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface LaunchTuiOptions {
  cwd: string;
  dataDir: string;
  cliEntryPath: string;
  nodePath?: string;
}

export type TaskWindowOptions = LaunchTuiOptions & { taskId: string; target: string };

export interface LaunchTuiResult {
  terminal: string;
  pid?: number;
  commandPreview: string;
}

/**
 * On Windows, Store App Execution Aliases (like wt.exe and pwsh.exe in WindowsApps)
 * are reparse points where fs.existsSync() returns false, while fs.lstatSync() succeeds.
 */
function existsOrReparsePoint(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function resolveWindowsExe(exe: string, knownFallbacks: string[] = []): string | undefined {
  for (const candidate of knownFallbacks) {
    if (candidate && existsOrReparsePoint(candidate)) {
      return candidate;
    }
  }
  try {
    const out = execFileSync("where.exe", [exe], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    return first && existsOrReparsePoint(first) ? first : undefined;
  } catch {
    return undefined;
  }
}

function commandExistsUnix(bin: string): boolean {
  try {
    execFileSync("which", [bin], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function shellQuotePosix(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function launchTuiWindow(options: TaskWindowOptions): Promise<LaunchTuiResult> {
  return launchWindow(options, "AWA: " + options.target + " (" + options.taskId + ")", ["tui-run", options.taskId]);
}

export function launchWatchWindow(options: LaunchTuiOptions): Promise<LaunchTuiResult> {
  return launchWindow(options, "AWA Monitor", ["watch"]);
}

async function launchWindow(options: LaunchTuiOptions, title: string, args: string[]): Promise<LaunchTuiResult> {
  const nodeBin = options.nodePath || process.execPath;
  const runnerArgs = [options.cliEntryPath, ...args, "--data-dir", options.dataDir];

  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const wtPath = resolveWindowsExe("wt.exe", [
      path.join(localAppData, "Microsoft", "WindowsApps", "wt.exe"),
    ]);

    if (wtPath) {
      const wtArgs = [
        "-w",
        "0",
        "nt",
        "-d",
        options.cwd,
        "--title",
        title,
        "--",
        nodeBin,
        ...runnerArgs,
      ];
      const child = spawn(wtPath, wtArgs, {
        cwd: options.cwd,
        detached: true,
        stdio: "ignore",
        shell: false,
      });
      await once(child, "spawn");
      child.unref();
      return {
        terminal: "windows-terminal",
        pid: child.pid,
        commandPreview: `"${wtPath}" ${wtArgs.join(" ")}`,
      };
    }

    // Fallback: open a visible console window via PowerShell Start-Process
    const psBin =
      resolveWindowsExe("pwsh.exe", [
        path.join(localAppData, "Microsoft", "WindowsApps", "pwsh.exe"),
      ]) || "powershell.exe";
    const escapedArgs = runnerArgs.map(a => `'"${a.replace(/'/g, "''")}"'`).join(", ");
    const psCmd = `Start-Process -WindowStyle Normal -FilePath '${nodeBin.replace(/'/g, "''")}' -ArgumentList @(${escapedArgs}) -WorkingDirectory '${options.cwd.replace(/'/g, "''")}'`;
    const child = spawn(psBin, ["-NoProfile", "-Command", psCmd], {
      cwd: options.cwd,
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    await once(child, "spawn");
    child.unref();
    return {
      terminal: path.basename(psBin),
      pid: child.pid,
      commandPreview: `${psBin} -NoProfile -Command ${psCmd}`,
    };
  }

  if (process.env.TMUX && commandExistsUnix("tmux")) {
    const cmdStr = [nodeBin, ...runnerArgs].map(shellQuotePosix).join(" ");
    const child = spawn("tmux", ["new-window", "-c", options.cwd, "-n", title, cmdStr], {
      cwd: options.cwd,
      detached: true,
      stdio: "ignore",
    });
    await once(child, "spawn");
    child.unref();
    return {
      terminal: "tmux",
      pid: child.pid,
      commandPreview: `tmux new-window -c ${options.cwd} ${cmdStr}`,
    };
  }

  if (process.platform === "darwin") {
    const cmdStr = `cd ${shellQuotePosix(options.cwd)} && ${[nodeBin, ...runnerArgs].map(shellQuotePosix).join(" ")}`;
    const appleScript = `tell application "Terminal"
  activate
  do script ${JSON.stringify(cmdStr)}
end tell`;
    const child = spawn("osascript", ["-e", appleScript], {
      cwd: options.cwd,
      detached: true,
      stdio: "ignore",
    });
    await once(child, "spawn");
    child.unref();
    return {
      terminal: "macos-terminal",
      pid: child.pid,
      commandPreview: cmdStr,
    };
  }

  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error("No graphical terminal or tmux. Run manually: " + [nodeBin, ...runnerArgs].map(shellQuotePosix).join(" "));
  }

  const linuxTerms: Array<{ bin: string; makeArgs: () => string[] }> = [
    {
      bin: "gnome-terminal",
      makeArgs: () => ["--working-directory", options.cwd, "--", nodeBin, ...runnerArgs],
    },
    {
      bin: "kitty",
      makeArgs: () => ["--directory", options.cwd, "--title", title, nodeBin, ...runnerArgs],
    },
    {
      bin: "alacritty",
      makeArgs: () => ["--working-directory", options.cwd, "-t", title, "-e", nodeBin, ...runnerArgs],
    },
    { bin: "x-terminal-emulator", makeArgs: () => ["-e", nodeBin, ...runnerArgs] },
  ];

  for (const term of linuxTerms) {
    if (commandExistsUnix(term.bin)) {
      const args = term.makeArgs();
      const child = spawn(term.bin, args, {
        cwd: options.cwd,
        detached: true,
        stdio: "ignore",
      });
      await once(child, "spawn");
      child.unref();
      return {
        terminal: term.bin,
        pid: child.pid,
        commandPreview: `${term.bin} ${args.join(" ")}`,
      };
    }
  }

  throw new Error(
    `Could not find a supported terminal emulator to launch TUI. Run manually: ${[nodeBin, ...runnerArgs].map(shellQuotePosix).join(" ")}`
  );
}
