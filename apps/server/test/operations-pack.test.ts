import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fixtures } from "./helpers.js";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-pack-", { HUB_DELEGATION: "1" });

type Store = typeof import("../src/operations/store.js");
type Pack = typeof import("../src/operations/pack.js");
type Validation = typeof import("../src/operations/validation.js");
let store: Store;
let pack: Pack;
let validation: Validation;
let dbHandle: import("better-sqlite3").Database;

const loadPack = (): Record<string, unknown> => JSON.parse(readFileSync(join(fixtures, "operations", "pack-basic.json"), "utf8")) as Record<string, unknown>;
const edited = (change: (doc: Record<string, unknown>) => void): Record<string, unknown> => {
  const doc = loadPack();
  change(doc);
  return doc;
};
const agentsOf = (doc: Record<string, unknown>): Record<string, unknown>[] => doc.agents as Record<string, unknown>[];
const sourcesOf = (doc: Record<string, unknown>): Record<string, unknown>[] => doc.sources as Record<string, unknown>[];

before(async () => {
  store = await import("../src/operations/store.js");
  pack = await import("../src/operations/pack.js");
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

const counts = (bucket: { create: string[]; update: string[]; unchanged: string[] }): number[] => [bucket.create.length, bucket.update.length, bucket.unchanged.length];

describe("importPack dry run", () => {
  it("returns the plan and writes nothing", () => {
    const result = pack.importPack(loadPack(), { dryRun: true });
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.plan.projects.create, ["acme-retail"]);
    assert.deepEqual(result.plan.sources.create, ["demo-source", "demo-files"]);
    assert.deepEqual(result.plan.agents.create, ["weekly-review"]);
    assert.deepEqual(result.plan.audiences.create, ["board"]);
    assert.equal(store.listProjects().length, 0);
    assert.equal(store.listSources().length, 0);
    assert.equal(store.listAgents().length, 0);
    assert.deepEqual(store.getAudiences(), []);
  });
});

describe("importPack apply", () => {
  it("creates everything with agents as draft and sources as not-configured", () => {
    const result = pack.importPack(loadPack(), { dryRun: false });
    assert.equal(result.dryRun, false);
    assert.deepEqual(counts(result.plan.agents), [1, 0, 0]);
    const agent = store.getAgent("weekly-review");
    assert.equal(agent?.state, "draft");
    assert.equal(agent?.currentRevision, 1);
    assert.equal(agent?.config.limits.maxRunsPerDay, 2);
    assert.deepEqual(agent?.config.schedule, { kind: "daily", time: "08:00" });
    assert.equal(store.getSource("demo-source")?.state, "not-configured");
    assert.equal(store.getProject("acme-retail")?.name, "Acme Retail");
    assert.deepEqual(store.getAudiences(), [{ id: "board", name: "Board", description: "Quarterly readers" }]);
  });

  it("is idempotent: a second import changes nothing", () => {
    pack.importPack(loadPack(), { dryRun: false });
    const again = pack.importPack(loadPack(), { dryRun: false });
    assert.deepEqual(counts(again.plan.projects), [0, 0, 1]);
    assert.deepEqual(counts(again.plan.sources), [0, 0, 2]);
    assert.deepEqual(counts(again.plan.agents), [0, 0, 1]);
    assert.deepEqual(counts(again.plan.audiences), [0, 0, 1]);
    assert.equal(store.getAgent("weekly-review")?.currentRevision, 1);
    assert.equal(store.listRevisions("weekly-review").length, 1);
  });

  it("forces imported agents to draft even when the pack asks for active", () => {
    const doc = edited((copy) => void (agentsOf(copy)[0] ??= {}));
    agentsOf(doc)[0] = { ...agentsOf(doc)[0], state: "active" };
    pack.importPack(doc, { dryRun: false });
    assert.equal(store.getAgent("weekly-review")?.state, "draft");
  });

  it("creates revision 2 and returns to draft when the config changed, and keeps old revisions", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.setAgentState("weekly-review", "active");
    const doc = edited((copy) => {
      const entry = agentsOf(copy)[0] as { config: Record<string, unknown> };
      entry.config.objective = "Summarise the fortnight";
    });
    const result = pack.importPack(doc, { dryRun: false });
    assert.deepEqual(result.plan.agents.update, ["weekly-review"]);
    const agent = store.getAgent("weekly-review");
    assert.equal(agent?.currentRevision, 2);
    assert.equal(agent?.state, "draft");
    assert.equal(store.getRevision("weekly-review", 1)?.config.objective, "Summarise the week");
  });

  it("keeps the agent state when only the name changed and creates no revision", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.setAgentState("weekly-review", "active");
    const doc = edited((copy) => void (agentsOf(copy)[0] = { ...agentsOf(copy)[0], name: "Weekly digest" }));
    const result = pack.importPack(doc, { dryRun: false });
    assert.deepEqual(result.plan.agents.update, ["weekly-review"]);
    const agent = store.getAgent("weekly-review");
    assert.equal(agent?.name, "Weekly digest");
    assert.equal(agent?.state, "active");
    assert.equal(agent?.currentRevision, 1);
  });

  it("updates changed projects, sources and audiences and keeps the source state when unchanged", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.recordSourceCheck("demo-files", "ready", { ok: true, checkedAt: 1, summary: "", tools: [], health: null, problems: [] });
    const doc = edited((copy) => {
      (copy.projects as Record<string, unknown>[])[0] = { id: "acme-retail", name: "Acme Retail Group" };
      sourcesOf(copy)[0] = { ...sourcesOf(copy)[0], name: "Demo source v2" };
      (copy.audiences as Record<string, unknown>[]).push({ id: "ops", name: "Ops", description: "" });
    });
    const result = pack.importPack(doc, { dryRun: false });
    assert.deepEqual(result.plan.projects.update, ["acme-retail"]);
    assert.deepEqual(result.plan.sources.update, ["demo-source"]);
    assert.deepEqual(result.plan.sources.unchanged, ["demo-files"]);
    assert.deepEqual(result.plan.audiences.create, ["ops"]);
    assert.equal(store.getSource("demo-files")?.state, "ready");
    assert.equal(store.getSource("demo-source")?.name, "Demo source v2");
    assert.equal(store.getAudiences().length, 2);
  });

  it("updates an audience that changed", () => {
    pack.importPack(loadPack(), { dryRun: false });
    const doc = edited((copy) => void ((copy.audiences as Record<string, unknown>[])[0] = { id: "board", name: "Board", description: "Changed" }));
    const result = pack.importPack(doc, { dryRun: false });
    assert.deepEqual(result.plan.audiences.update, ["board"]);
    assert.equal(store.getAudiences()[0]?.description, "Changed");
  });

  it("revives an archived source", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.archiveSource("demo-files");
    const result = pack.importPack(loadPack(), { dryRun: false });
    assert.deepEqual(result.plan.sources.update, ["demo-files"]);
    assert.equal(store.getSource("demo-files")?.archivedAt, null);
  });

  it("accepts a pack that only references sources already in the database", () => {
    store.createSource(validation.parseSourceInput({ name: "Local", config: { kind: "path", path: "/data" } }), "local-source");
    const doc = edited((copy) => {
      copy.sources = [];
      (agentsOf(copy)[0] as { config: Record<string, unknown> }).config.sources = ["local-source"];
    });
    pack.importPack(doc, { dryRun: false });
    assert.deepEqual(store.getAgent("weekly-review")?.config.sources, ["local-source"]);
  });

  it("applies nothing when a later step fails", () => {
    const doc = edited((copy) => void sourcesOf(copy).push({ id: "x", name: "X", config: { kind: "path", path: "" } }));
    assert.throws(() => pack.importPack(doc, { dryRun: false }), /sources\[2\]/);
    assert.equal(store.listProjects().length, 0);
    assert.equal(store.listAgents().length, 0);
  });
});

describe("importPack validation", () => {
  const rejects = (label: string, change: (doc: Record<string, unknown>) => void, pattern: RegExp): void => {
    assert.throws(() => pack.importPack(edited(change), { dryRun: true }), pattern, label);
    assert.equal(store.listAgents().length + store.listSources().length + store.listProjects().length, 0, `${label} wrote`);
  };

  it("rejects a malformed envelope", () => {
    assert.throws(() => pack.importPack(null, { dryRun: true }), /pack must be an object/);
    rejects("format", (doc) => void (doc.format = "other"), /pack\.format/);
    rejects("version", (doc) => void (doc.version = 2), /pack\.version/);
    rejects("timezone", (doc) => void delete doc.timezone, /pack\.timezone/);
    rejects("projects", (doc) => void (doc.projects = "x"), /pack\.projects must be an array/);
    rejects("project id", (doc) => void (doc.projects = [{ id: "bad id", name: "A" }]), /projects\[0\]\.id/);
    rejects("duplicate project", (doc) => void (doc.projects = [{ id: "a", name: "A" }, { id: "a", name: "B" }]), /duplicate id "a"/);
    rejects("agent not object", (doc) => void (doc.agents = [1]), /agents\[0\] must be an object/);
    rejects("audience", (doc) => void (doc.audiences = [{ id: "a" }]), /audiences\[0\]\.name/);
  });

  it("accepts a pack without optional lists", () => {
    const result = pack.importPack({ format: "cchub-operations-pack", version: 1, timezone: "UTC" }, { dryRun: true });
    assert.deepEqual(counts(result.plan.agents), [0, 0, 0]);
  });

  it("rejects an agent that references an unknown source", () => {
    rejects("unknown source", (doc) => void ((agentsOf(doc)[0] as { config: Record<string, unknown> }).config.sources = ["ghost"]), /unknown source "ghost"/);
  });

  it("rejects a secret-looking env value and accepts an empty one", () => {
    rejects(
      "secret env",
      (doc) => void ((sourcesOf(doc)[0] as { config: { env: Record<string, string> } }).config.env.API_TOKEN = "abc123"),
      /API_TOKEN looks like a secret/,
    );
    assert.doesNotThrow(() => pack.importPack(loadPack(), { dryRun: true }));
  });

  it("rejects bad server names, kinds and agent config", () => {
    rejects("server name", (doc) => void ((sourcesOf(doc)[0] as { config: Record<string, unknown> }).config.serverName = "Bad Name"), /serverName/);
    rejects("kind mismatch", (doc) => void (sourcesOf(doc)[0] = { ...sourcesOf(doc)[0], kind: "path" }), /kind must match/);
    rejects("agent objective", (doc) => void ((agentsOf(doc)[0] as { config: Record<string, unknown> }).config.objective = ""), /agents\[0\]: config\.objective/);
  });
});

describe("exportPack", () => {
  it("exports the current revision of non-archived agents without check data", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.updateAgent("weekly-review", { config: { ...(store.getAgent("weekly-review")?.config as AgentConfig), objective: "Summarise the fortnight" } });
    store.recordSourceCheck("demo-files", "ready", { ok: true, checkedAt: 5, summary: "secret-ish summary", tools: ["t"], health: null, problems: [] });
    store.createAgent("Gone", validation.parseAgentConfig({ objective: "x" }), "gone-agent");
    store.setAgentState("gone-agent", "archived");
    const exported = pack.exportPack();
    assert.equal(exported.format, "cchub-operations-pack");
    assert.equal(exported.version, 1);
    assert.equal(typeof exported.timezone, "string");
    assert.deepEqual(exported.agents.map((agent) => agent.id), ["weekly-review"]);
    assert.equal(exported.agents[0]?.config.objective, "Summarise the fortnight");
    assert.deepEqual(exported.projects, [{ id: "acme-retail", name: "Acme Retail" }]);
    assert.deepEqual(exported.audiences.map((audience) => audience.id), ["board"]);
    const text = JSON.stringify(exported);
    assert.equal(text.includes("lastCheck"), false);
    assert.equal(text.includes("secret-ish summary"), false);
    assert.equal(text.includes("state"), false);
  });

  it("never exports the envFile path and an exported pack imports back as unchanged", () => {
    const doc = edited((copy) => void ((sourcesOf(copy)[0] as { config: Record<string, unknown> }).config.envFile = "/private/demo.env"));
    pack.importPack(doc, { dryRun: false });
    assert.equal((store.getSource("demo-source")?.config as { envFile: string | null }).envFile, "/private/demo.env");
    const exported = pack.exportPack();
    assert.equal(JSON.stringify(exported).includes("/private/demo.env"), false);
    const exportedSource = exported.sources.find((source) => source.id === "demo-source");
    assert.equal((exportedSource?.config as { envFile: string | null }).envFile, null);
    const again = pack.importPack(exported, { dryRun: false });
    assert.deepEqual(counts(again.plan.sources), [0, 0, 2]);
    assert.equal((store.getSource("demo-source")?.config as { envFile: string | null }).envFile, "/private/demo.env");
  });

  it("refuses to export a stored source whose env holds a secret", () => {
    pack.importPack(loadPack(), { dryRun: false });
    dbHandle.prepare(`UPDATE ops_sources SET config = ? WHERE id = 'demo-source'`).run(
      JSON.stringify({ kind: "mcp", serverName: "demo-source", command: "node", args: [], env: { API_TOKEN: "leaked" }, envFile: null }),
    );
    assert.throws(() => pack.exportPack(), /API_TOKEN looks like a secret/);
  });
});
