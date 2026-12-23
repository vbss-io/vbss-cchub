export const TASK_STATUSES = [
  "pending",
  "running",
  "completed",
  "attention",
  "failed",
  "interrupted",
  "cancelled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const RUN_KINDS = ["launch", "continue"] as const;

export type RunKind = (typeof RUN_KINDS)[number];

export const RUNNERS = ["claude", "codex"] as const;

export type Runner = (typeof RUNNERS)[number];

export const PERMISSION_MODES = ["acceptEdits", "plan", "dontAsk", "manual", "auto", "bypassPermissions"] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const AUTONOMY_LEVELS = ["full", "auto", "safe"] as const;

export type Autonomy = (typeof AUTONOMY_LEVELS)[number];

export const parseAutonomy = (value: string | null | undefined): Autonomy =>
  value === "safe" || value === "auto" ? value : "full";

export const CODEX_SANDBOXES = ["read-only", "workspace-write", "danger-full-access"] as const;

export type CodexSandbox = (typeof CODEX_SANDBOXES)[number];

export const REPORT_KINDS = ["progress", "result", "blocked", "note"] as const;

export type ReportKind = (typeof REPORT_KINDS)[number];

export const ORIGIN_CLIENTS = ["claude-code", "codex", "share"] as const;

export type OriginClient = (typeof ORIGIN_CLIENTS)[number];

export const ISOLATION_MODES = ["shared", "worktree"] as const;

export type Isolation = (typeof ISOLATION_MODES)[number];

export const ISOLATION_REASONS = ["requested", "busy-repo", "default"] as const;

export type IsolationReason = (typeof ISOLATION_REASONS)[number];

export interface WorktreeCommit {
  sha: string;
  subject: string;
}

export interface WorktreeInfo {
  path: string | null;
  branch: string | null;
  baseBranch: string | null;
  exists: boolean;
  dirty: boolean;
  commits: WorktreeCommit[];
  diffStat: string;
  mergedAt: number | null;
  hint: string;
}

export interface WorkspaceRepo {
  name: string;
  path: string;
}

export interface WorkspaceRecord {
  name: string;
  file: string;
  contextPath: string | null;
  repos: WorkspaceRepo[];
  error: string | null;
}

export const TRAIL_DETAILS = ["light", "medium", "high"] as const;

export type TrailDetail = (typeof TRAIL_DETAILS)[number];

export interface DelegationFeatures {
  daily: boolean;
  trail: boolean;
  usage: boolean;
  limits: boolean;
  tasks: boolean;
  flow: boolean;
  delegated: boolean;
  workspaces: boolean;
  reports: boolean;
  share: boolean;
  widget: boolean;
  operations: boolean;
  meetings: boolean;
}

export const PLUGIN_FEATURE_KEYS = ["flow", "delegated", "workspaces", "reports", "share", "widget", "operations", "meetings"] as const;

export const MIGRATED_PLUGIN_FEATURE_KEYS = PLUGIN_FEATURE_KEYS.filter((key) => key !== "operations" && key !== "meetings");

export const UI_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const UI_WIDTH_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
export const UI_SIDEBAR_MAX_ITEMS = 40;
export const UI_LAYOUT_MAX_WIDTH = 4000;
export const UI_LAYOUT_MAX_KEYS = 10;
export const UI_LAYOUT_MAX_SCREENS = 40;

export interface UiSidebarPrefs {
  order: string[];
  pinned: string[];
}

export type UiLayoutPrefs = Record<string, Record<string, number>>;

export interface UiPrefs {
  sidebar: UiSidebarPrefs | null;
  layout: UiLayoutPrefs;
}

export interface UiPrefsPatch {
  sidebar?: UiSidebarPrefs | null;
  layout?: UiLayoutPrefs;
}

export const WIDGET_EDGES = ["left", "right", "top"] as const;

export type WidgetEdge = (typeof WIDGET_EDGES)[number];

export const WIDGET_PANELS = ["sessions", "usage"] as const;

export type WidgetPanel = (typeof WIDGET_PANELS)[number];

export interface WidgetSettings {
  edge: WidgetEdge;
  rings: { claude: boolean; codex: boolean };
  panel: WidgetPanel;
  autostart: boolean;
}

export interface LimitsSettings {
  claude: boolean;
  codex: boolean;
  codexLive: boolean;
  refreshMinutes: number;
}

export interface UsageSettings {
  days: number;
}

export interface ApprovalsSettings {
  claudeWindowSec: number;
  codexWindowSec: number;
}

export const APPROVAL_WINDOW_MIN = 0;
export const APPROVAL_WINDOW_MAX = 1800;
export const CLAUDE_APPROVAL_WINDOW_DEFAULT = 300;
export const CODEX_APPROVAL_WINDOW_DEFAULT = 20;

export const LIMITS_REFRESH_MIN = 1;
export const LIMITS_REFRESH_MAX = 60;
export const LIMITS_REFRESH_DEFAULT = 5;
export const USAGE_DAYS_MIN = 1;
export const USAGE_DAYS_MAX = 30;
export const USAGE_DAYS_DEFAULT = 7;

export interface TrailFeatureSettings {
  dir: string | null;
  detail: TrailDetail;
  model: string | null;
  prompt: string | null;
  hubEvents: boolean;
}

export const FOCUS_SOURCES = ["scheduled", "list"] as const;

export type FocusSource = (typeof FOCUS_SOURCES)[number];

export interface DailyHeadings {
  focus: string;
  meetings: string;
  sessions: string;
  captures?: string;
}

export interface DailyFeatureSettings {
  dir: string | null;
  template: string | null;
  prompt: string | null;
  runner: Runner;
  headings: DailyHeadings;
  closedKey: string;
  wikilinks: boolean;
  projectOrder: string[];
  focusSource?: FocusSource;
}

export interface TasksPrefixes {
  blocked: string[];
  hold: string[];
  archived: string[];
}

export interface TasksFeatureSettings {
  root: string | null;
  section: string;
  prefixes: TasksPrefixes;
  separator: string;
  exclude: string[];
  pickerHide: string[];
  workspaceKey: string;
  parentKey: string;
  delegatePrompt: string | null;
  markDoingOnDelegate: boolean;
  reasonSeparator: string;
  doneSection: string;
  doneStamp: string;
  priorityTag: string;
  priorityLevels: number;
}

export const TASKS_DEFAULT_SECTION = "Open loops";
export const TASKS_DEFAULT_PREFIXES: TasksPrefixes = { blocked: ["BLOCK", "BLOCKED"], hold: ["HOLD"], archived: ["ARCHIVED"] };
export const TASKS_DEFAULT_SEPARATOR = " - ";
export const TASKS_DEFAULT_EXCLUDE: string[] = ["_*"];
export const TASKS_DEFAULT_PICKER_HIDE: string[] = [];
export const TASKS_DEFAULT_WORKSPACE_KEY = "workspace";
export const TASKS_DEFAULT_PARENT_KEY = "parent";
export const TASKS_DEFAULT_REASON_SEPARATOR = " - ";
export const TASKS_DEFAULT_DONE_SECTION = "";
export const TASKS_DEFAULT_DONE_STAMP = " ✅ {{date}}";
export const TASKS_DEFAULT_PRIORITY_TAG = "p";
export const TASKS_DEFAULT_PRIORITY_LEVELS = 4;
export const TASKS_PRIORITY_LEVELS_MIN = 1;
export const TASKS_PRIORITY_LEVELS_MAX = 10;
export const TASKS_PRIORITY_TAG_RE = /^[A-Za-z0-9_-]+$/;
export const TASKS_DATE_TOKEN = "{{date}}";
export const TASKS_SEPARATOR_RE = /^\s*[-:–]\s+$/;

export interface MemorySettings {
  historyIndex: boolean;
  handoffWorkspaces: string[];
  summaryHeading: string;
}

export const MEMORY_DEFAULT_SUMMARY_HEADING = "Day summary";

export interface DelegationSettings {
  workspacesRoot: string | null;
  editorCommand: string;
  secondBrainRoot: string | null;
  autonomy: Autonomy;
  ownerName: string;
  runTimeoutMinutes: number;
  features: DelegationFeatures;
  daily: DailyFeatureSettings;
  tasks: TasksFeatureSettings;
  trail: TrailFeatureSettings;
  widget: WidgetSettings;
  limits: LimitsSettings;
  usage: UsageSettings;
  approvals: ApprovalsSettings;
  memory: MemorySettings;
}

export const RUN_TIMEOUT_MIN = 5;
export const RUN_TIMEOUT_MAX = 720;
export const RUN_TIMEOUT_DEFAULT = 60;

export interface TaskRecord {
  id: string;
  title: string;
  prompt: string;
  workspace: string;
  repo: string | null;
  cwd: string;
  addDirs: string[];
  runner: Runner;
  requestedModel: string | null;
  permissionMode: PermissionMode | null;
  sandbox: CodexSandbox | null;
  status: TaskStatus;
  sessionId: string | null;
  createdBy: string | null;
  originSessionId: string | null;
  originClient: OriginClient | null;
  lastError: string | null;
  runsCount: number;
  archivedAt: number | null;
  isolation: Isolation;
  isolationReason: IsolationReason | null;
  worktreePath: string | null;
  branch: string | null;
  baseBranch: string | null;
  mergedAt: number | null;
  portBase: number | null;
  dailyDate: string | null;
  createdAt: number;
  updatedAt: number;
}

export const RUN_EVENT_KINDS = ["text", "tool", "status"] as const;

export type RunEventKind = (typeof RUN_EVENT_KINDS)[number];

export interface RunEventRecord {
  id: number;
  runId: string;
  taskId: string;
  kind: RunEventKind;
  text: string;
  createdAt: number;
}

export interface RunRecord {
  id: string;
  taskId: string;
  seq: number;
  kind: RunKind;
  runner: Runner;
  prompt: string;
  requestedModel: string | null;
  effectiveModel: string | null;
  permissionMode: PermissionMode | null;
  status: TaskStatus;
  sessionId: string | null;
  result: string | null;
  error: string | null;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  costUsd: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  startCommit: string | null;
}

export interface CostTotals {
  costUsd: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  runs: number;
  pricedRuns: number;
}

export interface ReportRecord {
  id: string;
  taskId: string | null;
  sessionId: string | null;
  workspace: string | null;
  kind: ReportKind;
  text: string;
  source: string | null;
  createdAt: number;
}

export interface TaskDetail {
  task: TaskRecord;
  runs: RunRecord[];
  reports: ReportRecord[];
}
