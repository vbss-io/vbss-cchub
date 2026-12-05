import type { RoutineSchedule } from "./types";

export type OpsSourceKind = "mcp" | "path" | "workspace";

export type OpsSourceMode = "investigation" | "collect";

export type OpsCredentialState = "valid" | "expiring" | "expired" | "unknown";

export type OpsSourceState = "not-configured" | "waiting-file" | "ready" | "degraded" | "credential-expired" | "paused";

export type OpsAgentState = "draft" | "active" | "paused" | "archived";

export type OpsRunTrigger = "manual" | "schedule" | "catch-up" | "source-change" | "follow-up" | "ask" | "request" | "answers" | "chain" | "breach" | "dashboard";

export type OpsCollectionStatus = "ok" | "unchanged" | "failed";

export type OpsCompleteness = "complete" | "partial" | "unknown";

export type OpsDecisionStatus = "open" | "acknowledged" | "snoozed" | "resolved";

export type OpsRunStatus = "waiting" | "analyzing" | "completed" | "partial" | "failed" | "cancelled";

export type OpsStopReason = "turn-limit" | "time-limit" | "token-limit" | "run-limit" | "paused" | "cancelled" | "error";

export type OpsAgentAccess = "tools" | "snapshots";

export interface OpsCollectSettings {
  everyHours: number;
  lookbackDays: number;
  changeThresholdPct: number;
}

export interface OpsMcpConfig {
  kind: "mcp";
  serverName: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  envFile: string | null;
  collect?: OpsCollectSettings;
  agentAccess?: OpsAgentAccess;
}

export interface OpsPathConfig {
  kind: "path";
  path: string;
  excludePaths: string[];
  collect?: OpsCollectSettings;
}

export interface OpsTableFile {
  name: string;
  bytes: number;
  rows: number;
  rowsSkipped: number;
  series: number;
  skipped: string | null;
  notes: string[];
}

export interface OpsTableFiles {
  files: OpsTableFile[];
  notes: string[];
  collecting: boolean;
}

export interface OpsTableTemplate {
  fileName: string;
  content: string;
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
  connectionChecked: boolean;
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
  lastCollectedAt: number | null;
  lastCollectionStatus: OpsCollectionStatus | null;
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

export interface OpsPinLimits {
  min?: number;
  max?: number;
  criticalMin?: number;
  criticalMax?: number;
  maxMetric?: OpsDashSelectorRef;
}

export interface OpsDashSelectorRef {
  sourceId: string;
  metric: string;
  projectId?: string | null;
  where?: Record<string, string>;
}

export interface OpsPinWatch {
  changePct: number;
  direction: "down" | "up" | "any";
  minBase?: number;
}

export type OpsGoalDirection = "at-least" | "at-most";

export interface OpsPinGoal {
  value: number;
  direction: OpsGoalDirection;
  by?: string;
}

export type OpsPinState = "ok" | "warning" | "critical" | "unknown";

export interface OpsKeyMetricRef {
  sourceId: string;
  metric: string;
  dimensions?: Record<string, string>;
  aggregate?: "sum";
  by?: string;
  label?: string;
  limits?: OpsPinLimits;
  watch?: OpsPinWatch;
  goal?: OpsPinGoal;
  showOnHome?: boolean;
}

export interface OpsPinnedGoal {
  value: number;
  direction: OpsGoalDirection;
  by: string | null;
  met: boolean;
  progressPct: number | null;
}

export interface OpsBriefing {
  counts: { criticalAlerts: number; openDecisions: number; overdueDecisions: number; followUpsDue?: number; breaches?: { warning: number; critical: number } };
  reports: { agentName: string; title: string; createdAt: number }[];
}

export interface OpsProject {
  id: string;
  name: string;
  slug: string;
  keyMetrics?: OpsKeyMetricRef[];
  createdAt: number;
  updatedAt: number;
}

export interface OpsAgentLimits {
  maxTurns: number;
  maxDurationMin: number;
  maxTokensPerRun: number | null;
  maxRunsPerDay: number | null;
}

export interface OpsAgentTriggers {
  onSourceChange: string[];
  debounceHours: number;
  onBreach?: boolean;
}

export type OpsPermissionLevel = "read" | "hub-actions";

export interface OpsAgentPermissions {
  level: OpsPermissionLevel;
  consults: string[];
}

export type OpsMemoryMode = "off" | "notes";

export interface OpsAgentMemory {
  mode: OpsMemoryMode;
  maxNotes: number;
  ttlDays: number;
}

export type OpsNoteKind = "learning" | "baseline" | "caveat";

export interface OpsAgentNote {
  id: string;
  agentId: string;
  kind: OpsNoteKind;
  text: string;
  createdAt: number;
  confirmedAt: number;
  expiresAt: number;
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
  triggers?: OpsAgentTriggers;
  permissions?: OpsAgentPermissions;
  area?: string | null;
  memory?: OpsAgentMemory;
  commitDailyNote?: boolean;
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
  tokensCounted?: number | null;
  costUsd: number | null;
  sourcesUsed: string[];
}

export interface OpsTalkedWith {
  agentId: string;
  asked: number;
  answered: number;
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
  talkedWith?: OpsTalkedWith[];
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
  parentReportId?: string | null;
  git?: OpsReportGitOutcome | null;
}

export type OpsDecisionAction =
  | { option: string; kind: "investigate"; agentId: string; question: string; truncated?: boolean; digest?: string }
  | { option: string; kind: "delegate"; workspace: string; repo?: string; title: string; prompt: string; truncated?: boolean; digest?: string };

export type OpsDecisionActionStatus = "running" | "completed" | "failed" | "cancelled";

export type OpsDecisionActionOrigin = "owner" | "option";

export interface OpsDecisionActionRun {
  option: string | null;
  origin?: OpsDecisionActionOrigin;
  agentId?: string | null;
  summary?: string | null;
  kind: "investigate" | "delegate";
  status: OpsDecisionActionStatus;
  startedAt: number;
  finishedAt: number | null;
  agentRunId: string | null;
  reportId: string | null;
  taskId: string | null;
  error: string | null;
}

export type OpsActionRefusal = "paused" | "agent-unavailable" | "run-limit" | "workspace-missing" | "already-ran" | "stale" | "start-failed" | "invalid-transition";

export interface OpsDecision {
  id: string;
  reportId: string;
  agentId: string;
  projects: string[];
  question: string;
  options: string[];
  owner: string | null;
  due: string | null;
  status: OpsDecisionStatus;
  snoozedUntil: number | null;
  resolution: string | null;
  createdAt: number;
  updatedAt: number;
  topic?: string | null;
  duplicateOf?: string | null;
  chosenOption?: string | null;
  raisedCount?: number;
  similarTo?: string | null;
  followUpAt?: number | null;
  outcome?: string | null;
  outcomeAt?: number | null;
  actions?: OpsDecisionAction[];
  actionRun?: OpsDecisionActionRun | null;
  actionHistory?: OpsDecisionActionRun[];
  done?: boolean;
  attempts?: OpsDecisionAttempt[];
}

export interface OpsDecisionAttempt {
  at: number;
  chosenOption: string | null;
  resolution: string | null;
  outcome: string | null;
  actionKind: "investigate" | "delegate" | null;
  actionStatus: OpsDecisionActionStatus | null;
}

export interface OpsActAgent {
  id: string;
  name: string;
  area: string | null;
  state: OpsAgentState;
  suggested: boolean;
  busy?: boolean;
}

export interface OpsActWorkspace {
  name: string;
  repos: string[];
}

export interface OpsActOptions {
  agents: OpsActAgent[];
  workspaces: OpsActWorkspace[];
  suggestedQuestion: string;
  suggestedTitle: string;
  suggestedPrompt: string;
}

export interface OpsActResolve {
  resolve?: boolean;
  chosenOption?: string;
  resolution?: string;
  followUpInDays?: number;
}

export type OpsActBody =
  | ({ kind: "investigate"; agentId: string; question: string } & OpsActResolve)
  | ({ kind: "delegate"; workspace: string; repo?: string; title: string; prompt: string } & OpsActResolve);

export interface OpsDecisionPatch {
  status: OpsDecisionStatus;
  snoozedUntil?: number;
  resolution?: string;
  chosenOption?: string;
  followUpInDays?: number;
  followUpAt?: number;
  outcome?: string;
  worked?: boolean;
  actionOption?: string;
  runAction?: boolean;
  expectedUpdatedAt?: number;
  actionDigest?: string;
}

export interface OpsSnapshotPoint {
  from: string;
  to: string;
  value: number | null;
  completeness: OpsCompleteness;
  missing?: OpsMissingReason | null;
}

export interface OpsSnapshotSeries {
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  points: OpsSnapshotPoint[];
}

export interface OpsSnapshotRecord {
  id: string;
  sourceId: string;
  collectedAt: number;
  periodFrom: string | null;
  periodTo: string | null;
  revision: string;
  series: OpsSnapshotSeries[];
  notes: string[];
  rawRef: string | null;
}

export interface OpsChangeItem {
  kind: "new" | "removed" | "changed";
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  from: string;
  to: string;
  previous: number | null;
  current: number | null;
  deltaPct: number | null;
}

export interface OpsChangeSummary {
  newPoints: number;
  removedPoints: number;
  changedValues: number;
  total: number;
  items: OpsChangeItem[];
  truncated: boolean;
}

export interface OpsCollectionRun {
  id: string;
  sourceId: string;
  startedAt: number;
  finishedAt: number | null;
  status: OpsCollectionStatus;
  snapshotId: string | null;
  error: string | null;
  durationMs: number | null;
  changes: OpsChangeSummary | null;
}

export interface OpsCollectStarted {
  sourceId: string;
  status: "running" | "queued";
}

export interface OpsUploadInput {
  fileName: string;
  contentBase64: string;
  replace?: boolean;
}

export interface OpsUploadedFile {
  fileName: string;
  size: number;
  replaced: boolean;
}

export interface OpsUploadResult {
  file: OpsUploadedFile;
  source: OpsSource;
  check: OpsSourceCheck;
}

export interface OpsOverviewSource {
  id: string;
  name: string;
  state: OpsSourceState;
  lastCollectedAt: number | null;
  stale: boolean;
  reason: string | null;
}

export interface OpsOverviewPoint {
  from: string;
  to: string;
  value: number | null;
  completeness: OpsCompleteness;
}

export interface OpsOverviewMetric {
  sourceId: string;
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  latest: OpsOverviewPoint | null;
  previous: OpsOverviewPoint | null;
  deltaPct: number | null;
  kind: OpsSeriesKind;
  latestComplete: OpsOverviewPoint | null;
  previousComplete: OpsOverviewPoint | null;
  completeDelta: OpsMetricDelta;
  current: OpsCurrentPeriod | null;
  average: OpsAverageComparison | null;
  missing: OpsMissingReason | null;
  pointMissing: OpsPointMissing;
}

export type OpsSeriesKind = "periodic" | "daily";

export type OpsDeltaKind = "change" | "from_zero" | "no_change" | "unknown";

export interface OpsMetricDelta {
  kind: OpsDeltaKind;
  pct: number | null;
  abs: number | null;
  reason: string | null;
}

export interface OpsCurrentPeriod {
  point: OpsOverviewPoint;
  reason: string | null;
  missing: OpsMissingReason | null;
}

export interface OpsPointMissing {
  latest: OpsMissingReason | null;
  previous: OpsMissingReason | null;
  latestComplete: OpsMissingReason | null;
  previousComplete: OpsMissingReason | null;
}

export interface OpsAverageWindow {
  from: string;
  to: string;
  known: number;
  average: number | null;
}

export interface OpsAverageComparison {
  windowDays: number;
  minKnown: number;
  current: OpsAverageWindow;
  previous: OpsAverageWindow;
}

export type OpsMissingCode = "source_not_ready" | "never_collected" | "collection_failed" | "unknown_by_source" | "period_withheld" | "no_points" | "no_pin_match";

export interface OpsMissingReason {
  code: OpsMissingCode;
  detail: string;
}

export interface OpsSharedGroup {
  sourceId: string;
  sourceName: string;
  metrics: OpsOverviewMetric[];
}

export interface OpsUnmatchedSeries {
  sourceId: string;
  sourceName: string;
  sourceState: OpsSourceState;
  project: string | null;
  markedFor: string[];
  metric: OpsOverviewMetric;
}

export interface OpsMissingSource {
  id: string;
  name: string;
  state: OpsSourceState;
  reason: string;
  projectIds: string[];
}

export interface OpsProjectGaps {
  unmatched: OpsUnmatchedSeries[];
  missingSources: OpsMissingSource[];
}

export interface OpsOverviewReport {
  id: string;
  agentId: string;
  title: string;
  createdAt: number;
  read: boolean;
}

export interface OpsPinnedMetric {
  ref: OpsKeyMetricRef;
  label: string | null;
  matched: number;
  combined: "single" | "sum" | "first" | "none";
  note: string | null;
  metric: OpsOverviewMetric;
  state?: OpsPinState;
  since?: number | null;
  partial?: boolean;
  limits?: OpsPinLimits | null;
  goal?: OpsPinnedGoal | null;
  crossed?: { severity: "warning" | "critical"; text: string } | null;
  cannotEvaluate?: string | null;
}

export interface OpsProjectOverview {
  project: { id: string; name: string; slug: string; keyMetrics?: OpsKeyMetricRef[] };
  sources: OpsOverviewSource[];
  metrics: OpsOverviewMetric[];
  shared: OpsSharedGroup[];
  pinned?: OpsPinnedMetric[];
  latestReports: OpsOverviewReport[];
  openDecisions: number;
}

export interface OpsProjectSnapshot {
  sourceId: string;
  snapshotId: string;
  collectedAt: number;
  periodFrom: string | null;
  periodTo: string | null;
  revision: string;
  series: OpsSnapshotSeries[];
  notes: string[];
}

export interface OpsProjectDetail extends OpsProjectOverview {
  snapshots: OpsProjectSnapshot[];
}

export interface OpsAskResult {
  run: OpsRun;
  queued?: boolean;
}

export type OpsActivityKind = "run" | "collection" | "message" | "decision" | "notification" | "proposal" | "chain";

export interface OpsActivityItem {
  kind: OpsActivityKind;
  id: string;
  at: number;
  agentId: string | null;
  title: string;
  status: string | null;
  investigationId: string | null;
  refs: Record<string, string | null>;
}

export interface OpsActivityFilter {
  agentId?: string;
  projectId?: string;
  limit?: number;
}

export type OpsInvestigationStatus = "open" | "answered" | "partial" | "closed";

export interface OpsInvestigation {
  id: string;
  rootRunId: string | null;
  agentId: string;
  question: string;
  status: OpsInvestigationStatus;
  depth: number;
  requests: number;
  reason: string | null;
  createdAt: number;
  closedAt: number | null;
}

export type OpsMessageKind = "request" | "answer" | "finding" | "decision-request" | "resolution" | "notify";

export type OpsMessageStatus = "pending" | "queued" | "running" | "answered" | "failed" | "limited";

export interface OpsMessage {
  id: string;
  investigationId: string;
  runId: string | null;
  fromAgent: string | null;
  toAgent: string | null;
  kind: OpsMessageKind;
  body: string;
  refs: Record<string, string | null>;
  status: OpsMessageStatus | null;
  replyTo: string | null;
  projectId: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OpsInvestigationDetail extends OpsInvestigation {
  messages: OpsMessage[];
}

export type OpsNotifySeverity = "info" | "warning" | "critical";

export interface OpsNotification {
  id: string;
  agentId: string | null;
  projectId?: string | null;
  decisionId?: string | null;
  reportId?: string | null;
  pinKey?: string | null;
  runId: string | null;
  title: string;
  body: string;
  severity: OpsNotifySeverity;
  desktop: "pending" | "sent" | "skipped" | "failed";
  desktopReason: string | null;
  createdAt: number;
  readAt: number | null;
}

export type OpsProposalStatus = "pending" | "approved" | "rejected";

export interface OpsProposal {
  id: string;
  agentId: string;
  runId: string | null;
  workspace: string;
  repo: string | null;
  title: string;
  prompt: string;
  status: OpsProposalStatus;
  createdAt: number;
  decidedAt: number | null;
  taskId: string | null;
}

export interface OpsGlobalLimits {
  maxRunsPerDay: number | null;
  maxTokensPerDay: number | null;
}

export interface OpsSettings {
  paused: boolean;
  limits: OpsGlobalLimits;
  presetDirs?: string[];
  reportDir?: string | null;
  reportGit?: OpsReportGit;
}

export interface OpsReportGit {
  commit: boolean;
  push: boolean;
}

export type OpsReportGitStatus = "committed" | "pushed" | "no-changes" | "failed";

export interface OpsReportGitOutcome {
  status: OpsReportGitStatus;
  commit: string | null;
  error: string | null;
  at: number;
}

export interface OpsReportExportSummary {
  dir: string;
  written: number;
  skipped: number;
  failed: { reportId: string; error: string }[];
}

export interface OpsNextRun {
  kind?: "agent" | "chain";
  routineId: string;
  nextFireAt: number;
  agentId?: string;
  agentName?: string;
  chainId?: string;
  chainName?: string;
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

export interface OpsPlanTimezone {
  current: string;
  next: string;
  changed: boolean;
}

export interface OpsImportPlan {
  projects: OpsPlanBucket;
  sources: OpsPlanBucket;
  agents: OpsPlanBucket;
  audiences: OpsPlanBucket;
  timezone: OpsPlanTimezone;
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

export interface OpsPresetEnvKey {
  key: string;
  description: string;
  required: boolean;
  secret: boolean;
  example?: string;
}

export interface OpsSourcePreset {
  id: string;
  name: string;
  description: string;
  kind: OpsSourceKind;
  mode: OpsSourceMode;
  mcp?: { serverName: string; command: string; args: string[]; collect?: { everyHours: number; lookbackDays: number }; agentAccess?: OpsAgentAccess };
  env: OpsPresetEnvKey[];
  steps: string[];
  docsUrl?: string;
}

export interface OpsPresets {
  presets: OpsSourcePreset[];
  problems: { file: string; reason: string }[];
}

export interface OpsAlerts {
  critical: OpsNotification[];
}

export type OpsChainState = "active" | "paused" | "archived";

export type OpsChainStepStatus = "pending" | "waiting" | "running" | "completed" | "partial" | "failed" | "cancelled" | "skipped";

export type OpsChainRunStatus = "running" | "completed" | "partial" | "failed" | "cancelled";

export interface OpsChain {
  id: string;
  name: string;
  state: OpsChainState;
  nextRunAt?: number | null;
  config: { description: string | null; stages: { agents: string[] }[]; schedule: RoutineSchedule | null; onFailure: "continue" | "stop" };
  createdAt: number;
  updatedAt: number;
}

export interface OpsChainRun {
  id: string;
  chainId: string;
  trigger: "manual" | "schedule" | "catch-up";
  status: OpsChainRunStatus;
  stage: number;
  steps: { stage: number; agentId: string; runId: string | null; status: OpsChainStepStatus; note: string | null }[];
  startedAt: number;
  finishedAt: number | null;
}

export interface OpsFlowRunning {
  runId: string;
  status: "waiting" | "analyzing";
  trigger: string;
  startedAt: number;
}

export interface OpsFlowAgent {
  id: string;
  name: string;
  area: string | null;
  state: string;
  level: OpsPermissionLevel;
  consults: string[];
  sources: string[];
  projects: string[];
  schedule: RoutineSchedule | null;
  nextRunAt: number | null;
  running: OpsFlowRunning | null;
  lastRun: { status: string; finishedAt: number | null; trigger: string } | null;
  memoryNotes: number;
  onBreach?: boolean;
}

export interface OpsFlowSource {
  id: string;
  name: string;
  kind: string;
  mode: string;
  state: string;
}

export interface OpsFlowChain {
  id: string;
  name: string;
  state: string;
  stages: { agents: string[] }[];
  schedule: RoutineSchedule | null;
  nextRunAt: number | null;
  activeRun: OpsChainRun | null;
}

export type OpsConversationKind = "asking" | "answering" | "deferred";

export interface OpsConversationItem {
  id: string;
  question: string;
  createdAt: number;
}

export interface OpsFlowConversation {
  from: string;
  to: string;
  kind: OpsConversationKind;
  since: number;
  items?: OpsConversationItem[];
  count?: number;
}

export interface OpsDeferredQuestion {
  id: string;
  fromAgentId: string;
  toAgentId: string;
  question: string;
  createdAt: number;
}

export interface OpsFlow {
  agents: OpsFlowAgent[];
  sources: OpsFlowSource[];
  chains: OpsFlowChain[];
  conversations: OpsFlowConversation[];
  attention: { openDecisions: number; criticalAlerts: number; pendingProposals: number; breaches?: number | { warning: number; critical: number } };
}

export interface OpsFlowSummary {
  agents: Pick<OpsFlowAgent, "id" | "running">[];
}

export interface OpsChainInput {
  name: string;
  config: OpsChain["config"];
}

export type OpsSubscribe = (listener: () => void) => () => void;

export type Loadable<T> = { status: "loading" } | { status: "failed"; error: string; last: T | null } | { status: "loaded"; data: T };
