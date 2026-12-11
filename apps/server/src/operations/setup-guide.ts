import { KEY_METRICS_HOME_MAX, KEY_METRICS_MAX, KEY_METRIC_LABEL_MAX } from "./key-metrics.js";
import { INTERVAL_HOURS_MAX, INTERVAL_HOURS_MIN } from "../routine-schedule.js";
import { MAX_AGENT_NOTIFICATIONS_PER_DAY, MAX_RUN_DECISIONS, MAX_RUN_NOTIFICATIONS, MAX_RUN_PROPOSALS } from "./agent-api.js";
import { MAX_NOTES_PER_RUN, NOTE_TEXT_MAX } from "./agent-memory.js";
import { NO_DATA_ERROR } from "./collector.js";
import { MAX_DEPTH, MAX_REQUESTS, PAUSED_REASON } from "./coordinator.js";
import { ACTION_LIST_CUT, ACTION_PROMPT_MAX, ACTION_QUESTION_MAX, ACTION_TITLE_MAX, DECISION_ACTIONS_MAX } from "./decision-action-parse.js";
import { DECISION_OPTIONS_MAX, FOLLOW_UP_DAYS_MAX, OPTION_SIMILARITY, MAX_OUTCOME, RESOLVED_WINDOW_DAYS, SIMILAR_CANDIDATES_MAX, SIMILARITY_THRESHOLD, TOPIC_RE } from "./decision-store.js";
import { DIGEST_CHANGES_MAX, DIGEST_EXPIRING_MAX, DIGEST_LIMIT_DEFAULT, DIGEST_LIMIT_MAX, DIGEST_OUTLIERS_MAX, DIGEST_SOURCE_CHARS, EXPIRY_WITHIN_DAYS, OUTLIER_MIN_POINTS, OUTLIER_WINDOW } from "./digest.js";
import { DEFERRED_PER_PAIR, DEFERRED_TTL_DAYS } from "./deferred-store.js";
import { APPROVED_ACTION_TOOLS } from "./approved-actions.js";
import { ACTION_HUB_TOOLS, READ_HUB_TOOLS } from "./hub-tools.js";
import { DEPTH_MAX, FILE_SIZE_MAX, LIST_ENTRIES_MAX, SEARCH_MATCHES_MAX } from "./ops-files.js";
import { PACK_FORMAT } from "./pack.js";
import { MAX_PRESET_BYTES, MAX_PRESETS, PRESET_FILE_SUFFIX } from "./presets.js";
import { RESERVED_SERVER_PROBLEM } from "./profile.js";
import { SLUG_MAX } from "./project-slug.js";
import { TABLE_DIMENSIONS_MAX, TABLE_DIMENSION_VALUE_MAX, TABLE_FILE_BYTES_MAX, TABLE_FILE_ROWS_MAX, TABLE_FILE_SUFFIX, TABLE_FILES_MAX, TABLE_ROW_EXAMPLES_MAX, TABLE_SERIES_MAX } from "./table-files.js";
import {
  COMPLETENESS_LEVELS,
  CREDENTIAL_STATES,
  SOURCE_CONTRACT_VERSION,
  SOURCE_HEALTH_TOOL,
  SOURCE_SNAPSHOT_TOOL,
  type SourceHealth,
  type SourceSnapshot,
} from "./source-contract.js";
import {
  AGENT_ACCESS_MODES,
  AGENT_STATES,
  CHAIN_DESCRIPTION_MAX,
  CHAIN_MAX_AGENTS_PER_STAGE,
  CHAIN_MAX_STAGES,
  CHAIN_NAME_MAX,
  DECISION_STATUSES,
  DEFAULT_AGENT_MEMORY,
  DEFAULT_AGENT_LIMITS,
  DEFAULT_AGENT_TRIGGERS,
  DEFAULT_COLLECT_SETTINGS,
  MONITOR_DAILY_CAP,
  NOTIFY_SEVERITIES,
  PERMISSION_LEVELS,
  SERVER_NAME_RE,
  SOURCE_KINDS,
  SOURCE_MODES,
  SOURCE_STATES,
  type AgentConfig,
} from "./types.js";
import {
  AREA_MAX,
  MAX_CHANGE_THRESHOLD_PCT,
  MAX_COLLECT_EVERY_HOURS,
  MAX_DEBOUNCE_HOURS,
  MAX_LOOKBACK_DAYS,
  MEMORY_MAX_NOTES,
  MEMORY_MAX_TTL_DAYS,
  REMOTE_MCP_PROBLEM,
  SNAPSHOTS_NEED_COLLECT,
} from "./validation.js";

export const SETUP_GUIDE_VERSION = 1;

export const OPERATIONS_MCP_TOOLS = [
  "ops_setup_guide",
  "ops_status",
  "ops_list",
  "ops_get",
  "ops_save_project",
  "ops_save_source",
  "ops_save_agent",
  "ops_save_chain",
  "ops_source_test",
  "ops_source_collect",
  "ops_source_data",
  "ops_agent_run",
  "ops_agent_state",
  "ops_agent_runs",
  "ops_chain_run",
  "ops_chain_state",
  "ops_env_template",
  "ops_settings",
  "ops_save_settings",
  "ops_chain_runs",
  "ops_chain_cancel",
  "ops_briefing",
  "ops_project",
  "ops_metrics",
  "ops_reports",
  "ops_agent_ask",
  "ops_digest",
  "ops_dashboard",
  "ops_save_dashboard",
  "ops_dashboard_catalog",
  "ops_dashboard_versions",
  "ops_dashboard_revert",
  ...APPROVED_ACTION_TOOLS,
] as const;

export const GUIDE_LIMITS = {
  nameMax: 120,
  keyMetricsMax: KEY_METRICS_MAX,
  keyMetricsHomeMax: KEY_METRICS_HOME_MAX,
  monitorDailyCap: MONITOR_DAILY_CAP,
  followUpDaysMax: FOLLOW_UP_DAYS_MAX,
  outcomeMax: MAX_OUTCOME,
  digestSourceChars: DIGEST_SOURCE_CHARS,
  digestChangesMax: DIGEST_CHANGES_MAX,
  digestOutliersMax: DIGEST_OUTLIERS_MAX,
  digestExpiringMax: DIGEST_EXPIRING_MAX,
  digestLimitDefault: DIGEST_LIMIT_DEFAULT,
  digestLimitMax: DIGEST_LIMIT_MAX,
  outlierWindow: OUTLIER_WINDOW,
  outlierMinPoints: OUTLIER_MIN_POINTS,
  expiryWithinDays: EXPIRY_WITHIN_DAYS,
  keyMetricLabelMax: KEY_METRIC_LABEL_MAX,
  textMax: 20_000,
  listMax: 200,
  maxTurnsMax: 200,
  maxDurationMinMax: 240,
  alertsMax: 20,
  areaMax: AREA_MAX,
  memoryNotesMax: MEMORY_MAX_NOTES,
  memoryTtlDaysMax: MEMORY_MAX_TTL_DAYS,
  memoryDefault: DEFAULT_AGENT_MEMORY,
  noteTextMax: NOTE_TEXT_MAX,
  notesPerRun: MAX_NOTES_PER_RUN,
  deferredPerPair: DEFERRED_PER_PAIR,
  deferredMaxAgeDays: DEFERRED_TTL_DAYS,
  chainNameMax: CHAIN_NAME_MAX,
  chainDescriptionMax: CHAIN_DESCRIPTION_MAX,
  chainStagesMax: CHAIN_MAX_STAGES,
  chainAgentsPerStageMax: CHAIN_MAX_AGENTS_PER_STAGE,
  topicRule: TOPIC_RE.source,
  resolvedWindowDays: RESOLVED_WINDOW_DAYS,
  similarityThreshold: SIMILARITY_THRESHOLD,
  similarCandidatesMax: SIMILAR_CANDIDATES_MAX,
  decisionOptionsMax: DECISION_OPTIONS_MAX,
  optionSimilarity: OPTION_SIMILARITY,
  decisionActionsMax: DECISION_ACTIONS_MAX,
  actionQuestionMax: ACTION_QUESTION_MAX,
  actionTitleMax: ACTION_TITLE_MAX,
  actionPromptMax: ACTION_PROMPT_MAX,
  actionListCut: ACTION_LIST_CUT,
  filesDepthMax: DEPTH_MAX,
  filesListMax: LIST_ENTRIES_MAX,
  filesSearchMax: SEARCH_MATCHES_MAX,
  filesSizeMax: FILE_SIZE_MAX,
} as const;

export type GuideBlock =
  | { kind: "text"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "code"; language: string; text: string };

export interface GuideSection {
  id: string;
  title: string;
  blocks: GuideBlock[];
}

export interface SetupGuide {
  version: number;
  title: string;
  sections: GuideSection[];
}

const text = (value: string): GuideBlock => ({ kind: "text", text: value });
const list = (...items: string[]): GuideBlock => ({ kind: "list", items });
const code = (language: string, value: string): GuideBlock => ({ kind: "code", language, text: value });
const json = (value: unknown): GuideBlock => code("json", JSON.stringify(value, null, 2));
const section = (id: string, title: string, ...blocks: GuideBlock[]): GuideSection => ({ id, title, blocks });

const joined = (values: readonly string[]): string => values.map((value) => `\`${value}\``).join(", ");

const exampleHealth: SourceHealth = {
  contractVersion: SOURCE_CONTRACT_VERSION,
  ok: true,
  checkedAt: "2026-01-15T08:00:00Z",
  credential: { state: "valid", expiresAt: null },
  coverage: { from: "2025-12-01", to: "2026-01-14" },
  latestDataAt: "2026-01-14T23:59:59Z",
  details: { rowsRead: 1240 },
  problems: [],
};

const exampleSnapshot: SourceSnapshot = {
  contractVersion: SOURCE_CONTRACT_VERSION,
  revision: "2026-01-15T08:00:00Z",
  period: { from: "2025-12-16", to: "2026-01-14" },
  generatedAt: "2026-01-15T08:00:00Z",
  series: [
    {
      metric: "visits",
      unit: "count",
      dimensions: { project: "example-app", channel: "organic" },
      points: [
        { from: "2026-01-13", to: "2026-01-13", value: 120, completeness: "complete" },
        { from: "2026-01-14", to: "2026-01-14", value: null, completeness: "unknown" },
      ],
    },
  ],
  rawRef: null,
  notes: ["Values for the latest day may still change."],
};

const exampleAgent: AgentConfig = {
  objective: "Every Monday, summarize how the product did last week and flag anything unusual.",
  expectedOutcomes: ["A short summary with the key numbers", "Anomalies with their evidence"],
  projects: ["<project id>"],
  sources: ["<source id>"],
  model: null,
  limits: { ...DEFAULT_AGENT_LIMITS },
  audience: null,
  outputFormat: "markdown",
  stopConditions: ["Stop once every source has been read"],
  schedule: { kind: "weekdays", days: [1], time: "08:00" },
  instructions: "Compare with the previous week. Say which numbers came from a snapshot.",
  permissions: { level: "read", consults: [] },
};

const steps = (): GuideSection =>
  section(
    "build-an-operation-in-6-steps",
    "Build an operation in 6 steps",
    text("Follow these steps in order. Each names the tool and the smallest useful body; ids in angle brackets come from ops_list."),
    list(
      '1. Projects (ops_save_project), one per thing you operate: `{ "name": "Alpha" }`',
      '2. Sources (ops_save_source): numbers come from a connector (start from an ops_list presets entry), from any MCP server (see below) or from table files in a folder (see "Numbers without a connector"). Table files: `{ "name": "Costs files", "mode": "collect", "projects": [], "config": { "kind": "path", "path": "<absolute folder>" } }`',
      '3. Collect (ops_source_test, ops_source_collect, ops_source_data), each with `{ "id": "<id>" }`. A collect-mode source shows nothing on the dashboard until it has been collected.',
      '4. Dashboard (ops_dashboard, ops_dashboard_catalog, ops_save_dashboard): read the default page, list what can be shown with the catalog, then save a layout `{ "layout": { "version": 1, "pages": [{ "id": "overview", "title": "Overview", "sections": [{ "title": "Costs", "widgets": [<widgets>] }] }] } }`. Widgets: `{ "type": "kpi", "label": "Hosting", "metric": { "sourceId": "<id>", "metric": "hosting" } }` and `{ "type": "allocation", "title": "Cost by project", "direct": [{ "label": "AI", "metric": { "sourceId": "<id>", "metric": "ai_cost" } }], "shared": [{ "label": "VM", "metric": { "sourceId": "<id>", "metric": "vm_cost" }, "by": "equal" }], "general": [{ "label": "Work tool", "metric": { "sourceId": "<id>", "metric": "tool_cost" } }] }`: a project is only an explicit one (a `project` dimension or table column; source links are ignored), a direct line adds the series with a project, a shared line splits the ones without by the share of a driver metric (`by` a selector) or equally, general ones are shown apart; one period, one currency (`rates` such as `{ "USD": 5.4 }` converts another currency at a fixed rate, `currency` is the target). Unknown sources and metrics only warn; ops_dashboard_versions and ops_dashboard_revert undo a save.',
      '5. Numbers to watch (ops_save_project with its id): `{ "id": "<id>", "keyMetrics": [{ "sourceId": "<id>", "metric": "hosting", "limits": { "max": 500 }, "watch": { "changePct": 30, "direction": "up", "minBase": 50 } }] }`',
      '6. Assistants and a chain (ops_save_agent, ops_agent_run, ops_agent_state, ops_save_chain): `{ "name": "Weekly review", "config": { "objective": "Summarize the week", "projects": ["<id>"], "sources": ["<id>"] } }`; run it, activate it, then group agents: `{ "name": "Morning", "config": { "stages": [{ "agents": ["<id>"] }] } }`.',
    ),
    text("Any MCP server: ops_save_source takes any stdio MCP server (`mcp` config with serverName, command, args, env, envFile; wrap a remote http/sse server in a stdio bridge command that takes its URL). Tools-only mode (`mode` `investigation`): the server only has to start and answer tools/list; assistants that list the source call its tools; nothing is collected, so nothing reaches the dashboard unless numbers arrive another way, such as a table file written into a folder source. Collect mode needs the source contract below. Test with ops_source_test, then list the source in an agent's `sources`."),
  );

const tableNumbers = (): GuideSection =>
  section(
    "numbers-without-a-connector",
    "Numbers without a connector",
    text(`A folder source (\`config.kind\` \`path\`) in \`collect\` mode reads every \`*${TABLE_FILE_SUFFIX}\` file of the folder (not its subfolders) into numbers, so a spreadsheet export is enough. It collects on \`config.collect.everyHours\` (default ${DEFAULT_COLLECT_SETTINGS.everyHours}), with ops_source_collect, and right after a table file is uploaded. A folder without such files stays investigation only.`),
    list(
      "UTF-8 (BOM allowed), comma or semicolon separated, RFC 4180 quoting, a header row, case-insensitive column names.",
      "Required: `metric` (1-100 characters), `value` (`1234.56` or `1.234,56`) and `from` (`YYYY-MM-DD`, `YYYY-MM` for the whole month, `YYYY` for the whole year). Optional: `to` (`YYYY-MM-DD`), `unit` (default `count`; a currency code such as USD is money), `project` (id, slug or name; an unknown one stays unmapped), `completeness` (`complete` or `partial`; default complete when `to` is before the collection day).",
      `Every other column is a dimension (at most ${TABLE_DIMENSIONS_MAX}, values cut at ${TABLE_DIMENSION_VALUE_MAX} characters); a column named like an identifying field (email, phone, address, user id, person name) is dropped with a note. Rows with the same metric, dimensions, project, unit and period are added up.`,
      `Limits: ${TABLE_FILE_BYTES_MAX / (1024 * 1024)} MB and ${TABLE_FILE_ROWS_MAX} rows per file, ${TABLE_SERIES_MAX} series per source, ${TABLE_FILES_MAX} files; a file over a limit is skipped whole with a note. Bad rows are skipped and counted in the snapshot notes ("costs.metrics.csv: 3 rows skipped (line 14: value is not a number)", up to ${TABLE_ROW_EXAMPLES_MAX} examples); ops_source_data shows them.`,
    ),
    code("csv", "metric,value,from,unit,project,category\nhosting,120.50,2026-01,USD,alpha,infrastructure\ndomains,45,2026-01,USD,,renewals"),
  );

const overview = (): GuideSection =>
  section(
    "overview",
    "What Operations does",
    text(
      "Operations turns the data you already have into scheduled analysis. You describe projects and sources once; agents (headless Claude runs) read the sources on a schedule or on demand and write reports; the Hub keeps the reports, the decisions agents ask you to make, notifications and the history of every run. Everything runs on this machine and an agent only sees the sources you give it.",
    ),
  );

const working = (): GuideSection =>
  section(
    "working-with-the-hub",
    "Working through the Hub tools",
    text(`When you set Operations up for a person with the Hub MCP tools (${joined(OPERATIONS_MCP_TOOLS.filter((tool) => !(APPROVED_ACTION_TOOLS as readonly string[]).includes(tool)))}), these rules apply:`),
    list(
      "Call ops_setup_guide first (this guide), then ops_status to see what exists, then ops_list before creating anything so you do not duplicate a project, source or agent.",
      "ops_save_project, ops_save_source, ops_save_agent and ops_save_chain create when you pass no id and update when you pass an id, with exactly the body this guide describes; validation errors come back unchanged and say what to fix. New agents are always created as draft: run a draft agent with ops_agent_run, read its report, and only then switch it to active with ops_agent_state.",
      "Never put a secret in any tool input. Secrets (tokens, passwords, API keys) live in an env file that only the person edits: create the empty skeleton with ops_env_template, then ask the person to fill it in and tell you the path.",
      "No tool deletes anything. Retire an agent with ops_agent_state (archived) and a chain with ops_chain_state (archived). There is no tool to retire a source or remove a project: ask the person to archive the source or remove the project in the Hub screen.",
      "Tool answers never show secrets: a source's env values appear as [set] (key names only), credential-looking command and args values as [redacted], and envFile is only a path. When you save a source back keep those tokens; the Hub puts back the stored values. A [set] on a key with no stored value (a new key or a new source) is refused with \"replace [set] with the real value, or keep secrets in the env file\"; never invent a value.",
      "ops_settings returns only presetDirs. ops_save_chain with an id takes only the keys you want to change: the Hub merges a partial config into the stored one, so to change the schedule send only `config: { schedule }`.",
      "The ops_save_* tools refuse a field they do not take (for example state); change an agent or chain state with ops_agent_state or ops_chain_state.",
      "A Hub older than this guide answers \"this Hub version does not have <feature> yet\" for chains, memory, alerts, flow and the dashboard: skip it and tell the person.",
      "Ask the person what they want to learn before creating agents; a few focused agents beat many generic ones.",
    ),
  );

const concepts = (): GuideSection =>
  section(
    "concepts",
    "Concepts",
    list(
      `Project: a thing you operate or watch (a product, a site, a team). Fields: name (up to ${GUIDE_LIMITS.nameMax} characters) and a slug generated from the name (lowercase letters, digits and hyphens, up to ${SLUG_MAX} characters). Sources and agents are linked to projects by project id.`,
      `Pinned key metrics: a project can pin the 3-${GUIDE_LIMITS.keyMetricsHomeMax} numbers that matter with \`keyMetrics\` (up to ${GUIDE_LIMITS.keyMetricsMax} pins, at most ${GUIDE_LIMITS.keyMetricsHomeMax} of them on the Home screen, in display order): \`[{ "sourceId": "<source id>", "metric": "<metric name>", "dimensions": { "<key>": "<value>" }, "label": "<up to ${GUIDE_LIMITS.keyMetricLabelMax} characters>" }]\`; \`dimensions\` and \`label\` are optional. A pin selects exactly one series of that source: the one with that metric name whose dimensions, leaving out the \`project\` mapping dimension, are exactly the ones given. Without dimensions it selects the total series only, never the total plus its breakdowns. To add a breakdown say \`"aggregate": "sum", "by": "<dimension key>"\`: it adds the series with exactly the pin dimensions plus that one key, only when their unit and periods agree (different currencies are never added; the pin is unknown with the reason). A pin whose source was archived is kept, shown as unknown. A pin that matches nothing is unknown with the reason, never 0. Home shows exactly the pinned numbers (what moved most only for projects with no pins): after the first collection ask which numbers matter and pin them with ops_save_project; ops_source_data lists metric names and dimensions.`,
      `Source: where data comes from. Kinds: ${joined(SOURCE_KINDS)}. \`path\` is a folder or file on this machine; \`workspace\` reuses the folder and MCP servers of a Hub workspace; \`mcp\` starts an MCP server over stdio (command, args, env, envFile).`,
      `Source modes: ${joined(SOURCE_MODES)}. \`investigation\` means agents read the source live when they need it. \`collect\` means the Hub itself pulls a snapshot on a schedule (for \`mcp\` sources that implement the source contract, or \`path\` folders of table files) so agents can read stored data without calling the source.`,
      `Agent access (mcp sources only): ${joined(AGENT_ACCESS_MODES)}. \`tools\` lets the agent also call the source's own MCP tools; \`snapshots\` limits the agent to the collected snapshots and requires mode \`collect\`.`,
      `Source states: ${joined(SOURCE_STATES)}. Only \`ready\` sources produce good analysis; ops_source_test says why a source is not ready.`,
      `Agent: a saved configuration that the Hub runs as a headless Claude session. States: ${joined(AGENT_STATES)}. \`draft\` agents never run on their own but can be run by hand; \`active\` agents follow their schedule and triggers; \`paused\` agents are skipped; \`archived\` agents are hidden and cannot run.`,
      `Agent level: ${joined(PERMISSION_LEVELS)}. \`read\` agents read data and write a report. \`hub-actions\` agents can also open decisions, notify you, open investigations and propose delegated tasks that a person must approve. Start with \`read\`.`,
      `Consults: \`permissions.consults\` lists agent ids this agent may ask questions. An agent never sees another agent's sources, only what that agent answers.`,
      `Schedule: \`{ "kind": "daily", "time": "HH:MM" }\`, \`{ "kind": "weekdays", "days": [0-6, Sunday is 0], "time": "HH:MM" }\` or \`{ "kind": "interval", "everyHours": ${INTERVAL_HOURS_MIN}-${INTERVAL_HOURS_MAX} }\`. Times are local to the machine. A run missed while the Hub was off is caught up once when it is only slightly late, otherwise it is skipped and recorded as missed.`,
      `Triggers: \`triggers.onSourceChange\` is a list of source ids; when a collection of one of them changes the data, the agent runs (at most once per \`debounceHours\`, default ${DEFAULT_AGENT_TRIGGERS.debounceHours}, up to ${MAX_DEBOUNCE_HOURS}). \`triggers.onBreach\` (true or false, default false) also runs the agent when a pinned number of one of its projects enters warning or critical (see "Goals and limits"); it shares the same debounce and counts against the agent's daily run limits.`,
      "Report: what a run produces: title, period, summary, facts with their source, gaps, hypotheses with a confidence, recommendations, decisions and the sources used. Read it with ops_list reports and ops_get.",
      `Global pause (${PAUSED_REASON}): nothing runs or collects while Operations are paused.`,
    ),
  );

const sourceContract = (): GuideSection =>
  section(
    "source-contract",
    "The source contract (for collect mode)",
    text(
      `An MCP server can be collected by the Hub when it exposes two tools: \`${SOURCE_HEALTH_TOOL}\` and \`${SOURCE_SNAPSHOT_TOOL}\`. The server must be a stdio MCP server; http/sse servers are not supported. Server names match \`${SERVER_NAME_RE.source}\`.`,
    ),
    text(`\`${SOURCE_HEALTH_TOOL}\` takes no arguments and returns one JSON object (as text):`),
    json(exampleHealth),
    list(
      `\`contractVersion\` must be ${SOURCE_CONTRACT_VERSION}.`,
      `\`credential.state\` is one of ${joined(CREDENTIAL_STATES)}; \`expired\` marks the source credential-expired. \`expiresAt\` is an ISO date or null.`,
      "`ok` false or any entry in `problems` marks the source degraded; put a short human-readable reason in each problem.",
      "`details` values are strings, finite numbers, booleans or null. All dates are ISO 8601 (a plain date or a date-time).",
    ),
    text(`\`${SOURCE_SNAPSHOT_TOOL}\` is called with \`{ "from": "<ISO date>", "to": "<ISO date>" }\` (the lookback window) and returns one JSON object:`),
    json(exampleSnapshot),
    list(
      `\`series[].points[].completeness\` is one of ${joined(COMPLETENESS_LEVELS)}. Use \`unknown\` with \`value: null\` when the number is not available; never report 0 for something you do not know.`,
      "`value` is a finite number or null. `dimensions` is a flat object of strings.",
      "A `project` dimension (the project slug or id) attaches the series to that project. A series without it belongs to every project the source is linked to.",
      "`revision` must change when the data changes; the Hub uses it and the values to detect changes. `rawRef` is an optional pointer to the raw data or null; `notes` are caveats shown to agents.",
      `A snapshot where every value is unknown fails the collection (${NO_DATA_ERROR}).`,
    ),
  );

const secrets = (): GuideSection =>
  section(
    "secrets",
    "Env files and secrets",
    list(
      "An mcp source has `env` (plain key/value pairs for non-secret settings) and `envFile` (an absolute path to a file of `KEY=value` lines the Hub loads when it starts the server).",
      "Secrets only ever go in the env file. The Hub rejects a source whose command, args or env carry something that looks like a token, key, password or URL with credentials.",
      "Create the skeleton with ops_env_template (or the Create env file template button): it writes the keys and their descriptions with empty values to a path that does not exist yet and never overwrites a file. The person fills in the values.",
      "Point the source's `envFile` at that path. The Hub redacts the file's values from what it reads back from the server.",
      "The template file must be named exactly `.env` or `<name>.env`, for example `analytics.env`: nothing may come after `.env`, so `.env.local`, `x.env.cmd` and `env.bat` are refused. Keep the file outside any folder you give to an agent as a path source.",
      "In tool answers that belong to one source (its record and last check, a test or collection result, snapshot notes), an exact occurrence of one of that source's env values of 6 or more characters is replaced by [redacted]. Nothing else is rewritten: the text of agents, chains, projects, reports, decisions, this guide and presets is returned exactly as stored.",
      "Known limit of the secret mask: it keeps secret values out of the model's context in normal use. It is not a boundary against a caller that deliberately reconfigures a source's command to print its own environment: whoever can configure a source's command can read what that command receives. Secrets belong in the env file, which only the user edits.",
    ),
  );

const presets = (): GuideSection =>
  section(
    "presets",
    "Presets",
    text(
      `A preset is a ready-to-fill source: kind, mode, MCP command, the env keys it needs, and setup steps. The Hub ships two generic presets: \`folder\` (a folder of files) and \`custom-mcp\` (any MCP server that implements the source contract). More presets load from preset folders: absolute folders listed in the Operations setting \`presetDirs\`, which you read with ops_settings and set with ops_save_settings (or in the app; the list replaces the previous one, and Windows network, device and alternate-stream paths are refused); every \`*${PRESET_FILE_SUFFIX}\` file inside is one preset (at most ${MAX_PRESET_BYTES / 1024} KB each, ${MAX_PRESETS} in total). Loading a preset never runs anything. An env key may be a pattern such as \`STRIPE_<ACCOUNT>_API_KEY\`: the template writes it as a commented line to copy and rename per account, never as an active line.`,
    ),
    text("List presets with ops_list (what: presets), read one with ops_get. Its `mcp` block maps onto the source config, its `env` lists the keys for the env file and its `steps` say what to do next."),
  );

const agents = (): GuideSection =>
  section(
    "agents",
    "Agent configuration",
    text("The body of ops_save_agent is `{ name, config }`. Example config (ids are placeholders for real ids from ops_list):"),
    json(exampleAgent),
    list(
      `\`objective\` is required (up to ${GUIDE_LIMITS.textMax} characters). Be specific: what question to answer, for whom, over which period.`,
      `\`limits\`: \`maxTurns\` 1-${GUIDE_LIMITS.maxTurnsMax} (default ${DEFAULT_AGENT_LIMITS.maxTurns}), \`maxDurationMin\` 1-${GUIDE_LIMITS.maxDurationMinMax} (default ${DEFAULT_AGENT_LIMITS.maxDurationMin}), \`maxTokensPerRun\` and \`maxRunsPerDay\` are positive integers or null (default null, no limit). \`maxTokensPerRun\` stops the run when the tokens it counts pass the limit; it counts input, cache-creation and output tokens of every model call and does not count cache reads, so the input total on a run can be far above the limit (a run shows both: tokensCounted and tokensIn).`,
      "`outputFormat` defaults to `markdown`. `model` null uses the default model. `instructions` is extra guidance appended to the prompt.",
      "`projects` and `sources` list ids. Every listed source must exist and not be archived.",
      `\`area\` (optional, up to ${GUIDE_LIMITS.areaMax} characters) is a free label such as "Finance" or "Security" used to group agents.`,
      `\`memory\` (optional): \`{ "mode": "off" | "notes", "maxNotes": 1-${GUIDE_LIMITS.memoryNotesMax}, "ttlDays": 1-${GUIDE_LIMITS.memoryTtlDaysMax} }\`, default \`${JSON.stringify(GUIDE_LIMITS.memoryDefault)}\`. With \`notes\` the agent can keep short notes between runs.`,
      "`commitDailyNote` (optional, default false) also commits the day's daily note with the report.",
      `Agent tools inside a run: ${joined(READ_HUB_TOOLS)} for every agent, plus ${joined(ACTION_HUB_TOOLS)} for \`hub-actions\`. For folder sources (kind path or workspace) \`ops_files\` lists (depth up to ${GUIDE_LIMITS.filesDepthMax}, at most ${GUIDE_LIMITS.filesListMax} entries) and searches (at most ${GUIDE_LIMITS.filesSearchMax} matches, files over ${GUIDE_LIMITS.filesSizeMax / 1_000_000} MB are skipped) without ever showing what the source excludes.`,
      `Limits per run for \`hub-actions\` agents: ${MAX_RUN_DECISIONS} decisions, ${MAX_RUN_NOTIFICATIONS} notifications, ${MAX_RUN_PROPOSALS} proposals; at most ${MAX_AGENT_NOTIFICATIONS_PER_DAY} notifications per agent per day.`,
      `Consulting: one investigation sends at most ${MAX_REQUESTS} requests and goes at most ${MAX_DEPTH} levels deep.`,
    ),
  );

const features = (): GuideSection =>
  section(
    "chains-memory-decisions-alerts",
    "Chains, memory, decisions and alerts",
    text("These features exist on Hubs that include them; an older Hub answers that it does not have the feature yet."),
    list(
      `Chains run a group of agents in order: \`{ name, config: { description, stages: [{ agents: [agentId, ...] }], schedule, onFailure } }\`. The name is 1-${GUIDE_LIMITS.chainNameMax} characters; the description is up to ${GUIDE_LIMITS.chainDescriptionMax}; 1-${GUIDE_LIMITS.chainStagesMax} stages; 1-${GUIDE_LIMITS.chainAgentsPerStageMax} agents per stage; an agent appears at most once and must exist and not be archived. Every agent of a stage must settle before the next stage starts; agents inside one stage have no order. \`onFailure\` is \`continue\` (the chain goes on and ends partial, the default) or \`stop\` (the chain ends failed and later steps are skipped). \`description\` and \`schedule\` may be null; \`schedule\` has the shape of an agent schedule and only applies while the chain is active. States: active, paused, archived. Creating a chain (no id) always creates it paused: activate it with ops_chain_state. Updating a chain (with an id) merges a partial config into the stored one, so send only the keys that change. A manual run (ops_chain_run) is allowed while the chain is paused; only one run per chain at a time. Pausing or archiving a chain cancels its active run. Follow runs with ops_chain_runs and stop one with ops_chain_cancel (pending steps are skipped, the agent run in progress is not killed). A refused chain run or state change comes back with a code: \`busy\` (already running), \`paused\` (Operations are paused globally), \`archived\` or \`not-active\`.`,
      "Agents in later stages are told which earlier steps finished and where their reports are, so put the agent that summarizes in the last stage. An agent can belong to several chains and keep its own schedule. A step on an agent that is already running waits for that run, and also until the collaboration that agent started with ops_ask in `now` mode has finished. An agent that belongs to a chain cannot be archived: ops_agent_state answers with the code `in-chain`; remove it from the chain first.",
      `Memory notes are short facts an agent saved in earlier runs (kind \`learning\`, \`baseline\` or \`caveat\`, up to ${GUIDE_LIMITS.noteTextMax} characters, at most ${GUIDE_LIMITS.notesPerRun} per run). They expire after \`ttlDays\` unless the agent confirms them, and the least recently confirmed note is evicted when \`maxNotes\` is exceeded. The prompt tells the agent to check notes against current data before relying on them.`,
      `Decisions are questions agents raise for a person (statuses ${joined(DECISION_STATUSES)}, up to ${GUIDE_LIMITS.decisionOptionsMax} options). An agent raises one with ops_create_decision, optionally with a \`topic\` (\`${GUIDE_LIMITS.topicRule}\`) and a \`decisionId\`. The same decision id, topic or normalized question updates the existing open decision (its raised count goes up) instead of creating another. A question that is only similar (word overlap of ${GUIDE_LIMITS.similarityThreshold} or more with a decision of the same projects) is not created: the tool answers \`outcome: "similar"\` with up to ${GUIDE_LIMITS.similarCandidatesMax} candidates, and the agent then calls it again with the \`decisionId\` of an open candidate to add evidence to it, or with \`distinct: true\` to create a separate decision. When the candidate is already resolved, \`distinct: true\` is for a decision that is really different; if it is the same decision there is nothing to do, it is settled (passing its \`decisionId\` would only return similar again). A decision from a report is created anyway and linked to the similar one (\`similarTo\`). A decision resolved in the last ${GUIDE_LIMITS.resolvedWindowDays} days is not raised again (\`outcome: "already-resolved"\`). A decision is tied only to the projects it is really about (\`projects\`, ids or slugs); with none it is general and counts on no project card, and a person can change its projects later.`,
      `Deferred questions: an agent that needs another agent can ask with ops_ask in \`now\` mode (starts a full run of the other agent and waits for it, so it costs as much as a run) or in \`next-run\` mode (leaves the question, no run starts, and the other agent answers it in its next run of any trigger except a request, in a report section titled "Answers to questions"). At most ${GUIDE_LIMITS.deferredPerPair} deferred questions can be pending per asker and target; questions older than ${GUIDE_LIMITS.deferredMaxAgeDays} days are dropped.`,
      `Alerts: agents notify with a severity (${joined(NOTIFY_SEVERITIES)}). Unread critical notifications (at most ${GUIDE_LIMITS.alertsMax}, newest first) show as a banner across the app until a person marks them read. The Hub itself raises alerts too when a pinned number crosses a limit; they have no agent and show the author "Monitor".`,
    ),
  );

const goalsAndLimits = (): GuideSection =>
  section(
    "goals-and-limits",
    "Goals and limits",
    text("A pinned number can say what is normal and where it should get to. The Hub checks it by itself at every collection; no model is called."),
    list(
      "`limits` (optional): `{ min, max, criticalMin, criticalMax }`, every field optional. A value outside [min, max] is a warning; a value outside [criticalMin, criticalMax] is critical. They must satisfy criticalMin <= min <= max <= criticalMax for the ones you give. An empty `limits` means none.",
      "`goal` (optional): `{ value, direction, by }` with direction `at-least` or `at-most` and an optional `by` date (YYYY-MM-DD). A goal never notifies. The pin reports `goal.met` and, for `at-least`, `goal.progressPct` (0 to 100); for `at-most` only `met`.",
      "`limits.maxMetric` (optional, instead of `max`): `{ sourceId, metric, projectId?, where? }` is another collected number; the pin warns while it is above that number's latest value, and is never a breach (`cannotEvaluate`) when that number is unknown or in another unit. `watch` (optional): `{ changePct, direction: down|up|any, minBase? }` warns when the latest complete period differs from the previous complete one by at least that percent (an open period or a previous value of zero never breaches).",
      `\`showOnHome\` (optional, default true): false makes the pin a watch, evaluated and alerting like any other pin but not drawn on Home. A project holds up to ${GUIDE_LIMITS.keyMetricsMax} pins and at most ${GUIDE_LIMITS.keyMetricsHomeMax} of them may be shown on Home.`,
      "The value that is compared is the one the pin shows: the latest complete period (for a daily series, the average per day of the last 7 days), or, when the metric only has an open period, its value so far, marked `partial` (an alert about it starts with \"So far:\"). A value that is unknown has the state `unknown` and is never a breach, never a recovery and never 0.",
      "The state of a pin is `ok`, `warning`, `critical` or `unknown`. Every resolved pin in ops_project, ops_briefing and the Hub app carries `state`, `since` (when it entered that state), `limits` and `goal`; ops_briefing counts the pins in `counts.breaches` (`warning` and `critical`).",
      `The Monitor raises one notification when a pin goes from ok or unknown to warning or critical, one more when a warning becomes critical, and one info notification when it is back within limits; a pin that stays in its state, or goes from critical to warning, raises nothing. A recovery is declared only after 2 evaluations in a row inside the limits, and the same pin never sends a second notification of the same severity within 6 hours (the state still changes; a held-back breach is announced once when the quiet window ends if it is still on). Notifications have no agent: they show the author "Monitor". At most ${GUIDE_LIMITS.monitorDailyCap} warning or info notifications and, separately, ${GUIDE_LIMITS.monitorDailyCap} critical ones are sent per day; a breach over the limit is never lost, it is announced at a later evaluation (critical first, oldest first) and one notification says that more alerts were suppressed. Pausing Operations does not stop it, because it is not an agent run.`,
      "A pin whose newest period has no known value, or whose reading is older than the one that produced its state, is `stale`: the Hub keeps its state, raises nothing and never reports an all-clear from older data. Recovery and new breaches only come from a reading of the same or a newer period.",
      "Saving a project evaluates its pins at once. A breach that already exists notifies; a pin that is already ok stays silent. Removing the limits of a pin forgets its state without a notification.",
      "`triggers.onBreach` on an agent (see Agent configuration) runs that agent when a pinned number of one of its projects enters warning or critical, with the breached pins listed in the prompt. It is off by default because every run costs tokens; use it for an agent whose job is to find out why.",
    ),
  );

const decisionFollowUp = (): GuideSection =>
  section(
    "decision-follow-up",
    "Decision follow-up",
    list(
      `When a person resolves a decision they can ask the Hub to check the result later: \`followUpInDays\` 1-${GUIDE_LIMITS.followUpDaysMax} (or \`followUpAt\` as a timestamp in milliseconds). Every decision then shows \`followUpAt\`, \`outcome\` and \`outcomeAt\`.`,
      "A resolved decision whose follow-up date has passed and that has no outcome yet is a follow-up due. ops_list with `what: decisions` and `followUp: due` lists them, and ops_briefing shows them in `followUps` (at most 10, the count of all of them is in `counts.followUpsDue`).",
      `The person records the outcome (up to ${GUIDE_LIMITS.outcomeMax} characters, this ends the follow-up) or asks to be asked later (a new follow-up date). No tool of this Hub writes an outcome or resolves a decision: that stays with the person. When you see a follow-up due, tell the person and offer to check the data.`,
      "Agents that can create decisions see recent resolved decisions in their prompt with the outcome when there is one, and a due follow-up is marked \"follow-up due: check whether it happened\". The agent says in its report, with the period, whether the data shows the action happened; it never writes the outcome itself.",
      "Reopening a resolved decision clears its follow-up and outcome.",
      "In the Hub app a person decides a decision (the API status stays `resolved`) and later judges the result: \"It worked\" stores the outcome, ends the follow-up and marks the decision `done: true`, which agents treat as settled; \"It did not work\" reopens the decision in the same step and keeps what was tried in `attempts` (at most 5, newest first). Agents see a reopened decision as \"reopened: N earlier attempt(s) did not work\" and must not propose again an option that already failed unless the data changed; no tool of this Hub writes `done` or `attempts`.",
    ),
  );

const decisionActions = (): GuideSection =>
  section(
    "decision-actions",
    "Actions on decision options",
    list(
      `A decision option can carry one action the Hub starts when a person chooses that option: \`investigate\` (runs an Operations agent with a question; read-only) or \`delegate\` (starts a delegated task in a workspace). At most one action per option and ${GUIDE_LIMITS.decisionActionsMax} per decision; \`option\` must equal one of the options exactly.`,
      `Attach an action only when choosing the option means work the Hub can start. \`investigate\`: give \`agentId\` (the author itself or an agent it may consult, not archived) and the exact \`question\` (1-${GUIDE_LIMITS.actionQuestionMax} characters). \`delegate\`: give \`workspace\`, optionally \`repo\` (the task then runs in a worktree), \`title\` (up to ${GUIDE_LIMITS.actionTitleMax} characters) and a precise, self-contained \`prompt\` (up to ${GUIDE_LIMITS.actionPromptMax} characters) that states what will change, where, and what to report back; the author needs the \`hub-actions\` level. Options that mean waiting, accepting or doing nothing carry no action.`,
      "Never put a credential in a question, title or prompt: text that looks like a token, a JWT, an authorization header or a URL with a password is refused.",
      "ops_create_decision takes `actions`; an invalid action is a 400 there. In the report block of a run an invalid action is dropped, the decision is still created and the drop is noted on the run. Nothing runs when a decision is created or raised again.",
      "Raising your own decision again with options replaces its options and its actions; another agent raising it may add options (a near duplicate of an existing option is not added) but never adds or changes actions.",
      "Running: only a person can start an action, from the Hub app, by resolving the decision with the option and asking to run it. No tool of this Hub starts or marks an action: the agent API and the MCP tools refuse it. The person reads the full text first, and the Hub runs exactly the text stored for that option, through existing code: `investigate` is a question asked to that agent (a report, costing one run); `delegate` is a delegated task with its log, worktree, continue and cancel, prefixed with a fixed preamble that tells it to do exactly what is described and to stop and report the manual steps when it lacks access.",
      "The Hub refuses to start when Operations is paused (`paused`), the agent is archived, paused or busy (`agent-unavailable`), a daily limit is reached (`run-limit`), the workspace or repo is gone (`workspace-missing`) or an action already ran (`already-ran`); the decision then stays open.",
      "`actionRun` shows the state (`running`, `completed`, `failed` or `cancelled`) with `reportId` or `taskId`, the error and a `summary` (up to 600 characters: the direct answer of the report for an investigation, the start of the final message for a task); `actionHistory` keeps only earlier runs. When a run finishes the Hub raises one notification linked to the decision and the report, and a decision with no follow-up date becomes a follow-up due with the result attached (a date the person chose is kept). Reopening a decision keeps `actionRun` as history; a new run is allowed only when the previous one finished.",
      "The person can also start an investigation or a delegated task from any decision in the Hub app, even when no option carries an action, with text the person typed or reviewed and the same gates; no tool and no agent can do this, and such a run shows `actionRun.origin` \"owner\" (\"option\" for the run of an option) while `actionHistory` keeps the last 5 runs, newest first.",
      `ops_list and ops_get show \`actions\`, \`actionRun\` and \`actionHistory\`; in lists the prompt or question is cut at ${GUIDE_LIMITS.actionListCut} characters (\`truncated\` true), ops_get returns more and marks any action it still had to cut with \`truncated\` true: the Hub app shows the full text before anything runs.`,
    ),
  );

const digestSection = (): GuideSection =>
  section(
    "reading-with-the-digest",
    "Reading cheaply with the digest",
    text("Reading raw series is the most expensive thing an agent or a session can do. The digest is computed by the Hub from the latest snapshot of a source and its own history, so one call replaces dozens of reads."),
    list(
      `ops_digest (a tool of the Hub MCP for a Claude session and of the ops-hub MCP for agents) returns, per source with a snapshot and at most ${GUIDE_LIMITS.digestSourceChars} characters each: \`pins\` (the pinned numbers that read the source: value, state against limits, period), \`changes\` (top ${GUIDE_LIMITS.digestChangesMax} by honest change on complete periods, totals before breakdowns), \`outliers\` (top ${GUIDE_LIMITS.digestOutliersMax}: the latest complete value is outside the 10th to 90th percentile of the complete points before it, at most ${GUIDE_LIMITS.outlierWindow - 1}, and needs ${GUIDE_LIMITS.outlierMinPoints} of them; a series that rises at every step, or falls at every step, over the window is never flagged), \`expiring\` (top ${GUIDE_LIMITS.digestExpiringMax}: series named *_days_to_expiry, or with unit days and a name that says expiry, renewal or time remaining, with ${GUIDE_LIMITS.expiryWithinDays} days or less left, soonest first), the first 5 \`notes\`, \`seriesTotal\` and \`unknownSeries\`.`,
      "Unknown values stay unknown (never 0) and an open period is never compared with a complete one. When a source's digest is too long the Hub drops notes, outliers, expiring, changes and pins in that order and lists what it dropped under `omitted`.",
      `Filter with \`sourceId\` or \`projectId\` (id or slug); without a filter it pages through all sources (\`limit\` up to ${GUIDE_LIMITS.digestLimitMax}, default ${GUIDE_LIMITS.digestLimitDefault}, and \`cursor\`). The answer is cut to fit one tool answer and says how to continue.`,
      "The order of reading is: ops_digest, then ops_metrics (agents: ops_snapshots) only for the metrics the digest points at, filtered by source and metric, then the source's own MCP tools only for what the Hub does not have. Agent prompts say the same. Sources an agent reads through the digest count as used by the run.",
    ),
  );

const order = (): GuideSection =>
  section(
    "recommended-order",
    "Recommended order",
    list(
      "Projects: create one per thing you operate (ops_save_project) with short, distinct names.",
      "Sources: ops_save_source for each data source (start from a preset when one fits), linked to its projects. Prefer `collect` mode with `snapshots` access for numbers tracked over time, and `investigation` for folders and ad-hoc data.",
      "Env files: for sources that need credentials, create the skeleton (ops_env_template), have the person fill it in, then set `envFile` on the source.",
      "Test: ops_source_test for every source until it is `ready`; fix what the answer says first.",
      "Collect: for collect-mode sources run ops_source_collect, then ops_source_data and check the series, period and notes.",
      "Pin the numbers that matter: ask which 3-6 numbers the person cares about per project (revenue, cost, sign-ups, visits, uptime) and what a good and a bad value of each is (see \"Goals and limits\"), then pin them with `keyMetrics` in ops_save_project using the names ops_source_data shows. Without pins the Home screen shows whatever moved most, which is often noise.",
      "Agents as draft: ops_save_agent with a clear objective, the right projects and sources, level `read` and a schedule if wanted. They start as draft.",
      "Run now: ops_agent_run, follow it with ops_agent_runs and read the report with ops_list reports / ops_get; refine the objective and instructions until it is useful.",
      "Activate: ops_agent_state with `active` once the draft report is good.",
      "Chain: group agents that should run in order (collect, analyze, summarize) with ops_save_chain, run it with ops_chain_run, then activate it with ops_chain_state.",
    ),
  );

const limits = (): GuideSection =>
  section(
    "limits",
    "Validation rules and limits",
    list(
      `Names: 1-${GUIDE_LIMITS.nameMax} characters. Free text fields: up to ${GUIDE_LIMITS.textMax} characters. Lists of strings: up to ${GUIDE_LIMITS.listMax} items, none empty.`,
      `Source \`collect\` settings: \`everyHours\` 1-${MAX_COLLECT_EVERY_HOURS} (default ${DEFAULT_COLLECT_SETTINGS.everyHours}), \`lookbackDays\` 1-${MAX_LOOKBACK_DAYS} (default ${DEFAULT_COLLECT_SETTINGS.lookbackDays}), \`changeThresholdPct\` 0-${MAX_CHANGE_THRESHOLD_PCT} (default ${DEFAULT_COLLECT_SETTINGS.changeThresholdPct}). \`collect\` and \`agentAccess\` only exist on mcp sources.`,
      `Source \`mcp\` config: \`serverName\` matches \`${SERVER_NAME_RE.source}\`; \`command\` is required (up to 1000 characters); \`args\` is a list of strings; \`envFile\` is an absolute path or null.`,
      "Path sources: `path` must be absolute; `excludePaths` entries are relative to the folder (start with / to anchor at the root), cannot contain `..`, `.` or empty segments, and agents never read anything they match.",
      `Agent \`limits.maxTurns\` 1-${GUIDE_LIMITS.maxTurnsMax}, \`limits.maxDurationMin\` 1-${GUIDE_LIMITS.maxDurationMinMax}. Trigger \`debounceHours\` 0-${MAX_DEBOUNCE_HOURS}. Schedule \`everyHours\` ${INTERVAL_HOURS_MIN}-${INTERVAL_HOURS_MAX}; \`time\` is HH:MM in 24 hours.`,
      "An agent cannot consult itself and can only consult existing agents.",
      `Export and import: Operations can be exported as a pack (format \`${PACK_FORMAT}\`) and imported again with a dry run first; imported agents start as drafts and imported chains start paused.`,
    ),
  );

const errors = (): GuideSection =>
  section(
    "common-errors",
    "Common errors and what they mean",
    list(
      `"${SNAPSHOTS_NEED_COLLECT}": agent access \`snapshots\` only works for a source in \`collect\` mode. Change the mode or use agent access \`tools\`.`,
      `"${REMOTE_MCP_PROBLEM}": the MCP server is an http/sse server. Use a stdio command, or run a local stdio wrapper.`,
      `"${RESERVED_SERVER_PROBLEM}": rename the MCP server. Two sources cannot expose the same MCP server name.`,
      "\"collect mode needs source_health and source_snapshot\": the server does not implement the source contract. Use investigation mode, or add both tools (see the source contract section).",
      `"${NO_DATA_ERROR}": the snapshot came back with every value unknown. Check the source credential and the lookback window; the source may have no data for that period.`,
      "\"config.command ... looks like ... put it in envFile\" (or similar): a secret was found in the command, args or env. Remove it and put it in the env file.",
      "\"path does not exist\" / \"Waiting for the path to appear\": the folder or file is missing; the source becomes ready when it appears. \"no files found in the folder\" means it is empty.",
      "\"Cannot start the MCP server\": the command is wrong or not installed, or the env file cannot be read. Run the command by hand to see its error.",
      "\"The MCP server did not initialize\" or \"health check failed\": the server did not answer the MCP handshake or `source_health` in time. Check its logs and the credential.",
      "Credential expired (source state `credential-expired`): renew the credential in the env file and test again. \"references unknown source\" / \"unknown agent\": the id does not exist or is archived; use ops_list for current ids.",
      `Run refused with code \`busy\`: that agent already has a run in progress or queued. \`paused\`: Operations are paused globally. \`not-active\`: the agent is paused (draft agents can be run by hand but not by schedule). \`archived\`: the agent is archived. \`run-limit\`: the agent or global daily run limit was reached. \`plugin-off\`: turn the Operations plugin on in Settings > Plugins.`,
      "Agent state change refused with code `in-chain`: the agent belongs to a chain and cannot be archived until it is removed from the chain (ops_get the chain, then ops_save_chain without that agent). \"config.stages references unknown or archived agent\": a chain lists an agent that does not exist or is archived.",
      `Run statuses: waiting (queued; only one analysis runs at a time), analyzing, completed, partial (stopped early with a partial report), failed, cancelled.`,
    ),
  );

const session = (): GuideSection =>
  section(
    "using-operations-from-a-claude-session",
    "Using Operations from a Claude session",
    text("A Claude session can read Operations without opening the app, for example in a good-morning routine. The tools only read, except ops_agent_ask (it starts a run), ops_save_dashboard and ops_dashboard_revert (they change the dashboard) and ops_decision_resolve, ops_decision_outcome and ops_alerts_mark_read (they change a decision or an alert, only after the person approved that exact change in the conversation, quoted in `approval`; never on your own initiative)."),
    list(
      "ops_briefing first: the latest management summary (the latest report of each hub-actions or consulting agent), what needs a decision (overdue first), unread critical alerts (including the Monitor's), each project's pins with their state against limits, the Overview numbers as `dashboard`, the cost split as `allocation`, `freshness`, the follow-ups due, the next runs and the sources that need attention. Pass `agentId` to brief on one agent's latest report instead.",
      "ops_project for one project (id or slug): its pins resolved, other notable changes, open decisions, gaps and sources.",
      "ops_dashboard reads the page the person sees (the headline is the latest complete period with the open one as `current`; no data is shown as no data, never 0) with `freshness`. ops_dashboard_catalog lists what can be shown, ops_save_dashboard stores a whole layout as a new version, ops_dashboard_versions lists the versions and ops_dashboard_revert returns to one. A hub-actions agent only proposes a layout with ops_dashboard_propose, which the person previews.",
      `ops_digest first when you want to know what is notable: see "Reading cheaply with the digest".`,
      "ops_metrics for the collected numbers: filter by projectId, sourceId and a metric name substring; answers are paged with `nextCursor`, and `history: true` returns full points for a narrow filter.",
      "ops_reports for the latest reports and ops_get with `what: reports` for one in full (a long body comes in parts with `cursor`).",
      "ops_agent_ask only when those do not answer: it starts a run that costs like any run; the answer arrives later as a report.",
      "hub_brain_today includes a small `operations` block (critical alerts, overdue and open decisions, the latest summary) while this plugin is on; follow its hint with ops_briefing.",
    ),
  );

const examples = (): GuideSection =>
  section(
    "examples",
    "Example setups",
    text("Three generic starting points; adapt them."),
    list(
      "**Solo product**: one project; a folder of exported metrics and, if an analytics server follows the source contract, a collect source; a weekly review agent (read level, Monday 08:00) with memory notes on, run as draft first.",
      "**Small SaaS**: the app and its site as projects; usage and billing collect sources and a folder of support exports; a daily health agent, a weekly revenue agent, a support-themes agent and a hub-actions summary agent; one chain (analysts in stage 1, summary in stage 2) on Monday morning with onFailure `continue`.",
      "**Content site**: the site (and a project per channel if tracked apart); a traffic collect source and a folder of editorial notes; a weekly performance agent that raises one decision per topic it recommends changing and a daily anomaly agent that notifies on a sharp drop.",
    ),
  );

export function buildSetupGuide(): SetupGuide {
  return {
    version: SETUP_GUIDE_VERSION,
    title: "CC Hub Operations setup guide",
    sections: [steps(), overview(), working(), concepts(), sourceContract(), tableNumbers(), secrets(), presets(), agents(), features(), goalsAndLimits(), decisionFollowUp(), decisionActions(), digestSection(), order(), limits(), errors(), session(), examples()],
  };
}

const renderBlock = (block: GuideBlock): string => {
  if (block.kind === "text") return block.text;
  if (block.kind === "list") return block.items.map((item) => `- ${item}`).join("\n");
  return `\`\`\`${block.language}\n${block.text}\n\`\`\``;
};

export function renderGuideMarkdown(guide: SetupGuide): string {
  const parts = [`# ${guide.title}`, `Guide version ${guide.version}.`];
  for (const item of guide.sections) parts.push(`## ${item.title}`, ...item.blocks.map(renderBlock));
  return `${parts.join("\n\n")}\n`;
}

export function setupGuideMarkdown(): string {
  return renderGuideMarkdown(buildSetupGuide());
}
