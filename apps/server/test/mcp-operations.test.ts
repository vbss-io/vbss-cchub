import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { freePort, makeSandbox, sandboxEnv, serverDir } from "./helpers.js";

const dataDir = mkdtempSync(join(tmpdir(), "cch-mcp-ops-"));
process.env.HUB_DATA_DIR = dataDir;

const box = makeSandbox("cch-mcp-ops-box-");

interface RpcReply {
  id: number;
  result?: Record<string, unknown>;
}

interface ToolResult {
  content: { type: string; text: string }[];
  isError: boolean;
}

interface Listed {
  name: string;
  title?: string;
  description: string;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  inputSchema: { properties: Record<string, unknown>; required: string[] };
}

interface StatusView {
  paused: boolean;
  counts: unknown;
  sources: { byState: Record<string, number>; failing: { id: string; name: string; state: string; reason: string; problems: unknown[] }[] };
  agents: { byState: Record<string, number> };
  chains: unknown;
  nextRuns: unknown;
  openDecisions: { count: number; items: { question: string }[] };
  criticalAlerts: unknown;
}

interface AgentItem {
  objective: string;
  level: string;
  consults: string[];
  area: string | null;
  revisions?: unknown;
}

interface SnapshotView {
  seriesCount: number;
  period: unknown;
  notes: unknown;
  firstSeries: string[];
  series?: unknown;
}

interface Seen {
  method: string;
  path: string;
  body: unknown;
  mask: string | undefined;
}

interface Canned {
  status?: number;
  json?: unknown;
  raw?: string;
}

const OPS = "/delegation/operations";
const GUIDE_TOOLS = [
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
  "ops_decision_resolve",
  "ops_decision_outcome",
  "ops_alerts_mark_read",
];

let fake: Server;
let fakeUrl: string;
let operationsOn = true;
let seen: Seen[] = [];
let canned = new Map<string, Canned>();
let closeDb: () => void;
let pluginTools: string[];

const route = (method: string, path: string, answer: Canned): void => void canned.set(`${method} ${OPS}${path}`, answer);

const runMcp = (hubUrl: string, messages: Record<string, unknown>[], env: Record<string, string> = {}): Promise<RpcReply[]> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(serverDir, "src", "mcp.ts")], {
      cwd: serverDir,
      env: sandboxEnv(box, { HUB_URL: hubUrl, ...env }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.on("error", reject);
    child.on("close", () => {
      const replies = out
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as RpcReply);
      resolve(replies.sort((a, b) => a.id - b.id));
    });
    child.stdin.end(messages.map((message, index) => JSON.stringify({ jsonrpc: "2.0", id: index + 1, ...message })).join("\n") + "\n");
  });

const call = async (name: string, args: Record<string, unknown> = {}, env: Record<string, string> = {}): Promise<ToolResult> => {
  const [reply] = await runMcp(fakeUrl, [{ method: "tools/call", params: { name, arguments: args } }], env);
  return reply?.result as unknown as ToolResult;
};

const textOf = (result: ToolResult): string => result.content[0]?.text ?? "";
const jsonOf = <T = Record<string, unknown>>(result: ToolResult): T => JSON.parse(textOf(result)) as T;
const opsRequests = (): Seen[] => seen.filter((entry) => entry.path.startsWith(OPS));

const listAll = async (): Promise<{ tools: Listed[]; instructions: string }> => {
  const [init, list] = await runMcp(fakeUrl, [
    { method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { method: "tools/list" },
  ]);
  return { tools: (list?.result as { tools: Listed[] }).tools, instructions: String((init?.result as { instructions?: unknown }).instructions) };
};

before(async () => {
  const { operationsPlugin } = await import("../src/plugins/operations.js");
  const { db } = await import("../src/db.js");
  closeDb = () => db.close();
  pluginTools = [...operationsPlugin.tools];
  const port = await freePort();
  fakeUrl = `http://127.0.0.1:${port}`;
  fake = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = req.url ?? "/";
      const raw = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: req.method ?? "GET", path, body: raw.length > 0 ? JSON.parse(raw) : undefined, mask: req.headers["x-cchub-mask-secrets"] as string | undefined });
      if (path === "/delegation/plugins") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify([{ id: "operations", name: "Operations", enabled: operationsOn, tools: pluginTools }]));
        return;
      }
      const answer = canned.get(`${req.method} ${path}`);
      if (!answer) {
        res.statusCode = 404;
        res.end("Cannot find that route");
        return;
      }
      res.statusCode = answer.status ?? 200;
      if (answer.raw !== undefined) {
        res.end(answer.raw);
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(answer.json ?? {}));
    });
  });
  await new Promise<void>((resolve) => fake.listen(port, "127.0.0.1", resolve));
});

beforeEach(() => {
  operationsOn = true;
  seen = [];
  canned = new Map();
});

after(async () => {
  await new Promise<void>((resolve) => fake.close(() => resolve()));
  closeDb();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

describe("operations tools in the listing", () => {
  it("lists the 35 tools owned by the Operations plugin, each with a title and annotations", async () => {
    const { tools, instructions } = await listAll();
    const ops = tools.filter((tool) => tool.name.startsWith("ops_"));
    assert.deepEqual(ops.map((tool) => tool.name).sort(), [...GUIDE_TOOLS].sort());
    assert.deepEqual([...pluginTools].sort(), [...GUIDE_TOOLS].sort());
    for (const tool of ops) {
      assert.equal(typeof tool.title, "string", tool.name);
      assert.equal(tool.annotations?.title, tool.title, tool.name);
      assert.equal(typeof tool.annotations?.readOnlyHint, "boolean", tool.name);
      if (tool.annotations?.readOnlyHint === false) {
        assert.equal(tool.annotations.destructiveHint, false, `${tool.name} must not be destructive`);
        assert.equal(typeof tool.annotations.idempotentHint, "boolean", tool.name);
      }
      assert.ok(tool.description.length > 40, tool.name);
    }
    assert.doesNotMatch(instructions, /ops_/);
  });

  it("marks reads as read-only, runs as open-world and offers no delete tool", async () => {
    const { tools } = await listAll();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const name of ["ops_setup_guide", "ops_status", "ops_list", "ops_get", "ops_source_data", "ops_agent_runs"]) assert.equal(byName.get(name)?.annotations?.readOnlyHint, true, name);
    for (const name of ["ops_source_test", "ops_source_collect", "ops_agent_run", "ops_chain_run"]) assert.equal(byName.get(name)?.annotations?.openWorldHint, true, name);
    for (const name of GUIDE_TOOLS) assert.doesNotMatch(name, /delete|remove|destroy|secret|value/);
    assert.match(byName.get("ops_setup_guide")?.description ?? "", /^Call this first, before any other Operations tool/);
  });

  it("describes the tools generically and states the secret and archive rules", async () => {
    const { tools } = await listAll();
    const all = tools.filter((tool) => tool.name.startsWith("ops_")).map((tool) => `${tool.description} ${JSON.stringify(tool.inputSchema)}`).join("\n");
    assert.match(all, /Never put a secret in any field/);
    assert.match(all, /nothing is deleted/);
    assert.match(all, /always created as draft/);
    assert.doesNotMatch(all, /—|[A-Za-z]:\\/);
  });

  it("drops every ops tool and refuses calls while the plugin is off", async () => {
    operationsOn = false;
    const { tools, instructions } = await listAll();
    assert.equal(tools.some((tool) => tool.name.startsWith("ops_")), false);
    assert.doesNotMatch(instructions, /ops_/);
    const result = await call("ops_status");
    assert.equal(result.isError, true);
    assert.equal(textOf(result), "The Operations plugin is off in CC Hub (Settings > Plugins)");
    assert.deepEqual(opsRequests(), []);
  });
});

describe("secret masking request", () => {
  it("asks the Hub to mask secrets on every Operations request and never on the other tools", async () => {
    route("GET", "/projects", { json: [] });
    await call("ops_list", { what: "projects" });
    await call("hub_overview");
    assert.deepEqual(opsRequests().map((entry) => entry.mask), ["1"]);
    assert.deepEqual(seen.filter((entry) => entry.path === "/delegation/overview").map((entry) => entry.mask), [undefined]);
    const { MASK_HEADER, MASK_HEADER_VALUE } = await import("../src/operations/source-mask.js");
    assert.equal(MASK_HEADER, "x-cchub-mask-secrets");
    assert.equal(MASK_HEADER_VALUE, "1");
  });
});

describe("ops_setup_guide", () => {
  it("returns the markdown of the guide route", async () => {
    route("GET", "/setup-guide", { json: { markdown: "# Guide\n\nbody\n", version: 1 } });
    const result = await call("ops_setup_guide");
    assert.equal(result.isError, false);
    assert.equal(textOf(result), "# Guide\n\nbody\n");
    assert.deepEqual(opsRequests().map((entry) => `${entry.method} ${entry.path}`), [`GET ${OPS}/setup-guide`]);
  });

  it("returns the raw answer when the route has no markdown", async () => {
    route("GET", "/setup-guide", { json: { other: true } });
    assert.deepEqual(jsonOf(await call("ops_setup_guide")), { other: true });
  });
});

describe("ops_status", () => {
  const happy = (): void => {
    route("GET", "/overview", { json: { paused: true, counts: { agents: 3, activeAgents: 1 }, nextRuns: [{ agentId: "a1", nextFireAt: 5 }] } });
    route("GET", "/sources", {
      json: [
        { id: "s1", name: "Ready one", state: "ready", lastCheck: { summary: "ok", problems: [] } },
        { id: "s2", name: "Broken", state: "degraded", lastCheck: { summary: "The source reported problems (4)", problems: ["p1", "p2", "p3", "p4"] } },
        { id: "s3", name: "Untested", state: "not-configured", lastCheck: null },
        { id: "s4", name: "Idle", state: "paused", lastCheck: null },
        { id: "s5", name: "Odd", state: "waiting-file", lastCheck: { summary: "Waiting for the path", problems: "nope" } },
      ],
    });
    route("GET", "/agents", { json: [{ state: "active" }, { state: "draft" }, { state: "draft" }] });
    route("GET", "/decisions", { json: [{ id: "d1", status: "open", due: "2026-02-01", question: "q".repeat(300) }, { id: "d2", status: "resolved" }, { id: "d3", status: "snoozed", due: null, question: "short" }] });
  };

  it("summarizes counts, failing sources with their reason, agents, decisions and alerts", async () => {
    happy();
    route("GET", "/alerts", { json: { critical: [{ id: "n1", title: "Revenue dropped", agentId: "a1", createdAt: 9 }] } });
    route("GET", "/chains", { json: [{ state: "active" }, { state: "paused" }, { state: "active" }] });
    const status = jsonOf<StatusView>(await call("ops_status"));
    assert.equal(status.paused, true);
    assert.deepEqual(status.counts, { agents: 3, activeAgents: 1 });
    assert.deepEqual(status.sources.byState, { ready: 1, degraded: 1, "not-configured": 1, paused: 1, "waiting-file": 1 });
    assert.deepEqual(status.sources.failing.map((source: { id: string }) => source.id), ["s2", "s3", "s5"]);
    assert.deepEqual(status.sources.failing[0], { id: "s2", name: "Broken", state: "degraded", reason: "The source reported problems (4)", problems: ["p1", "p2", "p3"] });
    assert.equal(status.sources.failing[1]?.reason, "not tested yet; call ops_source_test");
    assert.deepEqual(status.sources.failing[2]?.problems, []);
    assert.deepEqual(status.agents.byState, { active: 1, draft: 2 });
    assert.deepEqual(status.chains, { byState: { active: 2, paused: 1 } });
    assert.deepEqual(status.nextRuns, [{ agentId: "a1", nextFireAt: 5 }]);
    assert.equal(status.openDecisions.count, 2);
    assert.equal(status.openDecisions.items[0]?.question.length, 203);
    assert.deepEqual(status.criticalAlerts, { count: 1, items: [{ id: "n1", title: "Revenue dropped", agentId: "a1", createdAt: 9 }] });
  });

  it("says so when this Hub has no alerts or chains yet and not when the answer is a real error", async () => {
    happy();
    route("GET", "/alerts", { status: 404, raw: "Cannot GET /alerts" });
    route("GET", "/chains", { status: 404, json: { error: "not found" } });
    const status = jsonOf<Record<string, unknown>>(await call("ops_status"));
    assert.equal(status.criticalAlerts, "not available on this Hub version");
    assert.equal(status.chains, "not available on this Hub version");
    route("GET", "/alerts", { status: 500, json: { error: "database is locked" } });
    const failed = await call("ops_status");
    assert.equal(failed.isError, true);
    assert.equal(textOf(failed), "database is locked");
  });

  it("copes with an overview that has no head or no paused flag", async () => {
    route("GET", "/overview", { json: null });
    route("GET", "/sources", { json: [] });
    route("GET", "/agents", { json: [] });
    route("GET", "/decisions", { json: [] });
    route("GET", "/alerts", { json: {} });
    route("GET", "/chains", { json: {} });
    const status = jsonOf<StatusView>(await call("ops_status"));
    assert.equal(status.paused, false);
    assert.deepEqual(status.criticalAlerts, { count: 0, items: [] });
    assert.deepEqual(status.openDecisions, { count: 0, items: [] });
  });
});

describe("ops_list and ops_get", () => {
  const agent = {
    id: "a1",
    name: "Weekly",
    state: "draft",
    config: { objective: "o".repeat(300), projects: ["p1"], sources: ["s1"], schedule: null, permissions: { level: "hub-actions", consults: ["a2"] }, area: "Finance" },
    revisions: [{ revision: 1, config: { big: true } }],
  };

  it("lists summaries and caps the items", async () => {
    route("GET", "/projects", { json: Array.from({ length: 120 }, (_, index) => ({ id: `p${index}`, name: `P${index}` })) });
    route("GET", "/sources", { json: [{ id: "s1", name: "S", kind: "path", mode: "investigation", state: "ready", projects: ["p1"], config: { path: "/x" }, lastCheck: { huge: true }, lastCheckAt: 1, lastCollectedAt: null, lastCollectionStatus: null }] });
    route("GET", "/agents", { json: [agent, { id: "a2", name: "Bare", state: "active", config: {} }] });
    route("GET", "/chains", { json: [{ id: "c1" }] });
    route("GET", "/presets", { json: { presets: [{ id: "folder", name: "Folder", description: "d", kind: "path", mode: "investigation", env: [], steps: ["x"] }], problems: [{ file: "f", reason: "r" }] } });
    route("GET", "/decisions?status=open", { json: [{ id: "d1" }] });
    route("GET", "/reports?agentId=a1&limit=5", { json: [{ id: "r1", agentId: "a1", title: "T", periodFrom: null, periodTo: null, createdAt: 3, readAt: null, body: "long body" }] });
    const projects = jsonOf<{ total: number; items: unknown[] }>(await call("ops_list", { what: "projects" }));
    assert.equal(projects.total, 120);
    assert.equal(projects.items.length, 100);
    const sources = jsonOf<{ items: Record<string, unknown>[] }>(await call("ops_list", { what: "sources" }));
    assert.deepEqual(Object.keys(sources.items[0] ?? {}).sort(), ["id", "kind", "lastCheckAt", "lastCollectedAt", "lastCollectionStatus", "mode", "name", "projects", "state"]);
    const agents = jsonOf<{ items: AgentItem[] }>(await call("ops_list", { what: "agents" }));
    assert.equal(agents.items[0]?.objective.length, 203);
    assert.equal(agents.items[0]?.level, "hub-actions");
    assert.deepEqual(agents.items[0]?.consults, ["a2"]);
    assert.equal(agents.items[0]?.area, "Finance");
    assert.equal(agents.items[0]?.revisions, undefined);
    assert.deepEqual(agents.items[1], { id: "a2", name: "Bare", state: "active", area: null, objective: "", level: "read", consults: [] });
    assert.deepEqual(jsonOf(await call("ops_list", { what: "chains" })), { what: "chains", total: 1, items: [{ id: "c1" }] });
    const presets = jsonOf<{ items: Record<string, unknown>[]; problems: unknown }>(await call("ops_list", { what: "presets" }));
    assert.deepEqual(presets.items, [{ id: "folder", name: "Folder", description: "d", kind: "path", mode: "investigation" }]);
    assert.deepEqual(presets.problems, [{ file: "f", reason: "r" }]);
    assert.equal(jsonOf<{ total: number }>(await call("ops_list", { what: "decisions", status: "open" })).total, 1);
    const reports = jsonOf<{ items: Record<string, unknown>[] }>(await call("ops_list", { what: "reports", agentId: "a1", limit: 5 }));
    assert.deepEqual(reports.items, [{ id: "r1", agentId: "a1", title: "T", periodFrom: null, periodTo: null, createdAt: 3, read: false }]);
  });

  it("refuses an unknown kind of item and a missing id", async () => {
    const list = await call("ops_list", { what: "secrets" });
    assert.equal(list.isError, true);
    assert.match(textOf(list), /what must be one of: projects, sources, agents, chains, presets, decisions, reports/);
    const get = await call("ops_get", { what: "agents" });
    assert.equal(textOf(get), "id is required");
    assert.deepEqual(opsRequests(), []);
  });

  it("gets one item in full and finds projects and presets in their listings", async () => {
    route("GET", "/agents/a1", { json: agent });
    route("GET", "/sources/s%201", { json: { id: "s 1" } });
    route("GET", "/decisions/d1", { json: { id: "d1", question: "q" } });
    route("GET", "/reports/r1", { json: { id: "r1", body: "# Report body" } });
    route("GET", "/chains/c1", { json: { id: "c1", name: "Chain" } });
    route("GET", "/projects", { json: [{ id: "p1", name: "One", slug: "one" }] });
    route("GET", "/presets", { json: { presets: [{ id: "folder", steps: ["x"], env: [] }], problems: [] } });
    const full = jsonOf<Record<string, unknown>>(await call("ops_get", { what: "agents", id: "a1" }));
    assert.equal(full.revisions, undefined);
    assert.equal((full.config as { objective: string }).objective.length, 300);
    assert.deepEqual(jsonOf(await call("ops_get", { what: "sources", id: "s 1" })), { id: "s 1" });
    assert.ok(opsRequests().some((entry) => entry.path === `${OPS}/sources/s%201`));
    assert.deepEqual(jsonOf(await call("ops_get", { what: "decisions", id: "d1" })), { id: "d1", question: "q" });
    assert.equal(jsonOf<{ body: string }>(await call("ops_get", { what: "reports", id: "r1" })).body, "# Report body");
    assert.deepEqual(jsonOf(await call("ops_get", { what: "chains", id: "c1" })), { id: "c1", name: "Chain" });
    assert.deepEqual(jsonOf(await call("ops_get", { what: "projects", id: "p1" })), { id: "p1", name: "One", slug: "one" });
    assert.deepEqual(jsonOf(await call("ops_get", { what: "presets", id: "folder" })), { id: "folder", steps: ["x"], env: [] });
    const missing = await call("ops_get", { what: "projects", id: "nope" });
    assert.equal(textOf(missing), "project not found: nope");
    assert.equal(textOf(await call("ops_get", { what: "presets", id: "nope" })), "preset not found: nope");
  });

  it("returns a Hub error unchanged and a missing chains route as a version message", async () => {
    route("GET", "/agents/zz", { status: 404, json: { error: "agent not found" } });
    const notFound = await call("ops_get", { what: "agents", id: "zz" });
    assert.equal(notFound.isError, true);
    assert.equal(textOf(notFound), "agent not found");
    const noChains = await call("ops_get", { what: "chains", id: "c1" });
    assert.equal(textOf(noChains), "this Hub version does not have chains yet");
    const noChainList = await call("ops_list", { what: "chains" });
    assert.equal(textOf(noChainList), "this Hub version does not have chains yet");
    route("GET", "/chains/c9", { status: 404, json: { error: "chain not found" } });
    assert.equal(textOf(await call("ops_get", { what: "chains", id: "c9" })), "chain not found");
  });
});

describe("save tools", () => {
  it("creates without an id and updates with one, sending the route body only", async () => {
    route("POST", "/projects", { status: 201, json: { id: "p1", name: "One" } });
    route("PUT", "/projects/p1", { json: { id: "p1", name: "Renamed", slug: "renamed" } });
    route("POST", "/sources", { status: 201, json: { id: "s1" } });
    route("PUT", "/sources/s1", { json: { id: "s1", name: "Changed" } });
    assert.deepEqual(jsonOf(await call("ops_save_project", { name: "One" })), { id: "p1", name: "One" });
    assert.deepEqual(jsonOf(await call("ops_save_project", { id: "p1", name: "Renamed", slug: "renamed" })), { id: "p1", name: "Renamed", slug: "renamed" });
    const config = { kind: "path", path: "/data/exports", excludePaths: ["private/"] };
    await call("ops_save_source", { name: "Exports", mode: "investigation", projects: ["p1"], config });
    await call("ops_save_source", { id: "s1", name: "Changed" });
    assert.deepEqual(opsRequests().map((entry) => [entry.method, entry.path, entry.body]), [
      ["POST", `${OPS}/projects`, { name: "One" }],
      ["PUT", `${OPS}/projects/p1`, { name: "Renamed", slug: "renamed" }],
      ["POST", `${OPS}/sources`, { name: "Exports", mode: "investigation", projects: ["p1"], config }],
      ["PUT", `${OPS}/sources/s1`, { name: "Changed" }],
    ]);
  });

  it("creates agents as drafts and hides the revision list", async () => {
    route("POST", "/agents", { status: 201, json: { id: "a1", state: "draft", revisions: [{ revision: 1 }] } });
    route("PUT", "/agents/a1", { json: { id: "a1", state: "draft", revisions: [] } });
    const created = jsonOf<Record<string, unknown>>(await call("ops_save_agent", { name: "Weekly", config: { objective: "Summarize" } }));
    assert.equal(created.state, "draft");
    assert.equal(created.revisions, undefined);
    await call("ops_save_agent", { id: "a1", config: { objective: "Summarize more" } });
    assert.deepEqual(opsRequests().map((entry) => [entry.method, entry.path, entry.body]), [
      ["POST", `${OPS}/agents`, { name: "Weekly", config: { objective: "Summarize" } }],
      ["PUT", `${OPS}/agents/a1`, { config: { objective: "Summarize more" } }],
    ]);
  });

  it("refuses a field a save tool does not take, before calling the Hub", async () => {
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["ops_save_agent", { name: "x", state: "active", config: {} }, /ops_save_agent does not accept the field "state"; it accepts: id, name, config\. Change a state with ops_agent_state/],
      ["ops_save_source", { name: "x", state: "ready", config: {} }, /ops_save_source does not accept the field "state"; it accepts: id, name, mode, projects, config/],
      ["ops_save_source", { name: "x", archivedAt: 1 }, /does not accept the field "archivedAt"/],
      ["ops_save_chain", { name: "x", state: "active" }, /ops_save_chain does not accept the field "state".*ops_chain_state/],
      ["ops_save_project", { name: "x", createdAt: 1 }, /ops_save_project does not accept the field "createdAt"; it accepts: id, name, slug, keyMetrics/],
    ];
    for (const [name, args, pattern] of cases) {
      const result = await call(name, args);
      assert.equal(result.isError, true, name);
      assert.match(textOf(result), pattern, name);
    }
    assert.deepEqual(opsRequests(), []);
  });

  it("describes the env file name rule and the chain merge the way the validators enforce them", async () => {
    const { tools } = await listAll();
    const text = (name: string): string => tools.find((tool) => tool.name === name)?.description ?? "";
    assert.match(text("ops_env_template"), /exactly \.env or <name>\.env/);
    assert.doesNotMatch(text("ops_env_template"), /\.env\.<name>\./);
    assert.match(text("ops_save_chain"), /send only the keys that change/);
    assert.match(text("ops_settings"), /Nothing else is returned/);
    assert.match(text("ops_save_source"), /\[set\].*\[redacted\].*restores the stored values/);
  });

  it("does not offer a tool to retire a source or remove a project", async () => {
    const { tools } = await listAll();
    assert.equal(tools.some((tool) => tool.name.startsWith("ops_") && /archive|delete|remove/.test(tool.name)), false);
  });

  it("returns validation errors unchanged with a hint to the guide", async () => {
    route("POST", "/agents", { status: 400, json: { error: "config.objective is required" } });
    const result = await call("ops_save_agent", { name: "x", config: {} });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), "config.objective is required\nFix the input and call again; ops_setup_guide lists every field rule and limit.");
    route("POST", "/sources", { status: 400, json: { error: "config.env.API_KEY looks like a secret: keep it empty and put the value in envFile" } });
    const secret = await call("ops_save_source", { name: "x", config: { kind: "mcp" } });
    assert.match(textOf(secret), /^config\.env\.API_KEY looks like a secret: keep it empty and put the value in envFile\n/);
  });

  it("updates a chain with only the keys given, so the Hub can merge a partial config", async () => {
    route("PUT", "/chains/c1", { json: { id: "c1", config: { schedule: null } } });
    await call("ops_save_chain", { id: "c1", config: { schedule: { kind: "daily", time: "08:00" } } });
    await call("ops_save_chain", { id: "c1", name: "Renamed" });
    assert.deepEqual(opsRequests().map((entry) => [entry.method, entry.path, entry.body]), [
      ["PUT", `${OPS}/chains/c1`, { config: { schedule: { kind: "daily", time: "08:00" } } }],
      ["PUT", `${OPS}/chains/c1`, { name: "Renamed" }],
    ]);
  });

  it("saves chains and answers a Hub without chains with a version message", async () => {
    route("POST", "/chains", { status: 201, json: { id: "c1", state: "paused" } });
    assert.deepEqual(jsonOf(await call("ops_save_chain", { name: "Weekly chain", config: { stages: [{ agents: ["a1"] }] } })), { id: "c1", state: "paused" });
    canned.delete(`POST ${OPS}/chains`);
    const missing = await call("ops_save_chain", { id: "c1", name: "x" });
    assert.equal(textOf(missing), "this Hub version does not have chains yet");
  });
});

describe("source tools", () => {
  it("tests a source and returns its state with the check", async () => {
    route("POST", "/sources/s1/test", { json: { source: { id: "s1", state: "degraded", config: { env: {} } }, check: { ok: false, summary: "The source reported problems (1)", problems: ["credential expired"] } } });
    assert.deepEqual(jsonOf(await call("ops_source_test", { id: "s1" })), { id: "s1", state: "degraded", check: { ok: false, summary: "The source reported problems (1)", problems: ["credential expired"] } });
    route("POST", "/sources/s2/test", { json: { check: { ok: true } } });
    assert.equal(jsonOf<{ state: unknown }>(await call("ops_source_test", { id: "s2" })).state, null);
  });

  it("collects and returns the finished collection", async () => {
    route("POST", "/sources/s1/collect", { status: 202, json: { sourceId: "s1", status: "running" } });
    route("GET", "/sources/s1/collections?limit=1", { json: [{ id: "run1", status: "ok", finishedAt: Date.now() + 60_000, snapshotId: "snap1" }] });
    const result = jsonOf<{ state: string; collection: { status: string } }>(await call("ops_source_collect", { id: "s1" }));
    assert.equal(result.state, "finished");
    assert.equal(result.collection.status, "ok");
  });

  it("returns the running state with a hint when the collection outlives the wait", async () => {
    route("POST", "/sources/s1/collect", { status: 202, json: { sourceId: "s1", status: "queued" } });
    route("GET", "/sources/s1/collections?limit=1", { json: [{ id: "old", status: "ok", finishedAt: 1 }] });
    const result = jsonOf<Record<string, unknown>>(await call("ops_source_collect", { id: "s1" }, { HUB_MCP_COLLECT_WAIT_MS: "700" }));
    assert.equal(result.status, "queued");
    assert.equal(result.sourceId, "s1");
    assert.match(String(result.hint), /still in progress/);
    const polls = opsRequests().filter((entry) => entry.path.includes("/collections"));
    assert.ok(polls.length >= 2, `${polls.length} polls`);
  });

  it("falls back to the default wait for an unusable setting and surfaces a blocked collection", async () => {
    route("POST", "/sources/s1/collect", { status: 409, json: { error: "Operations are paused", code: "blocked" } });
    const blocked = await call("ops_source_collect", { id: "s1" }, { HUB_MCP_COLLECT_WAIT_MS: "not-a-number" });
    assert.equal(blocked.isError, true);
    assert.equal(textOf(blocked), "Operations are paused (code: blocked)");
    route("POST", "/sources/s2/collect", { status: 400, json: { error: "only mcp sources in collect mode can be collected" } });
    assert.match(textOf(await call("ops_source_collect", { id: "s2" })), /^only mcp sources in collect mode can be collected\nFix the input/);
  });

  it("summarizes the newest snapshot with at most 20 series names", async () => {
    const series = Array.from({ length: 114 }, (_, index) => ({ metric: `metric-${index}`, unit: "count", dimensions: index === 0 ? { project: "demo", channel: "organic" } : {}, points: [] }));
    route("GET", "/snapshots?sourceId=s1&limit=1", { json: [{ id: "snap1", sourceId: "s1", collectedAt: 7, periodFrom: "2026-01-01", periodTo: "2026-01-31", revision: "r1", series, notes: ["partial day"], rawRef: null }] });
    const data = jsonOf<{ snapshot: SnapshotView }>(await call("ops_source_data", { id: "s1" }));
    assert.equal(data.snapshot.seriesCount, 114);
    assert.deepEqual(data.snapshot.period, { from: "2026-01-01", to: "2026-01-31" });
    assert.deepEqual(data.snapshot.notes, ["partial day"]);
    assert.equal(data.snapshot.firstSeries.length, 20);
    assert.equal(data.snapshot.firstSeries[0], "metric-0 (project=demo, channel=organic)");
    assert.equal(data.snapshot.firstSeries[1], "metric-1");
    assert.equal(data.snapshot.series, undefined);
    route("GET", "/snapshots?sourceId=s2&limit=1", { json: [] });
    const empty = jsonOf<Record<string, unknown>>(await call("ops_source_data", { id: "s2" }));
    assert.equal(empty.snapshot, null);
    assert.match(String(empty.hint), /ops_source_collect/);
  });
});

describe("agent and chain tools", () => {
  it("runs an agent and returns the run, or the refusal with its code", async () => {
    route("POST", "/agents/a1/run", { status: 202, json: { run: { id: "run1", status: "waiting" }, queued: true } });
    assert.deepEqual(jsonOf(await call("ops_agent_run", { id: "a1" })), { run: { id: "run1", status: "waiting" }, queued: true });
    route("POST", "/agents/a2/run", { status: 409, json: { error: "the agent already has a run in progress", code: "busy", run: { id: "x" } } });
    const refused = await call("ops_agent_run", { id: "a2" });
    assert.equal(refused.isError, true);
    assert.equal(textOf(refused), "the agent already has a run in progress (code: busy)");
  });

  it("sets an agent state without exposing the revisions", async () => {
    route("POST", "/agents/a1/state", { json: { id: "a1", state: "active", revisions: [{ revision: 1 }] } });
    assert.deepEqual(jsonOf(await call("ops_agent_state", { id: "a1", state: "active" })), { id: "a1", state: "active" });
    assert.deepEqual(opsRequests().map((entry) => entry.body), [{ state: "active" }]);
    route("POST", "/agents/a3/state", { status: 400, json: { error: "state must be one of: draft, active, paused, archived" } });
    assert.match(textOf(await call("ops_agent_state", { id: "a3", state: "gone" })), /^state must be one of/);
  });

  it("lists runs with a default of 10 and an explicit limit", async () => {
    route("GET", "/agents/a1/runs?limit=10", { json: [{ id: "run1" }] });
    route("GET", "/agents/a1/runs?limit=3", { json: [{ id: "run1" }, { id: "run2" }] });
    assert.deepEqual(jsonOf(await call("ops_agent_runs", { id: "a1" })), [{ id: "run1" }]);
    assert.equal(jsonOf<unknown[]>(await call("ops_agent_runs", { id: "a1", limit: 3 })).length, 2);
  });

  it("forwards chain runs and states, and names the missing feature on an older Hub", async () => {
    route("POST", "/chains/c1/run", { status: 202, json: { id: "cr1", status: "running" } });
    route("POST", "/chains/c1/state", { json: { id: "c1", state: "active" } });
    assert.deepEqual(jsonOf(await call("ops_chain_run", { id: "c1" })), { id: "cr1", status: "running" });
    assert.deepEqual(jsonOf(await call("ops_chain_state", { id: "c1", state: "active" })), { id: "c1", state: "active" });
    assert.equal(textOf(await call("ops_chain_run", { id: "c2" })), "this Hub version does not have chains yet");
    assert.equal(textOf(await call("ops_chain_state", { id: "c2", state: "paused" })), "this Hub version does not have chains yet");
    route("POST", "/chains/c3/run", { status: 409, json: { error: "the chain is already running", code: "busy" } });
    assert.equal(textOf(await call("ops_chain_run", { id: "c3" })), "the chain is already running (code: busy)");
  });
});

describe("settings tools", () => {
  it("returns only the preset folders, never the pause switch or the limits", async () => {
    route("GET", "/settings", { json: { paused: true, limits: { maxRunsPerDay: 4, maxTokensPerDay: null }, presetDirs: ["/presets"] } });
    assert.deepEqual(jsonOf(await call("ops_settings")), { presetDirs: ["/presets"] });
    route("GET", "/settings", { json: { paused: false, limits: {} } });
    assert.deepEqual(jsonOf(await call("ops_settings")), { presetDirs: [] });
  });

  it("saves only presetDirs and refuses anything else", async () => {
    route("PUT", "/settings", { json: { paused: false, presetDirs: ["/presets", "/more"] } });
    const saved = jsonOf<{ presetDirs: string[] }>(await call("ops_save_settings", { presetDirs: ["/presets", "/more"] }));
    assert.deepEqual(saved.presetDirs, ["/presets", "/more"]);
    assert.deepEqual(opsRequests().map((entry) => entry.body), [{ presetDirs: ["/presets", "/more"] }]);
    seen = [];
    const paused = await call("ops_save_settings", { presetDirs: [], paused: true });
    assert.equal(paused.isError, true);
    assert.match(textOf(paused), /ops_save_settings does not accept the field "paused"; it accepts: presetDirs/);
    const notList = await call("ops_save_settings", { presetDirs: "/presets" });
    assert.equal(textOf(notList), "presetDirs must be an array of absolute folder paths");
    assert.deepEqual(opsRequests(), []);
  });

  it("returns the Hub refusal of a bad folder unchanged", async () => {
    route("PUT", "/settings", { status: 400, json: { error: "presetDirs[0]: network (UNC), device and extended-length paths are not allowed" } });
    const result = await call("ops_save_settings", { presetDirs: ["//host/share"] });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^presetDirs\[0\]: network \(UNC\)/);
  });
});

describe("chain history and cancel", () => {
  it("lists runs with and without a limit and cancels by run id", async () => {
    route("GET", "/chains/c1/runs", { json: [{ id: "cr2" }, { id: "cr1" }] });
    route("GET", "/chains/c1/runs?limit=1", { json: [{ id: "cr2" }] });
    route("POST", "/chain-runs/cr2/cancel", { json: { id: "cr2", status: "cancelled" } });
    assert.equal(jsonOf<unknown[]>(await call("ops_chain_runs", { id: "c1" })).length, 2);
    assert.equal(jsonOf<unknown[]>(await call("ops_chain_runs", { id: "c1", limit: 1 })).length, 1);
    assert.deepEqual(jsonOf(await call("ops_chain_cancel", { runId: "cr2" })), { id: "cr2", status: "cancelled" });
  });

  it("names the missing feature on an older Hub and returns refusals with their code", async () => {
    assert.equal(textOf(await call("ops_chain_runs", { id: "c1" })), "this Hub version does not have chains yet");
    assert.equal(textOf(await call("ops_chain_cancel", { runId: "cr9" })), "this Hub version does not have chains yet");
    route("POST", "/chain-runs/cr3/cancel", { status: 409, json: { error: "the chain run already finished", code: "not-active" } });
    assert.equal(textOf(await call("ops_chain_cancel", { runId: "cr3" })), "the chain run already finished (code: not-active)");
    assert.equal(textOf(await call("ops_chain_runs", {})), "id is required");
    assert.equal(textOf(await call("ops_chain_cancel", {})), "runId is required");
  });
});

describe("ops_env_template", () => {
  it("forwards the preset id and path and returns the created path", async () => {
    route("POST", "/presets/custom-mcp/env-template", { json: { path: "/work/source.env" } });
    assert.deepEqual(jsonOf(await call("ops_env_template", { presetId: "custom-mcp", path: "/work/source.env" })), { path: "/work/source.env" });
    assert.deepEqual(opsRequests().map((entry) => entry.body), [{ path: "/work/source.env" }]);
  });

  it("returns the refusal for an existing file unchanged", async () => {
    route("POST", "/presets/custom-mcp/env-template", { status: 400, json: { error: "path already exists; the Hub never overwrites a file" } });
    const result = await call("ops_env_template", { presetId: "custom-mcp", path: "/work/source.env" });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^path already exists; the Hub never overwrites a file\n/);
    assert.equal(textOf(await call("ops_env_template", { presetId: "", path: "/x.env" })), "presetId is required");
  });
});

describe("ops_save_project with pins", () => {
  it("forwards keyMetrics on create and on an update that sends only the pins", async () => {
    route("POST", "/projects", { json: { id: "p1", keyMetrics: [{ sourceId: "s1", metric: "visits" }] } });
    route("PUT", "/projects/p1", { json: { id: "p1", keyMetrics: [] } });
    await call("ops_save_project", { name: "One", keyMetrics: [{ sourceId: "s1", metric: "visits" }] });
    await call("ops_save_project", { id: "p1", keyMetrics: [] });
    assert.deepEqual(opsRequests().map((entry) => entry.body), [{ name: "One", keyMetrics: [{ sourceId: "s1", metric: "visits" }] }, { keyMetrics: [] }]);
  });

  it("tells the model to pin the 3-6 numbers that matter", async () => {
    const { tools } = await listAll();
    const tool = tools.find((item) => item.name === "ops_save_project");
    assert.match(tool?.description ?? "", /pin the 3-6 numbers that matter/);
    assert.ok(tool && "keyMetrics" in tool.inputSchema.properties);
  });
});

describe("ops_briefing", () => {
  const description = "Call this to learn the current state of the user's operation: the latest management summary, what needs a decision, and critical alerts. Read-only.";

  it("is read-only, described for a model that never saw the Hub, and forwards the optional agent", async () => {
    const { tools } = await listAll();
    const tool = tools.find((item) => item.name === "ops_briefing");
    assert.ok(tool?.description.startsWith(description));
    assert.equal(tool?.annotations?.readOnlyHint, true);
    route("GET", "/briefing", { json: { generatedAt: 1, critical: [] } });
    route("GET", "/briefing?agentId=a%201", { json: { generatedAt: 2 } });
    assert.deepEqual(jsonOf(await call("ops_briefing")), { generatedAt: 1, critical: [] });
    assert.deepEqual(jsonOf(await call("ops_briefing", { agentId: "a 1" })), { generatedAt: 2 });
  });

  it("returns a refusal from the Hub unchanged", async () => {
    route("GET", "/briefing?agentId=ghost", { status: 404, json: { error: "agent not found" } });
    assert.equal(textOf(await call("ops_briefing", { agentId: "ghost" })), "agent not found");
  });
});

describe("ops_project and ops_metrics", () => {
  it("ops_project reads the brief of a project by id or slug", async () => {
    route("GET", "/projects/my-shop/brief", { json: { project: { id: "p1" }, pinned: [] } });
    assert.deepEqual(jsonOf(await call("ops_project", { id: "my-shop" })), { project: { id: "p1" }, pinned: [] });
    assert.equal(textOf(await call("ops_project", {})), "id is required");
    route("GET", "/projects/ghost/brief", { status: 404, json: { error: "project not found" } });
    assert.equal(textOf(await call("ops_project", { id: "ghost" })), "project not found");
  });

  it("ops_metrics forwards the filters, maps history to full and passes the cursors", async () => {
    route("GET", "/metrics", { json: { total: 0, series: [] } });
    route("GET", "/metrics?projectId=shop&sourceId=s1&metric=vis&limit=5&cursor=5&full=true&pointsCursor=0.1.120", { json: { total: 1, series: [{ metric: "visits" }] } });
    assert.deepEqual(jsonOf(await call("ops_metrics")), { total: 0, series: [] });
    const full = await call("ops_metrics", { projectId: "shop", sourceId: "s1", metric: "vis", limit: 5, cursor: "5", history: true, pointsCursor: "0.1.120" });
    assert.equal(jsonOf<{ total: number }>(full).total, 1);
    const { tools } = await listAll();
    const tool = tools.find((item) => item.name === "ops_metrics");
    assert.equal(tool?.annotations?.readOnlyHint, true);
    assert.match(tool?.description ?? "", /nextCursor/);
  });
});

describe("ops_digest", () => {
  it("forwards the filters, marks the call for the secret mask and describes how to use it", async () => {
    route("GET", "/digest", { json: { total: 0, returned: 0, sources: [] } });
    route("GET", "/digest?projectId=shop&sourceId=s1&limit=3&cursor=3", { json: { total: 9, returned: 1, sources: [{ sourceId: "s1" }] } });
    assert.deepEqual(jsonOf(await call("ops_digest")), { total: 0, returned: 0, sources: [] });
    assert.equal(jsonOf<{ total: number }>(await call("ops_digest", { projectId: "shop", sourceId: "s1", limit: 3, cursor: "3" })).total, 9);
    assert.ok(opsRequests().filter((entry) => entry.path.startsWith(`${OPS}/digest`)).every((entry) => entry.mask === "1"));
    const { tools } = await listAll();
    const tool = tools.find((item) => item.name === "ops_digest");
    assert.equal(tool?.annotations?.readOnlyHint, true);
    assert.match(tool?.description ?? "", /6,000 characters/);
    assert.match(tool?.description ?? "", /outliers/);
    assert.match(tool?.description ?? "", /ops_metrics only for the metrics it points at/);
    assert.deepEqual(Object.keys(tool?.inputSchema.properties ?? {}).sort(), ["cursor", "limit", "projectId", "sourceId"]);
  });

  it("says a Hub without the digest does not have it and returns refusals unchanged", async () => {
    assert.equal(textOf(await call("ops_digest")), "this Hub version does not have the digest yet");
    route("GET", "/digest?sourceId=ghost", { status: 404, json: { error: "source not found" } });
    assert.equal(textOf(await call("ops_digest", { sourceId: "ghost" })), "source not found");
    route("GET", "/digest?cursor=x", { status: 400, json: { error: "cursor must be the nextCursor value of a previous call" } });
    assert.match(textOf(await call("ops_digest", { cursor: "x" })), /^cursor must be the nextCursor value of a previous call/);
  });

  it("keeps a huge answer valid JSON within 45,000 characters", async () => {
    const sources = Array.from({ length: 12 }, (_, index) => ({ sourceId: `s${index}`, notes: ["n".repeat(5000)], changes: Array.from({ length: 30 }, (_, at) => ({ metric: `m${at}`, note: "c".repeat(900) })) }));
    route("GET", "/digest", { json: { total: 12, returned: 12, sources, nextCursor: null, note: null } });
    const text = textOf(await call("ops_digest"));
    assert.ok(text.length <= 45_000, String(text.length));
    const parsed = JSON.parse(text) as { total: number; truncated?: unknown[] };
    assert.equal(parsed.total, 12);
    assert.ok(Array.isArray(parsed.truncated));
  });
});

describe("ops_dashboard", () => {
  it("renders the first page or the asked one, marks the call for the secret mask and stays read-only", async () => {
    route("GET", "/dashboard/render", { json: { page: { id: "overview" }, pages: [{ id: "overview", needs: 2 }] } });
    route("GET", "/dashboard/render?page=alpha", { json: { page: { id: "alpha" }, pages: [] } });
    assert.equal(jsonOf<{ page: { id: string } }>(await call("ops_dashboard")).page.id, "overview");
    assert.equal(jsonOf<{ page: { id: string } }>(await call("ops_dashboard", { page: "alpha" })).page.id, "alpha");
    assert.ok(opsRequests().filter((entry) => entry.path.startsWith(`${OPS}/dashboard`)).every((entry) => entry.mask === "1"));
    const { tools } = await listAll();
    const tool = tools.find((item) => item.name === "ops_dashboard");
    assert.equal(tool?.annotations?.readOnlyHint, true);
    assert.match(tool?.description ?? "", /no-series or no-data/);
    assert.deepEqual(Object.keys(tool?.inputSchema.properties ?? {}), ["page"]);
  });

  it("says an older Hub does not have it and returns refusals unchanged", async () => {
    assert.equal(textOf(await call("ops_dashboard")), "this Hub version does not have the dashboard yet");
    route("GET", "/dashboard/render?page=ghost", { status: 404, json: { error: "page not found" } });
    assert.equal(textOf(await call("ops_dashboard", { page: "ghost" })), "page not found");
  });

  it("keeps a huge render valid JSON within 45,000 characters", async () => {
    const widgets = Array.from({ length: 40 }, (_, index) => ({ type: "text", markdown: "m".repeat(3000), resolved: null, label: `w${index}` }));
    route("GET", "/dashboard/render", { json: { page: { id: "overview", sections: [{ title: "S", widgets }] }, pages: [] } });
    const text = textOf(await call("ops_dashboard"));
    assert.ok(text.length <= 45_000, String(text.length));
    assert.ok(Array.isArray((JSON.parse(text) as { truncated?: unknown[] }).truncated));
  });
});

describe("limits, goals and follow-ups on the tools", () => {
  it("documents limits, goals and watches on ops_save_project and accepts them in keyMetrics", async () => {
    const { tools } = await listAll();
    const tool = tools.find((item) => item.name === "ops_save_project");
    const description = tool?.description ?? "";
    for (const word of ["limits { min, max, criticalMin, criticalMax }", "goal { value, direction", "showOnHome false", "never a repeat", "criticalMin <= min <= max <= criticalMax", "unknown value is never a breach", "up to 12 pins, at most 6"]) assert.ok(description.includes(word), word);
    const items = ((tool?.inputSchema.properties.keyMetrics as { items: { properties: Record<string, unknown> }; maxItems: number }) ?? { items: { properties: {} }, maxItems: 0 });
    assert.equal(items.maxItems, 12);
    assert.deepEqual(["limits", "goal", "showOnHome"].filter((key) => key in items.items.properties), ["limits", "goal", "showOnHome"]);
    route("PUT", "/projects/p1", { json: { id: "p1", keyMetrics: [{ sourceId: "s", metric: "m", limits: { min: 1 } }] } });
    await call("ops_save_project", { id: "p1", keyMetrics: [{ sourceId: "s", metric: "m", limits: { min: 1 }, goal: { value: 5, direction: "at-least" }, showOnHome: false }] });
    const sent = seen.find((entry) => entry.method === "PUT" && entry.path === `${OPS}/projects/p1`);
    assert.deepEqual(sent?.body, { keyMetrics: [{ sourceId: "s", metric: "m", limits: { min: 1 }, goal: { value: 5, direction: "at-least" }, showOnHome: false }] });
  });

  it("explains onBreach on ops_save_agent and the new briefing and project fields", async () => {
    const { tools } = await listAll();
    assert.match(tools.find((item) => item.name === "ops_save_agent")?.description ?? "", /onBreach true also runs the agent when a pinned number/);
    assert.match(tools.find((item) => item.name === "ops_briefing")?.description ?? "", /counts\.breaches/);
    assert.match(tools.find((item) => item.name === "ops_briefing")?.description ?? "", /followUps and counts\.followUpsDue/);
    assert.match(tools.find((item) => item.name === "ops_project")?.description ?? "", /state ok, warning, critical or unknown against its limits/);
  });

  it("lists decisions with the follow-up fields and filters the follow-ups that are due", async () => {
    const decision = { id: "d1", status: "resolved", followUpAt: 5, outcome: null, outcomeAt: null, question: "q" };
    route("GET", "/decisions?followUp=due", { json: [decision] });
    route("GET", "/decisions?status=resolved&followUp=due", { json: [decision] });
    route("GET", "/decisions/d1", { json: decision });
    assert.deepEqual(jsonOf<{ items: unknown[] }>(await call("ops_list", { what: "decisions", followUp: "due" })).items, [decision]);
    assert.deepEqual(jsonOf<{ items: unknown[] }>(await call("ops_list", { what: "decisions", status: "resolved", followUp: "due" })).items, [decision]);
    assert.deepEqual(jsonOf(await call("ops_get", { what: "decisions", id: "d1" })), decision);
    const { tools } = await listAll();
    const list = tools.find((item) => item.name === "ops_list");
    assert.match(list?.description ?? "", /followUp "due"/);
    assert.ok("followUp" in (list?.inputSchema.properties ?? {}));
  });

  it("writes an outcome or resolves a decision only through the tools that need the person's approval", async () => {
    const { tools } = await listAll();
    const approved = ["ops_decision_resolve", "ops_decision_outcome"];
    for (const tool of tools.filter((item) => item.name.startsWith("ops_") && !approved.includes(item.name))) assert.doesNotMatch(tool.name, /outcome|resolve|follow/);
    const writers = tools.filter((tool) => Object.keys(tool.inputSchema.properties ?? {}).some((key) => ["outcome", "followUpInDays"].includes(key)));
    assert.deepEqual(writers.map((tool) => tool.name).sort(), [...approved].sort());
    for (const tool of writers) assert.ok(tool.inputSchema.required.includes("approval"), tool.name);
  });

  it("tells the model what a decision action is, returns it as the Hub stores it and offers no tool that runs one", async () => {
    const big = { id: "d9", status: "open", question: "Investigate the drop now or wait?", options: ["Investigate now", "Wait"], actions: Array.from({ length: 5 }, (_, index) => ({ option: `Option ${index}`, kind: "delegate", workspace: "w", title: "t", prompt: `${index}`.repeat(20_000) })), actionRun: { option: "Option 0", kind: "delegate", status: "running", startedAt: 1, finishedAt: null, agentRunId: null, reportId: null, taskId: "t1", error: null } };
    route("GET", "/decisions/d9", { json: big });
    const answer = textOf(await call("ops_get", { what: "decisions", id: "d9" }));
    assert.ok(answer.length <= 45_000, `${answer.length}`);
    const parsed = JSON.parse(answer) as { actionRun: { status: string }; actions: unknown[] };
    assert.equal(parsed.actionRun.status, "running");
    assert.equal(parsed.actions.length, 5);
    for (const action of parsed.actions as { prompt: string; truncated: boolean }[]) {
      assert.equal(action.truncated, true);
      assert.match(action.prompt, /\.\.\.\[truncated \d+ characters\]$/);
    }
    route("GET", "/decisions/d7", { json: { id: "d7", status: "open", question: "q", actions: [{ option: "A", kind: "delegate", workspace: "w", title: "t", prompt: "short prompt", truncated: false, digest: "d" }, { option: "B", kind: "investigate", agentId: "a", question: "short question", truncated: false, digest: "e" }] } });
    const small = JSON.parse(textOf(await call("ops_get", { what: "decisions", id: "d7" }))) as { actions: { prompt?: string; question?: string; truncated: boolean }[] };
    assert.deepEqual(small.actions.map((action) => action.truncated), [false, false]);
    assert.deepEqual([small.actions[0]?.prompt, small.actions[1]?.question], ["short prompt", "short question"]);
    const listed = { id: "d8", status: "open", question: "q", actions: [{ option: "Wait", kind: "investigate", agentId: "a1", question: "x".repeat(300), truncated: false }], actionRun: null };
    route("GET", "/decisions", { json: [listed] });
    assert.deepEqual(jsonOf<{ items: unknown[] }>(await call("ops_list", { what: "decisions" })).items, [listed]);
    const { tools } = await listAll();
    assert.match(tools.find((item) => item.name === "ops_list")?.description ?? "", /actions .*actionRun .*Only a person starts an action, from the Hub app: no tool does/);
    const getText = tools.find((item) => item.name === "ops_get")?.description ?? "";
    assert.match(getText, /no tool can run or change the actions/);
    assert.match(getText, /long action text may be cut and then says truncated true: the Hub app shows the full text before anything runs/);
    assert.doesNotMatch(getText, /in full text/);
    const keys = tools.flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));
    assert.ok(!keys.some((key) => /runAction|actionOption|actionRun|expectedUpdatedAt/.test(key)));
    assert.ok(!tools.some((tool) => /run_?action|start_?action/i.test(tool.name)));
  });
});

describe("the run origin and the action history of a decision", () => {
  const run = (index: number, error: string | null) => ({ option: index % 2 === 0 ? null : "Wait", origin: index % 2 === 0 ? "owner" : "option", kind: "investigate", status: "failed", startedAt: index, finishedAt: index + 1, agentRunId: `run-${index}`, reportId: null, taskId: null, error });

  it("shows origin and actionHistory in a single decision and cuts a long error like other texts", async () => {
    const history = [run(4, "e".repeat(5_000)), run(3, "short"), run(2, null), run(1, null), run(0, null)];
    route("GET", "/decisions/d5", { json: { id: "d5", status: "open", question: "q", actions: [], actionRun: history[0], actionHistory: history } });
    const parsed = JSON.parse(textOf(await call("ops_get", { what: "decisions", id: "d5" }))) as { actionRun: { origin: string; error: string }; actionHistory: { origin: string; error: string | null }[] };
    assert.equal(parsed.actionRun.origin, "owner");
    assert.equal(parsed.actionRun.error, `${"e".repeat(1000)}...[truncated 4000 characters]`);
    assert.deepEqual(parsed.actionHistory.map((item) => item.origin), ["owner", "option", "owner", "option", "owner"]);
    assert.ok(parsed.actionHistory[0]?.error?.endsWith("...[truncated 4000 characters]"));
    assert.equal(parsed.actionHistory[1]?.error, "short");
  });

  it("cuts long errors harder in a list, leaves short ones and rows without runs alone", async () => {
    const listed = { id: "d6", status: "open", question: "q", actions: [], actionRun: run(2, "x".repeat(800)), actionHistory: [run(2, "x".repeat(800)), run(1, "ok")] };
    const plain = { id: "d7", status: "open", question: "q", actions: [], actionRun: null };
    route("GET", "/decisions", { json: [listed, plain] });
    const items = jsonOf<{ items: { actionRun: { error: string } | null; actionHistory?: { error: string }[] }[] }>(await call("ops_list", { what: "decisions" })).items;
    assert.equal(items[0]?.actionRun?.error, `${"x".repeat(300)}...[truncated 500 characters]`);
    assert.ok(items[0]?.actionHistory?.[0]?.error.endsWith("...[truncated 500 characters]"));
    assert.equal(items[0]?.actionHistory?.[1]?.error, "ok");
    assert.deepEqual(items[1], plain);
  });

  it("shows done and attempts in ops_get and ops_list with the long texts cut and only the approved outcome tool to write them", async () => {
    const attempt = (index: number, text: string) => ({ at: index, chosenOption: "Wait", resolution: text, outcome: text, actionKind: "investigate", actionStatus: "completed" });
    const attempts = [attempt(3, "z".repeat(5_000)), attempt(2, "short"), attempt(1, "w".repeat(400))];
    route("GET", "/decisions/d11", { json: { id: "d11", status: "open", question: "q", actions: [], actionRun: null, actionHistory: [], done: false, attempts } });
    const got = JSON.parse(textOf(await call("ops_get", { what: "decisions", id: "d11" }))) as { done: boolean; attempts: { outcome: string; resolution: string }[] };
    assert.equal(got.done, false);
    assert.equal(got.attempts[0]?.outcome, `${"z".repeat(1000)}...[truncated 4000 characters]`);
    assert.equal(got.attempts[1]?.outcome, "short");
    route("GET", "/decisions", { json: [{ id: "d12", status: "open", question: "q", actions: [], actionRun: null, done: true, attempts }, { id: "d13", status: "open", question: "q" }] });
    const items = jsonOf<{ items: { done?: boolean; attempts?: { outcome: string }[] }[] }>(await call("ops_list", { what: "decisions" })).items;
    assert.equal(items[0]?.done, true);
    assert.equal(items[0]?.attempts?.[0]?.outcome, `${"z".repeat(300)}...[truncated 4700 characters]`);
    assert.equal(items[0]?.attempts?.[2]?.outcome, `${"w".repeat(300)}...[truncated 100 characters]`);
    assert.deepEqual(items[1], { id: "d13", status: "open", question: "q" });
    const { tools } = await listAll();
    const keys = tools.filter((tool) => tool.name.startsWith("ops_") && tool.name !== "ops_decision_outcome").flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));
    assert.ok(!keys.some((key) => ["worked", "done", "attempts"].includes(key)));
    assert.deepEqual(tools.find((tool) => tool.name === "ops_decision_outcome")?.inputSchema.required, ["id", "outcome", "approval"]);
    assert.match(tools.find((item) => item.name === "ops_list")?.description ?? "", /done \(a person judged that it worked\) and attempts/);
  });

  it("shows the summary of an action run in ops_get and ops_list within the caps", async () => {
    const run = (summary: string) => ({ option: null, origin: "owner", kind: "investigate", status: "completed", startedAt: 1, finishedAt: 2, agentRunId: "r", agentId: "a1", reportId: "rep", taskId: null, summary, error: null });
    route("GET", "/decisions/d21", { json: { id: "d21", status: "open", question: "q", actions: [], actionRun: run("s".repeat(600)), actionHistory: [] } });
    const got = JSON.parse(textOf(await call("ops_get", { what: "decisions", id: "d21" }))) as { actionRun: { summary: string } };
    assert.equal(got.actionRun.summary, "s".repeat(600));
    route("GET", "/decisions", { json: [{ id: "d22", status: "open", question: "q", actions: [], actionRun: run("s".repeat(600)) }, { id: "d23", status: "open", question: "q", actions: [], actionRun: run("short") }] });
    const items = jsonOf<{ items: { actionRun: { summary: string } }[] }>(await call("ops_list", { what: "decisions" })).items;
    assert.equal(items[0]?.actionRun.summary, `${"s".repeat(300)}...[truncated 300 characters]`);
    assert.equal(items[1]?.actionRun.summary, "short");
  });

  it("tells the model about origin and history and offers no tool that can start an action", async () => {
    const { tools } = await listAll();
    const listText = tools.find((item) => item.name === "ops_list")?.description ?? "";
    for (const word of ["origin \"option\"", "\"owner\" when the person started it", "actionHistory (the last 5 runs, newest first"]) assert.ok(listText.includes(word), word);
    assert.ok((tools.find((item) => item.name === "ops_get")?.description ?? "").includes("actionHistory (the last 5 runs, newest first"));
    const keys = tools.filter((tool) => tool.name.startsWith("ops_") && tool.name !== "ops_decision_resolve").flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));
    assert.ok(!keys.some((key) => ["resolve", "chosenOption", "resolution", "kind"].includes(key)));
    assert.ok(!Object.keys(tools.find((tool) => tool.name === "ops_decision_resolve")?.inputSchema.properties ?? {}).some((key) => /action|kind/i.test(key)));
  });
});

describe("ops_reports and ops_get reports", () => {
  const stored = {
    id: "r1",
    agentId: "a1",
    title: "Weekly",
    periodFrom: "2026-03-01",
    periodTo: "2026-03-31",
    createdAt: 5,
    readAt: null,
    body: "x".repeat(120_000),
    structured: { title: "Weekly", period: { from: null, to: null }, summary: "s".repeat(2_000), facts: [{ text: "f", source: "src", period: null }], gaps: ["g"], hypotheses: [], recommendations: ["do it"], decisions: [], sourcesUsed: [] },
  };

  it("ops_reports lists the latest reports with the agent name and a cut summary", async () => {
    route("GET", "/reports?limit=5", { json: [stored, { ...stored, id: "r2", agentId: "gone", structured: null, readAt: 9 }] });
    route("GET", "/agents", { json: [{ id: "a1", name: "Analyst", config: {} }] });
    const answer = jsonOf<{ total: number; items: { id: string; agentName: string; summary: string | null; read: boolean; period: unknown }[]; hint: string }>(await call("ops_reports"));
    assert.equal(answer.total, 2);
    assert.deepEqual(answer.items.map((item) => [item.id, item.agentName, item.read]), [["r1", "Analyst", false], ["r2", "gone", true]]);
    assert.equal(answer.items[0]?.summary?.length, 1_503);
    assert.equal(answer.items[1]?.summary, null);
    assert.deepEqual(answer.items[0]?.period, { from: "2026-03-01", to: "2026-03-31" });
    assert.match(answer.hint, /ops_get/);
    assert.ok(!JSON.stringify(answer).includes("xxxx"));
  });

  it("ops_reports forwards the filters and bounds the limit", async () => {
    route("GET", "/reports?agentId=a1&projectId=shop&limit=20", { json: [] });
    route("GET", "/agents", { json: [] });
    assert.equal(jsonOf<{ total: number }>(await call("ops_reports", { agentId: "a1", projectId: "shop", limit: 500 })).total, 0);
    route("GET", "/reports?limit=5", { json: [] });
    assert.equal(jsonOf<{ total: number }>(await call("ops_reports", { limit: 0.4 })).total, 0);
  });

  it("ops_get on a report keeps the structured parts, pages the body under the output cap and accepts the singular", async () => {
    route("GET", "/reports/r1", { json: stored });
    const first = jsonOf<{ body: string; structured: { facts: unknown[]; gaps: string[]; recommendations: string[] }; nextCursor: string; note: string; bodyChars: number }>(await call("ops_get", { what: "report", id: "r1" }));
    assert.deepEqual(first.structured.facts, stored.structured.facts);
    assert.deepEqual(first.structured.gaps, ["g"]);
    assert.equal(first.bodyChars, 120_000);
    assert.ok(JSON.stringify(first).length <= 45_000);
    assert.match(first.note, /call ops_get again with cursor/);
    let cursor: string | null = first.nextCursor;
    let total = first.body.length;
    for (let guard = 0; guard < 10 && cursor !== null; guard += 1) {
      const part: ToolResult = await call("ops_get", { what: "reports", id: "r1", cursor });
      const next = jsonOf<{ body: string; nextCursor: string | null; structured?: unknown }>(part);
      assert.equal(next.structured, undefined);
      total += next.body.length;
      cursor = next.nextCursor;
    }
    assert.equal(cursor, null);
    assert.equal(total, 120_000);
  });

  it("ops_get on a short report is returned whole, a tail starts where asked and a bad cursor is refused", async () => {
    route("GET", "/reports/r3", { json: { ...stored, id: "r3", body: "short" } });
    const whole = jsonOf<{ body: string; nextCursor: string | null; note?: string }>(await call("ops_get", { what: "reports", id: "r3" }));
    assert.deepEqual([whole.body, whole.nextCursor, whole.note], ["short", null, undefined]);
    assert.equal(textOf(await call("ops_get", { what: "reports", id: "r3", cursor: "abc" })), "cursor must be the nextCursor value of a previous call");
    assert.equal(textOf(await call("ops_get", { what: "reports", id: "r3", cursor: "999" })), "cursor must be the nextCursor value of a previous call");
    route("GET", "/reports/r4", { json: { ...stored, id: "r4", body: "abcdef" } });
    const tail = jsonOf<{ body: string; nextCursor: string | null; structured?: unknown }>(await call("ops_get", { what: "reports", id: "r4", cursor: "2" }));
    assert.deepEqual([tail.body, tail.nextCursor, tail.structured], ["cdef", null, undefined]);
    route("GET", "/reports/r5", { json: { id: "r5" } });
    assert.deepEqual(jsonOf(await call("ops_get", { what: "reports", id: "r5" })), { id: "r5" });
  });
});

describe("ops_agent_ask", () => {
  it("forwards the question, says it starts a run and returns the run id", async () => {
    route("POST", "/agents/a1/ask", { status: 202, json: { run: { id: "run-9", status: "waiting" } } });
    const answer = jsonOf<{ runId: string; status: string; hint: string }>(await call("ops_agent_ask", { agentId: "a1", question: "Why did sign-ups fall?", projectId: "p1" }));
    assert.deepEqual([answer.runId, answer.status], ["run-9", "waiting"]);
    assert.match(answer.hint, /costs like any run/);
    assert.deepEqual(opsRequests().map((entry) => entry.body), [{ question: "Why did sign-ups fall?", projectId: "p1" }]);
    const { tools } = await listAll();
    const tool = tools.find((item) => item.name === "ops_agent_ask");
    assert.match(tool?.description ?? "", /starts a run of that agent, so it costs like any run/);
    assert.match(tool?.description ?? "", /Prefer ops_briefing and ops_reports first/);
    assert.equal(tool?.annotations?.readOnlyHint, false);
  });

  it("requires the agent and the question and returns refusals with their code", async () => {
    assert.equal(textOf(await call("ops_agent_ask", { question: "q" })), "agentId is required");
    assert.equal(textOf(await call("ops_agent_ask", { agentId: "a1" })), "question is required");
    route("POST", "/agents/a1/ask", { status: 409, json: { error: "operations are paused", code: "paused" } });
    assert.equal(textOf(await call("ops_agent_ask", { agentId: "a1", question: "q" })), "operations are paused (code: paused)");
    route("POST", "/agents/a2/ask", { status: 202, json: {} });
    assert.equal(jsonOf<{ runId: unknown }>(await call("ops_agent_ask", { agentId: "a2", question: "q" })).runId, null);
  });
});

describe("hub_brain_today operations block", () => {
  const TODAY = "/delegation/brain/today";
  const cannedToday = (): void => void canned.set(`GET ${TODAY}`, { json: { diary: "d" } });
  const briefing = {
    counts: { criticalAlerts: 5, openDecisions: 7, overdueDecisions: 2 },
    critical: Array.from({ length: 5 }, (_, index) => ({ title: `Critical ${index} ${"t".repeat(200)}`, agentName: "Watcher", createdAt: index })),
    reports: [{ agentName: "Weekly summary", title: "Weekly 12", createdAt: 9, summary: "s".repeat(2_000), body: "b".repeat(12_000) }],
    projects: [{ id: "p", keyMetrics: new Array(50).fill({ big: "x".repeat(100) }) }],
  };

  it("adds a small operations block with the criticals, decision counts and the latest summary while the plugin is on", async () => {
    cannedToday();
    route("GET", "/briefing", { json: briefing });
    const today = jsonOf<{ diary: string; operations: { critical: { title: string }[]; overdueDecisions: number; openDecisions: number; latestSummary: { agentName: string; summary: string }; hint: string } }>(await call("hub_brain_today"));
    assert.equal(today.diary, "d");
    assert.equal(today.operations.critical.length, 3);
    assert.equal(today.operations.critical[0]?.title.length, 83);
    assert.deepEqual([today.operations.overdueDecisions, today.operations.openDecisions], [2, 7]);
    assert.equal(today.operations.latestSummary.agentName, "Weekly summary");
    assert.equal(today.operations.latestSummary.summary.length, 403);
    assert.equal(today.operations.hint, "call ops_briefing for the full picture");
    assert.ok(JSON.stringify(today.operations).length < 1_500);
  });

  it("fills sensible defaults when the briefing has no counts or reports", async () => {
    cannedToday();
    route("GET", "/briefing", { json: {} });
    const today = jsonOf<{ operations: { critical: unknown[]; overdueDecisions: number; openDecisions: number; latestSummary: unknown } }>(await call("hub_brain_today"));
    assert.deepEqual([today.operations.critical, today.operations.overdueDecisions, today.operations.openDecisions, today.operations.latestSummary], [[], 0, 0, null]);
  });

  it("leaves the answer untouched when the plugin is off, when Operations errors or answers something odd", async () => {
    cannedToday();
    route("GET", "/briefing", { json: briefing });
    operationsOn = false;
    assert.deepEqual(jsonOf(await call("hub_brain_today")), { diary: "d" });
    assert.deepEqual(opsRequests(), []);
    operationsOn = true;
    route("GET", "/briefing", { status: 500, json: { error: "database is locked" } });
    const failed = await call("hub_brain_today");
    assert.equal(failed.isError, false);
    assert.deepEqual(jsonOf(failed), { diary: "d" });
    route("GET", "/briefing", { json: [1] });
    assert.deepEqual(jsonOf(await call("hub_brain_today")), { diary: "d" });
  });

  it("passes a today answer that is not an object through unchanged", async () => {
    canned.set(`GET ${TODAY}`, { json: ["a"] });
    assert.deepEqual(jsonOf<string[]>(await call("hub_brain_today")), ["a"]);
  });
});

describe("every Operations answer is compact, at most 45,000 characters and valid JSON", () => {
  const CAP = 45_000;
  const valid = (result: ToolResult): Record<string, unknown> => {
    const text = textOf(result);
    assert.ok(text.length <= CAP, `${text.length} characters`);
    assert.equal(text.includes("\n"), false, "compact JSON has no line breaks");
    return JSON.parse(text) as Record<string, unknown>;
  };

  it("emits compact JSON, not pretty-printed", async () => {
    route("GET", "/projects", { json: [{ id: "p1", name: "One" }] });
    assert.equal(textOf(await call("ops_list", { what: "projects" })), '{"what":"projects","total":1,"items":[{"id":"p1","name":"One"}]}');
  });

  it("shortens an oversized answer into valid JSON that says it was shortened, instead of cutting it mid-string", async () => {
    route("GET", "/briefing", { json: { generatedAt: 1, projects: Array.from({ length: 30 }, (_, index) => ({ id: `p${index}`, name: `Project ${index}`, keyMetrics: Array.from({ length: 6 }, (_, pin) => ({ label: `Pin ${pin}`, note: "n".repeat(500), unknown: "u".repeat(500) })) })) } });
    const answer = valid(await call("ops_briefing"));
    assert.ok(Array.isArray(answer.truncated));
    assert.equal(answer.generatedAt, 1);
  });

  it("answers an oversized item of any kind with valid JSON", async () => {
    route("GET", "/agents/a1", { json: { id: "a1", name: "Big", config: { objective: "o".repeat(30_000), instructions: "i".repeat(30_000), sources: ["s1"] }, revisions: [] } });
    const answer = valid(await call("ops_get", { what: "agents", id: "a1" }));
    assert.equal(answer.id, "a1");
    assert.ok(Array.isArray(answer.truncated));
    route("GET", "/chains/c1", { json: Array.from({ length: 3_000 }, (_, index) => ({ id: index, text: "x".repeat(40) })) });
    const wrapped = valid(await call("ops_get", { what: "chains", id: "c1" }));
    assert.ok(Array.isArray(wrapped.items) && Array.isArray(wrapped.truncated));
    route("GET", "/chains/c2", { json: { blob: Array.from({ length: 300 }, () => Array.from({ length: 300 }, (_, index) => `${index}`.repeat(40))) } });
    const hopeless = valid(await call("ops_get", { what: "chains", id: "c2" }));
    assert.ok(Array.isArray(hopeless.truncated));
  });

  it("pages ops_list by cursor so every item arrives, each page within the limit", async () => {
    const agents = Array.from({ length: 150 }, (_, index) => ({ id: `a${index}`, name: `Agent ${index}`, state: "active", config: { objective: "o".repeat(400), projects: ["p1"], sources: ["s1"], schedule: null, permissions: { level: "read", consults: [] } } }));
    route("GET", "/agents", { json: agents });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const answer = valid(await call("ops_list", { what: "agents", ...(cursor === undefined ? {} : { cursor }) })) as { total: number; items: { id: string }[]; nextCursor?: string };
      seen.push(...answer.items.map((item) => item.id));
      cursor = answer.nextCursor;
      if (cursor === undefined) break;
    }
    assert.equal(cursor, undefined);
    assert.deepEqual(seen, agents.map((agent) => agent.id));
    assert.equal(textOf(await call("ops_list", { what: "agents", cursor: "abc" })), "cursor must be the nextCursor value of a previous call");
  });

  it("pages a report with 200 facts: structured items by partsCursor and the body by cursor, nothing lost, every answer within the limit", async () => {
    const facts = Array.from({ length: 200 }, (_, index) => ({ text: `fact ${index} ${"t".repeat(400)}`, source: "src", period: null }));
    const report = { id: "r1", agentId: "a1", title: "Big", createdAt: 5, periodFrom: null, periodTo: null, readAt: null, body: "b".repeat(100_000), structured: { title: "Big", period: { from: null, to: null }, summary: "s".repeat(300), facts, gaps: ["g1", "g2"], hypotheses: [{ text: "h", confidence: "low" }], recommendations: ["r"], decisions: [], sourcesUsed: [] } };
    route("GET", "/reports/r1", { json: report });
    const first = valid(await call("ops_get", { what: "reports", id: "r1" })) as { summary: string; structured: { facts: unknown[] }; partsNextCursor: string | null; partsTotal: number; nextCursor: string | null; body: string; note: string };
    assert.equal(first.partsTotal, 204);
    assert.equal(first.summary.length, 300);
    assert.ok(first.structured.facts.length > 0 && first.structured.facts.length < 200);
    assert.notEqual(first.partsNextCursor, null);
    assert.notEqual(first.nextCursor, null);
    assert.match(first.note, /partsCursor "\d+"/);
    const grouped: Record<string, unknown[]> = {};
    const collect = (part: Record<string, unknown>) => {
      for (const [key, list] of Object.entries((part.structured ?? {}) as Record<string, unknown[]>)) grouped[key] = [...(grouped[key] ?? []), ...list];
    };
    collect(first);
    let parts = first.partsNextCursor;
    for (let guard = 0; guard < 20 && parts !== null; guard += 1) {
      const more = valid(await call("ops_get", { what: "reports", id: "r1", partsCursor: parts })) as { partsNextCursor: string | null; body: string; structured: Record<string, unknown[]> };
      assert.equal(more.body, "");
      collect(more);
      parts = more.partsNextCursor;
    }
    assert.equal(parts, null);
    assert.equal(grouped.facts?.length, 200);
    assert.deepEqual([grouped.gaps?.length, grouped.hypotheses?.length, grouped.recommendations?.length], [2, 1, 1]);
    let total = first.body.length;
    let cursor = first.nextCursor;
    for (let guard = 0; guard < 20 && cursor !== null; guard += 1) {
      const next = valid(await call("ops_get", { what: "reports", id: "r1", cursor })) as { body: string; nextCursor: string | null; structured?: unknown };
      assert.equal(next.structured, undefined);
      total += next.body.length;
      cursor = next.nextCursor;
    }
    assert.equal(total, 100_000);
  });

  it("refuses a bad partsCursor and cuts one oversized structured item instead of failing", async () => {
    route("GET", "/reports/r2", { json: { id: "r2", agentId: "a1", title: "T", body: "short", structured: { summary: "s", facts: [{ text: "x".repeat(100_000), source: "s", period: null }], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] } } });
    assert.equal(textOf(await call("ops_get", { what: "reports", id: "r2", partsCursor: "abc" })), "partsCursor must be the partsNextCursor value of a previous call");
    assert.equal(textOf(await call("ops_get", { what: "reports", id: "r2", partsCursor: "9" })), "partsCursor must be the partsNextCursor value of a previous call");
    const answer = valid(await call("ops_get", { what: "reports", id: "r2" })) as { structured: { facts: { text: string }[] }; body: string };
    assert.ok(answer.structured.facts[0]!.text.includes("[truncated"));
    assert.equal(answer.body, "short");
  });

  it("keeps the generic cut of 80,000 characters for tools that are not Operations tools", async () => {
    canned.set("GET /delegation/overview", { json: { text: "x".repeat(100_000) } });
    const result = await call("hub_overview");
    assert.ok(textOf(result).length < 80_100);
    assert.ok(textOf(result).endsWith("(truncated)"));
  });
});

describe("hub_brain_today block size and timeout", () => {
  const TODAY = "/delegation/brain/today";

  it("stays under 1,500 characters once serialized, however many quotes and long texts the briefing carries", async () => {
    canned.set(`GET ${TODAY}`, { json: { diary: "d" } });
    const quoted = '"""\\\\"""'.repeat(40);
    route("GET", "/briefing", { json: { counts: { overdueDecisions: 123, openDecisions: 456 }, critical: Array.from({ length: 5 }, () => ({ title: quoted, agentName: quoted, createdAt: 1 })), reports: [{ agentName: quoted, title: quoted, createdAt: 2, summary: quoted.repeat(20) }] } });
    const today = jsonOf<{ operations: Record<string, unknown> }>(await call("hub_brain_today"));
    assert.ok(JSON.stringify(today.operations).length < 1_500, String(JSON.stringify(today.operations).length));
    assert.equal(today.operations.hint, "call ops_briefing for the full picture");
  });

  it("is absent when the briefing does not answer within its own 2 second limit, and the rest of the answer still arrives", async () => {
    const proxy = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        if (req.url === "/delegation/plugins") {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify([{ id: "operations", name: "Operations", enabled: true, tools: pluginTools }]));
        } else if (req.url === TODAY) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ diary: "d" }));
        }
      });
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyAddress = proxy.address();
    const proxyPort = typeof proxyAddress === "object" && proxyAddress ? proxyAddress.port : 0;
    const startedAt = Date.now();
    const [reply] = await runMcp(`http://127.0.0.1:${proxyPort}`, [{ method: "tools/call", params: { name: "hub_brain_today", arguments: {} } }]);
    const result = reply?.result as unknown as ToolResult;
    assert.ok(Date.now() - startedAt < 8_000);
    assert.deepEqual(JSON.parse(textOf(result)), { diary: "d" });
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  });
});

describe("hub errors", () => {
  it("reports a plain 404 without a body and an unreachable hub", async () => {
    const plain = await call("ops_get", { what: "sources", id: "ghost" });
    assert.equal(plain.isError, true);
    assert.equal(textOf(plain), "HTTP 404");
    const closed = await freePort();
    const [reply] = await runMcp(`http://127.0.0.1:${closed}`, [{ method: "tools/call", params: { name: "ops_status", arguments: {} } }]);
    const result = reply?.result as unknown as ToolResult;
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^hub unreachable at http:\/\/127\.0\.0\.1:/);
  });

  it("refuses a successful answer that is not JSON", async () => {
    route("GET", "/setup-guide", { raw: "<html>" });
    const result = await call("ops_setup_guide");
    assert.equal(result.isError, true);
    assert.equal(textOf(result), "the hub answered with something that is not JSON");
  });

  it("keeps the existing hub tools working against a body that is not JSON", async () => {
    const [reply] = await runMcp(fakeUrl, [{ method: "tools/call", params: { name: "hub_overview", arguments: {} } }]);
    const result = reply?.result as unknown as ToolResult;
    assert.equal(result.isError, true);
    assert.equal(textOf(result), "HTTP 404");
  });
});

describe("dashboard tools for building a layout", () => {
  const viewOf = (extra: Record<string, unknown> = {}) => ({
    layout: { version: 1, pages: [{ id: "overview", title: "Overview", projectId: null, sections: [{ title: "Huge", widgets: Array.from({ length: 40 }, () => ({ type: "text", markdown: "m".repeat(3000) })) }] }] },
    source: "custom",
    updatedAt: 5,
    versions: Array.from({ length: 12 }, (_, index) => ({ id: `v${index}`, savedAt: index, note: `n${index}`, custom: index % 2 === 0 })),
    proposals: [{ id: "p1" }, { id: "p2" }],
    warnings: [{ path: "pages[0].x", reason: "r" }],
    ...extra,
  });

  it("saves a whole layout as the human PUT does and answers a compact summary with the warnings", async () => {
    route("PUT", "/dashboard", { json: viewOf() });
    const layout = { version: 1, pages: [{ id: "overview", title: "Overview", sections: [] }] };
    const answer = jsonOf<{ saved: boolean; source: string; pages: { id: string }[]; versions: unknown[]; pendingProposals: number; warnings: unknown[]; layout?: unknown }>(await call("ops_save_dashboard", { layout, note: "From a session" }));
    assert.equal(answer.saved, true);
    assert.deepEqual(answer.pages.map((page) => page.id), ["overview"]);
    assert.equal(answer.versions.length, 10);
    assert.equal(answer.pendingProposals, 2);
    assert.equal(answer.warnings.length, 1);
    assert.equal(answer.layout, undefined);
    const sent = opsRequests().find((entry) => entry.method === "PUT");
    assert.equal(sent?.path, `${OPS}/dashboard`);
    assert.deepEqual(sent?.body, { layout, note: "From a session" });
    assert.equal(sent?.mask, "1");
  });

  it("needs the layout, refuses other fields, returns validation errors unchanged and says an older Hub lacks the dashboard", async () => {
    assert.equal(textOf(await call("ops_save_dashboard", {})), "layout is required: send the whole layout object");
    assert.match(textOf(await call("ops_save_dashboard", { layout: { version: 1, pages: [] }, state: "x" })), /does not accept the field "state"/);
    route("PUT", "/dashboard", { status: 400, json: { error: "layout.pages must have at least one page" } });
    assert.match(textOf(await call("ops_save_dashboard", { layout: { version: 1, pages: [] } })), /layout\.pages must have at least one page\nFix the input and call again/);
    seen = [];
    canned = new Map();
    assert.equal(textOf(await call("ops_save_dashboard", { layout: { version: 1, pages: [] } })), "this Hub version does not have the dashboard yet");
  });

  it("lists what can be shown with the filters and keeps the answer within the cap", async () => {
    route("GET", "/dashboard/catalog?projectId=p1&sourceId=s1&metric=cost", { json: { collectedAt: 1, projects: [{ id: "p1", name: "Alpha", sources: [{ sourceId: "s1", sourceName: "Billing", metrics: [{ metric: "cost_billed", label: "Cost billed", unit: "USD", granularity: "month", lastPeriod: null, series: 1, dimensions: [] }] }] }], truncated: [], note: null } });
    const answer = jsonOf<{ projects: { sources: { metrics: { label: string }[] }[] }[] }>(await call("ops_dashboard_catalog", { projectId: "p1", sourceId: "s1", metric: "cost" }));
    assert.equal(answer.projects[0]?.sources[0]?.metrics[0]?.label, "Cost billed");
    route("GET", "/dashboard/catalog", { json: { collectedAt: 1, projects: Array.from({ length: 400 }, (_, index) => ({ id: `p${index}`, name: "n".repeat(300), sources: [] })), truncated: [], note: null } });
    assert.ok(textOf(await call("ops_dashboard_catalog")).length <= 45_000);
  });

  it("lists the versions and reverts to one", async () => {
    route("GET", "/dashboard", { json: viewOf() });
    const listed = jsonOf<{ versions: { id: string; custom: boolean }[]; source: string }>(await call("ops_dashboard_versions"));
    assert.equal(listed.source, "custom");
    assert.deepEqual(listed.versions.slice(0, 2).map((version) => [version.id, version.custom]), [["v0", true], ["v1", false]]);
    route("POST", "/dashboard/revert", { json: viewOf({ source: "default" }) });
    const reverted = jsonOf<{ source: string }>(await call("ops_dashboard_revert", { versionId: "v3" }));
    assert.equal(reverted.source, "default");
    assert.deepEqual(opsRequests().find((entry) => entry.method === "POST")?.body, { versionId: "v3" });
    assert.equal(textOf(await call("ops_dashboard_revert", {})), "versionId is required");
    route("POST", "/dashboard/revert", { status: 404, json: { error: "version not found" } });
    assert.equal(textOf(await call("ops_dashboard_revert", { versionId: "ghost" })), "version not found");
  });

  it("describes the layout tools, marks reads as read-only and nothing as destructive", async () => {
    const { tools } = await listAll();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    assert.equal(byName.get("ops_dashboard_catalog")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("ops_dashboard_versions")?.annotations?.readOnlyHint, true);
    for (const name of ["ops_save_dashboard", "ops_dashboard_revert"]) {
      assert.equal(byName.get(name)?.annotations?.readOnlyHint, false, name);
      assert.equal(byName.get(name)?.annotations?.destructiveHint, false, name);
    }
    const save = byName.get("ops_save_dashboard")?.description ?? "";
    for (const word of ["allocation", "new version", "warnings", "ops_dashboard_catalog", "kpi", "shared", "general", "rates", "currency", "carry", "explicit one", "left out", "without double counting"]) assert.ok(save.includes(word), word);
    assert.deepEqual(byName.get("ops_save_dashboard")?.inputSchema.required, ["layout"]);
    assert.deepEqual(byName.get("ops_dashboard_revert")?.inputSchema.required, ["versionId"]);
  });

  it("shows one complete pin example with a limit, a watch and maxMetric on ops_save_project", async () => {
    const { tools } = await listAll();
    const description = tools.find((tool) => tool.name === "ops_save_project")?.description ?? "";
    const example = description.slice(description.indexOf("Complete example"));
    assert.match(example, /"limits": \{ "criticalMin": 10, "min": 50 \}/);
    assert.match(example, /"watch": \{ "changePct": 30, "direction": "down", "minBase": 20 \}/);
    assert.match(example, /"maxMetric": \{ "sourceId": "<source id>", "metric": "hosting_budget" \}/);
    const json = example.slice(example.indexOf('{ "id"'), example.lastIndexOf("}") + 1);
    assert.doesNotThrow(() => JSON.parse(json.replaceAll("<project id>", "p").replaceAll("<source id>", "s")));
  });

  it("explains on ops_save_source what collect mode needs and what tools-only mode gives", async () => {
    const { tools } = await listAll();
    const description = tools.find((tool) => tool.name === "ops_save_source")?.description ?? "";
    for (const word of ["Tools-only mode", "nothing is collected", "table file", "source_health", "source_snapshot", "contractVersion: 1", "revision", "stdio bridge", "*.metrics.csv", "Any third-party stdio MCP server"]) assert.ok(description.includes(word), word);
  });

  it("mentions the allocation and the freshness on the briefing and the dashboard tools", async () => {
    const { tools } = await listAll();
    const byName = new Map(tools.map((tool) => [tool.name, tool.description]));
    assert.match(byName.get("ops_briefing") ?? "", /allocation/);
    assert.match(byName.get("ops_briefing") ?? "", /freshness/);
    assert.match(byName.get("ops_dashboard") ?? "", /freshness/);
    assert.match(byName.get("ops_dashboard") ?? "", /allocation widget/);
    assert.match(byName.get("ops_dashboard") ?? "", /layout rates/);
    assert.match(byName.get("ops_briefing") ?? "", /fixed rates/);
  });
});

describe("approved actions", () => {
  const APPROVED = ["ops_decision_resolve", "ops_decision_outcome", "ops_alerts_mark_read"];
  const decision = { id: "d1", question: "Raise the budget?", options: ["Raise it", "Keep it"], status: "resolved", actions: [], approvals: [{ at: 1, tool: "ops_decision_resolve", text: "yes, raise it" }] };

  it("says in every description that only an explicit approval in the conversation allows the call", async () => {
    const { tools } = await listAll();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const name of APPROVED) {
      const tool = byName.get(name);
      assert.ok(tool, name);
      assert.match(tool.description, /only after the person explicitly approved this exact change in this conversation, naming the decision or alert/, name);
      assert.match(tool.description, /never on your own initiative/, name);
      assert.match(tool.description, /an empty approval is refused/, name);
      assert.ok(tool.inputSchema.required.includes("approval"), name);
      assert.equal(tool.annotations?.readOnlyHint, false, name);
      assert.equal(tool.annotations?.destructiveHint, false, name);
    }
    assert.match(byName.get("ops_decision_resolve")?.description ?? "", /never starts the action of an option \(investigate or delegate\): that stays in the Hub app/);
    assert.equal("runAction" in (byName.get("ops_decision_resolve")?.inputSchema.properties ?? {}), false);
    assert.match(byName.get("ops_get")?.description ?? "", /approvals/);
  });

  it("refuses a missing or blank approval without calling the Hub", async () => {
    for (const [name, args] of [
      ["ops_decision_resolve", { id: "d1", status: "resolved" }],
      ["ops_decision_outcome", { id: "d1", outcome: "Held", approval: "   " }],
      ["ops_alerts_mark_read", { ids: ["n1"], approval: 7 }],
    ] as const) {
      const result = await call(name, args);
      assert.equal(result.isError, true, name);
      assert.match(textOf(result), new RegExp(`^approval is required: quote the words in which the person approved this change. Never call ${name} on your own initiative.$`), name);
    }
    assert.deepEqual(opsRequests(), []);
  });

  it("refuses fields outside the tool, such as starting an action", async () => {
    const result = await call("ops_decision_resolve", { id: "d1", status: "resolved", chosenOption: "Raise it", runAction: true, approval: "yes" });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /does not accept the field "runAction"/);
    assert.match(textOf(await call("ops_decision_resolve", { id: "d1", status: "closed", approval: "yes" })), /status must be one of: resolved, acknowledged, snoozed, open/);
    assert.equal(textOf(await call("ops_decision_resolve", { status: "open", approval: "yes" })), "id is required");
    assert.match(textOf(await call("ops_decision_resolve", { id: "d1", status: "snoozed", snoozedUntil: "someday", approval: "yes" })), /snoozedUntil must be a timestamp/);
    assert.deepEqual(opsRequests(), []);
  });

  it("resolves with the chosen option written the way the app writes it and sends the approval", async () => {
    route("PATCH", "/decisions/d1", { json: decision });
    const answer = jsonOf<{ approvals: unknown[] }>(await call("ops_decision_resolve", { id: "d1", status: "resolved", chosenOption: "Raise it", resolution: " Cash allows it ", followUpInDays: 7, approval: " Yes, raise it " }));
    assert.equal(answer.approvals.length, 1);
    const [sent] = opsRequests();
    assert.equal(sent?.method, "PATCH");
    assert.equal(sent?.path, `${OPS}/decisions/d1`);
    assert.deepEqual(sent?.body, { status: "resolved", chosenOption: "Raise it", resolution: "Chosen: Raise it. Cash allows it", followUpInDays: 7, approval: { text: "Yes, raise it", tool: "ops_decision_resolve" } });
  });

  it("writes only the option, a plain note or a snooze time when that is all there is", async () => {
    route("PATCH", "/decisions/d1", { json: decision });
    await call("ops_decision_resolve", { id: "d1", status: "resolved", chosenOption: "Keep it", approval: "keep" });
    await call("ops_decision_resolve", { id: "d1", status: "resolved", resolution: "Handled by hand", approval: "ok" });
    await call("ops_decision_resolve", { id: "d1", status: "snoozed", snoozedUntil: "2027-01-02T00:00:00Z", approval: "snooze" });
    await call("ops_decision_resolve", { id: "d1", status: "snoozed", snoozedUntil: 1_800_000_000_000, approval: "snooze" });
    await call("ops_decision_resolve", { id: "d1", status: "acknowledged", resolution: "   ", approval: "ack" });
    assert.deepEqual(
      opsRequests().map((entry) => without(entry.body)),
      [
        { status: "resolved", chosenOption: "Keep it", resolution: "Chosen: Keep it" },
        { status: "resolved", resolution: "Handled by hand" },
        { status: "snoozed", snoozedUntil: Date.parse("2027-01-02T00:00:00Z") },
        { status: "snoozed", snoozedUntil: 1_800_000_000_000 },
        { status: "acknowledged" },
      ],
    );
  });

  it("passes the Hub's refusal of an option that is not one of the decision's options", async () => {
    route("PATCH", "/decisions/d1", { status: 400, json: { error: "chosenOption must be one of the options of the decision" } });
    const result = await call("ops_decision_resolve", { id: "d1", status: "resolved", chosenOption: "Raise it a lot", approval: "yes" });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^chosenOption must be one of the options of the decision\n/);
  });

  it("records an outcome as the app does: worked, did not work or only the result", async () => {
    route("PATCH", "/decisions/d1", { json: decision });
    await call("ops_decision_outcome", { id: "d1", outcome: " The budget held ", done: true, approval: "record it" });
    await call("ops_decision_outcome", { id: "d1", outcome: "Costs went up", done: false, approval: "record it" });
    await call("ops_decision_outcome", { id: "d1", outcome: "Too early", approval: "record it" });
    assert.deepEqual(
      opsRequests().map((entry) => entry.body),
      [
        { status: "resolved", outcome: "The budget held", worked: true, approval: { text: "record it", tool: "ops_decision_outcome" } },
        { status: "resolved", outcome: "Costs went up", worked: false, approval: { text: "record it", tool: "ops_decision_outcome" } },
        { status: "resolved", outcome: "Too early", approval: { text: "record it", tool: "ops_decision_outcome" } },
      ],
    );
    assert.match(textOf(await call("ops_decision_outcome", { id: "d1", approval: "ok" })), /^outcome is required/);
    assert.match(textOf(await call("ops_decision_outcome", { id: "d1", outcome: "x", done: "yes", approval: "ok" })), /^done must be true or false$/);
  });

  it("marks each alert read with the approval and reports the ones that failed", async () => {
    route("POST", "/notifications/n1/read", { json: { id: "n1", title: "Cost critical", severity: "critical", readAt: 5, body: "long body" } });
    route("POST", "/notifications/n2/read", { status: 404, json: { error: "notification not found" } });
    const answer = jsonOf<{ marked: unknown[]; failed: unknown[] }>(await call("ops_alerts_mark_read", { ids: ["n1", "n2", "n1"], approval: "archive both" }));
    assert.deepEqual(answer, { marked: [{ id: "n1", title: "Cost critical", severity: "critical", readAt: 5 }], failed: [{ id: "n2", error: "notification not found" }] });
    assert.deepEqual(
      opsRequests().map((entry) => [entry.method, entry.path, entry.body]),
      [
        ["POST", `${OPS}/notifications/n1/read`, { approval: { text: "archive both", tool: "ops_alerts_mark_read" } }],
        ["POST", `${OPS}/notifications/n2/read`, { approval: { text: "archive both", tool: "ops_alerts_mark_read" } }],
      ],
    );
  });

  it("fails when no alert could be marked and refuses empty or long id lists", async () => {
    route("POST", "/notifications/n2/read", { status: 404, json: { error: "notification not found" } });
    const none = await call("ops_alerts_mark_read", { ids: ["n2"], approval: "archive" });
    assert.equal(none.isError, true);
    assert.equal(textOf(none), "no alert was marked read: n2: notification not found");
    seen = [];
    for (const ids of [[], ["n1", ""], "n1", Array.from({ length: 21 }, (_, index) => `n${index}`)]) assert.equal((await call("ops_alerts_mark_read", { ids, approval: "archive" })).isError, true, JSON.stringify(ids));
    assert.deepEqual(opsRequests(), []);
  });
});

function without(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return body;
  const { approval: _approval, ...rest } = body as Record<string, unknown>;
  return rest;
}
