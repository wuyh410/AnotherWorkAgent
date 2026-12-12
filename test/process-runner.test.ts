import { expect, it, vi } from "vitest";
import { runProcess } from "../src/process-runner.js";

function node(code: string) {
  return { command: process.execPath, args: ["-e", code], cwd: process.cwd() };
}

it("passes stdin, environment and PID, preserving UTF-8 output and nonzero exits", async () => {
  const onSpawn = vi.fn();
  const command = node('process.stdin.pipe(process.stdout); console.error(process.env.AWA_CHECK); process.exitCode = 3');
  const result = await runProcess({ ...command, env: { AWA_CHECK: "ok" } }, { onSpawn }, "你好\n");
  expect(onSpawn).toHaveBeenCalledWith(expect.any(Number));
  expect(result).toMatchObject({ exitCode: 3, timedOut: false, stdoutRaw: "你好\n" });
  expect(result.stderrRaw.trim()).toBe("ok");
});

it("closes stdin when the CLI takes its prompt as an argument", async () => {
  const result = await runProcess(node('process.stdin.resume()'), { timeoutMs: 3000 });
  expect(result.exitCode).toBe(0);
  expect(result.timedOut).toBe(false);
});

it("terminates a timed-out CLI and returns a timeout result", async () => {
  const result = await runProcess(node("setInterval(() => {}, 1000)"), { timeoutMs: 80 });
  expect(result.timedOut).toBe(true);
});

it("reports startup failures without leaving an unhandled pipe error", async () => {
  await expect(runProcess({ ...node(""), command: "missing-awa-process-test" }, {}, "test"))
    .rejects.toThrow(/missing-awa-process-test/);
});
