import { runtimeContext, type RuntimeContext } from "../config.js";
import type { AdapterMeta, AgentName, CliAgentAdapter } from "../types.js";
import { AgyAdapter } from "./agy.js";
import { CodexAdapter } from "./codex.js";

type Factory = (context: RuntimeContext) => CliAgentAdapter;
const registry = new Map<string, Factory>();

export function registerAdapter(name: string, create: Factory): void {
  registry.set(name.toLowerCase(), create);
}

registerAdapter("codex", ctx => new CodexAdapter(ctx));
registerAdapter("agy", ctx => new AgyAdapter(ctx));

export function getAdapter(agent: AgentName, context = runtimeContext()): CliAgentAdapter {
  const key = agent.trim().toLowerCase();
  const adapter = registry.get(key)?.(context);
  if (!adapter) {
    const available = listRegisteredAgents(context)
      .map((a) => a.name)
      .join(", ");
    throw new Error(`Unknown CLI agent "${agent}". Available registered agents: ${available}`);
  }
  return adapter;
}

export function listRegisteredAgents(context = runtimeContext()): Array<AdapterMeta & { binary: string }> {
  return Array.from(registry.values(), create => create(context)).map((adapter) => ({
    ...adapter.meta,
    binary: adapter.resolveBinary(),
  }));
}
