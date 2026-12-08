import type { AdapterMeta, AgentName, CliAgentAdapter } from "../types.js";
import { AgyAdapter } from "./agy.js";
import { CodexAdapter } from "./codex.js";

const registry = new Map<string, CliAgentAdapter>();

export function registerAdapter(adapter: CliAgentAdapter): void {
  registry.set(adapter.meta.name.toLowerCase(), adapter);
}

registerAdapter(new CodexAdapter());
registerAdapter(new AgyAdapter());

export function getAdapter(agent: AgentName): CliAgentAdapter {
  const key = agent.trim().toLowerCase();
  const adapter = registry.get(key);
  if (!adapter) {
    const available = listRegisteredAgents()
      .map((a) => a.name)
      .join(", ");
    throw new Error(`Unknown CLI agent "${agent}". Available registered agents: ${available}`);
  }
  return adapter;
}

export function listRegisteredAgents(): Array<AdapterMeta & { binary: string }> {
  return Array.from(registry.values()).map((adapter) => ({
    ...adapter.meta,
    binary: adapter.resolveBinary(),
  }));
}
