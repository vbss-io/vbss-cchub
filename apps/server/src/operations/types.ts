import type { RoutineSchedule } from "../routine-schedule.js";
import type { Selector } from "./dashboard-layout.js";
import type { SourceHealth } from "./source-contract.js";

export const SOURCE_KINDS = ["mcp", "path", "workspace"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_MODES = ["investigation", "collect"] as const;
export type SourceMode = (typeof SOURCE_MODES)[number];

export const SOURCE_STATES = ["not-configured", "waiting-file", "ready", "degraded", "credential-expired", "paused"] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

export const AGENT_STATES = ["draft", "active", "paused", "archived"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const RUN_TRIGGERS = ["manual", "schedule", "catch-up", "source-change", "follow-up", "ask", "request", "answers", "chain", "breach", "dashboard"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const RUN_STATUSES = ["waiting", "analyzing", "completed", "partial", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const STOP_REASONS = ["turn-limit", "time-limit", "token-limit", "run-limit", "paused", "cancelled", "error"] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export const AGENT_ACCESS_MODES = ["tools", "snapshots"] as const;
export type AgentAccess = (typeof AGENT_ACCESS_MODES)[number];

export const SERVER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export const COLLECTION_STATUSES = ["ok", "unchanged", "failed"] as const;
export type CollectionStatus = (typeof COLLECTION_STATUSES)[number];

export interface CollectSettings {
  everyHours: number;
  lookbackDays: number;
  changeThresholdPct: number;
}

export interface McpSourceConfig {
  kind: "mcp";
  serverName: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  envFile: string | null;
  collect?: CollectSettings;
  agentAccess?: AgentAccess;
}

export interface PathSourceConfig {
  kind: "path";
  path: string;
  excludePaths?: string[];
  collect?: CollectSettings;
}

export interface WorkspaceSourceConfig {
  kind: "workspace";
  workspace: string;
  mcpServers: string[];
  excludePaths?: string[];
}

export type SourceConfig = McpSourceConfig | PathSourceConfig | WorkspaceSourceConfig;

export interface SourceCheck {
  ok: boolean;
  connectionChecked: boolean;
  checkedAt: number;
  summary: string;
  tools: string[];
  health: SourceHealth | null;
  problems: string[];
}

export interface AgentLimits {
  maxTurns: number;
  maxDurationMin: number;
  maxTokensPerRun: number | null;
  maxRunsPerDay: number | null;
}

export interface AgentTriggers {
  onSourceChange: string[];
  debounceHours: number;
  onBreach?: boolean;
}

export const PERMISSION_LEVELS = ["read", "hub-actions"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

export interface AgentPermissions {
  level: PermissionLevel;
  consults: string[];
}

export const MEMORY_MODES = ["off", "notes"] as const;
export type MemoryMode = (typeof MEMORY_MODES)[number];

export interface AgentMemoryConfig {
  mode: MemoryMode;
  maxNotes: number;
  ttlDays: number;
}

export const NOTE_KINDS = ["learning", "baseline", "caveat"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export interface AgentNote {
  id: string;
  agentId: string;
  kind: NoteKind;
  text: string;
  createdAt: number;
  confirmedAt: number;
  expiresAt: number;
}

export interface AgentConfig {
  objective: string;
  expectedOutcomes: string[];
  projects: string[];
  sources: string[];
  model: string | null;
  limits: AgentLimits;
  audience: string | null;
  outputFormat: string;
  stopConditions: string[];
  schedule: RoutineSchedule | null;
  instructions: string;
  triggers?: AgentTriggers;
  permissions?: AgentPermissions;
  area?: string | null;
  memory?: AgentMemoryConfig;
  commitDailyNote?: boolean;
}

export interface GlobalLimits {
  maxRunsPerDay: number | null;
  maxTokensPerDay: number | null;
}

export interface PinLimits {
  min?: number;
  max?: number;
  criticalMin?: number;
  criticalMax?: number;
  maxMetric?: Selector;
}

export const WATCH_DIRECTIONS = ["down", "up", "any"] as const;
export type WatchDirection = (typeof WATCH_DIRECTIONS)[number];

export interface PinWatch {
  changePct: number;
  direction: WatchDirection;
  minBase?: number;
}

export const GOAL_DIRECTIONS = ["at-least", "at-most"] as const;
export type GoalDirection = (typeof GOAL_DIRECTIONS)[number];

export interface PinGoal {
  value: number;
  direction: GoalDirection;
  by?: string;
}

export const PIN_STATES = ["ok", "warning", "critical", "unknown"] as const;
export type PinState = (typeof PIN_STATES)[number];

export interface KeyMetricRef {
  sourceId: string;
  metric: string;
  dimensions?: Record<string, string>;
  aggregate?: "sum";
  by?: string;
  label?: string;
  limits?: PinLimits;
  watch?: PinWatch;
  goal?: PinGoal;
  showOnHome?: boolean;
}

export const MONITOR_AGENT_ID = "@monitor";
export const MONITOR_DAILY_CAP = 30;

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  keyMetrics: KeyMetricRef[];
  createdAt: number;
  updatedAt: number;
}

export interface SourceRecord {
  id: string;
  name: string;
  kind: SourceKind;
  projects: string[];
  config: SourceConfig;
  mode: SourceMode;
  state: SourceState;
  lastCheckAt: number | null;
  lastCheck: SourceCheck | null;
  lastCollectedAt: number | null;
  lastCollectionStatus: CollectionStatus | null;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface AgentRecord {
  id: string;
  name: string;
  state: AgentState;
  currentRevision: number;
  routineId: string | null;
  config: AgentConfig;
  createdAt: number;
  updatedAt: number;
}

export interface AgentRevisionRecord {
  agentId: string;
  revision: number;
  config: AgentConfig;
  createdAt: number;
}

export interface AgentRunRecord {
  id: string;
  agentId: string;
  revision: number;
  taskId: string | null;
  routineRunId: string | null;
  trigger: RunTrigger;
  status: RunStatus;
  stopReason: StopReason | null;
  startedAt: number;
  finishedAt: number | null;
  reportId: string | null;
  error: string | null;
  countedTokens: number | null;
  parentReportId: string | null;
  question: string | null;
  investigationId: string | null;
  chainRunId: string | null;
  deniedTools: string[];
}

export interface OpsReportPayload {
  title: string;
  period: { from: string | null; to: string | null };
  summary: string;
  facts: { text: string; source: string; period: string | null }[];
  gaps: string[];
  hypotheses: { text: string; confidence: "low" | "medium" | "high" }[];
  recommendations: string[];
  decisions: { question: string; options: string[]; owner: string | null; due: string | null; topic?: string | null; decisionId?: string | null; projects?: string[]; actions?: unknown[] }[];
  sourcesUsed: { sourceId: string; freshness: string | null }[];
}

export const REPORT_GIT_STATUSES = ["committed", "pushed", "no-changes", "failed"] as const;
export type ReportGitStatus = (typeof REPORT_GIT_STATUSES)[number];

export interface ReportGitOutcome {
  status: ReportGitStatus;
  commit: string | null;
  error: string | null;
  at: number;
}

export interface ReportRecord {
  id: string;
  agentId: string;
  runId: string | null;
  title: string;
  periodFrom: string | null;
  periodTo: string | null;
  body: string;
  structured: OpsReportPayload | null;
  audience: string | null;
  parentReportId: string | null;
  createdAt: number;
  readAt: number | null;
  git: ReportGitOutcome | null;
}

export const DECISION_STATUSES = ["open", "acknowledged", "snoozed", "resolved"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export interface DecisionRecord {
  id: string;
  reportId: string;
  agentId: string;
  projects: string[];
  question: string;
  options: string[];
  owner: string | null;
  due: string | null;
  status: DecisionStatus;
  snoozedUntil: number | null;
  resolution: string | null;
  topic: string | null;
  duplicateOf: string | null;
  chosenOption: string | null;
  raisedCount: number;
  similarTo: string | null;
  followUpAt: number | null;
  outcome: string | null;
  outcomeAt: number | null;
  resolvedAt: number | null;
  actions: DecisionAction[];
  actionRun: DecisionActionRun | null;
  actionHistory: DecisionActionRun[];
  done: boolean;
  attempts: DecisionAttempt[];
  approvals: DecisionApproval[];
  createdAt: number;
  updatedAt: number;
}

export interface DecisionApproval {
  at: number;
  tool: string;
  text: string;
  status: DecisionStatus;
  chosenOption: string | null;
  outcome: string | null;
  done: boolean;
}

export interface DecisionAttempt {
  at: number;
  chosenOption: string | null;
  resolution: string | null;
  outcome: string | null;
  actionKind: DecisionActionKind | null;
  actionStatus: DecisionActionRunStatus | null;
}

export const DECISION_ACTION_KINDS = ["investigate", "delegate"] as const;
export type DecisionActionKind = (typeof DECISION_ACTION_KINDS)[number];

export type DecisionAction =
  | { option: string; kind: "investigate"; agentId: string; question: string }
  | { option: string; kind: "delegate"; workspace: string; repo?: string; title: string; prompt: string };

export const DECISION_ACTION_RUN_STATUSES = ["running", "completed", "failed", "cancelled"] as const;
export type DecisionActionRunStatus = (typeof DECISION_ACTION_RUN_STATUSES)[number];

export const DECISION_ACTION_ORIGINS = ["owner", "option"] as const;
export type DecisionActionOrigin = (typeof DECISION_ACTION_ORIGINS)[number];

export interface DecisionActionRun {
  option: string | null;
  origin: DecisionActionOrigin;
  kind: DecisionActionKind;
  status: DecisionActionRunStatus;
  startedAt: number;
  finishedAt: number | null;
  agentRunId: string | null;
  agentId: string | null;
  reportId: string | null;
  taskId: string | null;
  summary: string | null;
  error: string | null;
}

export type DecisionActionView = DecisionAction & { truncated: boolean; digest: string };

export interface Audience {
  id: string;
  name: string;
  description: string;
}

export interface OperationsOverview {
  paused: boolean;
  limits: GlobalLimits;
  counts: { agents: number; activeAgents: number; sources: number; readySources: number; unreadReports: number };
  nextRuns: unknown[];
  recentReports: { id: string; title: string; agentId: string; createdAt: number; read: boolean }[];
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = { maxTurns: 30, maxDurationMin: 10, maxTokensPerRun: null, maxRunsPerDay: null };
export const DEFAULT_AGENT_ACCESS: AgentAccess = "tools";
export const DEFAULT_COLLECT_SETTINGS: CollectSettings = { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 };
export const DEFAULT_AGENT_TRIGGERS: AgentTriggers = { onSourceChange: [], debounceHours: 6 };
export const DEFAULT_AGENT_MEMORY: AgentMemoryConfig = { mode: "off", maxNotes: 20, ttlDays: 30 };
export const DEFAULT_AGENT_PERMISSIONS: AgentPermissions = { level: "read", consults: [] };
export const DEFAULT_GLOBAL_LIMITS: GlobalLimits = { maxRunsPerDay: null, maxTokensPerDay: null };

export const INVESTIGATION_STATUSES = ["open", "answered", "partial", "closed"] as const;
export type InvestigationStatus = (typeof INVESTIGATION_STATUSES)[number];

export interface InvestigationRecord {
  id: string;
  rootRunId: string;
  agentId: string;
  question: string;
  status: InvestigationStatus;
  depth: number;
  requests: number;
  reason: string | null;
  createdAt: number;
  closedAt: number | null;
}

export const MESSAGE_KINDS = ["request", "answer", "finding", "decision-request", "resolution", "notify"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const REQUEST_STATUSES = ["pending", "queued", "running", "answered", "failed", "limited"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export interface MessageRecord {
  id: string;
  investigationId: string;
  runId: string | null;
  fromAgent: string | null;
  toAgent: string | null;
  kind: MessageKind;
  body: string;
  refs: Record<string, string | null>;
  status: RequestStatus | null;
  replyTo: string | null;
  projectId: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export const NOTIFY_SEVERITIES = ["info", "warning", "critical"] as const;
export type NotifySeverity = (typeof NOTIFY_SEVERITIES)[number];

export interface NotificationRecord {
  pinKey: string | null;
  id: string;
  agentId: string | null;
  projectId: string | null;
  decisionId: string | null;
  reportId: string | null;
  runId: string | null;
  title: string;
  body: string;
  severity: NotifySeverity;
  desktop: "pending" | "sent" | "skipped" | "failed";
  desktopReason: string | null;
  createdAt: number;
  readAt: number | null;
  readApproval: NotificationApproval | null;
}

export interface NotificationApproval {
  at: number;
  tool: string;
  text: string;
}

export const PROPOSAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export interface ProposalRecord {
  id: string;
  agentId: string;
  runId: string | null;
  workspace: string;
  repo: string | null;
  title: string;
  prompt: string;
  status: ProposalStatus;
  createdAt: number;
  decidedAt: number | null;
  taskId: string | null;
}

export const CHAIN_STATES = ["active", "paused", "archived"] as const;
export type ChainState = (typeof CHAIN_STATES)[number];

export const CHAIN_FAILURE_MODES = ["continue", "stop"] as const;
export type ChainFailureMode = (typeof CHAIN_FAILURE_MODES)[number];

export interface ChainStage {
  agents: string[];
}

export interface ChainConfig {
  description: string | null;
  stages: ChainStage[];
  schedule: RoutineSchedule | null;
  onFailure: ChainFailureMode;
}

export interface ChainRecord {
  id: string;
  name: string;
  config: ChainConfig;
  state: ChainState;
  createdAt: number;
  updatedAt: number;
}

export const CHAIN_STEP_STATUSES = ["pending", "waiting", "running", "completed", "partial", "failed", "cancelled", "skipped"] as const;
export type ChainStepStatus = (typeof CHAIN_STEP_STATUSES)[number];

export const CHAIN_RUN_TRIGGERS = ["manual", "schedule", "catch-up"] as const;
export type ChainRunTrigger = (typeof CHAIN_RUN_TRIGGERS)[number];

export const CHAIN_RUN_STATUSES = ["running", "completed", "partial", "failed", "cancelled"] as const;
export type ChainRunStatus = (typeof CHAIN_RUN_STATUSES)[number];

export interface ChainStep {
  stage: number;
  agentId: string;
  runId: string | null;
  status: ChainStepStatus;
  note: string | null;
}

export interface ChainRunRecord {
  id: string;
  chainId: string;
  trigger: ChainRunTrigger;
  status: ChainRunStatus;
  stage: number;
  steps: ChainStep[];
  startedAt: number;
  finishedAt: number | null;
}

export const CHAIN_MAX_STAGES = 10;
export const CHAIN_MAX_AGENTS_PER_STAGE = 10;
export const CHAIN_NAME_MAX = 80;
export const CHAIN_DESCRIPTION_MAX = 2000;
