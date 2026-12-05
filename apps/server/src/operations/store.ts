import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { deleteProjectPinStates } from "./pin-state-store.js";
import { slugify, uniqueSlug } from "./project-slug.js";
import type { SourceInput } from "./validation.js";
import {
  DEFAULT_GLOBAL_LIMITS,
  type AgentConfig,
  type AgentRecord,
  type AgentRevisionRecord,
  type AgentRunRecord,
  type AgentState,
  type Audience,
  type CollectionStatus,
  type GlobalLimits,
  type KeyMetricRef,
  type OperationsOverview,
  type OpsReportPayload,
  type ProjectRecord,
  type ReportGitOutcome,
  type ReportRecord,
  type RunStatus,
  type RunTrigger,
  type SourceCheck,
  type SourceConfig,
  type SourceKind,
  type SourceMode,
  type SourceRecord,
  type SourceState,
  type StopReason,
} from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_projects (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ops_sources (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    kind          TEXT NOT NULL,
    projects      TEXT NOT NULL,
    config        TEXT NOT NULL,
    mode          TEXT NOT NULL,
    state         TEXT NOT NULL,
    last_check_at INTEGER,
    last_check    TEXT,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    archived_at   INTEGER
  );
  CREATE TABLE IF NOT EXISTS ops_agents (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    state            TEXT NOT NULL,
    current_revision INTEGER NOT NULL,
    routine_id       TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ops_agent_revisions (
    agent_id   TEXT NOT NULL,
    revision   INTEGER NOT NULL,
    config     TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (agent_id, revision)
  );
  CREATE TABLE IF NOT EXISTS ops_agent_runs (
    id             TEXT PRIMARY KEY,
    agent_id       TEXT NOT NULL,
    revision       INTEGER NOT NULL,
    task_id        TEXT,
    routine_run_id TEXT,
    trigger        TEXT NOT NULL,
    status         TEXT NOT NULL,
    stop_reason    TEXT,
    started_at     INTEGER NOT NULL,
    finished_at    INTEGER,
    report_id      TEXT,
    error          TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ops_agent_runs_agent ON ops_agent_runs(agent_id, started_at);
  CREATE TABLE IF NOT EXISTS ops_reports (
    id          TEXT PRIMARY KEY,
    agent_id    TEXT NOT NULL,
    run_id      TEXT,
    title       TEXT NOT NULL,
    period_from TEXT,
    period_to   TEXT,
    body        TEXT NOT NULL,
    structured  TEXT,
    audience    TEXT,
    created_at  INTEGER NOT NULL,
    read_at     INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ops_reports_agent ON ops_reports(agent_id, created_at);
  CREATE TABLE IF NOT EXISTS ops_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const opsRunColumns = new Set((db.prepare(`PRAGMA table_info(ops_agent_runs)`).all() as { name: string }[]).map((column) => column.name));
if (!opsRunColumns.has("counted_tokens")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN counted_tokens INTEGER`);
if (!opsRunColumns.has("parent_report_id")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN parent_report_id TEXT`);
if (!opsRunColumns.has("question")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN question TEXT`);
if (!opsRunColumns.has("investigation_id")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN investigation_id TEXT`);
if (!opsRunColumns.has("denied_tools")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN denied_tools TEXT`);
if (!opsRunColumns.has("token_hash")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN token_hash TEXT`);
if (!opsRunColumns.has("chain_run_id")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN chain_run_id TEXT`);
if (!opsRunColumns.has("executed_at")) db.exec(`ALTER TABLE ops_agent_runs ADD COLUMN executed_at INTEGER; UPDATE ops_agent_runs SET executed_at = started_at WHERE task_id IS NOT NULL AND status != 'waiting';`);

const opsReportColumns = new Set((db.prepare(`PRAGMA table_info(ops_reports)`).all() as { name: string }[]).map((column) => column.name));
if (!opsReportColumns.has("parent_report_id")) db.exec(`ALTER TABLE ops_reports ADD COLUMN parent_report_id TEXT`);
if (!opsReportColumns.has("git_outcome")) db.exec(`ALTER TABLE ops_reports ADD COLUMN git_outcome TEXT`);

const opsSourceColumns = new Set((db.prepare(`PRAGMA table_info(ops_sources)`).all() as { name: string }[]).map((column) => column.name));
if (!opsSourceColumns.has("last_collected_at")) db.exec(`ALTER TABLE ops_sources ADD COLUMN last_collected_at INTEGER`);
if (!opsSourceColumns.has("last_collection_status")) db.exec(`ALTER TABLE ops_sources ADD COLUMN last_collection_status TEXT`);

const opsProjectColumns = new Set((db.prepare(`PRAGMA table_info(ops_projects)`).all() as { name: string }[]).map((column) => column.name));
if (!opsProjectColumns.has("slug")) db.exec(`ALTER TABLE ops_projects ADD COLUMN slug TEXT`);
if (!opsProjectColumns.has("key_metrics")) db.exec(`ALTER TABLE ops_projects ADD COLUMN key_metrics TEXT`);

export function backfillProjectSlugs(): void {
  const rows = db.prepare(`SELECT id, name, slug FROM ops_projects ORDER BY created_at, rowid`).all() as { id: string; name: string; slug: string | null }[];
  const taken = new Set(rows.flatMap((row) => (row.slug ? [row.slug] : [])));
  const otherIds = (id: string): string[] => rows.filter((row) => row.id !== id).map((row) => row.id.toLowerCase());
  const assign = db.prepare(`UPDATE ops_projects SET slug = ? WHERE id = ?`);
  db.transaction(() => {
    for (const row of rows) {
      if (row.slug) continue;
      const slug = uniqueSlug(slugify(row.name), new Set([...taken, ...otherIds(row.id)]));
      taken.add(slug);
      assign.run(slug, row.id);
    }
  })();
}

backfillProjectSlugs();
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_projects_slug ON ops_projects(slug)`);

const REPORT_LIMIT_DEFAULT = 50;
const REPORT_LIMIT_MAX = 200;
const RECENT_REPORTS = 5;

interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  key_metrics: string | null;
  created_at: number;
  updated_at: number;
}

interface SourceRow {
  id: string;
  name: string;
  kind: SourceKind;
  projects: string;
  config: string;
  mode: SourceMode;
  state: SourceState;
  last_check_at: number | null;
  last_check: string | null;
  last_collected_at: number | null;
  last_collection_status: CollectionStatus | null;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

interface AgentRow {
  id: string;
  name: string;
  state: AgentState;
  current_revision: number;
  routine_id: string | null;
  created_at: number;
  updated_at: number;
  config: string;
}

interface RevisionRow {
  agent_id: string;
  revision: number;
  config: string;
  created_at: number;
}

interface ReportRow {
  id: string;
  agent_id: string;
  run_id: string | null;
  title: string;
  period_from: string | null;
  period_to: string | null;
  body: string;
  structured: string | null;
  audience: string | null;
  parent_report_id: string | null;
  created_at: number;
  read_at: number | null;
  git_outcome: string | null;
}

const toProject = (row: ProjectRow): ProjectRecord => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  keyMetrics: row.key_metrics ? (JSON.parse(row.key_metrics) as KeyMetricRef[]) : [],
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

function sourceConfigOf(raw: string): SourceConfig {
  const parsed = JSON.parse(raw) as SourceConfig;
  return parsed.kind === "mcp" ? parsed : { ...parsed, excludePaths: Array.isArray(parsed.excludePaths) ? parsed.excludePaths : [] };
}

const toSource = (row: SourceRow): SourceRecord => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  projects: JSON.parse(row.projects) as string[],
  config: sourceConfigOf(row.config),
  mode: row.mode,
  state: row.state,
  lastCheckAt: row.last_check_at,
  lastCheck: row.last_check ? (JSON.parse(row.last_check) as SourceCheck) : null,
  lastCollectedAt: row.last_collected_at,
  lastCollectionStatus: row.last_collection_status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
});

const toAgent = (row: AgentRow): AgentRecord => ({
  id: row.id,
  name: row.name,
  state: row.state,
  currentRevision: row.current_revision,
  routineId: row.routine_id,
  config: JSON.parse(row.config) as AgentConfig,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toRevision = (row: RevisionRow): AgentRevisionRecord => ({
  agentId: row.agent_id,
  revision: row.revision,
  config: JSON.parse(row.config) as AgentConfig,
  createdAt: row.created_at,
});

const toReport = (row: ReportRow): ReportRecord => ({
  id: row.id,
  agentId: row.agent_id,
  runId: row.run_id,
  title: row.title,
  periodFrom: row.period_from,
  periodTo: row.period_to,
  body: row.body,
  structured: row.structured ? (JSON.parse(row.structured) as OpsReportPayload) : null,
  audience: row.audience,
  parentReportId: row.parent_report_id,
  createdAt: row.created_at,
  readAt: row.read_at,
  git: row.git_outcome ? (JSON.parse(row.git_outcome) as ReportGitOutcome) : null,
});

const projectColumns = `id, name, slug, key_metrics, created_at, updated_at`;

export function listProjects(): ProjectRecord[] {
  return (db.prepare(`SELECT ${projectColumns} FROM ops_projects ORDER BY name COLLATE NOCASE, id`).all() as ProjectRow[]).map(toProject);
}

export function getProject(id: string): ProjectRecord | null {
  const row = db.prepare(`SELECT ${projectColumns} FROM ops_projects WHERE id = ?`).get(id) as ProjectRow | undefined;
  return row ? toProject(row) : null;
}

export function assertSlugFree(slug: string, ownerId: string | null): void {
  const holder = db.prepare(`SELECT name FROM ops_projects WHERE slug = ? AND id IS NOT ?`).get(slug, ownerId) as { name: string } | undefined;
  if (holder) throw new BadRequestError(`slug "${slug}" is already used by project "${holder.name}"`);
  const identified = db.prepare(`SELECT name FROM ops_projects WHERE lower(id) = ? AND id IS NOT ?`).get(slug, ownerId) as { name: string } | undefined;
  if (identified) throw new BadRequestError(`slug "${slug}" is the id of project "${identified.name}"`);
}

export function clearProjectSlugs(ids: readonly string[]): void {
  const clear = db.prepare(`UPDATE ops_projects SET slug = NULL WHERE id = ?`);
  for (const id of ids) clear.run(id);
}

export function derivedSlug(name: string, ownerId: string | null): string {
  const rows = db.prepare(`SELECT id, slug FROM ops_projects WHERE id IS NOT ?`).all(ownerId) as { id: string; slug: string | null }[];
  return uniqueSlug(slugify(name), new Set(rows.flatMap((row) => (row.slug ? [row.slug, row.id.toLowerCase()] : [row.id.toLowerCase()]))));
}

export function upsertProject(id: string, name: string, slug?: string, keyMetrics?: readonly KeyMetricRef[]): ProjectRecord {
  const apply = db.transaction((): void => {
    const existing = getProject(id);
    const next = slug ?? existing?.slug ?? derivedSlug(name, id);
    assertSlugFree(next, id);
    const now = Date.now();
    const pins = JSON.stringify(keyMetrics ?? existing?.keyMetrics ?? []);
    db.prepare(
      `INSERT INTO ops_projects (id, name, slug, key_metrics, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, slug = excluded.slug, key_metrics = excluded.key_metrics, updated_at = excluded.updated_at`,
    ).run(id, name, next, pins, now, now);
  });
  apply();
  return getProject(id) as ProjectRecord;
}

export const createProject = (name: string, keyMetrics?: readonly KeyMetricRef[]): ProjectRecord => upsertProject(randomUUID(), name, undefined, keyMetrics);

export function updateProject(id: string, patch: { name?: string; slug?: string; keyMetrics?: readonly KeyMetricRef[] }): ProjectRecord {
  const current = getProject(id);
  if (!current) throw new NotFoundError("project not found");
  return upsertProject(id, patch.name ?? current.name, patch.slug, patch.keyMetrics);
}

export function deleteProject(id: string): void {
  if (db.prepare(`DELETE FROM ops_projects WHERE id = ?`).run(id).changes === 0) throw new NotFoundError("project not found");
  deleteProjectPinStates(id);
}

const sourceColumns = `id, name, kind, projects, config, mode, state, last_check_at, last_check, last_collected_at, last_collection_status, created_at, updated_at, archived_at`;

export function listSources(options: { includeArchived?: boolean } = {}): SourceRecord[] {
  const where = options.includeArchived ? "" : "WHERE archived_at IS NULL";
  return (db.prepare(`SELECT ${sourceColumns} FROM ops_sources ${where} ORDER BY name COLLATE NOCASE, id`).all() as SourceRow[]).map(toSource);
}

export function getSource(id: string): SourceRecord | null {
  const row = db.prepare(`SELECT ${sourceColumns} FROM ops_sources WHERE id = ?`).get(id) as SourceRow | undefined;
  return row ? toSource(row) : null;
}

export function createSource(input: SourceInput, id: string = randomUUID()): SourceRecord {
  const now = Date.now();
  db.prepare(
    `INSERT INTO ops_sources (id, name, kind, projects, config, mode, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'not-configured', ?, ?)`,
  ).run(id, input.name, input.kind, JSON.stringify(input.projects), JSON.stringify(input.config), input.mode, now, now);
  return getSource(id) as SourceRecord;
}

function withoutCollect(config: SourceConfig): SourceConfig {
  if (config.kind !== "mcp") return config;
  const { collect: _collect, ...rest } = config;
  return rest;
}

export function updateSource(id: string, input: SourceInput, revive = false): SourceRecord {
  const current = getSource(id);
  if (!current) throw new NotFoundError("source not found");
  const configChanged = JSON.stringify(withoutCollect(current.config)) !== JSON.stringify(withoutCollect(input.config));
  const now = Date.now();
  db.prepare(
    `UPDATE ops_sources SET name = ?, kind = ?, projects = ?, config = ?, mode = ?, updated_at = ?,
       archived_at = CASE WHEN ? THEN NULL ELSE archived_at END,
       state = CASE WHEN ? THEN 'not-configured' ELSE state END,
       last_check = CASE WHEN ? THEN NULL ELSE last_check END,
       last_check_at = CASE WHEN ? THEN NULL ELSE last_check_at END
     WHERE id = ?`,
  ).run(input.name, input.kind, JSON.stringify(input.projects), JSON.stringify(input.config), input.mode, now, +revive, +configChanged, +configChanged, +configChanged, id);
  return getSource(id) as SourceRecord;
}

export function archiveSource(id: string): SourceRecord {
  if (!getSource(id)) throw new NotFoundError("source not found");
  const now = Date.now();
  db.prepare(`UPDATE ops_sources SET archived_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
  return getSource(id) as SourceRecord;
}

export function recordSourceCheck(id: string, state: SourceState, check: SourceCheck): SourceRecord {
  if (!getSource(id)) throw new NotFoundError("source not found");
  db.prepare(`UPDATE ops_sources SET state = ?, last_check = ?, last_check_at = ?, updated_at = ? WHERE id = ?`).run(state, JSON.stringify(check), check.checkedAt, Date.now(), id);
  return getSource(id) as SourceRecord;
}

export function recordSourceCollection(id: string, at: number, status: CollectionStatus): void {
  db.prepare(`UPDATE ops_sources SET last_collected_at = ?, last_collection_status = ? WHERE id = ?`).run(at, status, id);
}

const agentSelect = `SELECT a.id, a.name, a.state, a.current_revision, a.routine_id, a.created_at, a.updated_at, r.config
  FROM ops_agents a JOIN ops_agent_revisions r ON r.agent_id = a.id AND r.revision = a.current_revision`;

export function listAgents(options: { includeArchived?: boolean } = {}): AgentRecord[] {
  const where = options.includeArchived ? "" : "WHERE a.state != 'archived'";
  return (db.prepare(`${agentSelect} ${where} ORDER BY a.name COLLATE NOCASE, a.id`).all() as AgentRow[]).map(toAgent);
}

export function getAgent(id: string): AgentRecord | null {
  const row = db.prepare(`${agentSelect} WHERE a.id = ?`).get(id) as AgentRow | undefined;
  return row ? toAgent(row) : null;
}

export function listRevisions(agentId: string): AgentRevisionRecord[] {
  const rows = db.prepare(`SELECT agent_id, revision, config, created_at FROM ops_agent_revisions WHERE agent_id = ? ORDER BY revision DESC`).all(agentId) as RevisionRow[];
  return rows.map(toRevision);
}

export function getRevision(agentId: string, revision: number): AgentRevisionRecord | null {
  const row = db.prepare(`SELECT agent_id, revision, config, created_at FROM ops_agent_revisions WHERE agent_id = ? AND revision = ?`).get(agentId, revision) as RevisionRow | undefined;
  return row ? toRevision(row) : null;
}

export function createAgent(name: string, config: AgentConfig, id: string = randomUUID(), state: AgentState = "draft"): AgentRecord {
  const now = Date.now();
  const insert = db.transaction(() => {
    db.prepare(`INSERT INTO ops_agents (id, name, state, current_revision, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`).run(id, name, state, now, now);
    db.prepare(`INSERT INTO ops_agent_revisions (agent_id, revision, config, created_at) VALUES (?, 1, ?, ?)`).run(id, JSON.stringify(config), now);
  });
  insert();
  return getAgent(id) as AgentRecord;
}

export interface AgentUpdate {
  name?: string;
  config?: AgentConfig;
  state?: AgentState;
}

export function updateAgent(id: string, patch: AgentUpdate): { agent: AgentRecord; revisionCreated: boolean } {
  const apply = db.transaction((): boolean => {
    const current = getAgent(id);
    if (!current) throw new NotFoundError("agent not found");
    const now = Date.now();
    const changed = patch.config !== undefined && JSON.stringify(patch.config) !== JSON.stringify(current.config);
    const revision = changed ? current.currentRevision + 1 : current.currentRevision;
    if (changed) {
      db.prepare(`INSERT INTO ops_agent_revisions (agent_id, revision, config, created_at) VALUES (?, ?, ?, ?)`).run(id, revision, JSON.stringify(patch.config), now);
    }
    db.prepare(`UPDATE ops_agents SET name = ?, state = ?, current_revision = ?, updated_at = ? WHERE id = ?`).run(patch.name ?? current.name, patch.state ?? current.state, revision, now, id);
    return changed;
  });
  const revisionCreated = apply();
  return { agent: getAgent(id) as AgentRecord, revisionCreated };
}

export function setAgentState(id: string, state: AgentState): AgentRecord {
  return updateAgent(id, { state }).agent;
}

export function setAgentRoutine(id: string, routineId: string | null): AgentRecord {
  if (!getAgent(id)) throw new NotFoundError("agent not found");
  db.prepare(`UPDATE ops_agents SET routine_id = ?, updated_at = ? WHERE id = ?`).run(routineId, Date.now(), id);
  return getAgent(id) as AgentRecord;
}

export interface NewReport {
  agentId: string;
  runId?: string | null;
  title: string;
  periodFrom?: string | null;
  periodTo?: string | null;
  body: string;
  structured?: OpsReportPayload | null;
  audience?: string | null;
  parentReportId?: string | null;
}

const reportColumns = `id, agent_id, run_id, title, period_from, period_to, body, structured, audience, parent_report_id, created_at, read_at, git_outcome`;

export function createReport(input: NewReport): ReportRecord {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO ops_reports (id, agent_id, run_id, title, period_from, period_to, body, structured, audience, parent_report_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.agentId,
    input.runId ?? null,
    input.title,
    input.periodFrom ?? null,
    input.periodTo ?? null,
    input.body,
    input.structured ? JSON.stringify(input.structured) : null,
    input.audience ?? null,
    input.parentReportId ?? null,
    Date.now(),
  );
  return getReport(id) as ReportRecord;
}

export function getReport(id: string): ReportRecord | null {
  const row = db.prepare(`SELECT ${reportColumns} FROM ops_reports WHERE id = ?`).get(id) as ReportRow | undefined;
  return row ? toReport(row) : null;
}

export function listReports(options: { agentId?: string | null; limit?: number } = {}): ReportRecord[] {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? REPORT_LIMIT_DEFAULT) || REPORT_LIMIT_DEFAULT, 1), REPORT_LIMIT_MAX);
  const rows = options.agentId
    ? db.prepare(`SELECT ${reportColumns} FROM ops_reports WHERE agent_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(options.agentId, limit)
    : db.prepare(`SELECT ${reportColumns} FROM ops_reports ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limit);
  return (rows as ReportRow[]).map(toReport);
}

export function setReportGit(id: string, outcome: ReportGitOutcome): void {
  db.prepare(`UPDATE ops_reports SET git_outcome = ? WHERE id = ?`).run(JSON.stringify(outcome), id);
}

export function listReportIds(): string[] {
  return (db.prepare(`SELECT id FROM ops_reports ORDER BY created_at ASC, rowid ASC`).all() as { id: string }[]).map((row) => row.id);
}

export function markReportRead(id: string): ReportRecord {
  if (!getReport(id)) throw new NotFoundError("report not found");
  db.prepare(`UPDATE ops_reports SET read_at = COALESCE(read_at, ?) WHERE id = ?`).run(Date.now(), id);
  return getReport(id) as ReportRecord;
}

function getOpsSetting(key: string): string | null {
  const row = db.prepare(`SELECT value FROM ops_settings WHERE key = ?`).get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function setOpsSetting(key: string, value: string): void {
  db.prepare(`INSERT INTO ops_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}

export const isPaused = (): boolean => getOpsSetting("paused") === "1";

export const setPaused = (paused: boolean): void => setOpsSetting("paused", paused ? "1" : "0");

export function getGlobalLimits(): GlobalLimits {
  const raw = getOpsSetting("limits");
  return raw ? { ...DEFAULT_GLOBAL_LIMITS, ...(JSON.parse(raw) as Partial<GlobalLimits>) } : { ...DEFAULT_GLOBAL_LIMITS };
}

export const setGlobalLimits = (limits: GlobalLimits): void => setOpsSetting("limits", JSON.stringify(limits));

export function getTimezone(): string {
  return getOpsSetting("timezone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export const setTimezone = (timezone: string): void => setOpsSetting("timezone", timezone);

export function getAudiences(): Audience[] {
  const raw = getOpsSetting("audiences");
  return raw ? (JSON.parse(raw) as Audience[]) : [];
}

export const setAudiences = (audiences: Audience[]): void => setOpsSetting("audiences", JSON.stringify(audiences));

export function getOverview(): OperationsOverview {
  const agents = listAgents();
  const sources = listSources();
  const unread = db.prepare(`SELECT COUNT(*) AS total FROM ops_reports WHERE read_at IS NULL`).get() as { total: number };
  return {
    paused: isPaused(),
    limits: getGlobalLimits(),
    counts: {
      agents: agents.length,
      activeAgents: agents.filter((agent) => agent.state === "active").length,
      sources: sources.length,
      readySources: sources.filter((source) => source.state === "ready").length,
      unreadReports: unread.total,
    },
    nextRuns: [],
    recentReports: listReports({ limit: RECENT_REPORTS }).map((report) => ({
      id: report.id,
      title: report.title,
      agentId: report.agentId,
      createdAt: report.createdAt,
      read: report.readAt !== null,
    })),
  };
}

interface AgentRunRow {
  id: string;
  agent_id: string;
  revision: number;
  task_id: string | null;
  routine_run_id: string | null;
  trigger: RunTrigger;
  status: RunStatus;
  stop_reason: StopReason | null;
  started_at: number;
  finished_at: number | null;
  report_id: string | null;
  error: string | null;
  counted_tokens: number | null;
  parent_report_id: string | null;
  question: string | null;
  investigation_id: string | null;
  chain_run_id: string | null;
  denied_tools: string | null;
}

function parseDeniedTools(value: string | null): string[] {
  if (value === null) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

const toAgentRun = (row: AgentRunRow): AgentRunRecord => ({
  id: row.id,
  agentId: row.agent_id,
  revision: row.revision,
  taskId: row.task_id,
  routineRunId: row.routine_run_id,
  trigger: row.trigger,
  status: row.status,
  stopReason: row.stop_reason,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  reportId: row.report_id,
  error: row.error,
  countedTokens: row.counted_tokens,
  parentReportId: row.parent_report_id,
  question: row.question,
  investigationId: row.investigation_id,
  chainRunId: row.chain_run_id,
  deniedTools: parseDeniedTools(row.denied_tools),
});

const runColumns = `id, agent_id, revision, task_id, routine_run_id, trigger, status, stop_reason, started_at, finished_at, report_id, error, counted_tokens, parent_report_id, question, investigation_id, chain_run_id, denied_tools`;
const RUN_LIMIT_DEFAULT = 50;
const RUN_LIMIT_MAX = 500;
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ["waiting", "analyzing"];

export interface NewAgentRun {
  agentId: string;
  revision: number;
  trigger: RunTrigger;
  status: RunStatus;
  routineRunId?: string | null;
  stopReason?: StopReason | null;
  error?: string | null;
  startedAt?: number;
  parentReportId?: string | null;
  question?: string | null;
  investigationId?: string | null;
  chainRunId?: string | null;
}

export function createAgentRun(input: NewAgentRun, id: string = randomUUID()): AgentRunRecord {
  const startedAt = input.startedAt ?? Date.now();
  const final = !(ACTIVE_RUN_STATUSES as readonly string[]).includes(input.status);
  db.prepare(
    `INSERT INTO ops_agent_runs (id, agent_id, revision, task_id, routine_run_id, trigger, status, stop_reason, started_at, finished_at, report_id, error, parent_report_id, question, investigation_id, chain_run_id)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.agentId,
    input.revision,
    input.routineRunId ?? null,
    input.trigger,
    input.status,
    input.stopReason ?? null,
    startedAt,
    final ? startedAt : null,
    input.error ?? null,
    input.parentReportId ?? null,
    input.question ?? null,
    input.investigationId ?? null,
    input.chainRunId ?? null,
  );
  return getAgentRun(id) as AgentRunRecord;
}

export function getAgentRun(id: string): AgentRunRecord | null {
  const row = db.prepare(`SELECT ${runColumns} FROM ops_agent_runs WHERE id = ?`).get(id) as AgentRunRow | undefined;
  return row ? toAgentRun(row) : null;
}

export interface AgentRunPatch {
  taskId?: string | null;
  status?: RunStatus;
  stopReason?: StopReason | null;
  finishedAt?: number | null;
  reportId?: string | null;
  error?: string | null;
  countedTokens?: number | null;
  deniedTools?: string[];
}

export function updateAgentRun(id: string, patch: AgentRunPatch): AgentRunRecord {
  const current = getAgentRun(id);
  if (!current) throw new NotFoundError("run not found");
  const next = { ...current, ...patch };
  db.prepare(
    `UPDATE ops_agent_runs SET task_id = ?, status = ?, stop_reason = ?, finished_at = ?, report_id = ?, error = ?, counted_tokens = ?, denied_tools = ?, executed_at = CASE WHEN ? = 'analyzing' THEN COALESCE(executed_at, ?) ELSE executed_at END WHERE id = ?`,
  ).run(
    next.taskId,
    next.status,
    next.stopReason,
    next.finishedAt,
    next.reportId,
    next.error,
    next.countedTokens,
    next.deniedTools.length > 0 ? JSON.stringify(next.deniedTools) : null,
    next.status,
    Date.now(),
    id,
  );
  return getAgentRun(id) as AgentRunRecord;
}

export function setRunInvestigation(id: string, investigationId: string): void {
  db.prepare(`UPDATE ops_agent_runs SET investigation_id = ? WHERE id = ?`).run(investigationId, id);
}

export function setRunTokenHash(id: string, hash: string | null): void {
  db.prepare(`UPDATE ops_agent_runs SET token_hash = ? WHERE id = ?`).run(hash, id);
}

export function listTokenRuns(): { id: string; tokenHash: string }[] {
  const rows = db.prepare(`SELECT id, token_hash FROM ops_agent_runs WHERE status = 'analyzing' AND token_hash IS NOT NULL`).all() as { id: string; token_hash: string }[];
  return rows.map((row) => ({ id: row.id, tokenHash: row.token_hash }));
}

export function tokensOfInvestigation(investigationId: string, excludeRunId: string): number {
  const row = db
    .prepare(`SELECT COALESCE(SUM(counted_tokens), 0) AS total FROM ops_agent_runs WHERE investigation_id = ? AND id != ?`)
    .get(investigationId, excludeRunId) as { total: number };
  return row.total;
}

export function listAgentRuns(agentId: string, options: { limit?: number; since?: number } = {}): AgentRunRecord[] {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? RUN_LIMIT_DEFAULT) || RUN_LIMIT_DEFAULT, 1), RUN_LIMIT_MAX);
  const rows = db
    .prepare(`SELECT ${runColumns} FROM ops_agent_runs WHERE agent_id = ? AND started_at >= ? ORDER BY started_at DESC, rowid DESC LIMIT ?`)
    .all(agentId, options.since ?? 0, limit) as AgentRunRow[];
  return rows.map(toAgentRun);
}

export function listActiveAgentRuns(agentId: string | null = null): AgentRunRecord[] {
  const rows = (
    agentId
      ? db.prepare(`SELECT ${runColumns} FROM ops_agent_runs WHERE status IN ('waiting', 'analyzing') AND agent_id = ? ORDER BY started_at`).all(agentId)
      : db.prepare(`SELECT ${runColumns} FROM ops_agent_runs WHERE status IN ('waiting', 'analyzing') ORDER BY started_at`).all()
  ) as AgentRunRow[];
  return rows.map(toAgentRun);
}

export function countExecutedRunsSince(since: number, agentId: string | null = null): number {
  const row = (
    agentId
      ? db.prepare(`SELECT COUNT(*) AS total FROM ops_agent_runs WHERE executed_at IS NOT NULL AND started_at >= ? AND agent_id = ?`).get(since, agentId)
      : db.prepare(`SELECT COUNT(*) AS total FROM ops_agent_runs WHERE executed_at IS NOT NULL AND started_at >= ?`).get(since)
  ) as { total: number };
  return row.total;
}

export function tokensUsedSince(since: number, agentId: string | null = null): number {
  const row = (
    agentId
      ? db.prepare(`SELECT COALESCE(SUM(counted_tokens), 0) AS total FROM ops_agent_runs WHERE started_at >= ? AND agent_id = ?`).get(since, agentId)
      : db.prepare(`SELECT COALESCE(SUM(counted_tokens), 0) AS total FROM ops_agent_runs WHERE started_at >= ?`).get(since)
  ) as { total: number };
  return row.total;
}
