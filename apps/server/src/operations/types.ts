import type { RoutineSchedule } from "../routine-schedule.js";
import type { SourceHealth } from "./source-contract.js";

export const SOURCE_KINDS = ["mcp", "path", "workspace"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_MODES = ["investigation", "collect"] as const;
export type SourceMode = (typeof SOURCE_MODES)[number];

export const SOURCE_STATES = ["not-configured", "waiting-file", "ready", "degraded", "credential-expired", "paused"] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

export const AGENT_STATES = ["draft", "active", "paused", "archived"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const RUN_TRIGGERS = ["manual", "schedule", "catch-up", "source-change", "follow-up", "ask"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const RUN_STATUSES = ["waiting", "analyzing", "completed", "partial", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const STOP_REASONS = ["turn-limit", "time-limit", "token-limit", "run-limit", "paused", "cancelled", "error"] as const;
export type StopReason = (typeof STOP_REASONS)[number];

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
}

export interface PathSourceConfig {
  kind: "path";
  path: string;
  excludePaths?: string[];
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
}

export interface GlobalLimits {
  maxRunsPerDay: number | null;
  maxTokensPerDay: number | null;
}

export interface ProjectRecord {
  id: string;
  name: string;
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
}

export interface OpsReportPayload {
  title: string;
  period: { from: string | null; to: string | null };
  summary: string;
  facts: { text: string; source: string; period: string | null }[];
  gaps: string[];
  hypotheses: { text: string; confidence: "low" | "medium" | "high" }[];
  recommendations: string[];
  decisions: { question: string; options: string[]; owner: string | null; due: string | null }[];
  sourcesUsed: { sourceId: string; freshness: string | null }[];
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
  createdAt: number;
  updatedAt: number;
}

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
export const DEFAULT_COLLECT_SETTINGS: CollectSettings = { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 };
export const DEFAULT_AGENT_TRIGGERS: AgentTriggers = { onSourceChange: [], debounceHours: 6 };
export const DEFAULT_GLOBAL_LIMITS: GlobalLimits = { maxRunsPerDay: null, maxTokensPerDay: null };
