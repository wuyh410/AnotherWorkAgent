import fs from "node:fs";
import path from "node:path";
import { normalizePathKey } from "../store.js";

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function listFiles(dir: string, extension: string, paths = new Set<string>()): Set<string> {
  if (!fs.existsSync(dir)) return paths;
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) listFiles(file, extension, paths);
    if (item.isFile() && item.name.endsWith(extension)) paths.add(file);
  }
  return paths;
}

export function snapshot(dir: string, extension: string) {
  return { started: Date.now(), files: listFiles(dir, extension) };
}

export type SessionSnapshot = ReturnType<typeof snapshot>;

function unique(ids: Set<string>): string | undefined {
  return ids.size === 1 ? ids.values().next().value : undefined;
}

function readPrefix(file: string, offset: number, limit: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const bytes = Buffer.alloc(Math.min(limit, Math.max(0, fs.fstatSync(fd).size - offset)));
    return bytes.toString("utf8", 0, fs.readSync(fd, bytes, 0, bytes.length, offset));
  } finally {
    fs.closeSync(fd);
  }
}

export function detectCodex(dir: string, before: SessionSnapshot, cwd: string): string | undefined {
  const ids = new Set<string>();
  const end = Date.now();
  for (const file of listFiles(dir, ".jsonl")) {
    if (before.files.has(file)) continue;
    const first = readPrefix(file, 0, 1024 * 1024).split("\n", 1)[0];
    let meta;
    try { meta = JSON.parse(first); } catch { return undefined; }
    const info = meta?.payload;
    if (meta?.type !== "session_meta" || typeof info?.cwd !== "string"
        || normalizePathKey(info.cwd) !== normalizePathKey(cwd)) continue;
    if (info.source && info.source !== "cli") continue;
    const time = Date.parse(info.timestamp ?? meta.timestamp);
    if (time >= before.started - 1000 && time <= end + 1000 && typeof info.id === "string" && uuid.test(info.id)) {
      ids.add(info.id);
    }
  }
  return unique(ids);
}

export function snapshotAgy(root: string) {
  const history = path.join(root, "history.jsonl");
  return {
    ...snapshot(path.join(root, "conversations"), ".db"),
    offset: fs.statSync(history, { throwIfNoEntry: false })?.size ?? 0,
  };
}

export function detectAgy(root: string, before: ReturnType<typeof snapshotAgy>, cwd: string) {
  const history = path.join(root, "history.jsonl");
  const size = fs.statSync(history, { throwIfNoEntry: false })?.size;
  if (!size || size <= before.offset || size - before.offset > 4 * 1024 * 1024) return undefined;
  const ids = new Set<string>();
  const end = Date.now();
  for (const line of readPrefix(history, before.offset, size - before.offset).split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { return undefined; }
    const id = entry?.conversationId;
    if (typeof id !== "string" || !uuid.test(id) || typeof entry.workspace !== "string") continue;
    const file = path.join(root, "conversations", id + ".db");
    if (!before.files.has(file) && fs.existsSync(file) && entry.timestamp >= before.started
        && entry.timestamp <= end && normalizePathKey(entry.workspace) === normalizePathKey(cwd)) {
      ids.add(id);
    }
  }
  return unique(ids);
}
