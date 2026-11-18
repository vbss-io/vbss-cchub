import type { RoutineSchedule } from "./types";

export type OpsSourceKind = "mcp" | "path" | "workspace";

export type OpsSourceMode = "investigation" | "collect";

export type OpsCredentialState = "valid" | "expiring" | "expired" | "unknown";

export type OpsSourceState = "not-configured" | "waiting-file" | "ready" | "degraded" | "credential-expired" | "paused";

export type OpsAgentState = "draft" | "active" | "paused" | "archived";

export type OpsRunTrigger = "manual" | "schedule" | "catch-up";

export type OpsRunStatus = "waiting" | "analyzing" | "completed" | "partial" | "failed" | "cancelled";

export type OpsStopReason = "turn-limit" | "time-limit" | "token-limit" | "run-limit" | "paused" | "cancelled" | "error";

export interface OpsMcpConfig {
  kind: "mcp";
  serverName: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  envFile: string | null;
}

export interface OpsPathConfig {
  kind: "path";
  path: string;
  excludePaths: string[];
}

export interface OpsWorkspaceConfig {
  kind: "workspace";
  workspace: string;
  mcpServers: string[];
  excludePaths: string[];
}

export type OpsSourceConfig = OpsMcpConfig | OpsPathConfig | OpsWorkspaceConfig;

export type OpsHealthValue = string | number | boolean | null;

export interface OpsSourceHealth {
  ok: boolean;
  checkedAt: string;
  credential: { state: OpsCredentialState; expiresAt: string | null };
  coverage: { from: string | null; to: string | null };
  latestDataAt: string | null;
  details: Record<string, OpsHealthValue>;
  problems: string[];
}

export interface OpsSourceCheck {
  ok: boolean;
  checkedAt: number;
  summary: string;
  tools: string[];
  health: OpsSourceHealth | null;
  problems: string[];
}

export interface OpsSource {
  id: string;
  name: string;
  kind: OpsSourceKind;
  projects: string[];
  config: OpsSourceConfig;
  mode: OpsSourceMode;
  state: OpsSourceState;
  lastCheckAt: number | null;
  lastCheck: OpsSourceCheck | null;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface OpsSourceInput {
  name: string;
  projects: string[];
  config: OpsSourceConfig;
  mode: OpsSourceMode;
}

export interface OpsProject {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface OpsAgentLimits {
  maxTurns: number;
  maxDurationMin: number;
  maxTokensPerRun: number | null;
  maxRunsPerDay: number | null;
}

export interface OpsAgentConfig {
  objective: string;
  expectedOutcomes: string[];
  projects: string[];
  sources: string[];
  model: string | null;
  limits: OpsAgentLimits;
  audience: string | null;
  outputFormat: string;
  stopConditions: string[];
  schedule: RoutineSchedule | null;
  instructions: string;
}

export interface OpsAgent {
  id: string;
  name: string;
  state: OpsAgentState;
  currentRevision: number;
  routineId: string | null;
  config: OpsAgentConfig;
  createdAt: number;
  updatedAt: number;
}

export interface OpsRevision {
  agentId: string;
  revision: number;
  config: OpsAgentConfig;
  createdAt: number;
}

export interface OpsAgentDetail extends OpsAgent {
  revisions: OpsRevision[];
}

export interface OpsRun {
  id: string;
  agentId: string;
  revision: number;
  taskId: string | null;
  routineRunId: string | null;
  trigger: OpsRunTrigger;
  status: OpsRunStatus;
  stopReason: OpsStopReason | null;
  startedAt: number;
  finishedAt: number | null;
  reportId: string | null;
  error: string | null;
  durationMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  sourcesUsed: string[];
}

export interface OpsStats {
  agentId: string;
  days: number;
  since: number;
  runs: number;
  byStatus: Record<OpsRunStatus, number>;
  pricedRuns: number;
  unpricedRuns: number;
  totalCostUsd: number | null;
  avgCostUsd: number | null;
  avgTokensIn: number | null;
  avgTokensOut: number | null;
  avgDurationMs: number | null;
  sourcesUsed: { sourceId: string; runs: number }[];
}

export type OpsConfidence = "low" | "medium" | "high";

export interface OpsReportPayload {
  title: string;
  period: { from: string | null; to: string | null };
  summary: string;
  facts: { text: string; source: string; period: string | null }[];
  gaps: string[];
  hypotheses: { text: string; confidence: OpsConfidence }[];
  recommendations: string[];
  decisions: { question: string; options: string[]; owner: string | null; due: string | null }[];
  sourcesUsed: { sourceId: string; freshness: string | null }[];
}

export interface OpsReport {
  id: string;
  agentId: string;
  runId: string | null;
  title: string;
  periodFrom: string | null;
  periodTo: string | null;
  body: string;
  structured: OpsReportPayload | null;
  audience: string | null;
  createdAt: number;
  readAt: number | null;
}

export interface OpsGlobalLimits {
  maxRunsPerDay: number | null;
  maxTokensPerDay: number | null;
}

export interface OpsSettings {
  paused: boolean;
  limits: OpsGlobalLimits;
}

export interface OpsNextRun {
  agentId: string;
  agentName: string;
  routineId: string;
  nextFireAt: number;
}

export interface OpsOverview {
  paused: boolean;
  limits: OpsGlobalLimits;
  counts: { agents: number; activeAgents: number; sources: number; readySources: number; unreadReports: number };
  nextRuns: OpsNextRun[];
  recentReports: { id: string; title: string; agentId: string; createdAt: number; read: boolean }[];
}

export interface OpsPauseResult {
  paused: boolean;
  cancelled: number;
}

export interface OpsExportWarning {
  source: string;
  location: string;
  reason: string;
}

export interface OpsPlanBucket {
  create: string[];
  update: string[];
  unchanged: string[];
}

export interface OpsImportPlan {
  projects: OpsPlanBucket;
  sources: OpsPlanBucket;
  agents: OpsPlanBucket;
  audiences: OpsPlanBucket;
}

export interface OpsImportResult {
  dryRun: boolean;
  plan: OpsImportPlan;
}

export interface OpsExportResult {
  format: string;
  version: number;
  timezone: string;
  projects: unknown[];
  sources: unknown[];
  agents: unknown[];
  audiences: unknown[];
  warnings: OpsExportWarning[];
}

export interface OpsSourceTestResult {
  source: OpsSource;
  check: OpsSourceCheck;
}

export type OpsSubscribe = (listener: () => void) => () => void;
