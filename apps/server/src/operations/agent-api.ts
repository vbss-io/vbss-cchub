import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { getSettings } from "../delegation-store.js";
import { findRepo, findWorkspace } from "../workspaces.js";
import { confirmNote, countRunNoteWrites, forgetNote, listActiveNotes, MAX_NOTES_PER_RUN, rememberNote } from "./agent-memory.js";
import { budgetAfter, clipNotes, compactSeries, composePage, FULL_POINTS_MAX, FULL_SERIES_MAX, fullSeries, headList, pageOf, parseCursor, SERIES_LIMIT_DEFAULT, SERIES_LIMIT_MAX, windowPage } from "./agent-output.js";
import { countSnapshots, getSnapshot, latestSnapshot, listSnapshotHeaders, type SnapshotRecord } from "./collect-store.js";
import { CollabRefused, deferHelp, openInvestigation, recordRunMessage, requestHelp } from "./coordinator.js";
import { cleanOptions, hasHiddenInText, parseDecisionActions } from "./decision-action-parse.js";
import { listDecisions, parseDecisionStatus, parseTopic } from "./decision-store.js";
import { catalogFor, effectiveLayout, validateLayout } from "./dashboard.js";
import { buildSeriesIndex } from "./dashboard-series.js";
import { countRunProposals as countRunDashboardProposals, createProposal as createDashboardProposal } from "./dashboard-store.js";
import { digestResponse } from "./digest.js";
import { countAgentNotificationsSince, countRunDecisions, countRunNotifications, countRunProposals, createAgentDecision, createNotification, createProposal, OpsConflictError } from "./hub-actions.js";
import { DEPTH_DEFAULT, DEPTH_MAX, LIST_ENTRIES_MAX, listFolder, searchFolder, SEARCH_MATCHES_MAX, type FolderSource } from "./ops-files.js";
import { projectGaps, projectOverview, projectsOverview, seriesProjects, type OverviewMetric, type ProjectOverview, type SharedGroup } from "./overview.js";
import { resolveProjectRef } from "./project-slug.js";
import { RUN_TOKEN_HEADER, runOfToken } from "./run-token.js";
import { recordSourceServed } from "./run-sources.js";
import { ANSWER_BODY_MAX } from "./runner.js";
import type { SnapshotSeries } from "./source-contract.js";
import { runGuardView } from "./profile.js";
import { getAgent, getRevision, getSource, listAgents, listProjects, listReports } from "./store.js";
import { NOTIFY_SEVERITIES, type AgentConfig, type AgentMemoryConfig, type AgentRunRecord, type NotifySeverity } from "./types.js";
import { bad, memoryOf, object, permissionsOf, requiredText, stringList } from "./validation.js";
import { config as hubConfig } from "../config.js";

export const MAX_RUN_DECISIONS = 5;
export const MAX_RUN_NOTIFICATIONS = 3;
export const MAX_RUN_PROPOSALS = 3;
export const MAX_RUN_LAYOUTS = 3;
export const DASHBOARD_ANSWER_CHARS = 30_000;
export const CATALOG_ANSWER_CHARS = 36_000;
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
const AGENTS_LIMIT_DEFAULT = 100;
const AGENTS_LIMIT_MAX = 200;
const FILES_ACTIONS = ["list", "search"] as const;
const HUMAN_ONLY_DECISION_FIELDS = ["runAction", "actionOption", "actionRun", "expectedUpdatedAt"] as const;

interface Caller {
  run: AgentRunRecord;
  config: AgentConfig;
  visible: Set<string>;
  memory: AgentMemoryConfig;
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
  callers.set(req, { run, config, visible: new Set([run.agentId, ...permissions.consults]), memory: memoryOf(current.config) });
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

const handleAsync =
  (action: (req: Request, res: Response, caller: Caller) => Promise<void>): RequestHandler =>
  (req, res) => {
    action(req, res, callerOf(req)).catch((err: unknown) => {
      res.status(statusOf(err)).json({ error: err instanceof Error ? err.message : "request failed" });
    });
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

const ATTEMPT_TEXT_MAX = 300;
const cutText = (text: string | null): string | null => (text !== null && text.length > ATTEMPT_TEXT_MAX ? `${text.slice(0, ATTEMPT_TEXT_MAX)}...` : text);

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

function queryDepth(value: unknown): number {
  const text = queryText(value);
  if (text === null) return DEPTH_DEFAULT;
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > DEPTH_MAX) throw new BadRequestError(`depth must be an integer between 1 and ${DEPTH_MAX}`);
  return parsed;
}

function folderSource(caller: Caller, sourceId: string): FolderSource {
  const source = getSource(sourceId);
  if (!source || source.archivedAt !== null) throw new NotFoundError("source not found");
  if (source.config.kind === "mcp") throw new BadRequestError(`ops_files only reads folder sources (kind path or workspace); source "${sourceId}" is an MCP source`);
  const view = runGuardView(caller.config);
  const own = view.roots.find((root) => root.sourceId === sourceId);
  if (!own) {
    const reason = view.unavailable.find((item) => item.sourceId === sourceId)?.reason ?? "the run file guard does not cover it";
    throw new AgentApiError(409, `source "${sourceId}" is not readable in this run: ${reason}`);
  }
  return { root: own.path, roots: view.roots.map(({ path, file, exclude }) => ({ path, file, exclude })), hubDataDir: hubConfig.dataDir };
}

async function filesResponse(req: Request, caller: Caller): Promise<unknown> {
  const sourceId = queryText(req.query.sourceId);
  if (sourceId === null) throw new BadRequestError("sourceId is required");
  ownSource(caller, sourceId);
  const action = FILES_ACTIONS.find((item) => item === queryText(req.query.action));
  if (!action) throw new BadRequestError(`action must be one of: ${FILES_ACTIONS.join(", ")}`);
  const folder = folderSource(caller, sourceId);
  const path = queryText(req.query.path);
  const cursor = parseCursor(req.query.cursor);
  if (action === "list") {
    const depth = queryDepth(req.query.depth);
    const listing = await listFolder(folder, path, depth);
    recordSourceServed(caller.run.id, sourceId);
    const header = { sourceId, action, path: path ?? "", depth };
    const page = pageOf(listing.entries, { limit: LIST_ENTRIES_MAX, cursor, budget: budgetAfter(header) });
    return composePage(page, cursor, (items, meta) => ({ ...meta, ...header, ...(listing.capped || listing.timedOut ? { listingNote: `${listing.timedOut ? "The listing ran out of time." : "The folder is larger than the Hub walks in one call."} Narrow path or depth.` } : {}), entries: items }));
  }
  const query = queryText(req.query.query);
  if (query === null) throw new BadRequestError("query is required for a search");
  const found = await searchFolder(folder, path, query, queryText(req.query.fileGlob));
  recordSourceServed(caller.run.id, sourceId);
  const header = { sourceId, action, path: path ?? "", query };
  const page = pageOf(found.matches, { limit: SEARCH_MATCHES_MAX, cursor, budget: budgetAfter(header) });
  const notes = [
    found.skippedLarge > 0 ? `${found.skippedLarge} file(s) over 1 MB were skipped.` : null,
    found.scanLimitReached ? "The search stopped after visiting the maximum number of files; narrow path or fileGlob." : null,
    found.timedOut ? "The search ran out of time and stopped early; narrow path or fileGlob." : null,
    found.capped ? "More matches exist than the Hub collects in one call; narrow the query, path or fileGlob." : null,
  ].filter((note) => note !== null);
  return composePage(page, cursor, (items, meta) => ({ ...meta, ...header, ...(notes.length > 0 ? { searchNote: notes.join(" ") } : {}), matches: items }));
}

function ownSource(caller: Caller, sourceId: string | null): void {
  if (sourceId !== null && !caller.config.sources.includes(sourceId)) forbid(`source "${sourceId}" is not one of this agent's sources`);
}

export interface SnapshotScope {
  sourceIds: readonly string[];
  ownSource: (sourceId: string | null) => void;
  project: (reference: string) => string;
  served: (sourceId: string) => void;
}

const agentScope = (caller: Caller): SnapshotScope => ({
  sourceIds: caller.config.sources,
  ownSource: (sourceId) => ownSource(caller, sourceId),
  project: (reference) => ownProject(caller, reference),
  served: (sourceId) => recordSourceServed(caller.run.id, sourceId),
});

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

function snapshotEntries(scope: SnapshotScope, filter: SnapshotFilter): SnapshotEntry[] {
  const projects = listProjects();
  const known = new Set(projects.map((project) => project.id));
  const entries: SnapshotEntry[] = [];
  const ids = filter.pinned !== null ? [filter.pinned.sourceId] : filter.sourceId !== null ? [filter.sourceId] : scope.sourceIds;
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

const REACH_SOURCES_MAX = 5;

function emptyReach(scope: SnapshotScope, filter: SnapshotFilter): string {
  const projects = listProjects();
  const known = new Set(projects.map((project) => project.id));
  const ids = filter.pinned !== null ? [filter.pinned.sourceId] : filter.sourceId !== null ? [filter.sourceId] : scope.sourceIds;
  const parts: string[] = [];
  for (const id of ids.slice(0, REACH_SOURCES_MAX)) {
    const source = getSource(id);
    const snapshot = filter.pinned ?? latestSnapshot(id);
    if (!source) continue;
    if (!snapshot) {
      parts.push(`Source ${id} has no snapshot yet.`);
      continue;
    }
    const owners = snapshot.series.map((series) => seriesProjects(series, source, projects).filter((owner) => known.has(owner)));
    const unmatched = owners.filter((list) => list.length === 0).length;
    const projectList = [...new Set(owners.flat())];
    parts.push(`Source ${id} has ${snapshot.series.length} series in the snapshot read: ${unmatched} belong to no project, the others belong to ${projectList.length > 0 ? `project(s) ${projectList.join(", ")}` : "no known project"}.`);
  }
  const filters = [filter.projectId !== null ? `project ${filter.projectId}` : null, filter.sourceId !== null ? `source ${filter.sourceId}` : null, filter.metric !== null ? `metric "${filter.metric}"` : null].filter((item) => item !== null);
  const hint = "Series that belong to no project are only returned when you filter by sourceId without projectId (ops_unmatched_series lists them too); a project only gets the series whose project dimension names it, or the series without a project dimension of a source marked for it.";
  return [`No series matched ${filters.length > 0 ? filters.join(", ") : "this call"}.`, ...parts, hint].join(" ");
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

function historyResponse(req: Request, scope: SnapshotScope, sourceId: string | null): unknown {
  if (sourceId === null) throw new BadRequestError("history needs a sourceId");
  scope.ownSource(sourceId);
  scope.served(sourceId);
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

function pinnedSnapshot(scope: SnapshotScope, snapshotId: string | null, sourceId: string | null): SnapshotRecord | null {
  if (snapshotId === null) return null;
  const snapshot = getSnapshot(snapshotId);
  if (!snapshot) throw new NotFoundError("snapshot not found");
  scope.ownSource(snapshot.sourceId);
  if (sourceId !== null && sourceId !== snapshot.sourceId) throw new BadRequestError(`snapshot "${snapshotId}" belongs to another source than "${sourceId}"`);
  return snapshot;
}

export function snapshotsResponse(req: Request, scope: SnapshotScope): unknown {
  const sourceId = queryText(req.query.sourceId);
  const projectRef = queryText(req.query.projectId);
  const snapshotId = queryText(req.query.snapshotId);
  const full = isTrue(req.query.full);
  if (isTrue(req.query.history)) {
    if (snapshotId !== null) throw new BadRequestError("history and snapshotId cannot be combined");
    return historyResponse(req, scope, sourceId);
  }
  scope.ownSource(sourceId);
  const pinned = pinnedSnapshot(scope, snapshotId, sourceId);
  const projectId = projectRef === null ? null : scope.project(projectRef);
  const points = pointsScope(queryText(req.query.pointsCursor));
  if (points !== null && !full) throw new BadRequestError("pointsCursor needs full");
  const limit = queryLimit(req.query.limit, full ? FULL_SERIES_MAX : SERIES_LIMIT_DEFAULT, full ? FULL_SERIES_MAX : SERIES_LIMIT_MAX);
  const cursor = parseCursor(req.query.cursor);
  const entries = snapshotEntries(scope, { sourceId, projectId, metric: lower(queryText(req.query.metric)), pinned });
  const sources = snapshotSources(entries);
  const empty = points === null && entries.length === 0 ? emptyReach(scope, { sourceId, projectId, metric: lower(queryText(req.query.metric)), pinned }) : null;
  const skip = points?.skip ?? 0;
  const scoped = points === null ? entries : entries.slice(points.start, points.start + points.count);
  const rows = scoped.map((entry) => (full ? fullSeries(entry.sourceId, entry.projectId, entry.series, skip) : compactSeries(entry.sourceId, entry.projectId, entry.series)));
  const remaining = points === null ? rows : rows.filter((row) => "points" in row && row.points.length > 0);
  const budget = budgetAfter({ sources: headList(sources).items });
  const page = points === null ? pageOf(remaining, { limit, cursor, budget }) : pageOf(remaining, { limit: Math.max(remaining.length, 1), cursor: 0, budget });
  const from = points === null ? cursor : 0;
  for (const id of new Set(page.items.map((item) => item.sourceId))) scope.served(id);
  return composePage(page, from, (items, meta) => {
    const shown = new Set(items.map((item) => item.sourceId));
    const listed = headList(sources.filter((source) => shown.has(source.sourceId)));
    const older = full && items.some((item) => "pointsOlder" in item && item.pointsOlder > 0);
    const next = `${points?.start ?? cursor}.${points?.count ?? items.length}.${skip + FULL_POINTS_MAX}`;
    return {
      ...meta,
      ...(empty !== null ? { note: empty } : {}),
      ...(points === null ? {} : { nextCursor: null, note: "These are the older points of the series of one earlier page; only series that still have older points are listed." }),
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
  for (const id of new Set(page.items.map((row) => row.metric.sourceId))) recordSourceServed(caller.run.id, id);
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
    handle((req, res, caller) => {
      const consults = new Set(permissionsOf(caller.config).consults);
      const rows = listAgents().map((agent) => {
        const self = agent.id === caller.run.agentId;
        const consultable = consults.has(agent.id);
        if (!self && !consultable) return { id: agent.id, name: agent.name, self, consultable };
        return { id: agent.id, name: agent.name, state: agent.state, role: clip(agent.config.objective, ROLE_MAX), projects: agent.config.projects, self, consultable };
      });
      const cursor = parseCursor(req.query.cursor);
      const page = pageOf(rows, { limit: queryLimit(req.query.limit, AGENTS_LIMIT_DEFAULT, AGENTS_LIMIT_MAX), cursor });
      res.json(composePage(page, cursor, (items, meta) => ({ ...meta, agents: items })));
    }),
  );

  router.get(
    "/files",
    handleAsync(async (req, res, caller) => {
      res.json(await filesResponse(req, caller));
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
      res.json(snapshotsResponse(req, agentScope(caller)));
    }),
  );

  router.get(
    "/digest",
    handle((req, res, caller) => {
      res.json(digestResponse({ sourceId: queryText(req.query.sourceId), projectId: queryText(req.query.projectId), cursor: req.query.cursor, limit: req.query.limit }, agentScope(caller)));
    }),
  );

  router.get(
    "/decisions",
    handle((req, res, caller) => {
      const status = queryText(req.query.status);
      const projects = new Set(caller.config.projects);
      const rows = listDecisions({ status: status === null ? null : parseDecisionStatus(status) })
        .filter((decision) => caller.visible.has(decision.agentId) || decision.projects.some((project) => projects.has(project)))
        .map(({ actions, actionRun, actionHistory: _history, attempts, ...decision }) => ({ ...decision, actionResult: actionRun === null ? null : { kind: actionRun.kind, status: actionRun.status, summary: actionRun.summary }, attempts: attempts.map((attempt) => ({ ...attempt, resolution: cutText(attempt.resolution), outcome: cutText(attempt.outcome) })), actions: actions.map(({ option, kind }) => ({ option, kind })) }));
      const cursor = parseCursor(req.query.cursor);
      const page = pageOf(rows, { limit: queryLimit(req.query.limit, DECISIONS_LIMIT_DEFAULT, DECISIONS_LIMIT_MAX), cursor });
      res.json(composePage(page, cursor, (items, meta) => ({ ...meta, decisions: items })));
    }),
  );
}

const bodyOf = (req: Request): Record<string, unknown> => object(req.body ?? {}, "body");

function dashboardRead(router: Router): void {
  router.get(
    "/dashboard/catalog",
    handle((req, res, caller) => {
      const projectRef = queryText(req.query.projectId);
      const sourceId = queryText(req.query.sourceId);
      if (sourceId !== null) ownSource(caller, sourceId);
      res.json(catalogFor({ projectId: projectRef === null ? null : ownProject(caller, projectRef), sourceId, metric: queryText(req.query.metric), sourceIds: new Set(caller.config.sources), cap: CATALOG_ANSWER_CHARS }));
    }),
  );

  router.get(
    "/dashboard",
    handle((req, res) => {
      const { layout, source, updatedAt } = effectiveLayout(buildSeriesIndex());
      const pages = layout.pages.map((page) => ({ id: page.id, title: page.title, projectId: page.projectId ?? null, sections: page.sections.length }));
      const wanted = queryText(req.query.page);
      if (wanted !== null) {
        const page = layout.pages.find((item) => item.id === wanted);
        if (!page) throw new NotFoundError("page not found");
        res.json({ source, updatedAt, pages, page });
        return;
      }
      const whole = JSON.stringify(layout).length <= DASHBOARD_ANSWER_CHARS;
      res.json({ source, updatedAt, pages, ...(whole ? { layout } : { layoutOmitted: "The layout is too large for one answer: read one page at a time with ops_dashboard_get { page }." }) });
    }),
  );
}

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
      const when = body.when === undefined || body.when === null ? "now" : body.when === "now" || body.when === "next-run" ? body.when : bad("when must be now or next-run");
      const input = {
        agentId: requiredText(body.agentId, "agentId", 200).trim(),
        question: requiredText(body.question, "question", QUESTION_MAX).trim(),
        projectId,
      };
      res.status(202).json(when === "next-run" ? deferHelp(caller.run, caller.config, input) : requestHelp(caller.run, caller.config, input));
    }),
  );

  router.post(
    "/decisions",
    handle((req, res, caller) => {
      const body = bodyOf(req);
      if (HUMAN_ONLY_DECISION_FIELDS.some((field) => body[field] !== undefined)) forbid("an agent cannot start or mark an action of a decision; only a person can run it from the Hub app");
      requireActions(caller);
      const question = requiredText(body.question, "question", QUESTION_MAX).trim();
      if (hasHiddenInText(question)) throw new BadRequestError("question contains an invisible, bidi or control character");
      const given = stringList(body.options, "options");
      if (given.length > OPTIONS_MAX) throw new BadRequestError(`options must have at most ${OPTIONS_MAX} items`);
      const cleaned = cleanOptions(given);
      if (cleaned.problems.length > 0) throw new BadRequestError(cleaned.problems.join("; "));
      const options = cleaned.options;
      const parsedActions = parseDecisionActions(body.actions, options, { id: caller.run.agentId, config: caller.config, trigger: caller.run.trigger });
      if (parsedActions.problems.length > 0) throw new BadRequestError(parsedActions.problems.join("; "));
      const projects = [...new Set(stringList(body.projects, "projects").map((reference) => ownProject(caller, reference)))];
      const topic = parseTopic(body.topic);
      const decisionId = nullableField(body.decisionId, "decisionId", 200);
      if (body.distinct !== undefined && body.distinct !== null && typeof body.distinct !== "boolean") throw new BadRequestError("distinct must be a boolean");
      cap(countRunDecisions(caller.run.id), MAX_RUN_DECISIONS, "decisions");
      const result = createAgentDecision({
        agentId: caller.run.agentId,
        runId: caller.run.id,
        question,
        options,
        projects,
        owner: nullableField(body.owner, "owner", TITLE_MAX),
        due: nullableField(body.due, "due", TITLE_MAX),
        topic,
        decisionId,
        actions: parsedActions.actions,
        distinct: body.distinct === true,
      });
      if (!result) throw new BadRequestError("question must contain letters or digits");
      if (result.outcome === "similar") {
        const candidates = result.candidates.map((item) => ({ id: item.id, status: item.status, question: item.question, resolution: item.resolution }));
        res.json({ outcome: "similar", candidates });
        return;
      }
      const settled = result.outcome === "already-resolved";
      if (!settled) recordRunMessage(caller.run, "decision-request", question, { decisionId: result.decision.id });
      res.status(result.outcome === "created" ? 201 : 200).json({ id: result.decision.id, outcome: result.outcome, ...(settled ? { resolution: result.decision.resolution } : {}) });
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

function dashboardAction(router: Router): void {
  router.post(
    "/dashboard/propose",
    handle((req, res, caller) => {
      requireActions(caller);
      const body = bodyOf(req);
      cap(countRunDashboardProposals(caller.run.id), MAX_RUN_LAYOUTS, "layout proposals");
      const parsed = validateLayout(body.layout);
      const note = nullableField(body.note, "note", TITLE_MAX);
      const proposal = createDashboardProposal({ layout: parsed.layout, note, agentId: caller.run.agentId, runId: caller.run.id, warnings: parsed.warnings });
      res.status(201).json({ proposalId: proposal.id, status: proposal.status, pages: parsed.layout.pages.length, warnings: parsed.warnings.slice(0, 20), note: "Stored as a proposal. The person previews it and applies or discards it; nothing changed on the live page." });
    }),
  );
}

function requireMemory(caller: Caller): AgentMemoryConfig {
  if (caller.memory.mode !== "notes") forbid("memory is off for this agent; a human can turn it on in the agent settings");
  return caller.memory;
}

function optionalId(value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  return requiredText(value, path, 200).trim();
}

function memoryRouter(router: Router): void {
  router.get(
    "/memory",
    handle((_req, res, caller) => {
      const memory = requireMemory(caller);
      res.json({ maxNotes: memory.maxNotes, ttlDays: memory.ttlDays, notes: listActiveNotes(caller.run.agentId, memory) });
    }),
  );

  router.post(
    "/memory",
    handle((req, res, caller) => {
      const memory = requireMemory(caller);
      const body = bodyOf(req);
      cap(countRunNoteWrites(caller.run.id), MAX_NOTES_PER_RUN, "notes");
      res.json(rememberNote(caller.run.agentId, caller.run.id, { text: body.text, kind: body.kind, replaces: optionalId(body.replaces, "replaces") }, memory));
    }),
  );

  router.post(
    "/memory/:noteId/confirm",
    handle((req, res, caller) => {
      res.json(confirmNote(caller.run.agentId, String(req.params.noteId), requireMemory(caller)));
    }),
  );

  router.delete(
    "/memory/:noteId",
    handle((req, res, caller) => {
      requireMemory(caller);
      forgetNote(caller.run.agentId, String(req.params.noteId));
      res.json({ forgotten: String(req.params.noteId) });
    }),
  );
}

export function agentApiRouter(): Router {
  const router = Router();
  router.use(authenticate);
  readRouter(router);
  dashboardRead(router);
  memoryRouter(router);
  actionRouter(router);
  dashboardAction(router);
  router.use((_req, res) => void res.status(404).json({ error: "unknown agent api endpoint" }));
  return router;
}
