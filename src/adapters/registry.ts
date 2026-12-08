import type { AgentTarget, CliAgentAdapter } from "../types.js";
import { AgyAdapter } from "./agy.js";
import { CodexAdapter } from "./codex.js";

const adapters: Record<AgentTarget, CliAgentAdapter> = {
  codex: new CodexAdapter(),
  agy: new AgyAdapter(),
};

export function getAdapter(target: AgentTarget): CliAgentAdapter {
  const adapter = adapters[target];
  if (!adapter) {
    throw new Error(`Unsupported CLI agent target: ${target}`);
  }
  return adapter;
}

export function listSupportedTargets(): AgentTarget[] {
  return Object.keys(adapters) as AgentTarget[];
}
