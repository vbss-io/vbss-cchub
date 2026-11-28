import { vi } from "vitest";
import type { OperationsSection, OperationsSections, OperationsState, PauseControls } from "../operations-hooks";
import { loadedOf } from "../operations-model";
import type {
  Loadable,
  OpsAgent,
  OpsAgentConfig,
  OpsAgentDetail,
  OpsCollectionRun,
  OpsActivityItem,
  OpsDecision,
  OpsInvestigation,
  OpsInvestigationDetail,
  OpsMessage,
  OpsNotification,
  OpsOverview,
  OpsOverviewMetric,
  OpsProject,
  OpsProjectDetail,
  OpsProjectOverview,
  OpsProposal,
  OpsReport,
  OpsRun,
  OpsSource,
  OpsSourceCheck,
  OpsStats,
} from "../operations-types";

export const NOW = new Date(2026, 10, 18, 12, 0).getTime();

export const agentConfig = (overrides: Partial<OpsAgentConfig> = {}): OpsAgentConfig => ({
  objective: "Track spending",
  expectedOutcomes: ["Spend per period"],
  projects: ["p1"],
  sources: ["s1"],
  model: null,
  limits: { maxTurns: 30, maxDurationMin: 10, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "Cite sources",
  ...overrides,
});

export const agent = (overrides: Partial<OpsAgent> = {}): OpsAgent => ({
  id: "a1",
  name: "Cost watcher",
  state: "active",
  currentRevision: 2,
  routineId: "rt1",
  config: agentConfig(),
  createdAt: NOW - 86_400_000,
  updatedAt: NOW - 3_600_000,
  ...overrides,
});

export const agentDetail = (overrides: Partial<OpsAgentDetail> = {}): OpsAgentDetail => ({
  ...agent(),
  revisions: [
    { agentId: "a1", revision: 2, config: agentConfig(), createdAt: NOW - 3_600_000 },
    { agentId: "a1", revision: 1, config: agentConfig({ objective: "Older objective" }), createdAt: NOW - 86_400_000 },
  ],
  ...overrides,
});

export const source = (overrides: Partial<OpsSource> = {}): OpsSource => ({
  id: "s1",
  name: "Billing server",
  kind: "mcp",
  projects: ["p1"],
  config: { kind: "mcp", serverName: "billing", command: "npx", args: ["-y", "billing-mcp"], env: { REGION: "east" }, envFile: null },
  mode: "investigation",
  state: "ready",
  lastCheckAt: NOW - 600_000,
  lastCheck: null,
  lastCollectedAt: null,
  lastCollectionStatus: null,
  createdAt: NOW - 86_400_000,
  updatedAt: NOW - 600_000,
  archivedAt: null,
  ...overrides,
});

export const check = (overrides: Partial<OpsSourceCheck> = {}): OpsSourceCheck => ({
  ok: true,
  checkedAt: NOW,
  summary: "Server answered with 3 tools",
  tools: ["list_costs", "get_costs"],
  health: {
    ok: true,
    checkedAt: "2026-11-18T12:00:00Z",
    credential: { state: "valid", expiresAt: null },
    coverage: { from: "2026-10-01", to: "2026-11-17" },
    latestDataAt: "2026-11-17",
    details: { rows: 120, region: "east", stale: false, note: null },
    problems: [],
  },
  problems: [],
  connectionChecked: true,
  ...overrides,
});

export const project = (overrides: Partial<OpsProject> = {}): OpsProject => ({ id: "p1", name: "Platform", slug: "platform", createdAt: NOW - 86_400_000, updatedAt: NOW - 86_400_000, ...overrides });

export const run = (overrides: Partial<OpsRun> = {}): OpsRun => ({
  id: "r1",
  agentId: "a1",
  revision: 2,
  taskId: "t1",
  routineRunId: null,
  trigger: "manual",
  status: "completed",
  stopReason: null,
  startedAt: NOW - 7_200_000,
  finishedAt: NOW - 7_200_000 + 125_000,
  reportId: "rep1",
  error: null,
  durationMs: 125_000,
  tokensIn: 12_000,
  tokensOut: 3_400,
  costUsd: 0.42,
  sourcesUsed: ["s1"],
  ...overrides,
});

export const stats = (overrides: Partial<OpsStats> = {}): OpsStats => ({
  agentId: "a1",
  days: 30,
  since: NOW - 30 * 86_400_000,
  runs: 5,
  byStatus: { waiting: 0, analyzing: 0, completed: 4, partial: 0, failed: 1, cancelled: 0 },
  pricedRuns: 3,
  unpricedRuns: 1,
  totalCostUsd: 1.5,
  avgCostUsd: 0.5,
  avgTokensIn: 10_000,
  avgTokensOut: 2_000,
  avgDurationMs: 90_000,
  sourcesUsed: [{ sourceId: "s1", runs: 4 }],
  talkedWith: [],
  ...overrides,
});

export const report = (overrides: Partial<OpsReport> = {}): OpsReport => ({
  id: "rep1",
  agentId: "a1",
  runId: "r1",
  title: "Weekly cost review",
  periodFrom: "2026-11-10",
  periodTo: "2026-11-17",
  body: "## Findings\n\nSpend is **up** this week.",
  structured: null,
  audience: null,
  createdAt: NOW - 3_600_000,
  readAt: null,
  parentReportId: null,
  ...overrides,
});

export const overview = (overrides: Partial<OpsOverview> = {}): OpsOverview => ({
  paused: false,
  limits: { maxRunsPerDay: null, maxTokensPerDay: null },
  counts: { agents: 2, activeAgents: 1, sources: 3, readySources: 2, unreadReports: 4 },
  nextRuns: [{ kind: "agent", agentId: "a1", agentName: "Cost watcher", routineId: "rt1", nextFireAt: NOW + 3_600_000 }],
  recentReports: [
    { id: "rep1", title: "Weekly cost review", agentId: "a1", createdAt: NOW - 3_600_000, read: false },
    { id: "rep0", title: "Older review", agentId: "a1", createdAt: NOW - 86_400_000, read: true },
  ],
  ...overrides,
});

type SectionData = { [K in OperationsSection]: OperationsSections[K] extends Loadable<infer T> ? T : never };

export type StateOverrides = { [K in OperationsSection]?: OperationsSections[K] | SectionData[K] } & Partial<Pick<OperationsState, "since" | "version" | "reload">>;

const LOADABLE_STATUSES: readonly unknown[] = ["loading", "failed", "loaded"];

const isLoadable = (value: unknown): value is Loadable<unknown> => typeof value === "object" && value !== null && !Array.isArray(value) && "status" in value && LOADABLE_STATUSES.includes(value.status);

const SECTIONS: readonly OperationsSection[] = ["overview", "settings", "agents", "sources", "projects", "reports", "projectOverviews", "decisions", "proposals", "notifications"];

export const SINCE = NOW - 3_600_000;

export const operationsState = (overrides: StateOverrides = {}): OperationsState => {
  const defaults: SectionData = {
    overview: overview(),
    settings: { paused: false, limits: { maxRunsPerDay: 10, maxTokensPerDay: null } },
    agents: [agent()],
    sources: [source()],
    projects: [project()],
    reports: [report()],
    projectOverviews: [],
    decisions: [],
    proposals: [],
    notifications: [],
  };
  const resolved: Record<string, Loadable<unknown>> = {};
  for (const key of SECTIONS) {
    const given = overrides[key];
    resolved[key] = given === undefined ? loadedOf(defaults[key]) : isLoadable(given) ? given : loadedOf(given);
  }
  return {
    ...(resolved as unknown as OperationsSections),
    since: overrides.since ?? { overview: SINCE, settings: SINCE, agents: SINCE, sources: SINCE, projects: SINCE, reports: SINCE, projectOverviews: SINCE, decisions: SINCE, proposals: SINCE, notifications: SINCE },
    version: overrides.version ?? 1,
    reload: overrides.reload ?? vi.fn(async () => undefined),
  };
};

export const collectSource = (overrides: Partial<OpsSource> = {}): OpsSource =>
  source({
    id: "s2",
    name: "Metrics server",
    mode: "collect",
    config: {
      kind: "mcp",
      serverName: "metrics",
      command: "npx",
      args: [],
      env: {},
      envFile: null,
      collect: { everyHours: 12, lookbackDays: 60, changeThresholdPct: 5 },
    },
    lastCollectedAt: NOW - 7_200_000,
    lastCollectionStatus: "ok",
    ...overrides,
  });

export const folderSource = (overrides: Partial<OpsSource> = {}): OpsSource =>
  source({ id: "s3", name: "Exports folder", kind: "path", config: { kind: "path", path: "C:/data", excludePaths: [] }, ...overrides });

export const metric = (overrides: Partial<OpsOverviewMetric> = {}): OpsOverviewMetric => ({
  sourceId: "s2",
  metric: "net_revenue",
  unit: "USD",
  dimensions: { project: "p1", channel: "web" },
  latest: { from: "2026-11-01", to: "2026-11-17", value: 1250.5, completeness: "partial" },
  previous: { from: "2026-10-01", to: "2026-10-31", value: 1000, completeness: "complete" },
  deltaPct: 25.05,
  kind: "periodic",
  latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 1000, completeness: "complete" },
  previousComplete: { from: "2026-09-01", to: "2026-09-30", value: 800, completeness: "complete" },
  completeDelta: { kind: "change", pct: 25, abs: 200, reason: null },
  current: { point: { from: "2026-11-01", to: "2026-11-17", value: 1250.5, completeness: "partial" }, reason: "A partial period is not compared with a complete one.", missing: null },
  average: null,
  missing: null,
  pointMissing: { latest: null, previous: null, latestComplete: null, previousComplete: null },
  ...overrides,
});

export const projectOverview = (overrides: Partial<OpsProjectOverview> = {}): OpsProjectOverview => ({
  project: { id: "p1", name: "Platform", slug: "platform" },
  sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 7_200_000, stale: false, reason: null }],
  metrics: [metric()],
  shared: [],
  latestReports: [{ id: "rep1", agentId: "a1", title: "Weekly cost review", createdAt: NOW - 3_600_000, read: false }],
  openDecisions: 2,
  ...overrides,
});

export const projectDetail = (overrides: Partial<OpsProjectDetail> = {}): OpsProjectDetail => ({
  ...projectOverview(),
  snapshots: [
    {
      sourceId: "s2",
      snapshotId: "snap1",
      collectedAt: NOW - 7_200_000,
      periodFrom: "2026-10-01",
      periodTo: "2026-11-17",
      revision: "rev1",
      series: [
        {
          metric: "net_revenue",
          unit: "USD",
          dimensions: { project: "p1", channel: "web" },
          points: [
            { from: "2026-10-01", to: "2026-10-31", value: 1000, completeness: "complete" },
            { from: "2026-11-01", to: "2026-11-17", value: null, completeness: "unknown", missing: { code: "unknown_by_source", detail: "net_revenue: no rows yet" } },
          ],
        },
      ],
      notes: ["Refunds are not included"],
    },
  ],
  ...overrides,
});

export const decision = (overrides: Partial<OpsDecision> = {}): OpsDecision => ({
  id: "d1",
  reportId: "rep1",
  agentId: "a1",
  projects: ["p1"],
  question: "Keep the item?",
  options: ["Keep", "Remove"],
  owner: "Alex",
  due: "2026-12-01",
  status: "open",
  snoozedUntil: null,
  resolution: null,
  createdAt: NOW - 3_600_000,
  updatedAt: NOW - 3_600_000,
  ...overrides,
});

export const collectionRun = (overrides: Partial<OpsCollectionRun> = {}): OpsCollectionRun => ({
  id: "c1",
  sourceId: "s2",
  startedAt: NOW - 7_200_000,
  finishedAt: NOW - 7_190_000,
  status: "ok",
  snapshotId: "snap1",
  error: null,
  durationMs: 10_000,
  changes: {
    newPoints: 1,
    removedPoints: 0,
    changedValues: 1,
    total: 2,
    truncated: false,
    items: [
      { kind: "new", metric: "net_revenue", unit: "USD", dimensions: { channel: "web" }, from: "2026-11-01", to: "2026-11-17", previous: null, current: 1250.5, deltaPct: null },
      { kind: "changed", metric: "visits", unit: "", dimensions: {}, from: "2026-10-01", to: "2026-10-31", previous: 100, current: 120, deltaPct: 20 },
    ],
  },
  ...overrides,
});

export const activityItem = (overrides: Partial<OpsActivityItem> = {}): OpsActivityItem => ({
  kind: "run",
  id: "r1",
  at: NOW - 3_600_000,
  agentId: "a1",
  title: "Cost watcher: manual run",
  status: "completed",
  investigationId: null,
  refs: { reportId: "rep1" },
  ...overrides,
});

export const investigation = (overrides: Partial<OpsInvestigation> = {}): OpsInvestigation => ({
  id: "inv1",
  rootRunId: "r1",
  agentId: "a1",
  question: "Why did spend grow?",
  status: "answered",
  depth: 1,
  requests: 1,
  reason: null,
  createdAt: NOW - 7_200_000,
  closedAt: NOW - 3_600_000,
  ...overrides,
});

export const message = (overrides: Partial<OpsMessage> = {}): OpsMessage => ({
  id: "m1",
  investigationId: "inv1",
  runId: "r1",
  fromAgent: "a1",
  toAgent: "a2",
  kind: "request",
  body: "Can you confirm the traffic numbers?",
  refs: {},
  status: "answered",
  replyTo: null,
  projectId: null,
  error: null,
  createdAt: NOW - 7_000_000,
  updatedAt: NOW - 6_900_000,
  ...overrides,
});

export const investigationDetail = (overrides: Partial<OpsInvestigationDetail> = {}): OpsInvestigationDetail => ({
  ...investigation(),
  messages: [
    message(),
    message({ id: "m2", runId: "r2", fromAgent: "a2", toAgent: "a1", kind: "answer", body: "Traffic grew 12% in the period.", refs: { reportId: "rep2" }, status: null, replyTo: "m1", createdAt: NOW - 6_000_000 }),
  ],
  ...overrides,
});

export const notification = (overrides: Partial<OpsNotification> = {}): OpsNotification => ({
  id: "n1",
  agentId: "a1",
  runId: "r1",
  title: "Spend doubled",
  body: "Daily spend doubled against the week before.",
  severity: "warning",
  desktop: "sent",
  desktopReason: null,
  createdAt: NOW - 1_800_000,
  readAt: null,
  ...overrides,
});

export const proposal = (overrides: Partial<OpsProposal> = {}): OpsProposal => ({
  id: "pr1",
  agentId: "a1",
  runId: "r1",
  workspace: "main",
  repo: null,
  title: "Cap the batch size",
  prompt: "Lower the batch size to 50 in the export job and add a test.",
  status: "pending",
  createdAt: NOW - 2_400_000,
  decidedAt: null,
  taskId: null,
  ...overrides,
});

export const pauseControls = (overrides: Partial<PauseControls> = {}): PauseControls => ({
  paused: false,
  busy: false,
  error: null,
  confirming: false,
  ask: vi.fn(),
  cancel: vi.fn(),
  pause: vi.fn(async () => undefined),
  resume: vi.fn(async () => undefined),
  ...overrides,
});

export const withoutNextRuns = (state: OperationsState): OperationsState => ({ ...state, overview: loadedOf(overview({ nextRuns: [] })) });
