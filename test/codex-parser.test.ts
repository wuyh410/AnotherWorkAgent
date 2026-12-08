import { describe, expect, it } from "vitest";
import { CodexAdapter, parseCodexJsonl } from "../src/adapters/codex.js";

describe("parseCodexJsonl", () => {
  it("extracts thread_id and agent_message from Codex exec --json output", () => {
    const sample = [
      JSON.stringify({ type: "thread.started", thread_id: "0194b1e0-1234-7abc-8def-0123456789ab" }),
      JSON.stringify({ type: "turn.started" }),
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "item_1",
          type: "agent_message",
          text: "Implemented feature X and verified tests.",
        },
      }),
      JSON.stringify({ type: "turn.completed" }),
    ].join("\n");

    const parsed = parseCodexJsonl(sample);
    expect(parsed.sessionId).toBe("0194b1e0-1234-7abc-8def-0123456789ab");
    expect(parsed.agentMessages).toEqual(["Implemented feature X and verified tests."]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.eventsCount).toBe(4);
  });

  it("handles non-JSON lines and error events gracefully", () => {
    const sample = [
      "Warning: non-json prelude",
      JSON.stringify({ type: "session.created", session_id: "sess-xyz" }),
      JSON.stringify({ type: "error", message: "Rate limit exceeded" }),
    ].join("\n");

    const parsed = parseCodexJsonl(sample);
    expect(parsed.sessionId).toBe("sess-xyz");
    expect(parsed.errors).toEqual(["Rate limit exceeded"]);
  });
});

describe("CodexAdapter CLI arg builders", () => {
  it("builds headless exec and resume args using stdin '-'", () => {
    const adapter = new CodexAdapter();

    const freshArgs = adapter.buildHeadlessArgs({
      prompt: "hello",
      cwd: "C:\\repo",
      sandboxMode: "workspace-write",
      model: "gpt-5-codex",
      lastMessageFile: "C:\\tmp\\out.txt",
    });
    expect(freshArgs).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "-C",
      "C:\\repo",
      "-s",
      "workspace-write",
      "-m",
      "gpt-5-codex",
      "-o",
      "C:\\tmp\\out.txt",
      "-",
    ]);

    const resumeArgs = adapter.buildHeadlessArgs({
      prompt: "fix failing test",
      cwd: "C:\\repo",
      sandboxMode: "workspace-write",
      sessionId: "0194b1e0-1234-7abc-8def-0123456789ab",
      lastMessageFile: "C:\\tmp\\out2.txt",
    });
    expect(resumeArgs).toEqual([
      "exec",
      "resume",
      "--json",
      "--skip-git-repo-check",
      "-o",
      "C:\\tmp\\out2.txt",
      "0194b1e0-1234-7abc-8def-0123456789ab",
      "-",
    ]);
  });

  it("builds TUI launch and resume commands cleanly", () => {
    const adapter = new CodexAdapter();

    const freshTui = adapter.buildTuiCommand({
      prompt: "Investigate bug",
      cwd: "C:\\repo",
      sandboxMode: "workspace-write",
    });
    expect(freshTui.args).toEqual(["-C", "C:\\repo", "-s", "workspace-write", "Investigate bug"]);

    const resumeTui = adapter.buildTuiCommand({
      cwd: "C:\\repo",
      sandboxMode: "workspace-write",
      sessionId: "0194b1e0-1234-7abc-8def-0123456789ab",
    });
    expect(resumeTui.args).toEqual([
      "resume",
      "--include-non-interactive",
      "-C",
      "C:\\repo",
      "-s",
      "workspace-write",
      "0194b1e0-1234-7abc-8def-0123456789ab",
    ]);
  });
});
