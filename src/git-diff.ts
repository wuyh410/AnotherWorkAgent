import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiffSnapshot } from "./types.js";

const DEFAULT_MAX_PATCH_CHARS = 32_000;

export function resolveGitBinary(): string {
  if (process.env.AWA_GIT_BIN && process.env.AWA_GIT_BIN.trim().length > 0) {
    return process.env.AWA_GIT_BIN.trim();
  }
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidates = [
      path.join("C:\\Program Files", "Git", "cmd", "git.exe"),
      path.join(localAppData, "Programs", "Git", "cmd", "git.exe"),
      path.join(localAppData, "Programs", "MinGit", "cmd", "git.exe"),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return "git";
}

function runGit(args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(resolveGitBinary(), args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout: stdout.trimEnd(), stderr: "" };
  } catch (err) {
    const e = err as { stderr?: Buffer | string; message?: string };
    const stderr =
      typeof e?.stderr === "string"
        ? e.stderr
        : Buffer.isBuffer(e?.stderr)
          ? e.stderr.toString("utf8")
          : e?.message || "";
    return { ok: false, stdout: "", stderr: stderr.trim() };
  }
}

export function getGitHeadCommit(cwd: string): string | undefined {
  const res = runGit(["rev-parse", "HEAD"], cwd);
  return res.ok && res.stdout.trim().length > 0 ? res.stdout.trim() : undefined;
}

export function isGitRepository(cwd: string): boolean {
  const res = runGit(["rev-parse", "--is-inside-work-tree"], cwd);
  return res.ok && res.stdout.trim() === "true";
}

export function createTaskWorktree(
  repoCwd: string,
  taskId: string,
  worktreesRoot: string
): { worktreePath: string; branchName: string; baseCommit: string } {
  if (!isGitRepository(repoCwd)) {
    throw new Error(`useWorktree requires a Git repository, but "${repoCwd}" is not a Git repo (or git is not installed).`);
  }
  const baseCommit = getGitHeadCommit(repoCwd);
  if (!baseCommit) {
    throw new Error(`Cannot create git worktree in "${repoCwd}" because the repository has no commits yet.`);
  }
  fs.mkdirSync(worktreesRoot, { recursive: true });
  const safeId = taskId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const worktreePath = path.join(worktreesRoot, safeId);
  const branchName = `awa/${safeId}`;

  if (fs.existsSync(worktreePath)) {
    return { worktreePath, branchName, baseCommit };
  }

  const res = runGit(["worktree", "add", "-b", branchName, worktreePath, baseCommit], repoCwd);
  if (!res.ok) {
    throw new Error(`Failed to create git worktree at "${worktreePath}": ${res.stderr}`);
  }
  return { worktreePath, branchName, baseCommit };
}

export function collectGitDiff(
  cwd: string,
  baseCommit?: string,
  maxPatchChars: number = DEFAULT_MAX_PATCH_CHARS
): DiffSnapshot {
  if (!isGitRepository(cwd)) {
    return {
      isGitRepo: false,
      statusShort: "",
      diffStat: "",
      modifiedFiles: [],
      untrackedFiles: [],
      patch: "",
      patchTruncated: false,
    };
  }

  const currentCommit = getGitHeadCommit(cwd);
  const branchRes = runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
  const statusRes = runGit(["status", "--short"], cwd);

  const validBase =
    baseCommit && runGit(["cat-file", "-e", `${baseCommit}^{commit}`], cwd).ok
      ? baseCommit
      : undefined;

  const diffRangeArgs = validBase ? [validBase] : ["HEAD"];
  const hasAnyCommit = Boolean(currentCommit);

  let diffStat = "";
  let modifiedFiles: string[] = [];
  let patch = "";

  if (hasAnyCommit) {
    diffStat = runGit(["diff", "--stat", ...diffRangeArgs], cwd).stdout;
    const namesRes = runGit(["diff", "--name-only", ...diffRangeArgs], cwd);
    if (namesRes.ok && namesRes.stdout) {
      modifiedFiles = namesRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    patch = runGit(["diff", ...diffRangeArgs], cwd).stdout;
  } else {
    diffStat = runGit(["diff", "--stat"], cwd).stdout;
    const namesRes = runGit(["diff", "--name-only"], cwd);
    if (namesRes.ok && namesRes.stdout) {
      modifiedFiles = namesRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    patch = runGit(["diff"], cwd).stdout;
  }

  const untrackedRes = runGit(["ls-files", "--others", "--exclude-standard"], cwd);
  const untrackedFiles =
    untrackedRes.ok && untrackedRes.stdout
      ? untrackedRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  let patchTruncated = false;
  if (patch.length > maxPatchChars) {
    patch =
      patch.slice(0, maxPatchChars) +
      `\n\n... [diff truncated at ${maxPatchChars} chars; total ${patch.length} chars] ...`;
    patchTruncated = true;
  }

  return {
    isGitRepo: true,
    baseCommit: validBase,
    currentCommit,
    branch: branchRes.ok ? branchRes.stdout.trim() : undefined,
    statusShort: statusRes.stdout,
    diffStat,
    modifiedFiles,
    untrackedFiles,
    patch,
    patchTruncated,
  };
}
