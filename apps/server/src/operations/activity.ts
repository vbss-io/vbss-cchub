import { db } from "../db.js";
import "./collect-store.js";
import "./chain-store.js";
import "./collab-store.js";
import "./hub-actions.js";
import { resolveProjectRefs } from "./project-slug.js";
import { listChains } from "./chain-store.js";
import { listAgents, listProjects, listSources } from "./store.js";
import { MONITOR_AGENT_ID, type DecisionActionRun } from "./types.js";

export const ACTIVITY_KINDS = ["run", "collection", "message", "decision", "notification", "proposal", "chain"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export interface ActivityItem {
  kind: ActivityKind;
  id: string;
  at: number;
  agentId: string | null;
  title: string;
  status: string | null;
  investigationId: string | null;
  refs: Record<string, string | null>;
}

export interface ActivityFilter {
  agentId?: string | null;
  projectId?: string | null;
  limit?: number;
}

export const ACTIVITY_LIMIT_DEFAULT = 50;
export const ACTIVITY_LIMIT_MAX = 500;
const TITLE_MAX = 160;

interface Scope {
  agentId: string | null;
  agents: string[] | null;
  sources: string[] | null;
  projectId: string | null;
  limit: number;
}

const clip = (text: string): string => (text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 1)}…` : text);

function scopeOf(filter: ActivityFilter): Scope {
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? ACTIVITY_LIMIT_DEFAULT) || ACTIVITY_LIMIT_DEFAULT, 1), ACTIVITY_LIMIT_MAX);
  const agentId = filter.agentId ?? null;
  const projectId = filter.projectId ?? null;
  if (agentId === null && projectId === null) return { agentId: null, agents: null, sources: null, projectId: null, limit };
  const all = listAgents({ includeArchived: true });
  const agents = all.filter((agent) => (agentId === null || agent.id === agentId) && (projectId === null || agent.config.projects.includes(projectId)));
  const agentSources = agentId === null ? null : new Set(all.find((agent) => agent.id === agentId)?.config.sources ?? []);
  const projects = listProjects();
  const sources = listSources({ includeArchived: true }).filter((source) => (agentSources === null || agentSources.has(source.id)) && (projectId === null || resolveProjectRefs(source.projects, projects).includes(projectId)));
  return { agentId, agents: agents.map((agent) => agent.id), sources: sources.map((source) => source.id), projectId, limit };
}

const inList = (column: string, values: string[] | null, params: (string | number)[]): string | null => {
  if (values === null) return null;
  params.push(JSON.stringify(values));
  return `${column} IN (SELECT value FROM json_each(?))`;
};

function select<T>(sql: string, where: (string | null)[], params: (string | number)[], order: string, limit: number): T[] {
  const clauses = where.filter((clause): clause is string => clause !== null);
  const text = `${sql} ${clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY ${order} DESC, rowid DESC LIMIT ?`;
  return db.prepare(text).all(...params, limit) as T[];
}

function runItems(scope: Scope, names: Map<string, string>): ActivityItem[] {
  const params: (string | number)[] = [];
  const rows = select<{ id: string; agent_id: string; trigger: string; status: string; started_at: number; report_id: string | null; investigation_id: string | null; question: string | null }>(
    `SELECT id, agent_id, trigger, status, started_at, report_id, investigation_id, question FROM ops_agent_runs`,
    [inList("agent_id", scope.agents, params)],
    params,
    "started_at",
    scope.limit,
  );
  return rows.map((row) => ({
    kind: "run",
    id: row.id,
    at: row.started_at,
    agentId: row.agent_id,
    title: clip(`${names.get(row.agent_id) ?? row.agent_id}: ${row.trigger} run${row.question ? ` - ${row.question}` : ""}`),
    status: row.status,
    investigationId: row.investigation_id,
    refs: { reportId: row.report_id },
  }));
}

function collectionItems(scope: Scope, sourceNames: Map<string, string>): ActivityItem[] {
  const params: (string | number)[] = [];
  const rows = select<{ id: string; source_id: string; started_at: number; status: string; snapshot_id: string | null; error: string | null }>(
    `SELECT id, source_id, started_at, status, snapshot_id, error FROM ops_collection_runs`,
    [inList("source_id", scope.sources, params)],
    params,
    "started_at",
    scope.limit,
  );
  return rows.map((row) => ({
    kind: "collection",
    id: row.id,
    at: row.started_at,
    agentId: null,
    title: clip(`Collection of ${sourceNames.get(row.source_id) ?? row.source_id}${row.error ? ` - ${row.error}` : ""}`),
    status: row.status,
    investigationId: null,
    refs: { sourceId: row.source_id, snapshotId: row.snapshot_id },
  }));
}

function messageItems(scope: Scope): ActivityItem[] {
  const params: (string | number)[] = [];
  let where: string | null = null;
  if (scope.agents !== null) {
    params.push(JSON.stringify(scope.agents), JSON.stringify(scope.agents));
    where = `(from_agent IN (SELECT value FROM json_each(?)) OR to_agent IN (SELECT value FROM json_each(?)))`;
  }
  const rows = select<{ id: string; investigation_id: string; run_id: string | null; from_agent: string | null; to_agent: string | null; kind: string; body: string; status: string | null; created_at: number }>(
    `SELECT id, investigation_id, run_id, from_agent, to_agent, kind, body, status, created_at FROM ops_messages`,
    [where],
    params,
    "created_at",
    scope.limit,
  );
  return rows.map((row) => ({
    kind: "message",
    id: row.id,
    at: row.created_at,
    agentId: row.from_agent,
    title: clip(`${row.kind}: ${row.body.split(/\r?\n/)[0] ?? ""}`),
    status: row.status,
    investigationId: row.investigation_id,
    refs: { runId: row.run_id, toAgent: row.to_agent, messageKind: row.kind },
  }));
}

function decisionItems(scope: Scope): ActivityItem[] {
  const params: (string | number)[] = [];
  const where: (string | null)[] = [];
  if (scope.projectId !== null) {
    params.push(scope.projectId);
    where.push(`EXISTS (SELECT 1 FROM json_each(projects) j WHERE j.value = ?)`);
  }
  where.push(inList("agent_id", scope.agentId === null ? null : [scope.agentId], params));
  const rows = select<{ id: string; report_id: string; agent_id: string; question: string; status: string; created_at: number }>(
    `SELECT id, report_id, agent_id, question, status, created_at FROM ops_decisions`,
    where,
    params,
    "created_at",
    scope.limit,
  );
  const created = rows.map((row): ActivityItem => ({ kind: "decision", id: row.id, at: row.created_at, agentId: row.agent_id, title: clip(row.question), status: row.status, investigationId: null, refs: { reportId: row.report_id } }));
  return [...created, ...decisionActionItems(scope, where, params)];
}

function decisionActionItems(scope: Scope, where: (string | null)[], params: (string | number)[]): ActivityItem[] {
  const rows = select<{ id: string; agent_id: string; question: string; action_run: string }>(
    `SELECT id, agent_id, question, action_run FROM ops_decisions`,
    [...where, "action_run IS NOT NULL"],
    params,
    "updated_at",
    scope.limit,
  );
  return rows.flatMap((row): ActivityItem[] => {
    const run = JSON.parse(row.action_run) as DecisionActionRun;
    const refs = { decisionId: row.id, actionKind: run.kind, option: run.option, agentRunId: run.agentRunId, reportId: run.reportId, taskId: run.taskId };
    const started: ActivityItem = { kind: "decision", id: `${row.id}:action-started`, at: run.startedAt, agentId: row.agent_id, title: clip(`Decision action started: ${row.question}`), status: "running", investigationId: null, refs };
    if (run.finishedAt === null) return [started];
    return [started, { kind: "decision", id: `${row.id}:action-finished`, at: run.finishedAt, agentId: row.agent_id, title: clip(`Decision action finished: ${row.question}`), status: run.status, investigationId: null, refs }];
  });
}

function notificationItems(scope: Scope): ActivityItem[] {
  const params: (string | number)[] = [];
  const rows = select<{ id: string; agent_id: string; run_id: string | null; title: string; severity: string; read_at: number | null; created_at: number }>(
    `SELECT id, agent_id, run_id, title, severity, read_at, created_at FROM ops_notifications`,
    [inList("agent_id", scope.agents, params)],
    params,
    "created_at",
    scope.limit,
  );
  return rows.map((row) => ({
    kind: "notification",
    id: row.id,
    at: row.created_at,
    agentId: row.agent_id === MONITOR_AGENT_ID ? null : row.agent_id,
    title: clip(row.title),
    status: row.read_at === null ? "unread" : "read",
    investigationId: null,
    refs: { runId: row.run_id, severity: row.severity },
  }));
}

function proposalItems(scope: Scope): ActivityItem[] {
  const params: (string | number)[] = [];
  const rows = select<{ id: string; agent_id: string; run_id: string | null; title: string; status: string; workspace: string; task_id: string | null; created_at: number }>(
    `SELECT id, agent_id, run_id, title, status, workspace, task_id, created_at FROM ops_proposals`,
    [inList("agent_id", scope.agents, params)],
    params,
    "created_at",
    scope.limit,
  );
  return rows.map((row) => ({
    kind: "proposal",
    id: row.id,
    at: row.created_at,
    agentId: row.agent_id,
    title: clip(row.title),
    status: row.status,
    investigationId: null,
    refs: { runId: row.run_id, workspace: row.workspace, taskId: row.task_id },
  }));
}

function chainItems(scope: Scope): ActivityItem[] {
  const names = new Map(listChains({ includeArchived: true }).map((chain) => [chain.id, chain.name]));
  const rows = db.prepare(`SELECT id, chain_id, trigger, status, steps, started_at, finished_at FROM ops_chain_runs ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(scope.agents === null ? scope.limit : ACTIVITY_LIMIT_MAX) as {
    id: string;
    chain_id: string;
    trigger: string;
    status: string;
    steps: string;
    started_at: number;
    finished_at: number | null;
  }[];
  const inScope = scope.agents === null ? rows : rows.filter((row) => (JSON.parse(row.steps) as { agentId: string }[]).some((step) => scope.agents?.includes(step.agentId)));
  return inScope.flatMap((row): ActivityItem[] => {
    const name = names.get(row.chain_id) ?? row.chain_id;
    const refs = { chainId: row.chain_id, chainRunId: row.id };
    const started: ActivityItem = { kind: "chain", id: row.id, at: row.started_at, agentId: null, title: clip(`Chain ${name}: ${row.trigger} run started`), status: "started", investigationId: null, refs };
    if (row.finished_at === null) return [started];
    return [started, { kind: "chain", id: `${row.id}:finished`, at: row.finished_at, agentId: null, title: clip(`Chain ${name}: run finished`), status: row.status, investigationId: null, refs }];
  });
}

export function listActivity(filter: ActivityFilter = {}): ActivityItem[] {
  const scope = scopeOf(filter);
  const names = new Map(listAgents({ includeArchived: true }).map((agent) => [agent.id, agent.name]));
  const sourceNames = new Map(listSources({ includeArchived: true }).map((source) => [source.id, source.name]));
  return [...runItems(scope, names), ...collectionItems(scope, sourceNames), ...messageItems(scope), ...decisionItems(scope), ...notificationItems(scope), ...proposalItems(scope), ...chainItems(scope)]
    .sort((a, b) => b.at - a.at || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
    .slice(0, scope.limit);
}
