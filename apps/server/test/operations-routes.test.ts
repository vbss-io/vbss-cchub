import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fixtures } from "./helpers.js";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";

const box = s2Sandbox("cch-ops-routes-", { HUB_DELEGATION: "1" });

const { db } = await import("../src/db.js");
const { onBroadcast } = await import("../src/sse.js");
const store = await import("../src/operations/store.js");

let hub: S2Hub;
const events: { event: string; data: unknown }[] = [];
const operationsEvents = (): number => events.filter((entry) => entry.event === "operations").length;

const BASE = "/delegation/operations";
const agentBody = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ name: "Weekly review", config: { objective: "Summarise the week", ...extra } });
const errorOf = (json: unknown): string => (json as { error: string }).error;
const loadPack = (): Record<string, unknown> => JSON.parse(readFileSync(join(fixtures, "operations", "pack-basic.json"), "utf8")) as Record<string, unknown>;

before(async () => {
  onBroadcast((event, data) => events.push({ event, data }));
  hub = await s2StartHub(box);
});

after(async () => {
  await hub.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  events.length = 0;
});

const setFeature = async (operations: boolean): Promise<void> => {
  const res = await hub.http("PUT", "/delegation/settings", { features: { operations } });
  assert.equal(res.status, 200, res.text);
};

const clearAll = (): void => {
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
};

describe("feature gate", () => {
  it("answers 404 on every operations route while the plugin is off", async () => {
    const plugins = await hub.http("GET", "/delegation/plugins");
    const entry = (plugins.json as { id: string; enabled: boolean }[]).find((plugin) => plugin.id === "operations");
    assert.deepEqual(entry && { id: entry.id, enabled: entry.enabled }, { id: "operations", enabled: false });
    for (const [method, path] of [["GET", "/overview"], ["GET", "/projects"], ["POST", "/agents"], ["GET", "/pack/export"], ["PUT", "/settings"]] as const) {
      const res = await hub.http(method, `${BASE}${path}`, method === "GET" ? undefined : {});
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.match(errorOf(res.json), /operations plugin is off/);
    }
  });

  it("keeps the delegation guard in front of the operations routes", async () => {
    await setFeature(true);
    const res = await hub.http("GET", `${BASE}/overview`, undefined, { origin: "http://evil.example" });
    assert.equal(res.status, 403);
  });

  it("starts answering once the feature is on and reports the plugin as enabled", async () => {
    await setFeature(true);
    const res = await hub.http("GET", `${BASE}/overview`);
    assert.equal(res.status, 200, res.text);
    const plugins = await hub.http("GET", "/delegation/plugins");
    assert.equal((plugins.json as { id: string; enabled: boolean }[]).find((plugin) => plugin.id === "operations")?.enabled, true);
  });
});

describe("projects", () => {
  before(() => setFeature(true));
  beforeEach(clearAll);

  it("creates, lists, renames and deletes with an SSE event per write", async () => {
    const created = await hub.http("POST", `${BASE}/projects`, { name: "Acme Retail" });
    assert.equal(created.status, 201, created.text);
    const project = created.json as { id: string; name: string };
    assert.equal(operationsEvents(), 1);
    assert.equal(typeof (events[0]?.data as { changedAt: number }).changedAt, "number");

    const list = await hub.http("GET", `${BASE}/projects`);
    assert.deepEqual((list.json as { name: string }[]).map((entry) => entry.name), ["Acme Retail"]);
    assert.equal(operationsEvents(), 1);

    const renamed = await hub.http("PUT", `${BASE}/projects/${project.id}`, { name: "Acme Stores" });
    assert.equal((renamed.json as { name: string }).name, "Acme Stores");
    const removed = await hub.http("DELETE", `${BASE}/projects/${project.id}`);
    assert.deepEqual(removed.json, { ok: true });
    assert.equal(operationsEvents(), 3);
  });

  it("returns the slug, edits it with or without a name and keeps it when the name changes", async () => {
    const created = (await hub.http("POST", `${BASE}/projects`, { name: "Acme Retail" })).json as { id: string; slug: string };
    assert.equal(created.slug, "acme-retail");
    const renamed = (await hub.http("PUT", `${BASE}/projects/${created.id}`, { name: "Acme Stores" })).json as { name: string; slug: string };
    assert.deepEqual([renamed.name, renamed.slug], ["Acme Stores", "acme-retail"]);
    const reslugged = await hub.http("PUT", `${BASE}/projects/${created.id}`, { slug: "stores" });
    assert.deepEqual([(reslugged.json as { name: string }).name, (reslugged.json as { slug: string }).slug], ["Acme Stores", "stores"]);
    const both = await hub.http("PUT", `${BASE}/projects/${created.id}`, { name: "Stores", slug: " shops " });
    assert.deepEqual([(both.json as { name: string }).name, (both.json as { slug: string }).slug], ["Stores", "shops"]);
    assert.equal(((await hub.http("GET", `${BASE}/projects`)).json as { slug: string }[])[0]?.slug, "shops");
  });

  it("rejects an invalid or taken slug with 400 and a clear message, without broadcasting", async () => {
    const one = (await hub.http("POST", `${BASE}/projects`, { name: "One" })).json as { id: string };
    await hub.http("POST", `${BASE}/projects`, { name: "Two" });
    events.length = 0;
    for (const slug of ["Bad Slug", "-x", "", 5, "a".repeat(41)]) {
      const res = await hub.http("PUT", `${BASE}/projects/${one.id}`, { slug });
      assert.equal(res.status, 400, String(slug));
      assert.match(errorOf(res.json), /slug must be 1-40 lowercase letters, digits or hyphens/);
    }
    const taken = await hub.http("PUT", `${BASE}/projects/${one.id}`, { slug: "two" });
    assert.equal(taken.status, 400);
    assert.match(errorOf(taken.json), /slug "two" is already used by project "Two"/);
    const two = ((await hub.http("GET", `${BASE}/projects`)).json as { id: string; name: string }[]).find((entry) => entry.name === "Two");
    const asId = await hub.http("PUT", `${BASE}/projects/${one.id}`, { slug: (two?.id ?? "").toLowerCase() });
    assert.equal(asId.status, 400);
    assert.match(errorOf(asId.json), /is the id of project "Two"/);
    assert.equal((await hub.http("PUT", `${BASE}/projects/${one.id}`, {})).status, 400);
    assert.equal((await hub.http("PUT", `${BASE}/projects/missing`, { slug: "x" })).status, 404);
    assert.equal(operationsEvents(), 0);
  });

  it("rejects a missing name with 400 and unknown ids with 404, without broadcasting", async () => {
    assert.equal((await hub.http("POST", `${BASE}/projects`, {})).status, 400);
    assert.equal((await hub.http("POST", `${BASE}/projects`)).status, 400);
    const notObject = await hub.http("POST", `${BASE}/projects`, [1]);
    assert.equal(notObject.status, 400);
    assert.match(errorOf(notObject.json), /body must be an object/);
    assert.equal((await hub.http("PUT", `${BASE}/projects/missing`, { name: "x" })).status, 404);
    assert.equal((await hub.http("DELETE", `${BASE}/projects/missing`)).status, 404);
    assert.equal(operationsEvents(), 0);
  });
});

describe("sources", () => {
  before(() => setFeature(true));
  beforeEach(clearAll);

  const mcpBody = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: "Demo source",
    projects: ["p1"],
    config: { kind: "mcp", serverName: "demo-source", command: "node", args: ["demo.js"], env: { REGION: "north" }, envFile: "/secrets/demo.env", ...extra },
  });

  it("creates a source, accepts envFile and fetches it back", async () => {
    const created = await hub.http("POST", `${BASE}/sources`, mcpBody());
    assert.equal(created.status, 201, created.text);
    const source = created.json as { id: string; state: string; kind: string; config: { envFile: string; env: Record<string, string> } };
    assert.equal(source.state, "not-configured");
    assert.equal(source.kind, "mcp");
    assert.equal(source.config.envFile, "/secrets/demo.env");
    assert.deepEqual(source.config.env, { REGION: "north" });
    assert.equal(operationsEvents(), 1);
    const fetched = await hub.http("GET", `${BASE}/sources/${source.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(((await hub.http("GET", `${BASE}/sources`)).json as unknown[]).length, 1);
  });

  it("rejects a secret in env with 400 and stores nothing", async () => {
    const res = await hub.http("POST", `${BASE}/sources`, mcpBody({ env: { API_TOKEN: "abc" } }));
    assert.equal(res.status, 400);
    assert.match(errorOf(res.json), /API_TOKEN looks like a secret/);
    assert.equal(store.listSources().length, 0);
    assert.equal(operationsEvents(), 0);
  });

  it("rejects secrets on update, in other env names and in args, leaving the source untouched", async () => {
    const created = (await hub.http("POST", `${BASE}/sources`, mcpBody())).json as { id: string };
    events.length = 0;
    for (const [patch, pattern] of [
      [{ env: { API_TOKEN: "abc" } }, /API_TOKEN looks like a secret/],
      [{ env: { GITHUB_PAT: "ghp_x" } }, /GITHUB_PAT looks like a secret/],
      [{ env: { AUTH_URL: "ghp_abcdefABCDEF1234567890" } }, /AUTH_URL looks like a GitHub token/],
      [{ args: ["--token=abc123"] }, /config\.args\[0\]/],
      [{ args: ["--password", "hunter2"] }, /config\.args\[1\]/],
    ] as [Record<string, unknown>, RegExp][]) {
      const res = await hub.http("PUT", `${BASE}/sources/${created.id}`, mcpBody(patch));
      assert.equal(res.status, 400, JSON.stringify(patch));
      assert.match(errorOf(res.json), pattern);
      assert.doesNotMatch(res.text, /ghp_abcdefABCDEF1234567890|abc123|hunter2/);
      const post = await hub.http("POST", `${BASE}/sources`, mcpBody(patch));
      assert.equal(post.status, 400, JSON.stringify(patch));
    }
    const stored = store.getSource(created.id);
    assert.deepEqual((stored?.config as { env: Record<string, string> }).env, { REGION: "north" });
    assert.equal(store.listSources().length, 1);
    assert.equal(operationsEvents(), 0);
  });

  const legacyConfig = {
    kind: "mcp",
    serverName: "legacy-source",
    command: "node",
    args: ["--token=abc123"],
    env: { API_TOKEN: "leaked-value", REGION: "north" },
    envFile: null,
  };

  const legacySource = (): string => {
    const created = store.createSource({ name: "Legacy", kind: "path", projects: [], config: { kind: "path", path: "/x" }, mode: "investigation" }, "legacy-source");
    db.prepare(`UPDATE ops_sources SET kind = 'mcp', config = ? WHERE id = ?`).run(JSON.stringify(legacyConfig), created.id);
    return created.id;
  };

  it("updates a source with legacy stored secrets when the config is not touched", async () => {
    const id = legacySource();
    const renamed = await hub.http("PUT", `${BASE}/sources/${id}`, { name: "Legacy renamed", mode: "collect" });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal((renamed.json as { name: string }).name, "Legacy renamed");
    assert.deepEqual((store.getSource(id)?.config as { env: Record<string, string> }).env, legacyConfig.env);
    const sameConfig = await hub.http("PUT", `${BASE}/sources/${id}`, { config: legacyConfig });
    assert.equal(sameConfig.status, 200, sameConfig.text);
  });

  it("checks only the config fields that change on a legacy source", async () => {
    const id = legacySource();
    const addedSecret = await hub.http("PUT", `${BASE}/sources/${id}`, { config: { ...legacyConfig, env: { ...legacyConfig.env, EXTRA: "https://u:pw9@h.test" } } });
    assert.equal(addedSecret.status, 400);
    assert.match(errorOf(addedSecret.json), /config\.env\.EXTRA carries a URL that contains a password/);
    assert.doesNotMatch(addedSecret.text, /pw9/);
    const newArg = await hub.http("PUT", `${BASE}/sources/${id}`, { config: { ...legacyConfig, args: ["--password=other"] } });
    assert.equal(newArg.status, 400);
    const cleaned = await hub.http("PUT", `${BASE}/sources/${id}`, { config: { ...legacyConfig, args: [], env: { REGION: "north" } } });
    assert.equal(cleaned.status, 200, cleaned.text);
  });

  it("validates names, kinds and modes", async () => {
    for (const body of [
      mcpBody({ serverName: "Bad_Name" }),
      { name: "", config: { kind: "path", path: "/x" } },
      { name: "A", config: { kind: "ftp" } },
      { name: "A", config: { kind: "path", path: "/x" }, mode: "weird" },
      { name: "A", kind: "mcp", config: { kind: "path", path: "/x" } },
      { name: "A", config: { kind: "mcp", serverName: "ok", command: "node", env: { A: 1 } } },
      { name: "A" },
    ]) {
      const res = await hub.http("POST", `${BASE}/sources`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  it("merges a partial update, resets the check when the config changes and archives on delete", async () => {
    const created = (await hub.http("POST", `${BASE}/sources`, { name: "Files", config: { kind: "path", path: "/data/a" } })).json as { id: string };
    store.recordSourceCheck(created.id, "ready", { ok: true, connectionChecked: true, checkedAt: 1, summary: "", tools: [], health: null, problems: [] });

    const renamed = await hub.http("PUT", `${BASE}/sources/${created.id}`, { name: "Files renamed" });
    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual({ name: (renamed.json as { name: string }).name, state: (renamed.json as { state: string }).state }, { name: "Files renamed", state: "ready" });

    const moved = await hub.http("PUT", `${BASE}/sources/${created.id}`, { config: { kind: "path", path: "/data/b" }, mode: "collect" });
    assert.equal((moved.json as { state: string }).state, "not-configured");
    assert.equal((moved.json as { mode: string }).mode, "collect");

    const switched = await hub.http("PUT", `${BASE}/sources/${created.id}`, { config: { kind: "workspace", workspace: "pilot", mcpServers: [] } });
    assert.equal((switched.json as { kind: string }).kind, "workspace");

    const archived = await hub.http("DELETE", `${BASE}/sources/${created.id}`);
    assert.equal(archived.status, 200);
    assert.notEqual((archived.json as { archivedAt: number | null }).archivedAt, null);
    assert.equal(((await hub.http("GET", `${BASE}/sources`)).json as unknown[]).length, 0);
    assert.equal(((await hub.http("GET", `${BASE}/sources?archived=1`)).json as unknown[]).length, 1);
  });

  it("answers 404 for unknown sources", async () => {
    assert.equal((await hub.http("GET", `${BASE}/sources/missing`)).status, 404);
    assert.equal((await hub.http("PUT", `${BASE}/sources/missing`, { name: "x" })).status, 404);
    assert.equal((await hub.http("DELETE", `${BASE}/sources/missing`)).status, 404);
  });
});

describe("agents", () => {
  before(() => setFeature(true));
  beforeEach(clearAll);

  it("creates a draft agent at revision 1 with defaults filled in", async () => {
    const res = await hub.http("POST", `${BASE}/agents`, agentBody());
    assert.equal(res.status, 201, res.text);
    const agent = res.json as { id: string; state: string; currentRevision: number; config: { limits: { maxTurns: number }; outputFormat: string }; revisions: unknown[] };
    assert.equal(agent.state, "draft");
    assert.equal(agent.currentRevision, 1);
    assert.equal(agent.config.limits.maxTurns, 30);
    assert.equal(agent.config.outputFormat, "markdown");
    assert.equal(agent.revisions.length, 1);
    assert.equal(operationsEvents(), 1);
    assert.equal(((await hub.http("GET", `${BASE}/agents`)).json as unknown[]).length, 1);
  });

  it("validates the body and the source references", async () => {
    for (const body of [
      {},
      { name: "A" },
      { name: "A", config: {} },
      { name: "A", config: { objective: "x", limits: { maxTurns: 0 } } },
      { name: "A", config: { objective: "x", limits: { maxDurationMin: 9999 } } },
      { name: "A", config: { objective: "x", limits: { maxTokensPerRun: -1 } } },
      { name: "A", config: { objective: "x", schedule: { kind: "daily", time: "99:99" } } },
      { name: "A", config: { objective: "x", sources: "demo" } },
      { name: "A", config: { objective: "x", sources: ["ghost"] } },
      { name: "A", config: { objective: "x", model: 3 } },
      { name: "A", config: { objective: "x", outputFormat: 3 } },
    ]) {
      const res = await hub.http("POST", `${BASE}/agents`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(store.listAgents().length, 0);
    assert.equal(operationsEvents(), 0);
  });

  it("links an existing source and refuses an archived one", async () => {
    const source = (await hub.http("POST", `${BASE}/sources`, { name: "Files", config: { kind: "path", path: "/x" } })).json as { id: string };
    const ok = await hub.http("POST", `${BASE}/agents`, agentBody({ sources: [source.id], schedule: { kind: "interval", everyHours: 6 }, limits: { maxRunsPerDay: 3 } }));
    assert.equal(ok.status, 201, ok.text);
    await hub.http("DELETE", `${BASE}/sources/${source.id}`);
    assert.equal((await hub.http("POST", `${BASE}/agents`, agentBody({ sources: [source.id] }))).status, 400);
  });

  it("edits create revision N+1 only when the config changed", async () => {
    const created = (await hub.http("POST", `${BASE}/agents`, agentBody())).json as { id: string };
    const url = `${BASE}/agents/${created.id}`;

    const renamed = await hub.http("PUT", url, { name: "Weekly digest" });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal((renamed.json as { currentRevision: number }).currentRevision, 1);
    assert.equal((renamed.json as { name: string }).name, "Weekly digest");

    const unchanged = await hub.http("PUT", url, { config: { objective: "Summarise the week" } });
    assert.equal((unchanged.json as { currentRevision: number }).currentRevision, 1);

    const changed = await hub.http("PUT", url, { config: { objective: "Summarise the month" } });
    const view = changed.json as { currentRevision: number; config: { objective: string }; revisions: { revision: number; config: { objective: string } }[] };
    assert.equal(view.currentRevision, 2);
    assert.equal(view.config.objective, "Summarise the month");
    assert.deepEqual(view.revisions.map((revision) => revision.revision), [2, 1]);
    assert.equal(view.revisions[1]?.config.objective, "Summarise the week");

    const detail = await hub.http("GET", url);
    assert.equal((detail.json as { revisions: unknown[] }).revisions.length, 2);
    assert.equal((await hub.http("PUT", url, { config: { objective: "" } })).status, 400);
    assert.equal((await hub.http("PUT", url, { name: "" })).status, 400);
    assert.equal((await hub.http("PUT", url, { config: { objective: "x", sources: ["ghost"] } })).status, 400);
  });

  it("changes state through the state route and rejects unknown states", async () => {
    const created = (await hub.http("POST", `${BASE}/agents`, agentBody())).json as { id: string };
    const url = `${BASE}/agents/${created.id}/state`;
    const active = await hub.http("POST", url, { state: "active" });
    assert.equal((active.json as { state: string }).state, "active");
    assert.equal((await hub.http("POST", url, { state: "sleeping" })).status, 400);
    assert.equal((await hub.http("POST", url, {})).status, 400);
    assert.equal((await hub.http("POST", url, { state: "archived" })).status, 200);
    assert.equal(((await hub.http("GET", `${BASE}/agents`)).json as unknown[]).length, 0);
    assert.equal(((await hub.http("GET", `${BASE}/agents?archived=1`)).json as unknown[]).length, 1);
  });

  it("answers 404 for unknown agents", async () => {
    assert.equal((await hub.http("GET", `${BASE}/agents/missing`)).status, 404);
    assert.equal((await hub.http("PUT", `${BASE}/agents/missing`, { name: "x" })).status, 404);
    assert.equal((await hub.http("POST", `${BASE}/agents/missing/state`, { state: "active" })).status, 404);
  });
});

describe("reports", () => {
  before(() => setFeature(true));
  beforeEach(clearAll);

  it("lists, filters, reads and marks reports as read", async () => {
    const one = store.createReport({ agentId: "a1", title: "One", body: "first" });
    store.createReport({ agentId: "a2", title: "Two", body: "second" });
    const all = await hub.http("GET", `${BASE}/reports`);
    assert.deepEqual((all.json as { title: string }[]).map((report) => report.title), ["Two", "One"]);
    assert.equal(((await hub.http("GET", `${BASE}/reports?agentId=a1`)).json as unknown[]).length, 1);
    assert.equal(((await hub.http("GET", `${BASE}/reports?limit=1`)).json as unknown[]).length, 1);
    assert.equal(((await hub.http("GET", `${BASE}/reports?limit=abc`)).json as unknown[]).length, 2);
    const detail = await hub.http("GET", `${BASE}/reports/${one.id}`);
    assert.equal((detail.json as { body: string }).body, "first");
    const read = await hub.http("POST", `${BASE}/reports/${one.id}/read`);
    assert.notEqual((read.json as { readAt: number | null }).readAt, null);
    assert.equal(operationsEvents(), 1);
    assert.equal((await hub.http("GET", `${BASE}/reports/missing`)).status, 404);
    assert.equal((await hub.http("POST", `${BASE}/reports/missing/read`)).status, 404);
  });
});

describe("settings and overview", () => {
  before(() => setFeature(true));
  beforeEach(clearAll);

  it("reads defaults and persists paused and limits", async () => {
    assert.deepEqual((await hub.http("GET", `${BASE}/settings`)).json, { paused: false, limits: { maxRunsPerDay: null, maxTokensPerDay: null }, presetDirs: [], reportDir: null, reportGit: { commit: false, push: false } });
    const updated = await hub.http("PUT", `${BASE}/settings`, { paused: true, limits: { maxRunsPerDay: 4 } });
    assert.equal(updated.status, 200, updated.text);
    assert.deepEqual(updated.json, { paused: true, limits: { maxRunsPerDay: 4, maxTokensPerDay: null }, presetDirs: [], reportDir: null, reportGit: { commit: false, push: false } });
    const partial = await hub.http("PUT", `${BASE}/settings`, { limits: { maxTokensPerDay: 1000 } });
    assert.deepEqual(partial.json, { paused: true, limits: { maxRunsPerDay: 4, maxTokensPerDay: 1000 }, presetDirs: [], reportDir: null, reportGit: { commit: false, push: false } });
    const cleared = await hub.http("PUT", `${BASE}/settings`, { paused: false, limits: { maxRunsPerDay: null } });
    assert.deepEqual(cleared.json, { paused: false, limits: { maxRunsPerDay: null, maxTokensPerDay: 1000 }, presetDirs: [], reportDir: null, reportGit: { commit: false, push: false } });
    assert.equal(operationsEvents(), 3);
  });

  it("rejects invalid settings without writing", async () => {
    for (const body of [{ paused: "yes" }, { limits: "none" }, { limits: { maxRunsPerDay: 0 } }, { limits: { maxTokensPerDay: 1.5 } }]) {
      assert.equal((await hub.http("PUT", `${BASE}/settings`, body)).status, 400, JSON.stringify(body));
    }
    assert.equal(store.isPaused(), false);
    assert.equal(operationsEvents(), 0);
  });

  it("summarises the overview", async () => {
    const agent = (await hub.http("POST", `${BASE}/agents`, agentBody())).json as { id: string };
    await hub.http("POST", `${BASE}/agents/${agent.id}/state`, { state: "active" });
    await hub.http("POST", `${BASE}/sources`, { name: "Files", config: { kind: "path", path: "/x" } });
    store.createReport({ agentId: agent.id, title: "Weekly", body: "b" });
    const overview = (await hub.http("GET", `${BASE}/overview`)).json as {
      paused: boolean;
      counts: Record<string, number>;
      nextRuns: unknown[];
      recentReports: { title: string; read: boolean }[];
    };
    assert.equal(overview.paused, false);
    assert.deepEqual(overview.counts, { agents: 1, activeAgents: 1, sources: 1, readySources: 0, unreadReports: 1 });
    assert.deepEqual(overview.nextRuns, []);
    assert.deepEqual(overview.recentReports.map((report) => [report.title, report.read]), [["Weekly", false]]);
  });
});

describe("pack routes", () => {
  before(() => setFeature(true));
  beforeEach(clearAll);

  it("imports as a dry run by default, applies on request and exports it back", async () => {
    const dry = await hub.http("POST", `${BASE}/pack/import`, { pack: loadPack() });
    assert.equal(dry.status, 200, dry.text);
    assert.equal((dry.json as { dryRun: boolean }).dryRun, true);
    assert.deepEqual((dry.json as { plan: { agents: { create: string[] } } }).plan.agents.create, ["weekly-review"]);
    assert.equal(store.listAgents().length, 0);
    assert.equal(operationsEvents(), 0);

    const zone = (dry.json as { plan: { timezone: { current: string; next: string; changed: boolean } } }).plan.timezone;
    assert.equal(zone.next, "UTC");
    assert.equal(zone.changed, zone.current !== "UTC");
    const badZone = await hub.http("POST", `${BASE}/pack/import`, { pack: { ...loadPack(), timezone: "Mars/Olympus" } });
    assert.equal(badZone.status, 400);
    assert.match((badZone.json as { error: string }).error, /valid IANA time zone/);

    const applied = await hub.http("POST", `${BASE}/pack/import`, { pack: loadPack(), dryRun: false });
    assert.equal(applied.status, 200, applied.text);
    assert.equal((applied.json as { dryRun: boolean }).dryRun, false);
    assert.equal(operationsEvents(), 1);
    assert.equal(store.getAgent("weekly-review")?.state, "draft");

    const again = await hub.http("POST", `${BASE}/pack/import`, { pack: loadPack(), dryRun: false });
    assert.deepEqual((again.json as { plan: { agents: { unchanged: string[] } } }).plan.agents.unchanged, ["weekly-review"]);

    const exported = await hub.http("GET", `${BASE}/pack/export`);
    assert.equal(exported.status, 200);
    assert.equal((exported.json as { format: string }).format, "cchub-operations-pack");
    assert.deepEqual((exported.json as { agents: { id: string }[] }).agents.map((agent) => agent.id), ["weekly-review"]);
    assert.deepEqual((exported.json as { warnings: unknown[] }).warnings, []);
  });

  it("exports with warnings instead of failing when stored data holds a secret", async () => {
    await hub.http("POST", `${BASE}/pack/import`, { pack: loadPack(), dryRun: false });
    db.prepare(`UPDATE ops_sources SET config = ? WHERE id = 'demo-source'`).run(
      JSON.stringify({ kind: "mcp", serverName: "demo-source", command: "node", args: ["--token=abc999"], env: { API_TOKEN: "leaked-value" }, envFile: null }),
    );
    const exported = await hub.http("GET", `${BASE}/pack/export`);
    assert.equal(exported.status, 200, exported.text);
    const body = exported.json as { warnings: { source: string; location: string }[]; sources: { id: string; config: { env: Record<string, string>; args: string[] } }[] };
    assert.deepEqual(body.warnings.map((warning) => `${warning.source} ${warning.location}`).sort(), ["demo-source config.args[0]", "demo-source config.env.API_TOKEN"]);
    assert.doesNotMatch(exported.text, /leaked-value|abc999/);
    assert.deepEqual(body.sources.find((source) => source.id === "demo-source")?.config.env, { API_TOKEN: "" });
  });

  it("rejects invalid packs with 400", async () => {
    const secret = loadPack();
    ((secret.sources as { config: { env: Record<string, string> } }[])[0] as { config: { env: Record<string, string> } }).config.env.API_TOKEN = "abc";
    const ghost = loadPack();
    ((ghost.agents as { config: { sources: string[] } }[])[0] as { config: { sources: string[] } }).config.sources = ["ghost"];
    for (const body of [{}, { pack: "x" }, { pack: { format: "nope" } }, { pack: secret }, { pack: ghost }, { pack: loadPack(), dryRun: "no" }]) {
      const res = await hub.http("POST", `${BASE}/pack/import`, body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    }
    assert.equal(store.listAgents().length, 0);
    assert.equal(operationsEvents(), 0);
  });
});
