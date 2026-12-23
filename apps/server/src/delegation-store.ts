import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import type { CodexRunLink } from "./codex-sessions.js";
import { config } from "./config.js";
import { db } from "./db.js";
import type {
  CodexSandbox,
  CostTotals,
  DailyHeadings,
  DelegationSettings,
  FocusSource,
  Isolation,
  IsolationReason,
  OriginClient,
  PermissionMode,
  ReportKind,
  ReportRecord,
  RunEventRecord,
  RunKind,
  Runner,
  RunRecord,
  TasksFeatureSettings,
  TasksPrefixes,
  TaskDetail,
  TaskRecord,
  TaskStatus,
  TrailDetail,
  TrailFeatureSettings,
  WidgetSettings,
  LimitsSettings,
  UsageSettings,
  ApprovalsSettings,
  MemorySettings,
  UiLayoutPrefs,
  UiPrefs,
  UiPrefsPatch,
  UiSidebarPrefs,
} from "./delegation-types.js";
import {
  APPROVAL_WINDOW_MAX,
  APPROVAL_WINDOW_MIN,
  CLAUDE_APPROVAL_WINDOW_DEFAULT,
  CODEX_APPROVAL_WINDOW_DEFAULT,
  MIGRATED_PLUGIN_FEATURE_KEYS,
  PLUGIN_FEATURE_KEYS,
  FOCUS_SOURCES,
  parseAutonomy,
  LIMITS_REFRESH_DEFAULT,
  LIMITS_REFRESH_MAX,
  LIMITS_REFRESH_MIN,
  MEMORY_DEFAULT_SUMMARY_HEADING,
  RUN_TIMEOUT_DEFAULT,
  RUN_TIMEOUT_MAX,
  RUN_TIMEOUT_MIN,
  TASKS_DEFAULT_DONE_SECTION,
  TASKS_DEFAULT_DONE_STAMP,
  TASKS_DEFAULT_EXCLUDE,
  TASKS_DEFAULT_PICKER_HIDE,
  TASKS_DEFAULT_PARENT_KEY,
  TASKS_DEFAULT_PREFIXES,
  TASKS_DEFAULT_PRIORITY_LEVELS,
  TASKS_DEFAULT_PRIORITY_TAG,
  TASKS_DEFAULT_REASON_SEPARATOR,
  TASKS_DEFAULT_SECTION,
  TASKS_DEFAULT_SEPARATOR,
  TASKS_DEFAULT_WORKSPACE_KEY,
  TASKS_PRIORITY_LEVELS_MAX,
  TASKS_PRIORITY_LEVELS_MIN,
  TASKS_PRIORITY_TAG_RE,
  TRAIL_DETAILS,
  USAGE_DAYS_DEFAULT,
  USAGE_DAYS_MAX,
  USAGE_DAYS_MIN,
  WIDGET_EDGES,
  WIDGET_PANELS,
} from "./delegation-types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS hub_settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
  CREATE TABLE IF NOT EXISTS hub_tasks (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    prompt            TEXT NOT NULL,
    workspace         TEXT NOT NULL,
    repo              TEXT,
    cwd               TEXT NOT NULL,
    add_dirs          TEXT NOT NULL,
    runner            TEXT NOT NULL,
    requested_model   TEXT,
    permission_mode   TEXT,
    sandbox           TEXT,
    status            TEXT NOT NULL,
    session_id        TEXT,
    created_by        TEXT,
    origin_session_id TEXT,
    origin_client     TEXT,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hub_runs (
    id                TEXT PRIMARY KEY,
    task_id           TEXT NOT NULL,
    seq               INTEGER NOT NULL,
    kind              TEXT NOT NULL,
    runner            TEXT NOT NULL,
    prompt            TEXT NOT NULL,
    requested_model   TEXT,
    effective_model   TEXT,
    permission_mode   TEXT,
    status            TEXT NOT NULL,
    session_id        TEXT,
    result            TEXT,
    error             TEXT,
    exit_code         INTEGER,
    started_at        INTEGER NOT NULL,
    finished_at       INTEGER,
    UNIQUE(task_id, seq)
  );
  CREATE TABLE IF NOT EXISTS hub_reports (
    id          TEXT PRIMARY KEY,
    task_id     TEXT,
    session_id  TEXT,
    workspace   TEXT,
    kind        TEXT NOT NULL,
    text        TEXT NOT NULL,
    source      TEXT,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_hub_reports_task ON hub_reports(task_id, created_at);
  CREATE TABLE IF NOT EXISTS hub_run_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      TEXT NOT NULL,
    task_id     TEXT NOT NULL,
    kind        TEXT NOT NULL,
    text        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_hub_run_events_run ON hub_run_events(run_id, id);
`);

const hubTaskColumns = new Set(
  (db.prepare(`PRAGMA table_info(hub_tasks)`).all() as { name: string }[]).map((column) => column.name),
);
for (const [name, type] of [
  ["origin_session_id", "TEXT"],
  ["origin_client", "TEXT"],
  ["archived_at", "INTEGER"],
  ["isolation", "TEXT DEFAULT 'shared'"],
  ["isolation_reason", "TEXT"],
  ["worktree_path", "TEXT"],
  ["branch", "TEXT"],
  ["base_branch", "TEXT"],
  ["merged_at", "INTEGER"],
  ["port_base", "INTEGER"],
  ["daily_date", "TEXT"],
] as const) {
  if (!hubTaskColumns.has(name)) db.exec(`ALTER TABLE hub_tasks ADD COLUMN ${name} ${type}`);
}

const hubRunColumns = new Set(
  (db.prepare(`PRAGMA table_info(hub_runs)`).all() as { name: string }[]).map((column) => column.name),
);
for (const [name, type] of [
  ["cost_usd", "REAL"],
  ["tokens_in", "INTEGER"],
  ["tokens_out", "INTEGER"],
  ["start_commit", "TEXT"],
] as const) {
  if (!hubRunColumns.has(name)) db.exec(`ALTER TABLE hub_runs ADD COLUMN ${name} ${type}`);
}

const MAX_EVENTS_PER_RUN = 2_000;
const MAX_EVENT_TEXT = 20_000;

interface TaskRow {
  id: string;
  title: string;
  prompt: string;
  workspace: string;
  repo: string | null;
  cwd: string;
  add_dirs: string;
  runner: string;
  requested_model: string | null;
  permission_mode: string | null;
  sandbox: string | null;
  status: string;
  session_id: string | null;
  created_by: string | null;
  origin_session_id: string | null;
  origin_client: string | null;
  archived_at: number | null;
  isolation: string | null;
  isolation_reason: string | null;
  worktree_path: string | null;
  branch: string | null;
  base_branch: string | null;
  merged_at: number | null;
  port_base: number | null;
  daily_date: string | null;
  created_at: number;
  updated_at: number;
  last_error: string | null;
  runs_count: number;
}

interface RunRow {
  id: string;
  task_id: string;
  seq: number;
  kind: string;
  runner: string;
  prompt: string;
  requested_model: string | null;
  effective_model: string | null;
  permission_mode: string | null;
  status: string;
  session_id: string | null;
  result: string | null;
  error: string | null;
  exit_code: number | null;
  started_at: number;
  finished_at: number | null;
  cost_usd: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  start_commit: string | null;
}

interface ReportRow {
  id: string;
  task_id: string | null;
  session_id: string | null;
  workspace: string | null;
  kind: string;
  text: string;
  source: string | null;
  created_at: number;
}

interface RunEventRow {
  id: number;
  run_id: string;
  task_id: string;
  kind: string;
  text: string;
  created_at: number;
}

const parseDirs = (raw: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
};

const toTask = (row: TaskRow): TaskRecord => ({
  id: row.id,
  title: row.title,
  prompt: row.prompt,
  workspace: row.workspace,
  repo: row.repo,
  cwd: row.cwd,
  addDirs: parseDirs(row.add_dirs),
  runner: row.runner as Runner,
  requestedModel: row.requested_model,
  permissionMode: row.permission_mode as PermissionMode | null,
  sandbox: row.sandbox as CodexSandbox | null,
  status: row.status as TaskStatus,
  sessionId: row.session_id,
  createdBy: row.created_by,
  originSessionId: row.origin_session_id,
  originClient: row.origin_client as OriginClient | null,
  lastError: row.last_error,
  runsCount: row.runs_count ?? 0,
  archivedAt: row.archived_at,
  isolation: (row.isolation as Isolation | null) ?? "shared",
  isolationReason: (row.isolation_reason as IsolationReason | null) ?? null,
  worktreePath: row.worktree_path,
  branch: row.branch,
  baseBranch: row.base_branch,
  mergedAt: row.merged_at,
  portBase: row.port_base,
  dailyDate: row.daily_date,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toRun = (row: RunRow): RunRecord => ({
  id: row.id,
  taskId: row.task_id,
  seq: row.seq,
  kind: row.kind as RunKind,
  runner: row.runner as Runner,
  prompt: row.prompt,
  requestedModel: row.requested_model,
  effectiveModel: row.effective_model,
  permissionMode: row.permission_mode as PermissionMode | null,
  status: row.status as TaskStatus,
  sessionId: row.session_id,
  result: row.result,
  error: row.error,
  exitCode: row.exit_code,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  costUsd: row.cost_usd ?? null,
  tokensIn: row.tokens_in ?? null,
  tokensOut: row.tokens_out ?? null,
  startCommit: row.start_commit ?? null,
});

const toReport = (row: ReportRow): ReportRecord => ({
  id: row.id,
  taskId: row.task_id,
  sessionId: row.session_id,
  workspace: row.workspace,
  kind: row.kind as ReportKind,
  text: row.text,
  source: row.source,
  createdAt: row.created_at,
});

const toRunEvent = (row: RunEventRow): RunEventRecord => ({
  id: row.id,
  runId: row.run_id,
  taskId: row.task_id,
  kind: row.kind as RunEventRecord["kind"],
  text: row.text,
  createdAt: row.created_at,
});

const listSettingsStmt = db.prepare(`SELECT key, value FROM hub_settings`);
const upsertSettingStmt = db.prepare(`
  INSERT INTO hub_settings (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

function defaultOwnerName(): string {
  try {
    return userInfo().username;
  } catch {
    return "the owner";
  }
}

function clampRunTimeout(value: number): number {
  if (!Number.isFinite(value)) return RUN_TIMEOUT_DEFAULT;
  return Math.min(Math.max(Math.round(value), RUN_TIMEOUT_MIN), RUN_TIMEOUT_MAX);
}

const TRAIL_DEFAULT_MODEL = "haiku";

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

function storedFlag(stored: Map<string, string | null>, key: string, fallback: boolean): boolean {
  return stored.has(key) ? stored.get(key) === "1" : fallback;
}

function storedInt(stored: Map<string, string | null>, key: string, min: number, max: number, fallback: number): number {
  const raw = stored.get(key);
  return raw == null ? fallback : clampInt(Number(raw), min, max, fallback);
}

function storedPriorityTag(raw: string | null | undefined): string {
  return raw != null && TASKS_PRIORITY_TAG_RE.test(raw) ? raw : TASKS_DEFAULT_PRIORITY_TAG;
}

function storedStringArray(stored: Map<string, string | null>, key: string, fallback: string[]): string[] {
  const raw = stored.get(key);
  if (raw == null) return [...fallback];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === "string")) return parsed;
  } catch {
    return [...fallback];
  }
  return [...fallback];
}

function storedText(stored: Map<string, string | null>, key: string): string | null {
  const value = stored.get(key);
  return value === undefined || value === null || value.trim() === "" ? null : value;
}

function storedFocusSource(stored: Map<string, string | null>): FocusSource | null {
  return FOCUS_SOURCES.find((source) => source === stored.get("daily.focusSource")) ?? null;
}

function trailDetailOf(value: string | null | undefined): TrailDetail {
  return TRAIL_DETAILS.find((detail) => detail === value) ?? "light";
}

export function getSettings(): DelegationSettings {
  const rows = listSettingsStmt.all() as { key: string; value: string | null }[];
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const storedTimeout = stored.get("runTimeoutMinutes");
  return {
    workspacesRoot: stored.get("workspacesRoot") ?? config.workspacesRoot,
    editorCommand: stored.get("editorCommand") ?? config.editorCommand,
    secondBrainRoot: stored.get("secondBrainRoot") ?? config.secondBrainRoot,
    autonomy: parseAutonomy(stored.get("autonomy")),
    ownerName: stored.get("ownerName") ?? defaultOwnerName(),
    runTimeoutMinutes: storedTimeout != null ? clampRunTimeout(Number(storedTimeout)) : RUN_TIMEOUT_DEFAULT,
    features: {
      daily: stored.get("features.daily") === "1",
      trail: stored.get("features.trail") === "1",
      usage: stored.get("features.usage") === "1",
      limits: stored.get("features.limits") === "1",
      tasks: stored.get("features.tasks") === "1",
      flow: stored.get("features.flow") === "1",
      delegated: stored.get("features.delegated") === "1",
      workspaces: stored.get("features.workspaces") === "1",
      reports: stored.get("features.reports") === "1",
      share: stored.get("features.share") === "1",
      widget: stored.get("features.widget") === "1",
      operations: stored.get("features.operations") === "1",
      meetings: stored.get("features.meetings") === "1",
    },
    daily: {
      dir: stored.get("daily.dir") ?? null,
      template: stored.get("daily.template") ?? null,
      prompt: stored.get("daily.prompt") ?? null,
      runner: stored.get("daily.runner") === "codex" ? "codex" : "claude",
      headings: {
        focus: stored.get("daily.headings.focus") ?? "Focus",
        meetings: stored.get("daily.headings.meetings") ?? "Meetings",
        sessions: stored.get("daily.headings.sessions") ?? "Sessions",
        ...(storedText(stored, "daily.headings.captures") === null ? {} : { captures: storedText(stored, "daily.headings.captures") as string }),
      },
      closedKey: stored.get("daily.closedKey") ?? "closed",
      wikilinks: stored.get("daily.wikilinks") === "1",
      projectOrder: storedStringArray(stored, "daily.projectOrder", []),
      ...(storedFocusSource(stored) === null ? {} : { focusSource: storedFocusSource(stored) as FocusSource }),
    },
    tasks: {
      root: stored.get("tasks.root") ?? null,
      section: stored.get("tasks.section") ?? TASKS_DEFAULT_SECTION,
      prefixes: {
        blocked: storedStringArray(stored, "tasks.prefixes.blocked", TASKS_DEFAULT_PREFIXES.blocked),
        hold: storedStringArray(stored, "tasks.prefixes.hold", TASKS_DEFAULT_PREFIXES.hold),
        archived: storedStringArray(stored, "tasks.prefixes.archived", TASKS_DEFAULT_PREFIXES.archived),
      },
      separator: stored.get("tasks.separator") ?? TASKS_DEFAULT_SEPARATOR,
      exclude: storedStringArray(stored, "tasks.exclude", TASKS_DEFAULT_EXCLUDE),
      pickerHide: storedStringArray(stored, "tasks.pickerHide", TASKS_DEFAULT_PICKER_HIDE),
      workspaceKey: stored.get("tasks.workspaceKey") ?? TASKS_DEFAULT_WORKSPACE_KEY,
      parentKey: stored.get("tasks.parentKey") ?? TASKS_DEFAULT_PARENT_KEY,
      delegatePrompt: stored.get("tasks.delegatePrompt") ?? null,
      markDoingOnDelegate: storedFlag(stored, "tasks.markDoingOnDelegate", true),
      reasonSeparator: stored.get("tasks.reasonSeparator") ?? TASKS_DEFAULT_REASON_SEPARATOR,
      doneSection: stored.get("tasks.doneSection") ?? TASKS_DEFAULT_DONE_SECTION,
      doneStamp: stored.get("tasks.doneStamp") ?? TASKS_DEFAULT_DONE_STAMP,
      priorityTag: storedPriorityTag(stored.get("tasks.priorityTag")),
      priorityLevels: storedInt(stored, "tasks.priorityLevels", TASKS_PRIORITY_LEVELS_MIN, TASKS_PRIORITY_LEVELS_MAX, TASKS_DEFAULT_PRIORITY_LEVELS),
    },
    trail: {
      dir: stored.get("trail.dir") ?? null,
      detail: trailDetailOf(stored.get("trail.detail")),
      model: stored.has("trail.model") ? (stored.get("trail.model") ?? null) : TRAIL_DEFAULT_MODEL,
      prompt: stored.get("trail.prompt") ?? null,
      hubEvents: stored.has("trail.hubEvents") ? stored.get("trail.hubEvents") === "1" : true,
    },
    widget: {
      edge: WIDGET_EDGES.find((edge) => edge === stored.get("widget.edge")) ?? "right",
      rings: {
        claude: storedFlag(stored, "widget.rings.claude", false),
        codex: storedFlag(stored, "widget.rings.codex", false),
      },
      panel: WIDGET_PANELS.find((panel) => panel === stored.get("widget.panel")) ?? "sessions",
      autostart: storedFlag(stored, "widget.autostart", true),
    },
    limits: {
      claude: storedFlag(stored, "limits.claude", false),
      codex: storedFlag(stored, "limits.codex", false),
      codexLive: storedFlag(stored, "limits.codexLive", false),
      refreshMinutes: storedInt(stored, "limits.refreshMinutes", LIMITS_REFRESH_MIN, LIMITS_REFRESH_MAX, LIMITS_REFRESH_DEFAULT),
    },
    usage: {
      days: storedInt(stored, "usage.days", USAGE_DAYS_MIN, USAGE_DAYS_MAX, USAGE_DAYS_DEFAULT),
    },
    approvals: {
      claudeWindowSec: storedInt(stored, "approvals.claudeWindowSec", APPROVAL_WINDOW_MIN, APPROVAL_WINDOW_MAX, CLAUDE_APPROVAL_WINDOW_DEFAULT),
      codexWindowSec: storedInt(stored, "approvals.codexWindowSec", APPROVAL_WINDOW_MIN, APPROVAL_WINDOW_MAX, CODEX_APPROVAL_WINDOW_DEFAULT),
    },
    memory: {
      historyIndex: storedFlag(stored, "memory.historyIndex", true),
      handoffWorkspaces: storedStringArray(stored, "memory.handoffWorkspaces", []),
      summaryHeading: storedText(stored, "memory.summaryHeading") ?? MEMORY_DEFAULT_SUMMARY_HEADING,
    },
  };
}

export function getSetting(key: string): string | null {
  const row = db.prepare(`SELECT value FROM hub_settings WHERE key = ?`).get(key) as { value: string | null } | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string | null): void {
  upsertSettingStmt.run(key, value);
}

const PLUGINS_MIGRATED_KEY = "plugins.migrated";

export function migratePluginFlags(): boolean {
  const apply = db.transaction((): boolean => {
    if (getSetting(PLUGINS_MIGRATED_KEY) !== null) return false;
    const ownKeys = [PLUGINS_MIGRATED_KEY, ...PLUGIN_FEATURE_KEYS.map((key) => `features.${key}`)];
    const hasSession = db.prepare(`SELECT 1 FROM sessions LIMIT 1`).get() !== undefined;
    const settingRows = db.prepare(`SELECT key FROM hub_settings`).all() as { key: string }[];
    const hadData = hasSession || settingRows.some((row) => !ownKeys.includes(row.key));
    if (hadData) {
      for (const key of MIGRATED_PLUGIN_FEATURE_KEYS) upsertSettingStmt.run(`features.${key}`, "1");
    }
    upsertSettingStmt.run(PLUGINS_MIGRATED_KEY, "1");
    return hadData;
  });
  return apply();
}

const UI_SIDEBAR_KEY = "ui.sidebar";
const UI_LAYOUT_PREFIX = "ui.layout.";

function parseSidebar(raw: string | undefined | null): UiSidebarPrefs | null {
  if (raw == null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { order, pinned } = parsed as { order?: unknown; pinned?: unknown };
    const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");
    return isStrings(order) && isStrings(pinned) ? { order, pinned } : null;
  } catch {
    return null;
  }
}

function parseWidths(raw: string | null): Record<string, number> | null {
  if (raw == null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const widths: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value)) widths[key] = value;
    }
    return widths;
  } catch {
    return null;
  }
}

export function getUiPrefs(): UiPrefs {
  const rows = db.prepare(`SELECT key, value FROM hub_settings WHERE key = ? OR key LIKE ?`).all(UI_SIDEBAR_KEY, `${UI_LAYOUT_PREFIX}%`) as { key: string; value: string | null }[];
  const layout: UiLayoutPrefs = {};
  let sidebar: UiSidebarPrefs | null = null;
  for (const row of rows) {
    if (row.key === UI_SIDEBAR_KEY) {
      sidebar = parseSidebar(row.value);
      continue;
    }
    const widths = parseWidths(row.value);
    if (widths !== null) layout[row.key.slice(UI_LAYOUT_PREFIX.length)] = widths;
  }
  return { sidebar, layout };
}

export function updateUiPrefs(patch: UiPrefsPatch): UiPrefs {
  const apply = db.transaction(() => {
    if (patch.sidebar === null) db.prepare(`DELETE FROM hub_settings WHERE key = ?`).run(UI_SIDEBAR_KEY);
    else if (patch.sidebar !== undefined) upsertSettingStmt.run(UI_SIDEBAR_KEY, JSON.stringify({ order: patch.sidebar.order, pinned: patch.sidebar.pinned }));
    if (patch.layout !== undefined) {
      for (const [screen, widths] of Object.entries(patch.layout)) {
        const current = parseWidths(getSetting(`${UI_LAYOUT_PREFIX}${screen}`)) ?? {};
        upsertSettingStmt.run(`${UI_LAYOUT_PREFIX}${screen}`, JSON.stringify({ ...current, ...widths }));
      }
    }
  });
  apply();
  return getUiPrefs();
}

db.exec(`
  CREATE TABLE IF NOT EXISTS today_baselines (
    date       TEXT PRIMARY KEY,
    path       TEXT NOT NULL,
    content    TEXT NOT NULL,
    state      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

export interface TodayBaselineRecord {
  date: string;
  path: string;
  content: string;
  state: string;
  updatedAt: number;
}

interface TodayBaselineRow {
  date: string;
  path: string;
  content: string;
  state: string;
  updated_at: number;
}

const getTodayBaselineStmt = db.prepare(`SELECT * FROM today_baselines WHERE date = ?`);
const saveTodayBaselineStmt = db.prepare(`
  INSERT INTO today_baselines (date, path, content, state, updated_at)
  VALUES (@date, @path, @content, @state, @updatedAt)
  ON CONFLICT(date) DO UPDATE SET
    path = excluded.path,
    content = excluded.content,
    state = excluded.state,
    updated_at = excluded.updated_at
`);
const deleteTodayBaselineStmt = db.prepare(`DELETE FROM today_baselines WHERE date = ?`);
const pruneTodayBaselinesStmt = db.prepare(`DELETE FROM today_baselines WHERE date < ?`);

export function getTodayBaseline(date: string): TodayBaselineRecord | null {
  const row = getTodayBaselineStmt.get(date) as TodayBaselineRow | undefined;
  if (!row) return null;
  return { date: row.date, path: row.path, content: row.content, state: row.state, updatedAt: row.updated_at };
}

export function saveTodayBaseline(record: Omit<TodayBaselineRecord, "updatedAt">, pruneBefore: string | null = null): void {
  saveTodayBaselineStmt.run({ ...record, updatedAt: Date.now() });
  if (pruneBefore !== null) pruneTodayBaselinesStmt.run(pruneBefore);
}

export function deleteTodayBaseline(date: string): void {
  deleteTodayBaselineStmt.run(date);
}

export interface UpdateSettingsInput {
  workspacesRoot?: string | null;
  editorCommand?: string;
  secondBrainRoot?: string | null;
  autonomy?: DelegationSettings["autonomy"];
  ownerName?: string;
  runTimeoutMinutes?: number;
  features?: Partial<DelegationSettings["features"]>;
  daily?: Partial<Omit<DelegationSettings["daily"], "headings">> & { headings?: Partial<DailyHeadings> };
  tasks?: Partial<Omit<TasksFeatureSettings, "prefixes">> & { prefixes?: Partial<TasksPrefixes> };
  trail?: Partial<TrailFeatureSettings>;
  widget?: Partial<Omit<WidgetSettings, "rings">> & { rings?: Partial<WidgetSettings["rings"]> };
  limits?: Partial<LimitsSettings>;
  usage?: Partial<UsageSettings>;
  approvals?: Partial<ApprovalsSettings>;
  memory?: Partial<MemorySettings>;
}

export function updateSettings(patch: UpdateSettingsInput): DelegationSettings {
  const apply = db.transaction(() => {
    if (patch.workspacesRoot !== undefined) upsertSettingStmt.run("workspacesRoot", patch.workspacesRoot);
    if (patch.editorCommand !== undefined) upsertSettingStmt.run("editorCommand", patch.editorCommand);
    if (patch.secondBrainRoot !== undefined) upsertSettingStmt.run("secondBrainRoot", patch.secondBrainRoot);
    if (patch.autonomy !== undefined) upsertSettingStmt.run("autonomy", patch.autonomy);
    if (patch.ownerName !== undefined) upsertSettingStmt.run("ownerName", patch.ownerName);
    if (patch.runTimeoutMinutes !== undefined) {
      upsertSettingStmt.run("runTimeoutMinutes", String(clampRunTimeout(patch.runTimeoutMinutes)));
    }
    if (patch.features?.daily !== undefined) upsertSettingStmt.run("features.daily", patch.features.daily ? "1" : "0");
    if (patch.features?.trail !== undefined) upsertSettingStmt.run("features.trail", patch.features.trail ? "1" : "0");
    if (patch.features?.usage !== undefined) upsertSettingStmt.run("features.usage", patch.features.usage ? "1" : "0");
    if (patch.features?.limits !== undefined) upsertSettingStmt.run("features.limits", patch.features.limits ? "1" : "0");
    if (patch.features?.tasks !== undefined) upsertSettingStmt.run("features.tasks", patch.features.tasks ? "1" : "0");
    for (const key of PLUGIN_FEATURE_KEYS) {
      const flag = patch.features?.[key];
      if (flag !== undefined) upsertSettingStmt.run(`features.${key}`, flag ? "1" : "0");
    }
    if (patch.daily?.dir !== undefined) upsertSettingStmt.run("daily.dir", patch.daily.dir);
    if (patch.daily?.template !== undefined) upsertSettingStmt.run("daily.template", patch.daily.template);
    if (patch.daily?.prompt !== undefined) upsertSettingStmt.run("daily.prompt", patch.daily.prompt);
    if (patch.daily?.runner !== undefined) upsertSettingStmt.run("daily.runner", patch.daily.runner);
    if (patch.daily?.headings?.focus !== undefined) upsertSettingStmt.run("daily.headings.focus", patch.daily.headings.focus);
    if (patch.daily?.headings?.meetings !== undefined) upsertSettingStmt.run("daily.headings.meetings", patch.daily.headings.meetings);
    if (patch.daily?.headings?.sessions !== undefined) upsertSettingStmt.run("daily.headings.sessions", patch.daily.headings.sessions);
    if (patch.daily?.headings?.captures !== undefined) upsertSettingStmt.run("daily.headings.captures", patch.daily.headings.captures.trim() === "" ? null : patch.daily.headings.captures);
    if (patch.daily?.focusSource !== undefined) upsertSettingStmt.run("daily.focusSource", patch.daily.focusSource);
    if (patch.daily?.closedKey !== undefined) upsertSettingStmt.run("daily.closedKey", patch.daily.closedKey);
    if (patch.daily?.wikilinks !== undefined) upsertSettingStmt.run("daily.wikilinks", patch.daily.wikilinks ? "1" : "0");
    if (patch.daily?.projectOrder !== undefined) upsertSettingStmt.run("daily.projectOrder", JSON.stringify(patch.daily.projectOrder));
    if (patch.tasks?.root !== undefined) upsertSettingStmt.run("tasks.root", patch.tasks.root);
    if (patch.tasks?.section !== undefined) upsertSettingStmt.run("tasks.section", patch.tasks.section);
    if (patch.tasks?.prefixes?.blocked !== undefined) upsertSettingStmt.run("tasks.prefixes.blocked", JSON.stringify(patch.tasks.prefixes.blocked));
    if (patch.tasks?.prefixes?.hold !== undefined) upsertSettingStmt.run("tasks.prefixes.hold", JSON.stringify(patch.tasks.prefixes.hold));
    if (patch.tasks?.prefixes?.archived !== undefined) upsertSettingStmt.run("tasks.prefixes.archived", JSON.stringify(patch.tasks.prefixes.archived));
    if (patch.tasks?.separator !== undefined) upsertSettingStmt.run("tasks.separator", patch.tasks.separator);
    if (patch.tasks?.exclude !== undefined) upsertSettingStmt.run("tasks.exclude", JSON.stringify(patch.tasks.exclude));
    if (patch.tasks?.pickerHide !== undefined) upsertSettingStmt.run("tasks.pickerHide", JSON.stringify(patch.tasks.pickerHide));
    if (patch.tasks?.workspaceKey !== undefined) upsertSettingStmt.run("tasks.workspaceKey", patch.tasks.workspaceKey);
    if (patch.tasks?.parentKey !== undefined) upsertSettingStmt.run("tasks.parentKey", patch.tasks.parentKey);
    if (patch.tasks?.delegatePrompt !== undefined) upsertSettingStmt.run("tasks.delegatePrompt", patch.tasks.delegatePrompt);
    if (patch.tasks?.markDoingOnDelegate !== undefined) upsertSettingStmt.run("tasks.markDoingOnDelegate", patch.tasks.markDoingOnDelegate ? "1" : "0");
    if (patch.tasks?.reasonSeparator !== undefined) upsertSettingStmt.run("tasks.reasonSeparator", patch.tasks.reasonSeparator);
    if (patch.tasks?.doneSection !== undefined) upsertSettingStmt.run("tasks.doneSection", patch.tasks.doneSection);
    if (patch.tasks?.doneStamp !== undefined) upsertSettingStmt.run("tasks.doneStamp", patch.tasks.doneStamp);
    if (patch.tasks?.priorityTag !== undefined) upsertSettingStmt.run("tasks.priorityTag", patch.tasks.priorityTag);
    if (patch.tasks?.priorityLevels !== undefined) upsertSettingStmt.run("tasks.priorityLevels", String(patch.tasks.priorityLevels));
    if (patch.trail?.dir !== undefined) upsertSettingStmt.run("trail.dir", patch.trail.dir);
    if (patch.trail?.detail !== undefined) upsertSettingStmt.run("trail.detail", patch.trail.detail);
    if (patch.trail?.model !== undefined) upsertSettingStmt.run("trail.model", patch.trail.model);
    if (patch.trail?.prompt !== undefined) upsertSettingStmt.run("trail.prompt", patch.trail.prompt);
    if (patch.trail?.hubEvents !== undefined) upsertSettingStmt.run("trail.hubEvents", patch.trail.hubEvents ? "1" : "0");
    if (patch.widget?.edge !== undefined) upsertSettingStmt.run("widget.edge", patch.widget.edge);
    if (patch.widget?.panel !== undefined) upsertSettingStmt.run("widget.panel", patch.widget.panel);
    if (patch.widget?.autostart !== undefined) upsertSettingStmt.run("widget.autostart", patch.widget.autostart ? "1" : "0");
    if (patch.widget?.rings?.claude !== undefined) upsertSettingStmt.run("widget.rings.claude", patch.widget.rings.claude ? "1" : "0");
    if (patch.widget?.rings?.codex !== undefined) upsertSettingStmt.run("widget.rings.codex", patch.widget.rings.codex ? "1" : "0");
    if (patch.limits?.claude !== undefined) upsertSettingStmt.run("limits.claude", patch.limits.claude ? "1" : "0");
    if (patch.limits?.codex !== undefined) upsertSettingStmt.run("limits.codex", patch.limits.codex ? "1" : "0");
    if (patch.limits?.codexLive !== undefined) upsertSettingStmt.run("limits.codexLive", patch.limits.codexLive ? "1" : "0");
    if (patch.limits?.refreshMinutes !== undefined) {
      upsertSettingStmt.run("limits.refreshMinutes", String(clampInt(patch.limits.refreshMinutes, LIMITS_REFRESH_MIN, LIMITS_REFRESH_MAX, LIMITS_REFRESH_DEFAULT)));
    }
    if (patch.usage?.days !== undefined) {
      upsertSettingStmt.run("usage.days", String(clampInt(patch.usage.days, USAGE_DAYS_MIN, USAGE_DAYS_MAX, USAGE_DAYS_DEFAULT)));
    }
    if (patch.approvals?.claudeWindowSec !== undefined) {
      upsertSettingStmt.run("approvals.claudeWindowSec", String(clampInt(patch.approvals.claudeWindowSec, APPROVAL_WINDOW_MIN, APPROVAL_WINDOW_MAX, CLAUDE_APPROVAL_WINDOW_DEFAULT)));
    }
    if (patch.approvals?.codexWindowSec !== undefined) {
      upsertSettingStmt.run("approvals.codexWindowSec", String(clampInt(patch.approvals.codexWindowSec, APPROVAL_WINDOW_MIN, APPROVAL_WINDOW_MAX, CODEX_APPROVAL_WINDOW_DEFAULT)));
    }
    if (patch.memory?.historyIndex !== undefined) upsertSettingStmt.run("memory.historyIndex", patch.memory.historyIndex ? "1" : "0");
    if (patch.memory?.handoffWorkspaces !== undefined) upsertSettingStmt.run("memory.handoffWorkspaces", JSON.stringify(patch.memory.handoffWorkspaces));
    if (patch.memory?.summaryHeading !== undefined) upsertSettingStmt.run("memory.summaryHeading", patch.memory.summaryHeading);
  });
  apply();
  return getSettings();
}

const TASK_SELECT = `
  SELECT t.*,
    (SELECT r.error FROM hub_runs r WHERE r.task_id = t.id ORDER BY r.seq DESC LIMIT 1) AS last_error,
    (SELECT COUNT(*) FROM hub_runs r WHERE r.task_id = t.id) AS runs_count
  FROM hub_tasks t
`;

const insertTaskStmt = db.prepare(`
  INSERT INTO hub_tasks
    (id, title, prompt, workspace, repo, cwd, add_dirs, runner, requested_model, permission_mode, sandbox, status, created_by, origin_session_id, origin_client, isolation, isolation_reason, worktree_path, branch, base_branch, port_base, daily_date, created_at, updated_at)
  VALUES
    (@id, @title, @prompt, @workspace, @repo, @cwd, @addDirs, @runner, @requestedModel, @permissionMode, @sandbox, @status, @createdBy, @originSessionId, @originClient, @isolation, @isolationReason, @worktreePath, @branch, @baseBranch, @portBase, @dailyDate, @now, @now)
`);
const getTaskStmt = db.prepare(`${TASK_SELECT} WHERE t.id = ?`);
const listTasksStmt = db.prepare(`${TASK_SELECT} ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`);
const listTasksActiveStmt = db.prepare(
  `${TASK_SELECT} WHERE t.archived_at IS NULL ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`,
);
const listTasksByStatusStmt = db.prepare(
  `${TASK_SELECT} WHERE t.status = ? ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`,
);
const listTasksByStatusActiveStmt = db.prepare(
  `${TASK_SELECT} WHERE t.status = ? AND t.archived_at IS NULL ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`,
);
const taskIdsByPrefixStmt = db.prepare(`SELECT id FROM hub_tasks WHERE id LIKE ? ESCAPE '\\' LIMIT 2`);
const listTasksByOriginStmt = db.prepare(
  `${TASK_SELECT} WHERE t.origin_session_id = ? ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`,
);
const activeDailyByDateStmt = db.prepare(
  `${TASK_SELECT} WHERE t.daily_date = ? AND t.status IN ('running', 'pending') ORDER BY t.updated_at DESC, t.rowid DESC LIMIT 1`,
);
const activeDailyAnyStmt = db.prepare(
  `${TASK_SELECT} WHERE t.daily_date IS NOT NULL AND t.status IN ('running', 'pending') ORDER BY t.updated_at DESC, t.rowid DESC LIMIT 1`,
);
const listRunsStmt = db.prepare(`SELECT * FROM hub_runs WHERE task_id = ? ORDER BY seq`);
const getRunStmt = db.prepare(`SELECT * FROM hub_runs WHERE id = ?`);
const taskOfRunSessionStmt = db.prepare(`SELECT task_id FROM hub_runs WHERE session_id = ? ORDER BY started_at DESC, seq DESC LIMIT 1`);
const runningRunStmt = db.prepare(`SELECT id FROM hub_runs WHERE task_id = ? AND status = 'running' LIMIT 1`);
const nextSeqStmt = db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM hub_runs WHERE task_id = ?`);
const insertRunStmt = db.prepare(`
  INSERT INTO hub_runs
    (id, task_id, seq, kind, runner, prompt, requested_model, permission_mode, status, session_id, start_commit, started_at)
  VALUES
    (@id, @taskId, @seq, @kind, @runner, @prompt, @requestedModel, @permissionMode, @status, @sessionId, @startCommit, @now)
`);
const finishRunStmt = db.prepare(`
  UPDATE hub_runs SET
    status = @status,
    effective_model = @effectiveModel,
    session_id = COALESCE(@sessionId, session_id),
    result = @result,
    error = @error,
    exit_code = @exitCode,
    cost_usd = @costUsd,
    tokens_in = @tokensIn,
    tokens_out = @tokensOut,
    finished_at = @finishedAt
  WHERE id = @id
`);
const touchTaskStmt = db.prepare(`
  UPDATE hub_tasks SET
    status = @status,
    session_id = COALESCE(@sessionId, session_id),
    updated_at = @now
  WHERE id = @id
`);
const insertReportStmt = db.prepare(`
  INSERT INTO hub_reports (id, task_id, session_id, workspace, kind, text, source, created_at)
  VALUES (@id, @taskId, @sessionId, @workspace, @kind, @text, @source, @now)
`);
const getReportStmt = db.prepare(`SELECT * FROM hub_reports WHERE id = ?`);
const listReportsStmt = db.prepare(`SELECT * FROM hub_reports ORDER BY created_at DESC, rowid DESC LIMIT ?`);
const listReportsByTaskStmt = db.prepare(
  `SELECT * FROM hub_reports WHERE task_id = ? ORDER BY created_at ASC, rowid ASC`,
);
const insertEventStmt = db.prepare(`
  INSERT INTO hub_run_events (run_id, task_id, kind, text, created_at) VALUES (@runId, @taskId, @kind, @text, @now)
`);
const lastEventStmt = db.prepare(`SELECT * FROM hub_run_events WHERE run_id = ? ORDER BY id DESC LIMIT 1`);
const appendEventTextStmt = db.prepare(`UPDATE hub_run_events SET text = text || ?, created_at = ? WHERE id = ?`);
const countEventsStmt = db.prepare(`SELECT COUNT(*) AS count FROM hub_run_events WHERE run_id = ?`);
const listEventsByRunStmt = db.prepare(`SELECT * FROM hub_run_events WHERE run_id = ? ORDER BY id ASC`);
const listEventsByTaskStmt = db.prepare(`SELECT * FROM hub_run_events WHERE task_id = ? ORDER BY id ASC`);

export class TaskBusyError extends Error {
  constructor(taskId: string) {
    super(`task ${taskId} already has a run in flight`);
    this.name = "TaskBusyError";
  }
}

export function createTask(input: {
  id?: string;
  title: string;
  prompt: string;
  workspace: string;
  repo: string | null;
  cwd: string;
  addDirs: string[];
  runner: Runner;
  model: string | null;
  permissionMode: PermissionMode | null;
  sandbox: CodexSandbox | null;
  createdBy: string | null;
  originSessionId: string | null;
  originClient: OriginClient | null;
  isolation?: Isolation;
  isolationReason?: IsolationReason | null;
  worktreePath?: string | null;
  branch?: string | null;
  baseBranch?: string | null;
  portBase?: number | null;
  dailyDate?: string | null;
}): TaskRecord {
  const id = input.id ?? randomUUID();
  insertTaskStmt.run({
    id,
    title: input.title,
    prompt: input.prompt,
    workspace: input.workspace,
    repo: input.repo,
    cwd: input.cwd,
    addDirs: JSON.stringify(input.addDirs),
    runner: input.runner,
    requestedModel: input.model,
    permissionMode: input.permissionMode,
    sandbox: input.sandbox,
    status: "pending",
    createdBy: input.createdBy,
    originSessionId: input.originSessionId,
    originClient: input.originClient,
    isolation: input.isolation ?? "shared",
    isolationReason: input.isolationReason ?? null,
    worktreePath: input.worktreePath ?? null,
    branch: input.branch ?? null,
    baseBranch: input.baseBranch ?? null,
    portBase: input.portBase ?? null,
    dailyDate: input.dailyDate ?? null,
    now: Date.now(),
  });
  return toTask(getTaskStmt.get(id) as TaskRow);
}

const setMergedStmt = db.prepare(`UPDATE hub_tasks SET merged_at = @mergedAt, updated_at = @now WHERE id = @id`);

export function markTaskMerged(id: string, mergedAt: number = Date.now()): TaskRecord | null {
  setMergedStmt.run({ id, mergedAt, now: Date.now() });
  return getTask(id);
}

const clearWorktreePathStmt = db.prepare(`UPDATE hub_tasks SET worktree_path = NULL, updated_at = @now WHERE id = @id`);

export function clearTaskWorktreePath(id: string): TaskRecord | null {
  clearWorktreePathStmt.run({ id, now: Date.now() });
  return getTask(id);
}

const setOriginStmt = db.prepare(`UPDATE hub_tasks SET origin_session_id = @originSessionId, origin_client = @originClient, updated_at = @now WHERE id = @id`);

export function setTaskOrigin(id: string, originSessionId: string | null, originClient: OriginClient | null): TaskRecord | null {
  setOriginStmt.run({ id, originSessionId, originClient, now: Date.now() });
  return getTask(id);
}

const setArchivedStmt = db.prepare(`UPDATE hub_tasks SET archived_at = @archivedAt, updated_at = @now WHERE id = @id`);

export function archiveTask(id: string): TaskRecord | null {
  setArchivedStmt.run({ id, archivedAt: Date.now(), now: Date.now() });
  return getTask(id);
}

export function unarchiveTask(id: string): TaskRecord | null {
  setArchivedStmt.run({ id, archivedAt: null, now: Date.now() });
  return getTask(id);
}

export function getTask(id: string): TaskRecord | null {
  const row = getTaskStmt.get(id) as TaskRow | undefined;
  return row ? toTask(row) : null;
}

export function listTasks(
  options: { status?: TaskStatus | null; limit?: number; includeArchived?: boolean } = {},
): TaskRecord[] {
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const includeArchived = options.includeArchived ?? false;
  const rows = options.status
    ? ((includeArchived ? listTasksByStatusStmt : listTasksByStatusActiveStmt).all(options.status, limit) as TaskRow[])
    : ((includeArchived ? listTasksStmt : listTasksActiveStmt).all(limit) as TaskRow[]);
  return rows.map(toTask);
}

const MIN_PREFIX = 6;

export function resolveTaskId(idOrPrefix: string): string | null {
  if (getTaskStmt.get(idOrPrefix)) return idOrPrefix;
  if (idOrPrefix.length < MIN_PREFIX || !/^[0-9a-f-]+$/i.test(idOrPrefix)) return null;
  const rows = taskIdsByPrefixStmt.all(`${idOrPrefix.replace(/[%_\\]/g, (char) => `\\${char}`)}%`) as { id: string }[];
  const only = rows.length === 1 ? rows[0] : undefined;
  return only ? only.id : null;
}

export function listTasksByOrigin(originSessionId: string, limit = 100): TaskRecord[] {
  return (listTasksByOriginStmt.all(originSessionId, Math.min(Math.max(limit, 1), 500)) as TaskRow[]).map(toTask);
}

export function activeDailyTask(date?: string): TaskRecord | null {
  const row = date ? (activeDailyByDateStmt.get(date) as TaskRow | undefined) : (activeDailyAnyStmt.get() as TaskRow | undefined);
  return row ? toTask(row) : null;
}

export function getTaskDetail(id: string): TaskDetail | null {
  const task = getTask(id);
  if (!task) return null;
  const runs = (listRunsStmt.all(id) as RunRow[]).map(toRun);
  const reports = (listReportsByTaskStmt.all(id) as ReportRow[]).map(toReport);
  return { task, runs, reports };
}

export function taskIdOfRunSession(sessionId: string): string | null {
  const row = taskOfRunSessionStmt.get(sessionId) as { task_id: string } | undefined;
  return row ? row.task_id : null;
}

export function beginRun(input: {
  taskId: string;
  kind: RunKind;
  runner: Runner;
  prompt: string;
  model: string | null;
  permissionMode: PermissionMode | null;
  sessionId: string | null;
  startCommit?: string | null;
}): RunRecord {
  const id = randomUUID();
  const now = Date.now();
  const start = db.transaction(() => {
    if (runningRunStmt.get(input.taskId)) throw new TaskBusyError(input.taskId);
    const { seq } = nextSeqStmt.get(input.taskId) as { seq: number };
    insertRunStmt.run({
      id,
      taskId: input.taskId,
      seq,
      kind: input.kind,
      runner: input.runner,
      prompt: input.prompt,
      requestedModel: input.model,
      permissionMode: input.permissionMode,
      status: "running",
      sessionId: input.sessionId,
      startCommit: input.startCommit ?? null,
      now,
    });
    touchTaskStmt.run({ id: input.taskId, status: "running", sessionId: null, now });
  });
  start.immediate();
  return toRun(getRunStmt.get(id) as RunRow);
}

export function finishRun(input: {
  runId: string;
  taskId: string;
  status: TaskStatus;
  effectiveModel: string | null;
  sessionId: string | null;
  result: string | null;
  error: string | null;
  exitCode: number | null;
  costUsd?: number | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
}): RunRecord {
  const now = Date.now();
  const commit = db.transaction(() => {
    finishRunStmt.run({
      id: input.runId,
      status: input.status,
      effectiveModel: input.effectiveModel,
      sessionId: input.sessionId,
      result: input.result,
      error: input.error,
      exitCode: input.exitCode,
      costUsd: input.costUsd ?? null,
      tokensIn: input.tokensIn ?? null,
      tokensOut: input.tokensOut ?? null,
      finishedAt: now,
    });
    touchTaskStmt.run({ id: input.taskId, status: input.status, sessionId: input.sessionId, now });
  });
  commit();
  return toRun(getRunStmt.get(input.runId) as RunRow);
}

const interruptRunsStmt = db.prepare(`
  UPDATE hub_runs
  SET status = 'interrupted', error = 'hub restarted while the run was in flight', finished_at = @now
  WHERE status = 'running'
`);
const interruptTasksStmt = db.prepare(`
  UPDATE hub_tasks SET status = 'interrupted', updated_at = @now WHERE status = 'running'
`);

export function markRunningAsInterrupted(): number {
  const now = Date.now();
  const sweep = db.transaction(() => {
    const runs = interruptRunsStmt.run({ now }).changes;
    interruptTasksStmt.run({ now });
    return runs;
  });
  return sweep();
}

export function createReport(input: {
  taskId: string | null;
  sessionId: string | null;
  workspace: string | null;
  kind: ReportKind;
  text: string;
  source: string | null;
}): ReportRecord {
  const id = randomUUID();
  insertReportStmt.run({ id, ...input, now: Date.now() });
  return toReport(getReportStmt.get(id) as ReportRow);
}

export function listReports(options: { taskId?: string | null; limit?: number } = {}): ReportRecord[] {
  if (options.taskId) return (listReportsByTaskStmt.all(options.taskId) as ReportRow[]).map(toReport);
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  return (listReportsStmt.all(limit) as ReportRow[]).map(toReport);
}

export function appendRunEvent(input: { runId: string; taskId: string; kind: RunEventRecord["kind"]; text: string }): boolean {
  const now = Date.now();
  const last = lastEventStmt.get(input.runId) as RunEventRow | undefined;
  if (input.kind === "text" && last && last.kind === "text" && last.text.length < MAX_EVENT_TEXT) {
    appendEventTextStmt.run(input.text, now, last.id);
    return true;
  }
  const { count } = countEventsStmt.get(input.runId) as { count: number };
  if (count >= MAX_EVENTS_PER_RUN) return false;
  insertEventStmt.run({ runId: input.runId, taskId: input.taskId, kind: input.kind, text: input.text, now });
  return true;
}

interface CostRow {
  task_id: string;
  cost_usd: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  runs: number;
  priced_runs: number;
}

const COST_COLUMNS = `SUM(cost_usd) AS cost_usd, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, COUNT(*) AS runs, COUNT(cost_usd) AS priced_runs`;
const taskCostStmt = db.prepare(`SELECT task_id, ${COST_COLUMNS} FROM hub_runs WHERE task_id = ? GROUP BY task_id`);

export const EMPTY_COST: CostTotals = { costUsd: null, tokensIn: null, tokensOut: null, runs: 0, pricedRuns: 0 };

const toCost = (row: CostRow | undefined): CostTotals =>
  row ? { costUsd: row.cost_usd, tokensIn: row.tokens_in, tokensOut: row.tokens_out, runs: row.runs, pricedRuns: row.priced_runs } : { ...EMPTY_COST };

export function addCosts(totals: readonly CostTotals[]): CostTotals {
  const sum = (values: (number | null)[]): number | null => (values.every((value) => value === null) ? null : values.reduce<number>((acc, value) => acc + (value ?? 0), 0));
  return {
    costUsd: sum(totals.map((item) => item.costUsd)),
    tokensIn: sum(totals.map((item) => item.tokensIn)),
    tokensOut: sum(totals.map((item) => item.tokensOut)),
    runs: totals.reduce((acc, item) => acc + item.runs, 0),
    pricedRuns: totals.reduce((acc, item) => acc + item.pricedRuns, 0),
  };
}

export function taskCost(taskId: string): CostTotals {
  return toCost(taskCostStmt.get(taskId) as CostRow | undefined);
}

export function taskCosts(taskIds: readonly string[]): Record<string, CostTotals> {
  const out: Record<string, CostTotals> = {};
  for (const id of [...new Set(taskIds)].slice(0, 500)) out[id] = taskCost(id);
  return out;
}

export function listRunEvents(runId: string): RunEventRecord[] {
  return (listEventsByRunStmt.all(runId) as RunEventRow[]).map(toRunEvent);
}

export function listTaskEvents(taskId: string): RunEventRecord[] {
  return (listEventsByTaskStmt.all(taskId) as RunEventRow[]).map(toRunEvent);
}

const codexRunLinksStmt = db.prepare(`
  SELECT r.session_id AS threadId, r.task_id AS taskId, r.status, r.seq, t.title AS taskTitle
  FROM hub_runs r
  LEFT JOIN hub_tasks t ON t.id = r.task_id
  WHERE r.runner = 'codex' AND r.session_id IS NOT NULL
  ORDER BY r.seq ASC
`);

export function listCodexRunLinks(): CodexRunLink[] {
  const rows = codexRunLinksStmt.all() as { threadId: string; taskId: string; status: string; seq: number; taskTitle: string | null }[];
  const byThread = new Map<string, CodexRunLink>();
  for (const row of rows) {
    byThread.set(row.threadId, { threadId: row.threadId, taskId: row.taskId, latestRunStatus: row.status, taskTitle: row.taskTitle });
  }
  return [...byThread.values()];
}

db.exec(`
  CREATE TABLE IF NOT EXISTS hub_codex_rollout_marks (
    thread_id   TEXT PRIMARY KEY,
    file        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    mtime_ms    INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL
  );
`);

export interface CodexRolloutMark {
  threadId: string;
  file: string;
  size: number;
  mtimeMs: number;
  recordedAt: number;
}

const saveRolloutMarkStmt = db.prepare(`
  INSERT INTO hub_codex_rollout_marks (thread_id, file, size, mtime_ms, recorded_at) VALUES (@threadId, @file, @size, @mtimeMs, @recordedAt)
  ON CONFLICT(thread_id) DO UPDATE SET file = @file, size = @size, mtime_ms = @mtimeMs, recorded_at = @recordedAt
`);
const getRolloutMarkStmt = db.prepare(`
  SELECT thread_id AS threadId, file, size, mtime_ms AS mtimeMs, recorded_at AS recordedAt FROM hub_codex_rollout_marks WHERE thread_id = ?
`);
const deleteRolloutMarkStmt = db.prepare(`DELETE FROM hub_codex_rollout_marks WHERE thread_id = ?`);

export function saveCodexRolloutMark(mark: Omit<CodexRolloutMark, "recordedAt">, recordedAt: number = Date.now()): void {
  saveRolloutMarkStmt.run({ ...mark, recordedAt });
}

export function getCodexRolloutMark(threadId: string): CodexRolloutMark | null {
  return (getRolloutMarkStmt.get(threadId) as CodexRolloutMark | undefined) ?? null;
}

export function deleteCodexRolloutMark(threadId: string): void {
  deleteRolloutMarkStmt.run(threadId);
}
