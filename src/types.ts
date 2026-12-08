export type AgentName = string;

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface AdapterMeta {
  name: AgentName;
  displayName: string;
  description: string;
}

export interface SessionRecord {
  id: string;
  agent: AgentName;
  cwd: string;
  sessionId?: string;
  originAgent?: AgentName;
  originSessionId?: string;
  label?: string;
  lastMode: "run" | "tui";
  createdAt: string;
  updatedAt: string;
}

export interface TuiLaunchSpec {
  recordId: string;
  agent: AgentName;
  cwd: string;
  prompt?: string;
  sessionId?: string;
  model?: string;
  sandboxMode?: SandboxMode;
  extraArgs?: string[];
  originAgent?: AgentName;
  originSessionId?: string;
}

export interface HeadlessRunRequest {
  prompt: string;
  cwd: string;
  sandboxMode?: SandboxMode;
  model?: string;
  sessionId?: string;
  timeoutMs?: number;
  extraArgs?: string[];
  lastMessageFile?: string;
}

export interface HeadlessRunResult {
  exitCode: number | null;
  sessionId?: string;
  lastMessage: string;
  stdoutRaw: string;
  stderrRaw: string;
  timedOut: boolean;
  eventsCount: number;
}

export interface TuiCommandSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export interface CliAgentAdapter {
  readonly meta: AdapterMeta;
  resolveBinary(): string;
  runHeadless(req: HeadlessRunRequest): Promise<HeadlessRunResult>;
  buildTuiCommand(params: {
    prompt?: string;
    cwd: string;
    sandboxMode?: SandboxMode;
    model?: string;
    sessionId?: string;
    extraArgs?: string[];
    promptFile?: string;
  }): TuiCommandSpec;
  snapshotSessionState?(): Promise<unknown>;
  detectNewSessionId?(beforeSnapshot: unknown, cwd: string): Promise<string | undefined>;
}
