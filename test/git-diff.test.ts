import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectGitDiff } from "../src/git-diff.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awa-diff-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("collectGitDiff", () => {
  it("returns clean non-git snapshot when directory is not a git repo", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "hello.txt"), "world", "utf8");
    const snap = collectGitDiff(dir);
    expect(snap.isGitRepo).toBe(false);
    expect(snap.modifiedFiles).toEqual([]);
    expect(snap.untrackedFiles).toEqual([]);
    expect(snap.patch).toBe("");
  });
});
