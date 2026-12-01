import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const DEFAULT_PROTOCOL = "2025-11-25";
export const MAX_TEXT_CHARS = 45_000;
const REQUEST_TIMEOUT_MS = 30_000;
const TOKEN_HEADER = "X-Ops-Run-Token";
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const text = (description) => ({ type: "string", description });
const count = (description, maximum) => ({ type: "integer", minimum: 1, maximum, description });
const cursorField = text("nextCursor of the previous call (same filters)");
const schema = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const segment = (value) => encodeURIComponent(String(value));

const ACTION_FIELDS = {
  option: text("The option this action belongs to, written exactly as in options"),
  kind: { type: "string", enum: ["investigate", "delegate"] },
  agentId: text("investigate: the Operations agent that runs the question (yourself or one you may consult)"),
  question: text("investigate: the exact question, 1-1000 characters"),
  workspace: text("delegate: workspace name"),
  repo: text("delegate: optional repo of the workspace"),
  title: text("delegate: task title, at most 120 characters"),
  prompt: text("delegate: a precise, self-contained prompt that states what will be changed and where, and what to report back (at most 20,000 characters)"),
};

export const READ_TOOLS = ["ops_list_projects", "ops_project_overview", "ops_list_agents", "ops_latest_report", "ops_digest", "ops_snapshots", "ops_decisions", "ops_ask", "ops_unmatched_series", "ops_files", "ops_memory", "ops_remember", "ops_confirm_note", "ops_forget", "ops_dashboard_catalog", "ops_dashboard_get"];
export const ACTION_TOOLS = ["ops_create_decision", "ops_notify", "ops_open_investigation", "ops_propose_delegation", "ops_dashboard_propose"];

export const TOOLS = [
  {
    name: "ops_list_projects",
    description:
      "Projects of this agent: id, slug, name and source ids; no metrics. Then read one project with ops_snapshots or ops_project_overview (projectId).",
    inputSchema: schema({ limit: count("Rows per page (default 100)", 200), cursor: cursorField }),
    request: (args) => ({ method: "GET", path: "/projects", query: { limit: args.limit, cursor: args.cursor } }),
  },
  {
    name: "ops_project_overview",
    description:
      "Overview of one project of this agent (id or slug): its sources and per-metric honest change, one project at a time. Per metric, use latestComplete, previousComplete and completeDelta (kind change, from_zero, no_change or unknown with a reason); for kind daily, completeDelta compares the two 7-day averages (average.current against average.previous), not previousComplete against latestComplete; current is the open period; never compare a partial latest with a complete previous and never read deltaPct as the change of a partial period. Source-level numbers without a project are under shared, not the project's own; metric.missing, pointMissing and current.missing say why a value is unknown. Filter with sourceId or metric (substring); page with limit and cursor (the answer says when it was cut). snapshots only has headers and seriesCount: read series with ops_snapshots.",
    inputSchema: schema(
      { projectId: text("Project id or slug"), sourceId: text("Only this source"), metric: text("Only metrics whose name contains this text"), limit: count("Metrics per page (default 25)", 100), cursor: cursorField },
      ["projectId"],
    ),
    ids: ["projectId", "sourceId"],
    request: (args) => ({ method: "GET", path: `/projects/${segment(args.projectId)}/overview`, query: { sourceId: args.sourceId, metric: args.metric, limit: args.limit, cursor: args.cursor } }),
  },
  {
    name: "ops_list_agents",
    description: "List the Operations agents (id, name, role summary) and which ones this agent may consult. Paged with limit and cursor.",
    inputSchema: schema({ limit: count("Agents per page (default 100)", 200), cursor: cursorField }),
    request: (args) => ({ method: "GET", path: "/agents", query: { limit: args.limit, cursor: args.cursor } }),
  },
  {
    name: "ops_latest_report",
    description: "Latest reports of this agent or of an agent it may consult, optionally for one project.",
    inputSchema: schema({ agentId: text("Agent id"), projectId: text("Project id"), limit: count("Reports to read", 5), cursor: cursorField }),
    ids: ["agentId", "projectId"],
    request: (args) => ({ method: "GET", path: "/reports/latest", query: { agentId: args.agentId, projectId: args.projectId, limit: args.limit, cursor: args.cursor } }),
  },
  {
    name: "ops_digest",
    description:
      "Start here for numbers: a server-made summary per source (at most 6,000 characters each) of its latest snapshot against its own history: pins with their state, top 12 honest changes, outliers, series about to expire, notes. Unknown stays unknown. Filter with sourceId or projectId; page with cursor. Then open ops_snapshots only for the metrics it points at.",
    inputSchema: schema({ sourceId: text("Only this source"), projectId: text("Only the numbers of this project (id or slug)"), limit: count("Sources per page (default 5)", 20), cursor: cursorField }),
    ids: ["sourceId", "projectId"],
    request: (args) => ({ method: "GET", path: "/digest", query: { sourceId: args.sourceId, projectId: args.projectId, limit: args.limit, cursor: args.cursor } }),
  },
  {
    name: "ops_snapshots",
    description:
      "Series of the latest snapshot of this agent's sources, compact by default: per series the metric, unit, dimensions, the last 3 known points (period and completeness), pointCount and the comparison delta. Filter first: projectId (id or slug), sourceId, metric (name substring). Paged: limit up to 200 series (default 50); the answer gives nextCursor and says when it was cut. full true returns points instead, 120 per series and at most 20 series per page; when the answer has a nextPointsCursor, repeat the call with the same filters and that pointsCursor to read the next older points of only those series. history true with sourceId lists the earlier snapshots of that source (snapshotId, period, collectedAt, seriesCount), newest first, paged; snapshotId reads one of them with the same filters and paging.",
    inputSchema: schema({
      projectId: text("Only the series of this project (id or slug)"),
      sourceId: text("Only this source (required with history)"),
      metric: text("Only metrics whose name contains this text"),
      limit: count("Series per page (default 50, at most 20 with full); snapshots per page with history (default 20)", 200),
      cursor: cursorField,
      full: { type: "boolean", description: "Return the points of each series instead of the last 3" },
      pointsCursor: text("With full: the nextPointsCursor of the previous call (same filters)"),
      history: { type: "boolean", description: "List the earlier snapshots of sourceId instead of series" },
      snapshotId: text("Read this earlier snapshot instead of the latest one"),
    }),
    ids: ["projectId", "sourceId", "snapshotId"],
    request: (args) => ({
      method: "GET",
      path: "/snapshots",
      query: {
        projectId: args.projectId,
        sourceId: args.sourceId,
        snapshotId: args.snapshotId,
        metric: args.metric,
        limit: args.limit,
        cursor: args.cursor,
        full: args.full === true ? "true" : undefined,
        pointsCursor: args.pointsCursor,
        history: args.history === true ? "true" : undefined,
      },
    }),
  },
  {
    name: "ops_decisions",
    description: "Decisions visible to this agent, optionally filtered by status (open, acknowledged, snoozed, resolved).",
    inputSchema: schema({ status: { type: "string", enum: ["open", "acknowledged", "snoozed", "resolved"] }, limit: count("Decisions per page (default 50)", 200), cursor: cursorField }),
    request: (args) => ({ method: "GET", path: "/decisions", query: { status: args.status, limit: args.limit, cursor: args.cursor } }),
  },
  {
    name: "ops_ask",
    description:
      "Ask another agent this agent may consult. Use when next-run for anything that is not blocking or that needs data that will only exist later: the question is left for the other agent, nothing starts now, and it answers in its next run. when now (the default) starts a full run of the other agent and costs as much as one; the answer arrives in a later run of this agent. At most 3 next-run questions can wait for the same agent.",
    inputSchema: schema(
      { agentId: text("Agent to ask"), question: text("The question"), projectId: text("Optional project id"), when: { type: "string", enum: ["now", "next-run"], description: "now (default) starts the other agent immediately; next-run leaves the question for its next run" } },
      ["agentId", "question"],
    ),
    ids: ["agentId", "projectId"],
    request: (args) => ({ method: "POST", path: "/ask", body: { agentId: args.agentId, question: args.question, projectId: args.projectId, when: args.when } }),
  },
  {
    name: "ops_unmatched_series",
    description:
      "Series of this agent's sources that belong to no project: their project dimension names no Hub project id or slug, or a series without a project dimension comes from a source whose marked projects do not exist. Each entry has the source, its state, the project it names (null when none) and the metric with its own latest values and reasons. These are not part of any project's numbers. Filter with sourceId or metric (substring) and page with limit and cursor.",
    inputSchema: schema({ sourceId: text("Only this source"), metric: text("Only metrics whose name contains this text"), limit: count("Entries per page (default 25)", 100), cursor: cursorField }),
    ids: ["sourceId"],
    request: (args) => ({ method: "GET", path: "/unmatched", query: { sourceId: args.sourceId, metric: args.metric, limit: args.limit, cursor: args.cursor } }),
  },
  {
    name: "ops_files",
    description:
      "List or search the files of a folder source (kind path or workspace) of this agent; the Hub leaves out excluded and secret paths and never follows links. list: entries under path (relative to the source root, default the root) down to depth (default 2). search: literal query, case-insensitive, in text files up to 1 MB, optionally filtered by fileGlob (*.ext or part of a name); matches have file, line and the line cut at 200 characters. Paged with cursor. Prefer it over Glob and Grep on sources with excluded paths.",
    inputSchema: schema(
      {
        sourceId: text("Folder source id"),
        action: { type: "string", enum: ["list", "search"] },
        path: text("Folder or file relative to the source root (default the root)"),
        depth: count("list: levels to show (default 2)", 4),
        query: text("search: literal text to find, case-insensitive"),
        fileGlob: text("search: simple *.ext or name filter"),
        cursor: cursorField,
      },
      ["sourceId", "action"],
    ),
    ids: ["sourceId"],
    request: (args) => ({ method: "GET", path: "/files", query: { sourceId: args.sourceId, action: args.action, path: args.path, depth: args.depth, query: args.query, fileGlob: args.fileGlob, cursor: args.cursor } }),
  },
  {
    name: "ops_memory",
    description: "List this agent's active notes from earlier runs (needs memory on). Notes may be outdated: check each against current data.",
    inputSchema: schema({}),
    request: () => ({ method: "GET", path: "/memory" }),
  },
  {
    name: "ops_remember",
    description:
      "Save a short note (max 600 characters) for this agent's later runs: a durable learning, baseline or caveat. Never raw numbers that will change and never secrets. At most 5 per run; replaces rewrites one of your notes. Needs memory on.",
    inputSchema: schema({ text: text("The note"), kind: { type: "string", enum: ["learning", "baseline", "caveat"] }, replaces: text("Optional id of one of your notes to rewrite") }, ["text", "kind"]),
    ids: ["replaces"],
    request: (args) => ({ method: "POST", path: "/memory", body: { text: args.text, kind: args.kind, replaces: args.replaces } }),
  },
  {
    name: "ops_confirm_note",
    description: "Confirm that one of your notes is still true after checking it against current data; this keeps it from expiring.",
    inputSchema: schema({ noteId: text("Note id") }, ["noteId"]),
    ids: ["noteId"],
    request: (args) => ({ method: "POST", path: `/memory/${segment(args.noteId)}/confirm`, body: {} }),
  },
  {
    name: "ops_forget",
    description: "Delete one of your notes that is no longer true.",
    inputSchema: schema({ noteId: text("Note id") }, ["noteId"]),
    ids: ["noteId"],
    request: (args) => ({ method: "DELETE", path: `/memory/${segment(args.noteId)}` }),
  },
  {
    name: "ops_dashboard_catalog",
    description:
      "What the Operations dashboard can show from this agent's sources: per project and source, the metrics with unit, granularity, last period and dimension keys (up to 12 values each). Use it before proposing a layout: a widget may only select what is listed. Filter with projectId, sourceId or metric (a substring); the answer says when it was cut.",
    inputSchema: schema({ projectId: text("Only this project (id or slug)"), sourceId: text("Only this source"), metric: text("Only metrics whose name contains this text") }),
    ids: ["projectId", "sourceId"],
    request: (args) => ({ method: "GET", path: "/dashboard/catalog", query: { projectId: args.projectId, sourceId: args.sourceId, metric: args.metric } }),
  },
  {
    name: "ops_dashboard_get",
    description:
      "The current dashboard layout (the person's own, or the generated default): pages with their sections and widgets, no numbers. page returns the definition of one page. Edit it, then send the whole layout with ops_dashboard_propose.",
    inputSchema: schema({ page: text("Page id: only that page's definition") }),
    request: (args) => ({ method: "GET", path: "/dashboard", query: { page: args.page } }),
  },
  {
    name: "ops_create_decision",
    description:
      "Record a decision for a human in the Hub (hub-actions agents only). Tie it only to the projects it is really about; with none it is a general decision. Decisions are unique across all agents: never open one that is already listed in your prompt; to add evidence to an open one pass its decisionId. The answer says what happened: created, updated (same decisionId, topic or question), already-resolved (same topic or question settled by a human in the last 30 days; the resolution is returned and nothing is created) or similar (nothing is created; candidates lists up to 3 similar decisions with their status: if the candidate is the same decision and it is open, call again with its decisionId; if it is the same decision and already resolved, there is nothing to do; if it is a different decision, call again with distinct true). Actions: attach an action to an option only when choosing that option means work the Hub can start. investigate when the next step is to look deeper (name the agent and the exact question); delegate when it is a change someone must carry out (a precise, self-contained prompt that states what will be changed and where, and what to report back; hub-actions level). Options that mean waiting, accepting or doing nothing carry no action. Never put a credential in a question or prompt (it is refused). The person reads the full text before anything runs and only a person can start an action: no tool does. A decision you raise again with your own options replaces its options and actions; another agent raising it never changes the actions.",
    inputSchema: schema(
      {
        question: text("The decision to take"),
        options: { type: "array", items: { type: "string" } },
        projects: { type: "array", items: { type: "string" }, description: "Only the projects (ids or slugs) this decision is really about; omit or leave empty when it is about the whole operation" },
        owner: text("Optional owner"),
        due: text("Optional due date"),
        topic: text("Optional stable slug for this decision (lowercase letters, digits, hyphens) so the same topic is never opened twice"),
        decisionId: text("Optional id of an open decision to add evidence to"),
        distinct: { type: "boolean", description: "true when a similar decision is a different decision" },
        actions: { type: "array", maxItems: 5, items: { type: "object", properties: ACTION_FIELDS, required: ["option", "kind"], additionalProperties: false }, description: "Optional actions the Hub can start when a person chooses an option, at most one per option" },
      },
      ["question", "options"],
    ),
    ids: ["decisionId"],
    idLists: ["projects"],
    request: (args) => ({ method: "POST", path: "/decisions", body: { question: args.question, options: args.options, projects: args.projects, owner: args.owner, due: args.due, topic: args.topic, decisionId: args.decisionId, distinct: args.distinct, actions: args.actions } }),
  },
  {
    name: "ops_notify",
    description: "Send a desktop notification and store it in the Operations inbox (hub-actions agents only).",
    inputSchema: schema({ title: text("Short title"), body: text("Message"), severity: { type: "string", enum: ["info", "warning", "critical"] } }, ["title", "body"]),
    request: (args) => ({ method: "POST", path: "/notify", body: { title: args.title, body: args.body, severity: args.severity } }),
  },
  {
    name: "ops_open_investigation",
    description: "Open an investigation that asks up to two consulted agents the same question (hub-actions agents only).",
    inputSchema: schema({ question: text("The question"), agents: { type: "array", items: { type: "string" } } }, ["question", "agents"]),
    idLists: ["agents"],
    request: (args) => ({ method: "POST", path: "/investigations", body: { question: args.question, agents: args.agents } }),
  },
  {
    name: "ops_propose_delegation",
    description: "Propose a delegated task in a workspace. A human must approve it in the Hub before anything runs (hub-actions agents only).",
    inputSchema: schema({ workspace: text("Workspace name"), repo: text("Optional repo of the workspace"), title: text("Task title"), prompt: text("Task prompt") }, ["workspace", "title", "prompt"]),
    request: (args) => ({ method: "POST", path: "/proposals", body: { workspace: args.workspace, repo: args.repo, title: args.title, prompt: args.prompt } }),
  },
  {
    name: "ops_dashboard_propose",
    description:
      "Propose a new dashboard layout (hub-actions agents only). Send the COMPLETE layout: { version: 1, pages: [{ id, title, projectId?, sections: [{ title, columns?, widgets }] }] } with widgets kpi, table, share, trend, needs or text; every number comes from a selector { sourceId, metric, projectId?, where?, aggregate?, format? } over the catalog, never from you. The Hub validates it (an error names the exact path and reason) and stores it as a PROPOSAL: the person previews it and applies or discards it, and nothing you do changes the live page. A selector for a metric that is not collected is accepted with a warning and renders no data.",
    inputSchema: schema({ layout: { type: "object", description: "The complete layout" }, note: text("Optional one-line summary of what the layout changes") }, ["layout"]),
    request: (args) => ({ method: "POST", path: "/dashboard/propose", body: { layout: args.layout, note: args.note } }),
  },
];

export function toolsFor(level) {
  const names = level === "hub-actions" ? [...READ_TOOLS, ...ACTION_TOOLS] : READ_TOOLS;
  return TOOLS.filter((tool) => names.includes(tool.name));
}

const validId = (value) => typeof value === "string" && ID_RE.test(value);

const absent = (value) => value === undefined || value === null || value === "";

export function invalidIds(tool, args) {
  const required = tool.inputSchema.required ?? [];
  for (const field of [...(tool.ids ?? []), ...(tool.idLists ?? [])]) {
    if (required.includes(field) && absent(args[field])) return `${field} is required`;
  }
  for (const field of tool.ids ?? []) {
    const value = args[field];
    if (value !== undefined && value !== null && !validId(value)) return `${field} must match ${ID_RE.source}`;
  }
  for (const field of tool.idLists ?? []) {
    const value = args[field];
    if (value !== undefined && value !== null && (!Array.isArray(value) || !value.every(validId))) return `every item of ${field} must match ${ID_RE.source}`;
  }
  return null;
}

export function buildUrl(base, path, query = {}) {
  const url = new URL(`${base.replace(/\/+$/, "")}${path}`);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  return url.toString();
}

const TRUNCATED = `\n(truncated at ${MAX_TEXT_CHARS} characters: narrow the call with projectId, sourceId or metric, or page with cursor)`;

const asText = (value) => {
  const out = typeof value === "string" ? value : JSON.stringify(value);
  return out.length > MAX_TEXT_CHARS ? `${out.slice(0, MAX_TEXT_CHARS - TRUNCATED.length)}${TRUNCATED}` : out;
};

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export async function callHub(config, tool, args) {
  const { method, path, query, body } = tool.request(args);
  let response;
  try {
    response = await config.fetch(buildUrl(config.url, path, query), {
      method,
      headers: { [TOKEN_HEADER]: config.token, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(config.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    return { isError: true, text: `the Hub could not be reached: ${err instanceof Error ? err.message : String(err)}` };
  }
  const raw = await response.text();
  let parsed = raw;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = raw;
  }
  if (!response.ok) {
    const message = isRecord(parsed) && typeof parsed.error === "string" ? parsed.error : `HTTP ${response.status}`;
    return { isError: true, text: `the Hub refused the call (${response.status}): ${message}` };
  }
  return { isError: false, text: asText(parsed) };
}

export function createOpsHubServer(config) {
  let protocol = DEFAULT_PROTOCOL;
  const tools = toolsFor(config.level);
  const respond = (id, result) => config.write({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => config.write({ jsonrpc: "2.0", id, error: { code, message } });

  const handle = async (message) => {
    if (!isRecord(message)) {
      fail(null, -32600, "invalid request");
      return;
    }
    const { id, method, params } = message;
    if (typeof method !== "string" || id === undefined || id === null) return;
    if (method === "initialize") {
      const requested = isRecord(params) && typeof params.protocolVersion === "string" ? params.protocolVersion : null;
      protocol = requested && PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL;
      respond(id, { protocolVersion: protocol, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "ops-hub", version: "1" }, instructions: "Hub data and actions for this Operations run; the Hub enforces this agent's permissions." });
      return;
    }
    if (method === "ping") return respond(id, {});
    if (method === "tools/list") return respond(id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    if (method === "resources/list") return respond(id, { resources: [] });
    if (method === "prompts/list") return respond(id, { prompts: [] });
    if (method !== "tools/call") return fail(id, -32601, `method not found: ${method}`);
    const name = isRecord(params) && typeof params.name === "string" ? params.name : null;
    const tool = tools.find((item) => item.name === name);
    if (!tool) return fail(id, -32602, `unknown tool: ${name ?? "(none)"}`);
    if (!config.url || !config.token) return respond(id, { content: [{ type: "text", text: "this server was started without a Hub address or run token" }], isError: true });
    const args = isRecord(params.arguments) ? params.arguments : {};
    const invalid = invalidIds(tool, args);
    if (invalid) return respond(id, { content: [{ type: "text", text: `invalid arguments: ${invalid}` }], isError: true });
    const result = await callHub(config, tool, args);
    respond(id, { content: [{ type: "text", text: result.text }], isError: result.isError });
  };

  return { handle, protocol: () => protocol };
}

export function serveStdio(input, config, onDone = () => process.exit(0)) {
  const server = createOpsHubServer(config);
  let buffer = "";
  let inFlight = 0;
  let closed = false;
  const settle = () => {
    if (closed && inFlight === 0) onDone();
  };
  const dispatch = (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      config.write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }
    inFlight += 1;
    void server
      .handle(message)
      .catch((err) => config.write({ jsonrpc: "2.0", id: isRecord(message) ? (message.id ?? null) : null, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } }))
      .finally(() => {
        inFlight -= 1;
        settle();
      });
  };
  input.setEncoding("utf8");
  input.on("data", (chunk) => {
    buffer += chunk;
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.length > 0) dispatch(line);
    }
  });
  input.on("end", () => {
    if (buffer.trim().length > 0) dispatch(buffer.trim());
    buffer = "";
    closed = true;
    settle();
  });
  return server;
}

export function configFromEnv(env = process.env) {
  return {
    url: env.OPS_HUB_URL ?? "",
    token: env.OPS_RUN_TOKEN ?? "",
    level: env.OPS_HUB_TOOLS === "hub-actions" ? "hub-actions" : "read",
    fetch: globalThis.fetch,
    write: (message) => process.stdout.write(`${JSON.stringify(message)}\n`),
  };
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = realpathSync(fileURLToPath(import.meta.url));
    const target = realpathSync(resolve(entry));
    return process.platform === "win32" ? self.toLowerCase() === target.toLowerCase() : self === target;
  } catch {
    return false;
  }
}

if (invokedDirectly()) serveStdio(process.stdin, configFromEnv());
