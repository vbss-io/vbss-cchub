import { formatTokenCount, formatUsd } from "./cost-model";
import type {
  OpsAgent,
  OpsAgentAccess,
  OpsAgentConfig,
  OpsAgentMemory,
  OpsAgentState,
  OpsCollectSettings,
  OpsCredentialState,
  OpsMcpConfig,
  OpsPathConfig,
  Loadable,
  OpsMemoryMode,
  OpsPermissionLevel,
  OpsHealthValue,
  OpsPlanBucket,
  OpsProject,
  OpsReportGitOutcome,
  OpsRunStatus,
  OpsRunTrigger,
  OpsSource,
  OpsSourceCheck,
  OpsSourceInput,
  OpsSourceKind,
  OpsSourceConfig,
  OpsSourceMode,
  OpsSourcePreset,
  OpsSourceState,
  OpsStopReason,
} from "./operations-types";
import { sourceProblem } from "./operations-problems";
import { DEFAULT_TIME, emptyRoutineForm, scheduleFromForm, type ScheduleKind } from "./routine-model";

export { checkProblem, summarizeSourceProblem, sourceProblem } from "./operations-problems";

export type Tone = "go" | "pend" | "hold" | "muted";

export const SOURCE_STATE_LABEL: Readonly<Record<OpsSourceState, string>> = {
  "not-configured": "Not set up",
  "waiting-file": "Waiting for files",
  ready: "Ready",
  degraded: "Needs attention",
  "credential-expired": "Sign-in expired",
  paused: "Paused",
};

export const SOURCE_STATE_TONE: Readonly<Record<OpsSourceState, Tone>> = {
  "not-configured": "muted",
  "waiting-file": "pend",
  ready: "go",
  degraded: "hold",
  "credential-expired": "hold",
  paused: "muted",
};

export const AGENT_STATE_LABEL: Readonly<Record<OpsAgentState, string>> = {
  draft: "Draft",
  active: "Active",
  paused: "Paused",
  archived: "Archived",
};

export const AGENT_STATE_TONE: Readonly<Record<OpsAgentState, Tone>> = {
  draft: "muted",
  active: "go",
  paused: "pend",
  archived: "muted",
};

export const RUN_STATUS_LABEL: Readonly<Record<OpsRunStatus, string>> = {
  waiting: "Queued",
  analyzing: "Analyzing",
  completed: "Completed",
  partial: "Partial",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const RUN_STATUS_TONE: Readonly<Record<OpsRunStatus, Tone>> = {
  waiting: "pend",
  analyzing: "pend",
  completed: "go",
  partial: "pend",
  failed: "hold",
  cancelled: "muted",
};

export const STOP_REASON_LABEL: Readonly<Record<OpsStopReason, string>> = {
  "token-limit": "Token limit reached",
  "turn-limit": "Turn limit reached",
  "time-limit": "Time limit reached",
  "run-limit": "Daily limit reached",
  paused: "Paused",
  cancelled: "Cancelled",
  error: "Error",
};

export const TRIGGER_LABEL: Readonly<Record<OpsRunTrigger, string>> = {
  manual: "Manual",
  schedule: "Schedule",
  "catch-up": "Catch-up",
  "source-change": "Source change",
  "follow-up": "Follow-up",
  ask: "Question",
  request: "Request",
  answers: "Answers",
  chain: "Chain",
  breach: "Limit crossed",
  dashboard: "Dashboard",
};

export const SOURCE_KIND_LABEL: Readonly<Record<OpsSourceKind, string>> = {
  mcp: "MCP server",
  path: "Folder",
  workspace: "Workspace",
};

export const SOURCE_MODE_LABEL: Readonly<Record<OpsSourceMode, string>> = {
  investigation: "Investigation",
  collect: "Collect",
};

export const SOURCE_KINDS: readonly OpsSourceKind[] = ["mcp", "path", "workspace"];

export const AGENT_ACCESS_LABEL: Readonly<Record<OpsAgentAccess, string>> = {
  tools: "Tools and snapshots",
  snapshots: "Snapshots only (recommended for personal or payment data)",
};

export const AGENT_ACCESS_MODES: readonly OpsAgentAccess[] = ["tools", "snapshots"];

export const isSnapshotsOnly = (source: OpsSource): boolean => source.config.kind === "mcp" && source.config.agentAccess === "snapshots";

export const SOURCE_MODES: readonly OpsSourceMode[] = ["investigation", "collect"];

export const STATS_WINDOWS: readonly number[] = [7, 30, 90];

export const NAME_MAX = 120;

export const COLLECT_EVERY_MAX = 168;

export const COLLECT_LOOKBACK_MAX = 400;

export const COLLECT_THRESHOLD_MAX = 1000;

export const DEBOUNCE_MAX = 720;

export const DEFAULT_COLLECT_FORM = { everyHours: "24", lookbackDays: "35", changeThresholdPct: "10" } as const;

export const DEFAULT_DEBOUNCE_HOURS = "6";

export const AREA_MAX = 40;

export const MEMORY_NOTES_MAX = 50;

export const MEMORY_TTL_MAX = 365;

export const DEFAULT_MEMORY = { maxNotes: "20", ttlDays: "30" } as const;

export const MEMORY_MODE_LABEL: Readonly<Record<OpsMemoryMode, string>> = { off: "Off", notes: "Notes" };

export const MEMORY_MODES: readonly OpsMemoryMode[] = ["off", "notes"];

export const MEMORY_EXPLANATION = "With notes on, the agent can save short notes about what it learned and read them in its next runs. A note expires unless the agent confirms it again.";

export const MAX_TURNS_LIMIT = 200;

export const MAX_DURATION_LIMIT = 240;

export const SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,40}$/;

export const stopReasonLabel = (reason: OpsStopReason | null): string => (reason === null ? "-" : STOP_REASON_LABEL[reason]);

export const formatCost = (costUsd: number | null): string => (costUsd === null ? "unknown" : formatUsd(costUsd));

const tokenPart = (value: number | null): string => (value === null ? "-" : formatTokenCount(value));

export const TOKEN_LIMIT_HINT = "The limit counts new input, cache writes and output. Input read back from the cache is not counted, so the in figure of a run can be far higher than the limit.";

export const BREACH_HINT = "Starts a run when a pinned number of its projects goes past a limit. Each run costs tokens; the wait below and the daily limits still apply.";

export const formatCounted = (counted: number | null | undefined): string | null => (counted === null || counted === undefined ? null : `${formatTokenCount(counted)} counted`);

export const formatTokens = (tokensIn: number | null, tokensOut: number | null): string =>
  tokensIn === null && tokensOut === null ? "unknown" : `${tokenPart(tokensIn)} in / ${tokenPart(tokensOut)} out`;

export function formatDuration(ms: number | null): string {
  if (ms === null) return "-";
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export const formatPeriod = (from: string | null, to: string | null): string => {
  if (from === null && to === null) return "No period";
  return `${from ?? "start"} to ${to ?? "now"}`;
};

export const healthValue = (value: OpsHealthValue): string => (value === null ? "-" : String(value));

export function projectIdOf(projects: readonly OpsProject[], reference: string): string {
  const text = reference.trim();
  const lower = text.toLowerCase();
  const found = projects.find((project) => project.id === text) ?? projects.find((project) => project.id.toLowerCase() === lower) ?? projects.find((project) => project.slug === lower);
  return found?.id ?? reference;
}

export const projectName = (projects: readonly OpsProject[], reference: string): string => {
  const id = projectIdOf(projects, reference);
  return projects.find((project) => project.id === id)?.name ?? reference;
};

export const sourceName = (sources: readonly OpsSource[], id: string): string => sources.find((source) => source.id === id)?.name ?? id;

export const agentName = (agents: readonly OpsAgent[], id: string): string => agents.find((agent) => agent.id === id)?.name ?? "Unknown agent";

export const CREDENTIAL_LABEL: Readonly<Record<OpsCredentialState, string>> = {
  valid: "Signed in",
  expiring: "Sign-in expiring",
  expired: "Sign-in expired",
  unknown: "Sign-in status unknown",
};

export type SourceBucket = "ready" | "attention" | "waiting";

export type SourceFilter = Exclude<SourceBucket, "ready">;

export const SOURCE_BUCKET: Readonly<Record<OpsSourceState, SourceBucket>> = {
  ready: "ready",
  degraded: "attention",
  "credential-expired": "attention",
  "not-configured": "waiting",
  "waiting-file": "waiting",
  paused: "waiting",
};

export interface SourceSummary {
  ready: number;
  attention: number;
  waiting: number;
  lastCollectedAt: number | null;
}

export function sourceBucket(source: OpsSource): SourceBucket {
  const bucket = SOURCE_BUCKET[source.state];
  return bucket === "attention" && source.state === "degraded" && sourceProblem(source)?.kind === "setup" ? "waiting" : bucket;
}

export interface SourceView {
  label: string;
  tone: Tone;
  setup: boolean;
}

export function sourceStateView(source: OpsSource): SourceView {
  const setup = source.state === "degraded" && sourceBucket(source) === "waiting";
  return setup ? { label: NEEDS_SETUP_LABEL, tone: "pend", setup } : { label: SOURCE_STATE_LABEL[source.state], tone: SOURCE_STATE_TONE[source.state], setup };
}

export const DEGRADED_UNCLASSIFIED_LABEL = "Degraded";

export const isUnclassified = (id: string, state: OpsSourceState, sources: readonly OpsSource[]): boolean =>
  state === "degraded" && !sources.some((source) => source.id === id && source.state === state);

export function sourceViewOf(id: string, state: OpsSourceState, sources: readonly OpsSource[]): SourceView {
  const full = sources.find((source) => source.id === id);
  if (full !== undefined && full.state === state) return sourceStateView(full);
  if (isUnclassified(id, state, sources)) return { label: DEGRADED_UNCLASSIFIED_LABEL, tone: SOURCE_STATE_TONE[state], setup: false };
  return { label: SOURCE_STATE_LABEL[state], tone: SOURCE_STATE_TONE[state], setup: false };
}

export const sourceHasProblem = (state: OpsSourceState, view: SourceView): boolean => SOURCE_BUCKET[state] === "attention" && !view.setup;

export const NEEDS_SETUP_LABEL = "Needs setup";

export function summarizeSources(sources: readonly OpsSource[]): SourceSummary {
  const summary: SourceSummary = { ready: 0, attention: 0, waiting: 0, lastCollectedAt: null };
  for (const source of sources) {
    if (source.archivedAt !== null) continue;
    summary[sourceBucket(source)] += 1;
    if (source.lastCollectedAt !== null && (summary.lastCollectedAt === null || source.lastCollectedAt > summary.lastCollectedAt)) summary.lastCollectedAt = source.lastCollectedAt;
  }
  return summary;
}

export interface SourcesHealth {
  ready: number;
  total: number;
  needing: number;
  attention: number;
  paused: number;
}

export function sourcesHealth(sources: readonly OpsSource[]): SourcesHealth {
  const health: SourcesHealth = { ready: 0, total: 0, needing: 0, attention: 0, paused: 0 };
  for (const source of sources) {
    if (source.archivedAt !== null) continue;
    health.total += 1;
    const bucket = sourceBucket(source);
    if (bucket === "ready") health.ready += 1;
    else if (source.state === "paused") health.paused += 1;
    else {
      health.needing += 1;
      if (bucket === "attention") health.attention += 1;
    }
  }
  return health;
}

export const filterSources = (sources: readonly OpsSource[], filter: SourceFilter | null): OpsSource[] => (filter === null ? [...sources] : sources.filter((source) => sourceBucket(source) === filter));

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SLUG_MAX = 40;

export function validateSlug(value: string): string | null {
  return SLUG_RE.test(value.trim()) ? null : `The slug can have up to ${SLUG_MAX} lowercase letters, digits or hyphens, and must start with a letter or digit.`;
}

export const toggleItem = (items: readonly string[], item: string): string[] => (items.includes(item) ? items.filter((entry) => entry !== item) : [...items, item]);

export const cleanList = (items: readonly string[]): string[] => items.map((item) => item.trim()).filter((item) => item.length > 0);

export interface AgentForm {
  name: string;
  objective: string;
  instructions: string;
  expectedOutcomes: string[];
  projects: string[];
  sources: string[];
  model: string;
  maxTurns: string;
  maxDurationMin: string;
  maxTokensPerRun: string;
  maxRunsPerDay: string;
  scheduled: boolean;
  scheduleKind: ScheduleKind;
  time: string;
  days: number[];
  everyHours: string;
  audience: string;
  outputFormat: string;
  stopConditions: string[];
  triggerSources: string[];
  onBreach: boolean;
  debounceHours: string;
  permissionLevel: OpsPermissionLevel;
  consults: string[];
  area: string;
  memoryMode: OpsMemoryMode;
  memoryMaxNotes: string;
  memoryTtlDays: string;
  commitDailyNote: boolean;
  base: OpsAgentConfig | null;
}

export const emptyAgentForm = (): AgentForm => ({
  name: "",
  objective: "",
  instructions: "",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: "",
  maxTurns: "30",
  maxDurationMin: "10",
  maxTokensPerRun: "",
  maxRunsPerDay: "",
  scheduled: false,
  scheduleKind: "daily",
  time: DEFAULT_TIME,
  days: [1, 2, 3, 4, 5],
  everyHours: "6",
  audience: "",
  outputFormat: "markdown",
  stopConditions: [],
  triggerSources: [],
  onBreach: false,
  debounceHours: DEFAULT_DEBOUNCE_HOURS,
  permissionLevel: "read",
  consults: [],
  area: "",
  memoryMode: "off",
  memoryMaxNotes: DEFAULT_MEMORY.maxNotes,
  memoryTtlDays: DEFAULT_MEMORY.ttlDays,
  commitDailyNote: false,
  base: null,
});

export interface AgentTemplate {
  key: string;
  label: string;
  description: string;
  fields: Partial<AgentForm>;
}

export const AGENT_TEMPLATES: readonly AgentTemplate[] = [
  {
    key: "cost-monitor",
    label: "Cost monitor",
    description: "Tracks spending and flags unusual changes.",
    fields: {
      name: "Cost monitor",
      objective: "Track spending across the connected sources and flag unusual changes.",
      instructions: "Compare the latest period with the previous one. Cite the source and period of every figure. Say what is missing instead of guessing.",
      expectedOutcomes: ["Spend per period compared with the previous period", "Items that grew faster than expected", "Suggested actions to reduce cost"],
      outputFormat: "markdown",
    },
  },
  {
    key: "product-health",
    label: "Product health",
    description: "Summarizes availability, errors and usage.",
    fields: {
      name: "Product health",
      objective: "Summarize how the product is doing: availability, errors and usage trends.",
      instructions: "Start with what changed since the last report. Separate facts from hypotheses and state how confident each hypothesis is.",
      expectedOutcomes: ["Availability and error highlights", "Usage trends over the period", "Open risks that need attention"],
      outputFormat: "markdown",
    },
  },
  {
    key: "content-insights",
    label: "Content insights",
    description: "Reviews what performed well and what did not.",
    fields: {
      name: "Content insights",
      objective: "Review recent content performance and highlight what resonated and what did not.",
      instructions: "Rank items by their results in the period. Explain likely reasons and mark them as hypotheses.",
      expectedOutcomes: ["Top performing items and why", "Underperforming items", "Ideas for the next period"],
      outputFormat: "markdown",
    },
  },
  {
    key: "briefing",
    label: "Briefing",
    description: "Reads what the other agents found and writes one summary with the decisions that need you.",
    fields: {
      name: "Briefing",
      objective:
        "Read the overview and the latest reports of the agents you consult and deliver one briefing: what changed, usage and paying users, problems, gaps, opportunities, and up to 3 decisions that need the reader.",
      instructions:
        "Start from the overview, then read the latest report of each consulted agent. Ask a consulted agent only when a gap blocks a conclusion. Separate facts from hypotheses, cite the source and period of every figure, and say what is missing instead of guessing. Raise at most 3 decisions, each with its options.",
      expectedOutcomes: ["What changed since the last briefing", "Usage and paying users", "Problems and gaps", "Opportunities", "Up to 3 decisions that need the reader"],
      outputFormat: "markdown",
      permissionLevel: "hub-actions",
      consults: [],
    },
  },
];

export const formFromTemplate = (template: AgentTemplate | null): AgentForm => ({ ...emptyAgentForm(), ...(template?.fields ?? {}) });

export function formFromAgent(agent: OpsAgent): AgentForm {
  const config = agent.config;
  const base = emptyAgentForm();
  const schedule = config.schedule;
  return {
    ...base,
    name: agent.name,
    objective: config.objective,
    instructions: config.instructions,
    expectedOutcomes: [...config.expectedOutcomes],
    projects: [...config.projects],
    sources: [...config.sources],
    model: config.model ?? "",
    maxTurns: String(config.limits.maxTurns),
    maxDurationMin: String(config.limits.maxDurationMin),
    maxTokensPerRun: config.limits.maxTokensPerRun === null ? "" : String(config.limits.maxTokensPerRun),
    maxRunsPerDay: config.limits.maxRunsPerDay === null ? "" : String(config.limits.maxRunsPerDay),
    scheduled: schedule !== null,
    scheduleKind: schedule?.kind ?? base.scheduleKind,
    time: schedule === null || schedule.kind === "interval" ? base.time : schedule.time,
    days: schedule?.kind === "weekdays" ? [...schedule.days] : base.days,
    everyHours: schedule?.kind === "interval" ? String(schedule.everyHours) : base.everyHours,
    audience: config.audience ?? "",
    outputFormat: config.outputFormat,
    stopConditions: [...config.stopConditions],
    triggerSources: [...(config.triggers?.onSourceChange ?? [])],
    onBreach: config.triggers?.onBreach === true,
    debounceHours: config.triggers === undefined ? base.debounceHours : String(config.triggers.debounceHours),
    permissionLevel: config.permissions?.level ?? base.permissionLevel,
    consults: [...(config.permissions?.consults ?? [])],
    area: config.area ?? "",
    memoryMode: config.memory?.mode ?? base.memoryMode,
    memoryMaxNotes: config.memory === undefined ? base.memoryMaxNotes : String(config.memory.maxNotes),
    memoryTtlDays: config.memory === undefined ? base.memoryTtlDays : String(config.memory.ttlDays),
    commitDailyNote: config.commitDailyNote === true,
    base: structuredClone(config),
  };
}

const wholeNumber = (raw: string): number | null => (/^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null);

const boundedField = (raw: string, label: string, max: number): number | string => {
  const value = wholeNumber(raw);
  return value !== null && value >= 1 && value <= max ? value : `${label} must be a whole number from 1 to ${max}.`;
};

const rangeField = (raw: string, label: string, min: number, max: number): number | string => {
  const value = wholeNumber(raw);
  return value !== null && value >= min && value <= max ? value : `${label} must be a whole number from ${min} to ${max}.`;
};

const hoursField = (raw: string, label: string, min: number, max: number): number | string => {
  const text = raw.trim();
  const value = /^\d+(\.\d+)?$/.test(text) ? Number(text) : null;
  return value !== null && value >= min && value <= max ? value : `${label} must be a number from ${min} to ${max}.`;
};

const decimalField = (raw: string, label: string, max: number): number | string => {
  const text = raw.trim();
  const value = /^\d+(\.\d+)?$/.test(text) ? Number(text) : null;
  return value !== null && value <= max ? value : `${label} must be a number from 0 to ${max}.`;
};

const optionalField = (raw: string, label: string): number | null | string => {
  if (raw.trim() === "") return null;
  const value = wholeNumber(raw);
  return value !== null && value >= 1 ? value : `${label} must be a whole number above zero, or empty for no limit.`;
};

function memoryFrom(form: AgentForm): OpsAgentMemory | null | string {
  const had = form.base?.memory;
  if (form.memoryMode === "off") return had === undefined ? null : { ...had, mode: "off" };
  const maxNotes = boundedField(form.memoryMaxNotes, "Max notes", MEMORY_NOTES_MAX);
  if (typeof maxNotes === "string") return maxNotes;
  const ttlDays = boundedField(form.memoryTtlDays, "Keep for (days)", MEMORY_TTL_MAX);
  if (typeof ttlDays === "string") return ttlDays;
  return { mode: "notes", maxNotes, ttlDays };
}

export interface ReportGitLine {
  text: string;
  error: string | null;
}

export function reportGitLine(git: OpsReportGitOutcome | null | undefined): ReportGitLine | null {
  if (git === null || git === undefined) return null;
  const sha = git.commit === null ? "" : ` ${git.commit.slice(0, 7)}`;
  if (git.status === "pushed") return { text: `Git: pushed${sha}`, error: git.error };
  if (git.status === "committed") return { text: `Git: committed${sha}, not pushed`, error: git.error };
  if (git.status === "no-changes") return { text: "Git: no changes to commit", error: null };
  return { text: "Git: could not commit this report", error: git.error ?? "No details were recorded." };
}

export interface AgentPayload {
  name: string;
  config: OpsAgentConfig;
}

export function buildAgentPayload(form: AgentForm): AgentPayload | string {
  const name = form.name.trim();
  if (name.length === 0) return "Give the agent a name.";
  if (name.length > NAME_MAX) return `The name can have up to ${NAME_MAX} characters.`;
  if (form.objective.trim().length === 0) return "Describe the objective.";
  const maxTurns = boundedField(form.maxTurns, "Max turns", MAX_TURNS_LIMIT);
  if (typeof maxTurns === "string") return maxTurns;
  const maxDurationMin = boundedField(form.maxDurationMin, "Max minutes", MAX_DURATION_LIMIT);
  if (typeof maxDurationMin === "string") return maxDurationMin;
  const maxTokensPerRun = optionalField(form.maxTokensPerRun, "Tokens per run");
  if (typeof maxTokensPerRun === "string") return maxTokensPerRun;
  const maxRunsPerDay = optionalField(form.maxRunsPerDay, "Runs per day");
  if (typeof maxRunsPerDay === "string") return maxRunsPerDay;
  const schedule = form.scheduled ? scheduleFromForm({ ...emptyRoutineForm(), scheduleKind: form.scheduleKind, time: form.time, days: form.days, everyHours: form.everyHours }) : null;
  if (typeof schedule === "string") return schedule;
  const triggered = form.triggerSources.length > 0 || form.onBreach;
  const debounce = triggered ? hoursField(form.debounceHours, "Wait between runs", 0, DEBOUNCE_MAX) : 0;
  if (typeof debounce === "string") return debounce;
  const area = form.area.trim();
  if (area.length > AREA_MAX) return `The area can have up to ${AREA_MAX} characters.`;
  const memory = memoryFrom(form);
  if (typeof memory === "string") return memory;
  const model = form.model.trim();
  const audience = form.audience.trim();
  const kept: Partial<OpsAgentConfig> = { ...(form.base ?? {}) };
  delete kept.triggers;
  const hadPermissions = form.base?.permissions !== undefined;
  delete kept.permissions;
  delete kept.area;
  delete kept.memory;
  delete kept.commitDailyNote;
  return {
    name,
    config: {
      ...kept,
      objective: form.objective.trim(),
      expectedOutcomes: cleanList(form.expectedOutcomes),
      projects: form.projects,
      sources: form.sources,
      model: model.length > 0 ? model : null,
      limits: { maxTurns, maxDurationMin, maxTokensPerRun, maxRunsPerDay },
      audience: audience.length > 0 ? audience : null,
      outputFormat: form.outputFormat.trim().length > 0 ? form.outputFormat.trim() : "markdown",
      stopConditions: cleanList(form.stopConditions),
      schedule,
      instructions: form.instructions.trim(),
      ...(triggered ? { triggers: { onSourceChange: form.triggerSources, debounceHours: debounce, ...(form.onBreach ? { onBreach: true } : {}) } } : {}),
      ...(hadPermissions || form.permissionLevel !== "read" || form.consults.length > 0 ? { permissions: { level: form.permissionLevel, consults: form.consults } } : {}),
      ...(area.length > 0 ? { area } : form.base?.area !== undefined ? { area: null } : {}),
      ...(memory === null ? {} : { memory }),
      ...(form.commitDailyNote ? { commitDailyNote: true } : form.base?.commitDailyNote !== undefined ? { commitDailyNote: false } : {}),
    },
  };
}

export interface EnvPair {
  key: string;
  value: string;
}

export interface SourceForm {
  kind: OpsSourceKind;
  name: string;
  projects: string[];
  mode: OpsSourceMode;
  serverName: string;
  command: string;
  args: string[];
  env: EnvPair[];
  envFile: string;
  path: string;
  workspace: string;
  mcpServers: string[];
  excludePaths: string[];
  collectEveryHours: string;
  collectLookbackDays: string;
  collectThresholdPct: string;
  agentAccess: OpsAgentAccess;
  base: OpsSourceConfig | null;
}

export const emptySourceForm = (kind: OpsSourceKind = "mcp"): SourceForm => ({
  kind,
  name: "",
  projects: [],
  mode: "investigation",
  serverName: "",
  command: "",
  args: [],
  env: [],
  envFile: "",
  path: "",
  workspace: "",
  mcpServers: [],
  excludePaths: [],
  collectEveryHours: DEFAULT_COLLECT_FORM.everyHours,
  collectLookbackDays: DEFAULT_COLLECT_FORM.lookbackDays,
  collectThresholdPct: DEFAULT_COLLECT_FORM.changeThresholdPct,
  agentAccess: "tools",
  base: null,
});

export function formFromPreset(preset: OpsSourcePreset): SourceForm {
  const base: SourceForm = { ...emptySourceForm(preset.kind), name: preset.name, mode: preset.mode };
  const mcp = preset.kind === "mcp" ? preset.mcp : undefined;
  if (mcp === undefined) return base;
  return {
    ...base,
    serverName: mcp.serverName,
    command: mcp.command,
    args: [...mcp.args],
    agentAccess: preset.mode === "collect" && mcp.agentAccess === "snapshots" ? "snapshots" : "tools",
    ...(mcp.collect === undefined ? {} : { collectEveryHours: String(mcp.collect.everyHours), collectLookbackDays: String(mcp.collect.lookbackDays) }),
  };
}

const excludesOf = (config: { excludePaths?: string[] }): string[] => (Array.isArray(config.excludePaths) ? [...config.excludePaths] : []);

export function formFromSource(source: OpsSource): SourceForm {
  const base: SourceForm = { ...emptySourceForm(source.kind), name: source.name, projects: [...source.projects], mode: source.mode, base: structuredClone(source.config) };
  const config = source.config;
  if (config.kind === "mcp") {
    return {
      ...base,
      serverName: config.serverName,
      command: config.command,
      args: [...config.args],
      env: Object.entries(config.env).map(([key, value]) => ({ key, value })),
      envFile: config.envFile ?? "",
      agentAccess: config.agentAccess === "snapshots" ? "snapshots" : "tools",
      ...(config.collect === undefined
        ? {}
        : {
            collectEveryHours: String(config.collect.everyHours),
            collectLookbackDays: String(config.collect.lookbackDays),
            collectThresholdPct: String(config.collect.changeThresholdPct),
          }),
    };
  }
  if (config.kind === "path") {
    return {
      ...base,
      path: config.path,
      excludePaths: excludesOf(config),
      ...(config.collect === undefined ? {} : { collectEveryHours: String(config.collect.everyHours), collectLookbackDays: String(config.collect.lookbackDays), collectThresholdPct: String(config.collect.changeThresholdPct) }),
    };
  }
  return { ...base, workspace: config.workspace, mcpServers: [...config.mcpServers], excludePaths: excludesOf(config) };
}

function envRecord(pairs: readonly EnvPair[]): Record<string, string> | string {
  const record: Record<string, string> = {};
  for (const pair of pairs) {
    const key = pair.key.trim();
    if (key.length === 0) {
      if (pair.value.length === 0) continue;
      return "Every environment variable needs a name.";
    }
    if (Object.hasOwn(record, key)) return `The environment variable ${key} is listed twice.`;
    record[key] = pair.value;
  }
  return record;
}

function collectSettings(form: SourceForm): OpsCollectSettings | string {
  const everyHours = hoursField(form.collectEveryHours, "Collect every (hours)", 1, COLLECT_EVERY_MAX);
  if (typeof everyHours === "string") return everyHours;
  const lookbackDays = rangeField(form.collectLookbackDays, "Look back (days)", 1, COLLECT_LOOKBACK_MAX);
  if (typeof lookbackDays === "string") return lookbackDays;
  const changeThresholdPct = decimalField(form.collectThresholdPct, "Change threshold (%)", COLLECT_THRESHOLD_MAX);
  if (typeof changeThresholdPct === "string") return changeThresholdPct;
  return { everyHours, lookbackDays, changeThresholdPct };
}

export function buildSourcePayload(form: SourceForm): OpsSourceInput | string {
  const name = form.name.trim();
  if (name.length === 0) return "Give the source a name.";
  if (name.length > NAME_MAX) return `The name can have up to ${NAME_MAX} characters.`;
  const common = { name, projects: form.projects, mode: form.mode };
  if (form.kind === "path") {
    const path = form.path.trim();
    if (path.length === 0) return "Enter the folder path.";
    const collect = form.mode === "collect" ? collectSettings(form) : null;
    if (typeof collect === "string") return collect;
    const keptPath: Partial<OpsPathConfig> = form.base?.kind === "path" ? { ...form.base } : {};
    delete keptPath.collect;
    return { ...common, config: { ...keptPath, kind: "path", path, excludePaths: cleanList(form.excludePaths), ...(collect === null ? {} : { collect }) } };
  }
  if (form.kind === "workspace") {
    const workspace = form.workspace.trim();
    if (workspace.length === 0) return "Pick a workspace.";
    return { ...common, config: { ...(form.base?.kind === "workspace" ? form.base : {}), kind: "workspace", workspace, mcpServers: cleanList(form.mcpServers), excludePaths: cleanList(form.excludePaths) } };
  }
  const serverName = form.serverName.trim();
  if (!SERVER_NAME_PATTERN.test(serverName)) return "The server name uses lowercase letters, numbers and dashes, and starts with a letter or number.";
  const command = form.command.trim();
  if (command.length === 0) return "Enter the command that starts the server.";
  const env = envRecord(form.env);
  if (typeof env === "string") return env;
  const envFile = form.envFile.trim();
  const collect = form.mode === "collect" ? collectSettings(form) : null;
  if (typeof collect === "string") return collect;
  const keptMcp: Partial<OpsMcpConfig> = form.base?.kind === "mcp" ? { ...form.base } : {};
  if (collect !== null) delete keptMcp.collect;
  delete keptMcp.agentAccess;
  const snapshotsOnly = collect !== null && form.agentAccess === "snapshots";
  return {
    ...common,
    config: {
      ...keptMcp,
      kind: "mcp",
      serverName,
      command,
      args: cleanList(form.args),
      env,
      envFile: envFile.length > 0 ? envFile : null,
      ...(collect === null ? {} : { collect }),
      ...(snapshotsOnly ? { agentAccess: "snapshots" as const } : {}),
    },
  };
}

export type PackParse = { ok: true; pack: unknown } | { ok: false; error: string };

export function parsePackText(text: string): PackParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "That is not valid JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, error: "A pack is a JSON object." };
  const { warnings: _warnings, ...pack } = parsed as Record<string, unknown>;
  return { ok: true, pack };
}

export const PLAN_ENTITIES = ["projects", "sources", "agents", "audiences"] as const;

export const PLAN_ENTITY_LABEL: Readonly<Record<(typeof PLAN_ENTITIES)[number], string>> = {
  projects: "Projects",
  sources: "Sources",
  agents: "Agents",
  audiences: "Audiences",
};

export const bucketTotal = (bucket: OpsPlanBucket): number => bucket.create.length + bucket.update.length + bucket.unchanged.length;

export const limitField = (value: number | null): string => (value === null ? "" : String(value));

export function parseLimitField(raw: string, label: string): number | null | string {
  return optionalField(raw, label);
}

export function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export const LOADING: Loadable<never> = { status: "loading" };

export const loadedOf = <T>(data: T): Loadable<T> => ({ status: "loaded", data });

export const failedOf = <T>(error: string, last: T | null = null): Loadable<T> => ({ status: "failed", error, last });

export const isLoaded = <T>(value: Loadable<T>): value is { status: "loaded"; data: T } => value.status === "loaded";

export const dataOf = <T>(value: Loadable<T>): T | null => (value.status === "loaded" ? value.data : value.status === "failed" ? value.last : null);

export const isStale = <T>(value: Loadable<T>): boolean => value.status === "failed" && value.last !== null;

export const errorOf = <T>(value: Loadable<T>): string | null => (value.status === "failed" ? value.error : null);

export const settle = <T>(previous: Loadable<T>, result: { ok: true; value: T } | { ok: false; error: string }): Loadable<T> =>
  result.ok ? loadedOf(result.value) : failedOf(result.error, dataOf(previous));

export const countOf = (value: Loadable<readonly unknown[]>): number | null => dataOf(value)?.length ?? null;

export interface StaleInfo {
  since: number | null;
  error: string;
}

export const staleInfo = <T>(value: Loadable<T>, since: number | null): StaleInfo | null => (value.status === "failed" && value.last !== null ? { since, error: value.error } : null);

export const staleList = (...infos: (StaleInfo | null)[]): StaleInfo[] => infos.filter((info): info is StaleInfo => info !== null);

export const loadNote = (value: Loadable<unknown>, what: string): string | null => {
  if (value.status === "loading") return `Loading the ${what}...`;
  if (value.status === "failed" && value.last === null) return value.error;
  return null;
};
