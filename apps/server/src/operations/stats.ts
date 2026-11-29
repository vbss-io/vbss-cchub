import { listTaskEvents, taskCost } from "../delegation-store.js";
import { READ_TOOLS } from "../share-types.js";
import { isInside } from "../workspaces.js";
import { talkedWith, type PairCount } from "./collab-store.js";
import { toolServerName } from "./profile.js";
import { sourcesServedToRun } from "./run-sources.js";
import { getRevision, getSource, listAgentRuns } from "./store.js";
import { RUN_STATUSES, type AgentRunRecord, type RunStatus } from "./types.js";

const DAY_MS = 86_400_000;
const STATS_RUN_LIMIT = 500;

export interface AgentRunView extends AgentRunRecord {
  durationMs: number | null;
  tokensCounted: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  sourcesUsed: string[];
}

interface SourceMatchers {
  servers: { prefix: string; sourceId: string }[];
  paths: { path: string; sourceId: string }[];
}

function matchersFor(run: AgentRunRecord): SourceMatchers {
  const matchers: SourceMatchers = { servers: [], paths: [] };
  const revision = getRevision(run.agentId, run.revision);
  for (const id of revision?.config.sources ?? []) {
    const sourceConfig = getSource(id)?.config;
    if (!sourceConfig) continue;
    const serverNames = sourceConfig.kind === "mcp" ? [sourceConfig.serverName] : sourceConfig.kind === "workspace" ? sourceConfig.mcpServers : [];
    for (const name of serverNames) matchers.servers.push({ prefix: `mcp__${toolServerName(name)}__`, sourceId: id });
    if (sourceConfig.kind === "path") matchers.paths.push({ path: sourceConfig.path, sourceId: id });
  }
  return matchers;
}

export function sourcesUsedByRun(run: AgentRunRecord): string[] {
  if (!run.taskId) return [];
  const matchers = matchersFor(run);
  const used = new Set<string>();
  for (const event of listTaskEvents(run.taskId)) {
    if (event.kind !== "tool") continue;
    const separator = event.text.indexOf(" ");
    const tool = separator >= 0 ? event.text.slice(0, separator) : event.text;
    const detail = separator >= 0 ? event.text.slice(separator + 1).trim() : "";
    for (const server of matchers.servers) if (tool.startsWith(server.prefix)) used.add(server.sourceId);
    if (READ_TOOLS.includes(tool) && detail.length > 0) {
      for (const entry of matchers.paths) if (isInside(detail, entry.path)) used.add(entry.sourceId);
    }
  }
  for (const id of sourcesServedToRun(run.id)) used.add(id);
  return [...used].sort();
}

export function agentRunView(run: AgentRunRecord): AgentRunView {
  const cost = run.taskId ? taskCost(run.taskId) : null;
  return {
    ...run,
    durationMs: run.finishedAt !== null ? run.finishedAt - run.startedAt : null,
    tokensCounted: run.countedTokens,
    tokensIn: cost?.tokensIn ?? null,
    tokensOut: cost?.tokensOut ?? null,
    costUsd: cost?.costUsd ?? null,
    sourcesUsed: sourcesUsedByRun(run),
  };
}

export function agentRunViews(agentId: string, limit?: number): AgentRunView[] {
  return listAgentRuns(agentId, { limit }).map(agentRunView);
}

export interface AgentStats {
  agentId: string;
  days: number;
  since: number;
  runs: number;
  byStatus: Record<RunStatus, number>;
  pricedRuns: number;
  unpricedRuns: number;
  totalCostUsd: number | null;
  avgCostUsd: number | null;
  avgTokensIn: number | null;
  avgTokensOut: number | null;
  avgDurationMs: number | null;
  countedTokens: number | null;
  countedRuns: number;
  uncountedRuns: number;
  sourcesUsed: { sourceId: string; runs: number }[];
  talkedWith: PairCount[];
}

const average = (values: number[]): number | null => (values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length);

const present = (values: (number | null)[]): number[] => values.filter((value): value is number => value !== null);

export function agentStats(agentId: string, days: number, now: number = Date.now()): AgentStats {
  const since = now - days * DAY_MS;
  const views = listAgentRuns(agentId, { since, limit: STATS_RUN_LIMIT }).map(agentRunView);
  const byStatus = Object.fromEntries(RUN_STATUSES.map((status) => [status, 0])) as Record<RunStatus, number>;
  for (const view of views) byStatus[view.status] += 1;
  const executed = views.filter((view) => view.taskId !== null);
  const priced = present(executed.map((view) => view.costUsd));
  const totalCostUsd = priced.length > 0 ? priced.reduce((sum, value) => sum + value, 0) : null;
  const counted = present(executed.map((view) => view.countedTokens));
  const usage = new Map<string, number>();
  for (const view of executed) for (const id of view.sourcesUsed) usage.set(id, (usage.get(id) ?? 0) + 1);
  return {
    agentId,
    days,
    since,
    runs: views.length,
    byStatus,
    pricedRuns: priced.length,
    unpricedRuns: executed.length - priced.length,
    totalCostUsd,
    avgCostUsd: totalCostUsd === null ? null : totalCostUsd / priced.length,
    avgTokensIn: average(present(executed.map((view) => view.tokensIn))),
    avgTokensOut: average(present(executed.map((view) => view.tokensOut))),
    avgDurationMs: average(present(executed.map((view) => view.durationMs))),
    countedTokens: counted.length > 0 ? counted.reduce((sum, value) => sum + value, 0) : null,
    countedRuns: counted.length,
    uncountedRuns: executed.length - counted.length,
    sourcesUsed: [...usage.entries()].map(([sourceId, runs]) => ({ sourceId, runs })).sort((a, b) => b.runs - a.runs || a.sourceId.localeCompare(b.sourceId)),
    talkedWith: talkedWith(agentId, since),
  };
}
