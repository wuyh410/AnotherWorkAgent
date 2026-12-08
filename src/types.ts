export type AgentTarget = "codex" | "agy";

export type TaskMode = "headless" | "tui";

export type TaskStatus =
  | "running"
  | "awaiting_review"
  | "tui_active"
  | "tui_ended"
  | "ready_for_review"
  | "accepted"
  | "rejected"
  | "failed"
  | "cancelled";

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export type ReviewVerdict = "accepted" | "rejected" | "cancelled";

export interface TaskOrigin {
  agent: AgentTarget;
  conversationId?: string;
  workspaceDir: string;
}

export interface TaskBrief {
  title?: string;
  goal: string;
  background?: string;
  relevantFiles: string[];
  constraints: string[];
  acceptanceCriteria: string[];
  verificationCommands: string[];
}

export interface TurnRecord {
  index: number;
  mode: TaskMode;
  stepTitle?: string;
  stepBaseCommit?: string;
  prompt: string;
  startedAt: string;
  completedAt?: string;
  exitCode?: number | null;
  summary?: string;
  stderrTail?: string;
}

export interface DiffSnapshot {
  isGitRepo: boolean;
  baseCommit?: string;
  currentCommit?: string;
  branch?: string;
  statusShort: string;
  diffStat: string;
  modifiedFiles: string[];
  untrackedFiles: string[];
  patch: string;
  patchTruncated: boolean;
}

export interface TaskRecord {
  taskId: string;
  batchId?: string;
  target: AgentTarget;
  mode: TaskMode;
  status: TaskStatus;
  title?: string;
  /** Primary goal / prompt text */
  prompt: string;
  brief: TaskBrief;
  /** Original workspace directory */
  cwd: string;
  /** Actual execution directory (equals cwd unless useWorktree is true) */
  executionCwd: string;
  useWorktree: boolean;
  worktreePath?: string;
  worktreeBranch?: string;
  sandboxMode: SandboxMode;
  model?: string;
  origin: TaskOrigin;
  baseCommit?: string;
  externalSessionId?: string;
  handoffFile?: string;
  handbackNote?: string;
  reviewNotes?: string;
  verdict?: ReviewVerdict;
  lastError?: string;
  lastSummary?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  turns: TurnRecord[];
}

export interface HeadlessRunRequest {
  prompt: string;
  cwd: string;
  sandboxMode: SandboxMode;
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
  readonly name: AgentTarget;
  resolveBinary(): string;
  runHeadless(req: HeadlessRunRequest): Promise<HeadlessRunResult>;
  buildTuiCommand(params: {
    prompt?: string;
    cwd: string;
    sandboxMode: SandboxMode;
    model?: string;
    sessionId?: string;
    handoffFile?: string;
  }): TuiCommandSpec;
  snapshotSessionState?(): Promise<unknown>;
  detectNewSessionId?(beforeSnapshot: unknown, cwd: string): Promise<string | undefined>;
}
