import { vi } from "vitest";
import type { OperationsState } from "../operations-hooks";
import type {
  OpsAgent,
  OpsAgentConfig,
  OpsAgentDetail,
  OpsOverview,
  OpsProject,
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
  ...overrides,
});

export const project = (overrides: Partial<OpsProject> = {}): OpsProject => ({ id: "p1", name: "Platform", createdAt: NOW - 86_400_000, updatedAt: NOW - 86_400_000, ...overrides });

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
  ...overrides,
});

export const overview = (overrides: Partial<OpsOverview> = {}): OpsOverview => ({
  paused: false,
  limits: { maxRunsPerDay: null, maxTokensPerDay: null },
  counts: { agents: 2, activeAgents: 1, sources: 3, readySources: 2, unreadReports: 4 },
  nextRuns: [{ agentId: "a1", agentName: "Cost watcher", routineId: "rt1", nextFireAt: NOW + 3_600_000 }],
  recentReports: [
    { id: "rep1", title: "Weekly cost review", agentId: "a1", createdAt: NOW - 3_600_000, read: false },
    { id: "rep0", title: "Older review", agentId: "a1", createdAt: NOW - 86_400_000, read: true },
  ],
  ...overrides,
});

export const operationsState = (overrides: Partial<OperationsState> = {}): OperationsState => ({
  overview: overview(),
  settings: { paused: false, limits: { maxRunsPerDay: 10, maxTokensPerDay: null } },
  agents: [agent()],
  sources: [source()],
  projects: [project()],
  reports: [report()],
  error: null,
  loaded: true,
  version: 1,
  reload: vi.fn(async () => undefined),
  ...overrides,
});
