import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { AgentConfig, SourceCheck } from "../src/operations/types.js";
import type { SourceInput } from "../src/operations/validation.js";

const box = s1Sandbox("cch-ops-store-", { HUB_DELEGATION: "1" });

type Store = typeof import("../src/operations/store.js");
type Validation = typeof import("../src/operations/validation.js");
let store: Store;
let validation: Validation;
let dbHandle: import("better-sqlite3").Database;

before(async () => {
  store = await import("../src/operations/store.js");
  validation = await import("../src/operations/validation.js");
  dbHandle = (await import("../src/db.js")).db;
});

after(() => {
  dbHandle.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  dbHandle.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
});

const agentConfig = (extra: Record<string, unknown> = {}): AgentConfig => validation.parseAgentConfig({ objective: "Summarise the week", ...extra });
const pathSource = (name: string): SourceInput => validation.parseSourceInput({ name, config: { kind: "path", path: "/data/demo" } });

describe("operations tables", () => {
  it("creates every ops_ table", () => {
    const tables = (dbHandle.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ops_%' ORDER BY name`).all() as { name: string }[]).map((row) => row.name);
    assert.deepEqual(tables, ["ops_agent_revisions", "ops_agent_runs", "ops_agents", "ops_pin_states", "ops_projects", "ops_reports", "ops_settings", "ops_sources"]);
  });
});

describe("projects", () => {
  it("creates, lists, renames and deletes", () => {
    const created = store.createProject("Acme Retail");
    assert.equal(store.getProject(created.id)?.name, "Acme Retail");
    store.createProject("acme Logistics");
    assert.deepEqual(store.listProjects().map((project) => project.name), ["acme Logistics", "Acme Retail"]);
    assert.equal(store.updateProject(created.id, { name: "Acme Stores" }).name, "Acme Stores");
    store.deleteProject(created.id);
    assert.equal(store.getProject(created.id), null);
    assert.throws(() => store.deleteProject(created.id), /project not found/);
    assert.throws(() => store.updateProject("missing", { name: "x" }), /project not found/);
  });

  it("derives a unique ascii slug from the name and keeps it when the project is renamed", () => {
    const first = store.createProject("Ação Retail");
    const second = store.createProject("Acao retail");
    const third = store.createProject("***");
    assert.deepEqual([first.slug, second.slug, third.slug], ["acao-retail", "acao-retail-2", "project"]);
    assert.equal(store.updateProject(first.id, { name: "Totally Different" }).slug, "acao-retail");
    assert.equal(store.createProject("Acao retail").slug, "acao-retail-3");
    assert.equal(store.upsertProject(first.id, "Again").slug, "acao-retail");
  });

  it("updates the slug, rejects one held by another project and allows keeping its own", () => {
    const one = store.createProject("One");
    const two = store.createProject("Two");
    assert.equal(store.updateProject(two.id, { slug: "shop" }).slug, "shop");
    assert.equal(store.updateProject(two.id, { slug: "shop" }).slug, "shop");
    assert.equal(store.getProject(two.id)?.name, "Two");
    assert.throws(() => store.updateProject(one.id, { slug: "shop" }), /slug "shop" is already used by project "Two"/);
    assert.equal(store.getProject(one.id)?.slug, "one");
    assert.throws(() => store.upsertProject("p9", "Nine", "shop"), /already used/);
    assert.throws(() => store.updateProject("missing", { slug: "x" }), /project not found/);
  });

  it("never uses another project's id as a slug, ignoring case, when deriving or editing", () => {
    store.upsertProject("Acme", "Other thing", "other-thing");
    const derived = store.createProject("Acme");
    assert.equal(derived.slug, "acme-2");
    const own = store.upsertProject("Mine", "Mine", "mine");
    assert.throws(() => store.updateProject(own.id, { slug: "acme" }), /slug "acme" is the id of project "Other thing"/);
    assert.equal(store.updateProject("Acme", { slug: "acme" }).slug, "acme");
    assert.equal(store.getProject(own.id)?.slug, "mine");
  });

  it("backfills missing slugs by creation order and leaves existing slugs alone", () => {
    const insert = dbHandle.prepare(`INSERT INTO ops_projects (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`);
    insert.run("late", "Acme", null, 30, 30);
    insert.run("early", "Acme", null, 10, 10);
    insert.run("kept", "Acme Kept", "acme-2", 20, 20);
    insert.run("mid", "Acme", null, 20, 20);
    insert.run("ACME", "Zed", null, 40, 40);
    store.backfillProjectSlugs();
    const slugs = Object.fromEntries(store.listProjects().map((project) => [project.id, project.slug]));
    assert.deepEqual(slugs, { ACME: "zed", early: "acme-3", kept: "acme-2", mid: "acme-4", late: "acme-5" });
    store.backfillProjectSlugs();
    assert.deepEqual(Object.fromEntries(store.listProjects().map((project) => [project.id, project.slug])), slugs);
  });

  it("upserts by id", () => {
    store.upsertProject("p1", "One");
    store.upsertProject("p1", "Uno");
    assert.deepEqual(store.listProjects().map((project) => project.name), ["Uno"]);
  });
});

describe("sources", () => {
  it("creates a source as not-configured and round-trips its JSON columns", () => {
    const input = validation.parseSourceInput({
      name: "Demo source",
      projects: ["p1"],
      mode: "collect",
      config: { kind: "mcp", serverName: "demo-source", command: "node", args: ["a.js"], env: { REGION: "north" }, envFile: "/secrets/demo.env" },
    });
    const source = store.createSource(input);
    assert.equal(source.state, "not-configured");
    assert.equal(source.kind, "mcp");
    assert.equal(source.mode, "collect");
    assert.deepEqual(source.projects, ["p1"]);
    assert.deepEqual(source.config, input.config);
    assert.equal(source.lastCheck, null);
    assert.equal(source.archivedAt, null);
  });

  it("keeps state on a rename and resets it when the config changes", () => {
    const source = store.createSource(pathSource("Files"));
    const check: SourceCheck = { ok: true, connectionChecked: true, checkedAt: 1000, summary: "fine", tools: ["source_health"], health: null, problems: [] };
    const checked = store.recordSourceCheck(source.id, "ready", check);
    assert.equal(checked.state, "ready");
    assert.equal(checked.lastCheckAt, 1000);
    assert.deepEqual(checked.lastCheck, check);

    const renamed = store.updateSource(source.id, pathSource("Files renamed"));
    assert.equal(renamed.state, "ready");
    assert.equal(renamed.name, "Files renamed");
    assert.deepEqual(renamed.lastCheck, check);

    const moved = store.updateSource(source.id, validation.parseSourceInput({ name: "Files renamed", config: { kind: "path", path: "/data/other" } }));
    assert.equal(moved.state, "not-configured");
    assert.equal(moved.lastCheck, null);
    assert.equal(moved.lastCheckAt, null);
    assert.throws(() => store.updateSource("missing", pathSource("x")), /source not found/);
    assert.throws(() => store.recordSourceCheck("missing", "ready", check), /source not found/);
  });

  it("archives without deleting and hides archived rows by default", () => {
    const source = store.createSource(pathSource("Files"));
    store.createSource(pathSource("Other"));
    const archived = store.archiveSource(source.id);
    assert.notEqual(archived.archivedAt, null);
    assert.equal(store.listSources().length, 1);
    assert.equal(store.listSources({ includeArchived: true }).length, 2);
    assert.equal(store.getSource(source.id)?.name, "Files");
    assert.throws(() => store.archiveSource("missing"), /source not found/);
    assert.notEqual(store.updateSource(source.id, pathSource("Files")).archivedAt, null);
    assert.equal(store.updateSource(source.id, pathSource("Files"), true).archivedAt, null);
  });
});

describe("agents and revisions", () => {
  it("creates a draft agent with revision 1", () => {
    const agent = store.createAgent("Weekly review", agentConfig());
    assert.equal(agent.state, "draft");
    assert.equal(agent.currentRevision, 1);
    assert.equal(agent.routineId, null);
    assert.equal(agent.config.objective, "Summarise the week");
    assert.equal(agent.config.limits.maxTurns, 30);
    assert.equal(store.listRevisions(agent.id).length, 1);
  });

  it("adds revision N+1 only when the config changed and leaves the old revision untouched", () => {
    const agent = store.createAgent("Weekly review", agentConfig());
    const original = store.getRevision(agent.id, 1);

    const renamed = store.updateAgent(agent.id, { name: "Weekly digest" });
    assert.equal(renamed.revisionCreated, false);
    assert.equal(renamed.agent.currentRevision, 1);
    assert.equal(renamed.agent.name, "Weekly digest");

    const same = store.updateAgent(agent.id, { config: agentConfig() });
    assert.equal(same.revisionCreated, false);
    assert.equal(same.agent.currentRevision, 1);
    assert.equal(store.listRevisions(agent.id).length, 1);

    const changed = store.updateAgent(agent.id, { config: agentConfig({ objective: "Summarise the month" }) });
    assert.equal(changed.revisionCreated, true);
    assert.equal(changed.agent.currentRevision, 2);
    assert.equal(changed.agent.config.objective, "Summarise the month");
    assert.deepEqual(store.getRevision(agent.id, 1), original);
    assert.deepEqual(store.listRevisions(agent.id).map((revision) => revision.revision), [2, 1]);
    assert.equal(store.getRevision(agent.id, 9), null);

    const third = store.updateAgent(agent.id, { config: agentConfig({ objective: "Summarise the month", instructions: "Be short" }) });
    assert.equal(third.agent.currentRevision, 3);
    assert.throws(() => store.updateAgent("missing", { name: "x" }), /agent not found/);
  });

  it("changes state and routine link without touching revisions", () => {
    const agent = store.createAgent("A", agentConfig());
    assert.equal(store.setAgentState(agent.id, "active").state, "active");
    assert.equal(store.setAgentRoutine(agent.id, "routine-1").routineId, "routine-1");
    assert.equal(store.setAgentRoutine(agent.id, null).routineId, null);
    assert.equal(store.getAgent(agent.id)?.currentRevision, 1);
    assert.throws(() => store.setAgentRoutine("missing", null), /agent not found/);
    assert.equal(store.getAgent("missing"), null);
  });

  it("hides archived agents by default", () => {
    const keep = store.createAgent("Keep", agentConfig());
    const gone = store.createAgent("Gone", agentConfig());
    store.setAgentState(gone.id, "archived");
    assert.deepEqual(store.listAgents().map((agent) => agent.id), [keep.id]);
    assert.equal(store.listAgents({ includeArchived: true }).length, 2);
  });

  it("rejects a duplicate agent id without leaving a second row", () => {
    const agent = store.createAgent("A", agentConfig(), "fixed-id");
    assert.throws(() => store.createAgent("B", agentConfig(), agent.id));
    assert.equal(store.listAgents().length, 1);
    assert.equal(store.getAgent("fixed-id")?.name, "A");
  });
});

describe("reports", () => {
  it("stores, lists newest first, filters by agent and marks read once", () => {
    const first = store.createReport({ agentId: "a1", title: "One", body: "body one", periodFrom: "2026-01-01", periodTo: "2026-01-31", audience: "board" });
    const second = store.createReport({
      agentId: "a2",
      runId: "run-1",
      title: "Two",
      body: "body two",
      structured: { title: "Two", period: { from: null, to: null }, summary: "s", facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] },
    });
    assert.equal(first.readAt, null);
    assert.equal(first.periodFrom, "2026-01-01");
    assert.equal(first.audience, "board");
    assert.equal(first.structured, null);
    assert.equal(second.structured?.summary, "s");
    assert.equal(second.runId, "run-1");
    assert.deepEqual(store.listReports().map((report) => report.title), ["Two", "One"]);
    assert.deepEqual(store.listReports({ agentId: "a1" }).map((report) => report.title), ["One"]);
    assert.equal(store.listReports({ limit: 1 }).length, 1);
    assert.equal(store.listReports({ limit: 0 }).length, 2);
    assert.equal(store.listReports({ limit: 100000 }).length, 2);
    const read = store.markReportRead(first.id);
    assert.notEqual(read.readAt, null);
    assert.equal(store.markReportRead(first.id).readAt, read.readAt);
    assert.equal(store.getReport("missing"), null);
    assert.throws(() => store.markReportRead("missing"), /report not found/);
  });
});

describe("settings, audiences and overview", () => {
  it("defaults to not paused with empty limits and no audiences", () => {
    assert.equal(store.isPaused(), false);
    assert.deepEqual(store.getGlobalLimits(), { maxRunsPerDay: null, maxTokensPerDay: null });
    assert.deepEqual(store.getAudiences(), []);
  });

  it("persists paused, limits and audiences", () => {
    store.setPaused(true);
    assert.equal(store.isPaused(), true);
    store.setPaused(false);
    assert.equal(store.isPaused(), false);
    store.setGlobalLimits({ maxRunsPerDay: 5, maxTokensPerDay: null });
    assert.deepEqual(store.getGlobalLimits(), { maxRunsPerDay: 5, maxTokensPerDay: null });
    store.setAudiences([{ id: "board", name: "Board", description: "" }]);
    assert.deepEqual(store.getAudiences(), [{ id: "board", name: "Board", description: "" }]);
  });

  it("summarises counts, unread reports and the five most recent reports", () => {
    const source = store.createSource(pathSource("Files"));
    store.recordSourceCheck(source.id, "ready", { ok: true, connectionChecked: true, checkedAt: 1, summary: "", tools: [], health: null, problems: [] });
    store.createSource(pathSource("Other"));
    const active = store.createAgent("Active", agentConfig());
    store.setAgentState(active.id, "active");
    store.createAgent("Draft", agentConfig());
    for (let index = 0; index < 7; index += 1) store.createReport({ agentId: active.id, title: `R${index}`, body: "b" });
    const newest = store.listReports({ limit: 1 })[0];
    store.markReportRead(newest?.id ?? "");
    const overview = store.getOverview();
    assert.deepEqual(overview.counts, { agents: 2, activeAgents: 1, sources: 2, readySources: 1, unreadReports: 6 });
    assert.equal(overview.recentReports.length, 5);
    assert.equal(overview.recentReports[0]?.read, true);
    assert.equal(overview.recentReports[1]?.read, false);
    assert.deepEqual(overview.nextRuns, []);
    assert.equal(overview.paused, false);
  });
});
