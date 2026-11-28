import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { getSettings } from "../delegation-store.js";
import { findRepo, findWorkspace } from "../workspaces.js";
import { budgetAfter, clipNotes, compactSeries, composePage, FULL_POINTS_MAX, FULL_SERIES_MAX, fullSeries, headList, pageOf, parseCursor, SERIES_LIMIT_DEFAULT, SERIES_LIMIT_MAX, windowPage } from "./agent-output.js";
import { countSnapshots, getSnapshot, latestSnapshot, listSnapshotHeaders, type SnapshotRecord } from "./collect-store.js";
import { CollabRefused, openInvestigation, recordRunMessage, requestHelp } from "./coordinator.js";
import { listDecisions, parseDecisionStatus } from "./decision-store.js";
import { countAgentNotificationsSince, countRunDecisions, countRunNotifications, countRunProposals, createAgentDecision, createNotification, createProposal, OpsConflictError } from "./hub-actions.js";
import { projectGaps, projectOverview, projectsOverview, seriesProjects, type OverviewMetric, type ProjectOverview, type SharedGroup } from "./overview.js";
import { resolveProjectRef } from "./project-slug.js";
import { RUN_TOKEN_HEADER, runOfToken } from "./run-token.js";
import { ANSWER_BODY_MAX } from "./runner.js";
import type { SnapshotSeries } from "./source-contract.js";
import { getAgent, getRevision, getSource, listAgents, listProjects, listReports } from "./store.js";
import { NOTIFY_SEVERITIES, type AgentConfig, type AgentRunRecord, type NotifySeverity } from "./types.js";
import { object, permissionsOf, requiredText, stringList } from "./validation.js";

export const MAX_RUN_DECISIONS = 5;
export const MAX_RUN_NOTIFICATIONS = 3;
export const MAX_RUN_PROPOSALS = 3;
export const MAX_AGENT_NOTIFICATIONS_PER_DAY = 10;
const ROLE_MAX = 300;
const TITLE_MAX = 120;
const NOTIFY_BODY_MAX = 2000;
const QUESTION_MAX = 1000;
const PROMPT_MAX = 20_000;
const OPTIONS_MAX = 10;
const REPORTS_MAX = 5;
const HISTORY_DEFAULT = 20;
const HISTORY_MAX = 200;
const POINTS_CURSOR_RE = /^([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})$/;
const OVERVIEW_LIMIT_DEFAULT = 25;
const OVERVIEW_LIMIT_MAX = 100;
const PROJECTS_LIMIT_DEFAULT = 100;
const PROJECTS_LIMIT_MAX = 200;
const UNMATCHED_LIMIT_DEFAULT = 25;
const UNMATCHED_LIMIT_MAX = 100;
const DECISIONS_LIMIT_DEFAULT = 50;
const DECISIONS_LIMIT_MAX = 200;

interface Caller {
  run: AgentRunRecord;
  config: AgentConfig;
  visible: Set<string>;
}

class AgentApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const callers = new WeakMap<Request, Caller>();

function authenticate(req: Request, res: Response, next: NextFunction): void {
  const run = runOfToken(req.header(RUN_TOKEN_HEADER));
  const revision = run ? getRevision(run.agentId, run.revision) : null;
  const current = run ? getAgent(run.agentId) : null;
  if (!run || !revision || !current) {
    res.status(401).json({ error: "a valid operations run token is required" });
    return;
  }
  const permissions = permissionsOf(current.config);
  const level = run.trigger === "request" ? "read" : permissions.level;
  const config: AgentConfig = { ...revision.config, permissions: { level, consults: [...permissions.consults] } };
  callers.set(req, { run, config, visible: new Set([run.agentId, ...permissions.consults]) });
  next();
}

const callerOf = (req: Request): Caller => callers.get(req) as Caller;

const statusOf = (err: unknown): number => {
  if (err instanceof AgentApiError || err instanceof CollabRefused || err instanceof OpsConflictError) return err.status;
  if (err instanceof BadRequestError) return 400;
  if (err instanceof NotFoundError) return 404;
  return 500;
};

const handle =
  (action: (req: Request, res: Response, caller: Caller) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res, callerOf(req));
    } catch (err) {
      res.status(statusOf(err)).json({ error: err instanceof Error ? err.message : "request failed" });
    }
  };

const forbid = (message: string): never => {
  throw new AgentApiError(403, message);
};

const queryText = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

function queryLimit(value: unknown, fallback: number, max: number): number {
  const text = queryText(value);
  if (text === null) return fallback;
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < 1) throw new BadRequestError(`limit must be an integer between 1 and ${max}`);
  return Math.min(parsed, max);
}

function requireActions(caller: Caller): void {
  if (caller.run.trigger === "request") forbid("a run that answers another agent may only read Hub data");
  if (permissionsOf(caller.config).level !== "hub-actions") forbid("this agent may only read Hub data; Hub actions need the hub-actions permission level");
}

function requireProject(caller: Caller, projectId: string): void {
  if (!caller.config.projects.includes(projectId)) forbid(`project "${projectId}" is not one of this agent's projects`);
}

function scopeOverview<T extends ProjectOverview>(overview: T, caller: Caller): T {
  const sources = new Set(caller.config.sources);
  return {
    ...overview,
    sources: overview.sources.filter((source) => sources.has(source.id)),
    metrics: overview.metrics.filter((metric) => sources.has(metric.sourceId)),
    shared: overview.shared.filter((group) => sources.has(group.sourceId)),
    latestReports: overview.latestReports.filter((report) => caller.visible.has(report.agentId)),
  };
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n[truncated]` : text);

function cap(count: number, max: number, what: string): void {
  if (count >= max) throw new AgentApiError(429, `this run already created ${max} ${what}`);
}

function startOfLocalDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

const isTrue = (value: unknown): boolean => value === "true" || value === "1";

const lower = (value: string | null): string | null => (value === null ? null : value.toLowerCase());

function ownProject(caller: Caller, reference: string): string {
  const resolved = resolveProjectRef(reference, listProjects());
  const id = caller.config.projects.includes(resolved) ? resolved : reference;
  requireProject(caller, id);
  return id;
}

function ownSource(caller: Caller, sourceId: string | null): void {
  if (sourceId !== null && !caller.config.sources.includes(sourceId)) forbid(`source "${sourceId}" is not one of this agent's sources`);
}

interface SnapshotEntry {
  sourceId: string;
  snapshot: SnapshotRecord;
  projectId: string | null;
  series: SnapshotSeries;
}

interface SnapshotFilter {
  sourceId: string | null;
  projectId: string | null;
  metric: string | null;
  pinned: SnapshotRecord | null;
}

function snapshotEntries(caller: Caller, filter: SnapshotFilter): SnapshotEntry[] {
  const projects = listProjects();
  const known = new Set(projects.map((project) => project.id));
  const entries: SnapshotEntry[] = [];
  const ids = filter.pinned !== null ? [filter.pinned.sourceId] : filter.sourceId !== null ? [filter.sourceId] : caller.config.sources;
  for (const id of ids) {
    const source = getSource(id);
    const snapshot = filter.pinned ?? latestSnapshot(id);
    if (!source || !snapshot) continue;
    for (const series of snapshot.series) {
      const owners = seriesProjects(series, source, projects);
      if (filter.projectId !== null && !owners.includes(filter.projectId)) continue;
      if (filter.metric !== null && !series.metric.toLowerCase().includes(filter.metric)) continue;
      entries.push({ sourceId: id, snapshot, projectId: filter.projectId ?? owners.find((owner) => known.has(owner)) ?? null, series });
    }
  }
  return entries;
}

interface SnapshotHeader {
  sourceId: string;
  snapshotId: string;
  collectedAt: number;
  periodFrom: string | null;
  periodTo: string | null;
  notes: string[];
}

function snapshotSources(entries: readonly SnapshotEntry[]): SnapshotHeader[] {
  const seen = new Map<string, SnapshotHeader>();
  for (const { sourceId, snapshot } of entries) {
    if (seen.has(sourceId)) continue;
    seen.set(sourceId, { sourceId, snapshotId: snapshot.id, collectedAt: snapshot.collectedAt, periodFrom: snapshot.periodFrom, periodTo: snapshot.periodTo, notes: clipNotes(snapshot.notes) });
  }
  return [...seen.values()];
}

function historyResponse(req: Request, caller: Caller, sourceId: string | null): unknown {
  if (sourceId === null) throw new BadRequestError("history needs a sourceId");
  ownSource(caller, sourceId);
  const cursor = parseCursor(req.query.cursor);
  const limit = queryLimit(req.query.limit, HISTORY_DEFAULT, HISTORY_MAX);
  const rows = listSnapshotHeaders(sourceId, limit, cursor).map((snapshot) => ({
    snapshotId: snapshot.id,
    collectedAt: snapshot.collectedAt,
    periodFrom: snapshot.periodFrom,
    periodTo: snapshot.periodTo,
    revision: snapshot.revision,
    seriesCount: snapshot.seriesCount,
    notes: clipNotes(snapshot.notes),
  }));
  const page = windowPage(rows, { offset: cursor, total: countSnapshots(sourceId), limit });
  return composePage(page, cursor, (items, meta) => ({ ...meta, history: true, sourceId, snapshots: items }));
}

function pinnedSnapshot(caller: Caller, snapshotId: string | null, sourceId: string | null): SnapshotRecord | null {
  if (snapshotId === null) return null;
  const snapshot = getSnapshot(snapshotId);
  if (!snapshot) throw new NotFoundError("snapshot not found");
  ownSource(caller, snapshot.sourceId);
  if (sourceId !== null && sourceId !== snapshot.sourceId) throw new BadRequestError(`snapshot "${snapshotId}" belongs to another source than "${sourceId}"`);
  return snapshot;
}

function snapshotsResponse(req: Request, caller: Caller): unknown {
  const sourceId = queryText(req.query.sourceId);
  const projectRef = queryText(req.query.projectId);
  const snapshotId = queryText(req.query.snapshotId);
  const full = isTrue(req.query.full);
  if (isTrue(req.query.history)) {
    if (snapshotId !== null) throw new BadRequestError("history and snapshotId cannot be combined");
    return historyResponse(req, caller, sourceId);
  }
  ownSource(caller, sourceId);
  const pinned = pinnedSnapshot(caller, snapshotId, sourceId);
  const projectId = projectRef === null ? null : ownProject(caller, projectRef);
  const scope = pointsScope(queryText(req.query.pointsCursor));
  if (scope !== null && !full) throw new BadRequestError("pointsCursor needs full");
  const limit = queryLimit(req.query.limit, full ? FULL_SERIES_MAX : SERIES_LIMIT_DEFAULT, full ? FULL_SERIES_MAX : SERIES_LIMIT_MAX);
  const cursor = parseCursor(req.query.cursor);
  const entries = snapshotEntries(caller, { sourceId, projectId, metric: lower(queryText(req.query.metric)), pinned });
  const sources = snapshotSources(entries);
  const skip = scope?.skip ?? 0;
  const scoped = scope === null ? entries : entries.slice(scope.start, scope.start + scope.count);
  const rows = scoped.map((entry) => (full ? fullSeries(entry.sourceId, entry.projectId, entry.series, skip) : compactSeries(entry.sourceId, entry.projectId, entry.series)));
  const remaining = scope === null ? rows : rows.filter((row) => "points" in row && row.points.length > 0);
  const budget = budgetAfter({ sources: headList(sources).items });
  const page = scope === null ? pageOf(remaining, { limit, cursor, budget }) : pageOf(remaining, { limit: Math.max(remaining.length, 1), cursor: 0, budget });
  const from = scope === null ? cursor : 0;
  return composePage(page, from, (items, meta) => {
    const shown = new Set(items.map((item) => item.sourceId));
    const listed = headList(sources.filter((source) => shown.has(source.sourceId)));
    const older = full && items.some((item) => "pointsOlder" in item && item.pointsOlder > 0);
    const next = `${scope?.start ?? cursor}.${scope?.count ?? items.length}.${skip + FULL_POINTS_MAX}`;
    return {
      ...meta,
      ...(scope === null ? {} : { nextCursor: null, note: "These are the older points of the series of one earlier page; only series that still have older points are listed." }),
      full,
      snapshotId: pinned?.id ?? null,
      sources: listed.items,
      ...(listed.omitted > 0 ? { sourcesOmitted: listed.omitted } : {}),
      ...(full ? { nextPointsCursor: older ? next : null } : {}),
      ...(older ? { pointsNote: `Older points exist for ${items.filter((item) => "pointsOlder" in item && item.pointsOlder > 0).length} of these series: repeat the call with the same filters and pointsCursor "${next}" to read the next ${FULL_POINTS_MAX} older points of those series only.` } : {}),
      series: items,
    };
  });
}

function pointsScope(value: string | null): { start: number; count: number; skip: number } | null {
  if (value === null) return null;
  const match = POINTS_CURSOR_RE.exec(value);
  if (!match) throw new BadRequestError("pointsCursor must be the nextPointsCursor value of a previous call");
  return { start: Number(match[1]), count: Number(match[2]), skip: Number(match[3]) };
}

interface OverviewRow {
  shared: { sourceId: string; sourceName: string } | null;
  metric: OverviewMetric;
}

function overviewResponse(req: Request, caller: Caller, id: string): unknown {
  const sourceId = queryText(req.query.sourceId);
  ownSource(caller, sourceId);
  const metricFilter = lower(queryText(req.query.metric));
  const detail = scopeOverview(projectOverview(id), caller);
  const wanted = (metric: OverviewMetric): boolean => (sourceId === null || metric.sourceId === sourceId) && (metricFilter === null || metric.metric.toLowerCase().includes(metricFilter));
  const rows: OverviewRow[] = [
    ...detail.metrics.filter(wanted).map((metric) => ({ shared: null, metric })),
    ...detail.shared.flatMap((group) => group.metrics.filter(wanted).map((metric) => ({ shared: { sourceId: group.sourceId, sourceName: group.sourceName }, metric }))),
  ];
  const sources = headList(detail.sources);
  const snapshots = headList(
    detail.snapshots
      .filter((snapshot) => (sourceId === null ? caller.config.sources.includes(snapshot.sourceId) : snapshot.sourceId === sourceId))
      .map(({ series, notes, ...rest }) => ({ ...rest, seriesCount: series.length, notes: clipNotes(notes) })),
  );
  const header = {
    project: detail.project,
    sources: sources.items,
    ...(sources.omitted > 0 ? { sourcesOmitted: sources.omitted } : {}),
    latestReports: detail.latestReports,
    openDecisions: detail.openDecisions,
    snapshots: snapshots.items,
    ...(snapshots.omitted > 0 ? { snapshotsOmitted: snapshots.omitted } : {}),
  };
  const cursor = parseCursor(req.query.cursor);
  const page = pageOf(rows, { limit: queryLimit(req.query.limit, OVERVIEW_LIMIT_DEFAULT, OVERVIEW_LIMIT_MAX), cursor, budget: budgetAfter(header) });
  return composePage(page, cursor, (items, meta) => {
    const groups = new Map<string, SharedGroup>();
    for (const row of items) {
      if (row.shared === null) continue;
      const group = groups.get(row.shared.sourceId) ?? { ...row.shared, metrics: [] };
      group.metrics.push(row.metric);
      groups.set(row.shared.sourceId, group);
    }
    return { ...meta, ...header, metrics: items.filter((row) => row.shared === null).map((row) => row.metric), shared: [...groups.values()] };
  });
}

const STRUCTURED_MAX = 20_000;

function readRouter(router: Router): void {
  router.get(
    "/projects",
    handle((req, res, caller) => {
      const own = new Set(caller.config.projects);
      const rows = projectsOverview()
        .filter((overview) => own.has(overview.project.id))
        .map((overview) => ({ id: overview.project.id, slug: overview.project.slug, name: overview.project.name, sourceIds: scopeOverview(overview, caller).sources.map((source) => source.id) }));
      const cursor = parseCursor(req.query.cursor);
      const page = pageOf(rows, { limit: queryLimit(req.query.limit, PROJECTS_LIMIT_DEFAULT, PROJECTS_LIMIT_MAX), cursor });
      res.json(composePage(page, cursor, (items, meta) => ({ ...meta, projects: items })));
    }),
  );

  router.get(
    "/unmatched",
    handle((req, res, caller) => {
      const sourceId = queryText(req.query.sourceId);
      ownSource(caller, sourceId);
      const metricFilter = lower(queryText(req.query.metric));
      const sources = new Set(caller.config.sources);
      const rows = projectGaps().unmatched.filter(
        (entry) => sources.has(entry.sourceId) && (sourceId === null || entry.sourceId === sourceId) && (metricFilter === null || entry.metric.metric.toLowerCase().includes(metricFilter)),
      );
      const cursor = parseCursor(req.query.cursor);
      const page = pageOf(rows, { limit: queryLimit(req.query.limit, UNMATCHED_LIMIT_DEFAULT, UNMATCHED_LIMIT_MAX), cursor });
      res.json(composePage(page, cursor, (items, meta) => ({ ...meta, unmatched: items })));
    }),
  );

  router.get(
    "/projects/:id/overview",
    handle((req, res, caller) => {
      res.json(overviewResponse(req, caller, ownProject(caller, String(req.params.id))));
    }),
  );

  router.get(
    "/agents",
    handle((_req, res, caller) => {
      const consults = new Set(permissionsOf(caller.config).consults);
      res.json(
        listAgents().map((agent) => {
          const self = agent.id === caller.run.agentId;
          const consultable = consults.has(agent.id);
          if (!self && !consultable) return { id: agent.id, name: agent.name, self, consultable };
          return { id: agent.id, name: agent.name, state: agent.state, role: clip(agent.config.objective, ROLE_MAX), projects: agent.config.projects, self, consultable };
        }),
      );
    }),
  );

  router.get(
    "/reports/latest",
    handle((req, res, caller) => {
      const agentId = queryText(req.query.agentId);
      const projectId = queryText(req.query.projectId);
      if (agentId !== null && !caller.visible.has(agentId)) forbid(`reports of agent "${agentId}" are not visible to this agent`);
      if (projectId !== null) requireProject(caller, projectId);
      const limit = queryLimit(req.query.limit, 1, REPORTS_MAX);
      const agents = (agentId !== null ? [agentId] : [...caller.visible]).filter((id) => projectId === null || (getAgent(id)?.config.projects.includes(projectId) ?? false));
      const reports = agents
        .flatMap((id) => listReports({ agentId: id, limit }))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((report) => ({
          id: report.id,
          agentId: report.agentId,
          title: report.title,
          createdAt: report.createdAt,
          periodFrom: report.periodFrom,
          periodTo: report.periodTo,
          body: clip(report.body, ANSWER_BODY_MAX),
          structured: report.structured !== null && JSON.stringify(report.structured).length > STRUCTURED_MAX ? null : report.structured,
        }));
      const cursor = parseCursor(req.query.cursor);
      const page = pageOf(reports, { limit, cursor });
      res.json(composePage(page, cursor, (items, meta) => ({ ...meta, reports: items })));
    }),
  );

  router.get(
    "/snapshots",
    handle((req, res, caller) => {
      res.json(snapshotsResponse(req, caller));
    }),
  );

  router.get(
    "/decisions",
    handle((req, res, caller) => {
      const status = queryText(req.query.status);
      const projects = new Set(caller.config.projects);
      const rows = listDecisions({ status: status === null ? null : parseDecisionStatus(status) }).filter(
        (decision) => caller.visible.has(decision.agentId) || decision.projects.some((project) => projects.has(project)),
      );
      const cursor = parseCursor(req.query.cursor);
      const page = pageOf(rows, { limit: queryLimit(req.query.limit, DECISIONS_LIMIT_DEFAULT, DECISIONS_LIMIT_MAX), cursor });
      res.json(composePage(page, cursor, (items, meta) => ({ ...meta, decisions: items })));
    }),
  );
}

const bodyOf = (req: Request): Record<string, unknown> => object(req.body ?? {}, "body");

function optionalProject(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") throw new BadRequestError("projectId must be a non-empty string");
  return value;
}

function nullableField(value: unknown, path: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  return requiredText(value, path, max).trim();
}

function parseSeverity(value: unknown): NotifySeverity {
  if (value === undefined) return "info";
  const severity = NOTIFY_SEVERITIES.find((item) => item === value);
  if (!severity) throw new BadRequestError(`severity must be one of: ${NOTIFY_SEVERITIES.join(", ")}`);
  return severity;
}

function actionRouter(router: Router): void {
  router.post(
    "/ask",
    handle((req, res, caller) => {
      const body = bodyOf(req);
      const projectId = optionalProject(body.projectId);
      if (projectId !== null) requireProject(caller, projectId);
      const result = requestHelp(caller.run, caller.config, {
        agentId: requiredText(body.agentId, "agentId", 200).trim(),
        question: requiredText(body.question, "question", QUESTION_MAX).trim(),
        projectId,
      });
      res.status(202).json(result);
    }),
  );

  router.post(
    "/decisions",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const question = requiredText(body.question, "question", QUESTION_MAX).trim();
      const options = stringList(body.options, "options");
      if (options.length > OPTIONS_MAX) throw new BadRequestError(`options must have at most ${OPTIONS_MAX} items`);
      const projects = [...new Set(stringList(body.projects, "projects"))];
      for (const project of projects) requireProject(caller, project);
      cap(countRunDecisions(caller.run.id), MAX_RUN_DECISIONS, "decisions");
      const decision = createAgentDecision({
        agentId: caller.run.agentId,
        runId: caller.run.id,
        question,
        options,
        projects,
        owner: nullableField(body.owner, "owner", TITLE_MAX),
        due: nullableField(body.due, "due", TITLE_MAX),
      });
      if (!decision) throw new BadRequestError("question must contain letters or digits");
      recordRunMessage(caller.run, "decision-request", question, { decisionId: decision.id });
      res.status(201).json(decision);
    }),
  );

  router.post(
    "/notify",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const title = requiredText(body.title, "title", TITLE_MAX).trim();
      const text = requiredText(body.body, "body", NOTIFY_BODY_MAX).trim();
      const severity = parseSeverity(body.severity);
      cap(countRunNotifications(caller.run.id), MAX_RUN_NOTIFICATIONS, "notifications");
      const now = Date.now();
      if (countAgentNotificationsSince(caller.run.agentId, startOfLocalDay(now)) >= MAX_AGENT_NOTIFICATIONS_PER_DAY) {
        throw new AgentApiError(429, `this agent already sent ${MAX_AGENT_NOTIFICATIONS_PER_DAY} notifications today`);
      }
      const { record } = createNotification({ agentId: caller.run.agentId, runId: caller.run.id, title, body: text, severity });
      recordRunMessage(caller.run, "notify", `${title}\n\n${text}`, { notificationId: record.id });
      res.status(201).json(record);
    }),
  );

  router.post(
    "/investigations",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const result = openInvestigation(caller.run, caller.config, {
        question: requiredText(body.question, "question", QUESTION_MAX).trim(),
        agents: stringList(body.agents, "agents"),
      });
      res.status(202).json(result);
    }),
  );

  router.post(
    "/proposals",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      const workspaceName = requiredText(body.workspace, "workspace", 200).trim();
      const workspace = findWorkspace(getSettings().workspacesRoot, workspaceName);
      if (!workspace) throw new BadRequestError(`workspace "${workspaceName}" not found`);
      const repoName = nullableField(body.repo, "repo", 200);
      const repo = repoName === null ? null : findRepo(workspace, repoName);
      if (repoName !== null && !repo) throw new BadRequestError(`repo "${repoName}" is not in workspace "${workspace.name}"`);
      const title = requiredText(body.title, "title", TITLE_MAX).trim();
      const prompt = requiredText(body.prompt, "prompt", PROMPT_MAX);
      cap(countRunProposals(caller.run.id), MAX_RUN_PROPOSALS, "proposals");
      res.status(201).json(createProposal({ agentId: caller.run.agentId, runId: caller.run.id, workspace: workspace.name, repo: repo?.name ?? null, title, prompt }));
    }),
  );
}

export function agentApiRouter(): Router {
  const router = Router();
  router.use(authenticate);
  readRouter(router);
  actionRouter(router);
  router.use((_req, res) => void res.status(404).json({ error: "unknown agent api endpoint" }));
  return router;
}
