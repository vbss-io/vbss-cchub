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
    store.recordSourceCheck("demo-files", "ready", { ok: true, connectionChecked: true, checkedAt: 1, summary: "", tools: [], health: null, problems: [] });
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

  it("never revives an archived source that is unchanged", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.archiveSource("demo-files");
    const archivedAt = store.getSource("demo-files")?.archivedAt;
    assert.notEqual(archivedAt, null);
    const result = pack.importPack(loadPack(), { dryRun: false });
    assert.deepEqual(result.plan.sources.unchanged, ["demo-source", "demo-files"]);
    assert.equal(store.getSource("demo-files")?.archivedAt, archivedAt);
  });

  it("updates an archived source without reviving it", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.archiveSource("demo-files");
    const doc = edited((copy) => void (sourcesOf(copy)[1] = { ...sourcesOf(copy)[1], name: "Renamed files" }));
    const result = pack.importPack(doc, { dryRun: false });
    assert.deepEqual(result.plan.sources.update, ["demo-files"]);
    assert.equal(store.getSource("demo-files")?.name, "Renamed files");
    assert.notEqual(store.getSource("demo-files")?.archivedAt, null);
  });

  it("creates sources that are new to the database as active", () => {
    pack.importPack(loadPack(), { dryRun: false });
    assert.equal(store.getSource("demo-files")?.archivedAt, null);
    assert.equal(store.getSource("demo-source")?.archivedAt, null);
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

  it("rolls back every write when a step fails mid-transaction", () => {
    store.upsertProject("existing", "Existing");
    dbHandle.exec(`CREATE TEMP TRIGGER ops_test_fail BEFORE INSERT ON ops_agent_revisions BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
    try {
      assert.throws(() => pack.importPack(loadPack(), { dryRun: false }), /forced failure/);
    } finally {
      dbHandle.exec(`DROP TRIGGER ops_test_fail`);
    }
    assert.deepEqual(store.listProjects().map((project) => project.id), ["existing"]);
    assert.equal(store.listSources({ includeArchived: true }).length, 0);
    assert.equal(store.listAgents().length, 0);
    assert.deepEqual(store.getAudiences(), []);
    assert.doesNotThrow(() => pack.importPack(loadPack(), { dryRun: false }));
    assert.equal(store.listAgents().length, 1);
  });

  it("applies nothing when a later entry fails validation", () => {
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

  it("rejects a time zone that is not an IANA zone", () => {
    rejects("zone name", (doc) => void (doc.timezone = "Mars/Olympus"), /pack\.timezone must be a valid IANA time zone/);
    rejects("zone text", (doc) => void (doc.timezone = "not a zone"), /pack\.timezone must be a valid IANA time zone/);
    rejects("zone type", (doc) => void (doc.timezone = 3), /pack\.timezone/);
    rejects("zone blank", (doc) => void (doc.timezone = "  "), /pack\.timezone/);
    assert.equal(validation.parseTimezone(" America/Sao_Paulo ", "tz"), "America/Sao_Paulo");
    assert.equal(validation.parseTimezone("UTC", "tz"), "UTC");
  });

  it("rejects UTC offsets and canonicalises the case of an IANA zone", () => {
    for (const offset of ["+03:00", "-0300", "+0300", "-03", "UTC+3", "03:00", "Z"]) {
      assert.throws(() => validation.parseTimezone(offset, "tz"), /tz must be a valid IANA time zone/, offset);
      rejects(`offset ${offset}`, (doc) => void (doc.timezone = offset), /pack\.timezone must be a valid IANA time zone/);
    }
    for (const odd of ["America/Sao Paulo", "America//Sao_Paulo", "/UTC", "America/", "América/Sao_Paulo"]) {
      assert.throws(() => validation.parseTimezone(odd, "tz"), /valid IANA time zone/, JSON.stringify(odd));
    }
    assert.equal(validation.parseTimezone("america/sao_paulo", "tz"), "America/Sao_Paulo");
    assert.equal(validation.parseTimezone("AMERICA/SAO_PAULO", "tz"), "America/Sao_Paulo");
    assert.equal(validation.parseTimezone("utc", "tz"), "UTC");
    assert.equal(validation.parseTimezone("etc/gmt+3", "tz"), "Etc/GMT+3");
    assert.equal(validation.canonicalTimezone("Mars/Olympus"), null);
  });

  it("compares canonical zones when planning a time zone change", () => {
    store.setTimezone("America/Sao_Paulo");
    const lower = pack.importPack(edited((doc) => void (doc.timezone = "america/sao_paulo")), { dryRun: true });
    assert.deepEqual(lower.plan.timezone, { current: "America/Sao_Paulo", next: "America/Sao_Paulo", changed: false });
    store.setTimezone("utc");
    assert.equal(pack.importPack(edited((doc) => void (doc.timezone = "UTC")), { dryRun: true }).plan.timezone.changed, false);
    store.setTimezone("UTC");
    assert.equal(pack.importPack(edited((doc) => void (doc.timezone = "etc/gmt+3")), { dryRun: true }).plan.timezone.changed, true);
  });

  it("shows the time zone change in the plan and applies it only on import", () => {
    store.setTimezone("UTC");
    const dry = pack.importPack(edited((doc) => void (doc.timezone = "America/Sao_Paulo")), { dryRun: true });
    assert.deepEqual(dry.plan.timezone, { current: "UTC", next: "America/Sao_Paulo", changed: true });
    assert.equal(store.getTimezone(), "UTC");
    const same = pack.importPack(edited((doc) => void (doc.timezone = "UTC")), { dryRun: true });
    assert.deepEqual(same.plan.timezone, { current: "UTC", next: "UTC", changed: false });
    pack.importPack(edited((doc) => void (doc.timezone = "America/Sao_Paulo")), { dryRun: false });
    assert.equal(store.getTimezone(), "America/Sao_Paulo");
    assert.equal(pack.importPack(edited((doc) => void (doc.timezone = "America/Sao_Paulo")), { dryRun: true }).plan.timezone.changed, false);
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

  it("rejects credentials hidden under other env names and in args, without echoing them", () => {
    const patch = (config: Record<string, unknown>) => (doc: Record<string, unknown>): void => void Object.assign((sourcesOf(doc)[0] as { config: Record<string, unknown> }).config, config);
    rejects("pat name", patch({ env: { GITHUB_PAT: "ghp_x" } }), /sources\[0\]: config\.env\.GITHUB_PAT/);
    rejects("token value", patch({ env: { AUTH_URL: "ghp_abcdefABCDEF1234567890" } }), /sources\[0\]: config\.env\.AUTH_URL looks like a GitHub token/);
    rejects("jwt value", patch({ env: { X: "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2ln" } }), /config\.env\.X looks like a JWT/);
    rejects("url password", patch({ env: { X: "https://user:pw9@host.test" } }), /config\.env\.X carries a URL that contains a password/);
    rejects("flag arg", patch({ args: ["--token=abc123"] }), /sources\[0\]: config\.args\[0\]/);
    rejects("split flag arg", patch({ args: ["serve", "--password", "hunter2"] }), /config\.args\[2\]/);
    assert.throws(
      () => pack.importPack(edited(patch({ args: ["--token=abc123"] })), { dryRun: true }),
      (err: Error) => !err.message.includes("abc123"),
    );
    assert.doesNotThrow(() => pack.importPack(edited(patch({ env: { AUTH_URL: "https://example.test" }, args: ["--url=https://example.test/x"] })), { dryRun: true }));
  });

  it("rejects bad server names, kinds and agent config", () => {
    rejects("server name", (doc) => void ((sourcesOf(doc)[0] as { config: Record<string, unknown> }).config.serverName = "Bad Name"), /serverName/);
    rejects("kind mismatch", (doc) => void (sourcesOf(doc)[0] = { ...sourcesOf(doc)[0], kind: "path" }), /kind must match/);
    rejects("agent objective", (doc) => void ((agentsOf(doc)[0] as { config: Record<string, unknown> }).config.objective = ""), /agents\[0\]: config\.objective/);
  });
});

describe("project slugs in packs", () => {
  it("derives slugs for a pack without them, keeping the slug of a project that already exists", () => {
    const doc = edited((copy) => {
      copy.projects = [{ id: "p1", name: "Acme Shop" }, { id: "p2", name: "Acme  shop" }, { id: "p3", name: "Other" }];
    });
    assert.deepEqual(pack.parsePack(doc).projects.map((project) => project.slug), ["acme-shop", "acme-shop-2", "other"]);
    pack.importPack(doc, { dryRun: false });
    assert.deepEqual(store.listProjects().map((project) => [project.id, project.slug]).sort(), [["p1", "acme-shop"], ["p2", "acme-shop-2"], ["p3", "other"]]);
    const renamed = edited((copy) => void (copy.projects = [{ id: "p1", name: "Renamed" }]));
    const result = pack.importPack(renamed, { dryRun: false });
    assert.deepEqual(result.plan.projects.update, ["p1"]);
    assert.equal(store.getProject("p1")?.slug, "acme-shop");
    const fresh = pack.parsePack(edited((copy) => void (copy.projects = [{ id: "p4", name: "Acme Shop" }])));
    assert.equal(fresh.projects[0]?.slug, "acme-shop-3");
  });

  it("round-trips: export carries the slug and importing it elsewhere restores it", () => {
    pack.importPack(edited((copy) => void (copy.projects = [{ id: "p1", name: "Acme Shop", slug: "shop" }])), { dryRun: false });
    const exported = pack.exportPack();
    assert.deepEqual(exported.projects, [{ id: "p1", name: "Acme Shop", slug: "shop", keyMetrics: [] }]);
    dbHandle.exec(`DELETE FROM ops_projects`);
    const again = pack.importPack(exported, { dryRun: false });
    assert.deepEqual(again.plan.projects.create, ["p1"]);
    assert.equal(store.getProject("p1")?.slug, "shop");
    assert.deepEqual(counts(pack.importPack(exported, { dryRun: false }).plan.projects), [0, 0, 1]);
  });

  it("plans an update when only the slug changed", () => {
    pack.importPack(loadPack(), { dryRun: false });
    const doc = edited((copy) => void (copy.projects = [{ id: "acme-retail", name: "Acme Retail", slug: "retail" }]));
    assert.deepEqual(pack.importPack(doc, { dryRun: true }).plan.projects.update, ["acme-retail"]);
    pack.importPack(doc, { dryRun: false });
    assert.equal(store.getProject("acme-retail")?.slug, "retail");
  });

  describe("final-state slug rules", () => {
    const withProjects = (projects: Record<string, unknown>[]): Record<string, unknown> => edited((copy) => void (copy.projects = projects));
    const slugsNow = (): Record<string, string> => Object.fromEntries(store.listProjects().map((project) => [project.id, project.slug]));
    const seed = (): void => {
      store.upsertProject("a", "Alpha", "one");
      store.upsertProject("b", "Beta", "two");
    };

    it("applies a swap of slugs between existing projects whatever the entry order", () => {
      for (const order of [["a", "b"], ["b", "a"]]) {
        dbHandle.exec(`DELETE FROM ops_projects`);
        seed();
        const next: Record<string, Record<string, unknown>> = { a: { id: "a", name: "Alpha", slug: "two" }, b: { id: "b", name: "Beta", slug: "one" } };
        const doc = withProjects(order.map((id) => next[id] as Record<string, unknown>));
        const planned = pack.importPack(doc, { dryRun: true });
        assert.deepEqual(slugsNow(), { a: "one", b: "two" });
        assert.deepEqual([...planned.plan.projects.update].sort(), ["a", "b"]);
        pack.importPack(doc, { dryRun: false });
        assert.deepEqual(slugsNow(), { a: "two", b: "one" });
        assert.deepEqual(counts(pack.importPack(doc, { dryRun: true }).plan.projects), [0, 0, 2]);
      }
    });

    it("lets a new project take a slug that its current holder gives up, in either order", () => {
      for (const order of [["a", "n"], ["n", "a"]]) {
        dbHandle.exec(`DELETE FROM ops_projects`);
        seed();
        const next: Record<string, Record<string, unknown>> = { a: { id: "a", name: "Alpha", slug: "moved" }, n: { id: "n", name: "New", slug: "one" } };
        pack.importPack(withProjects(order.map((id) => next[id] as Record<string, unknown>)), { dryRun: false });
        assert.deepEqual(slugsNow(), { a: "moved", b: "two", n: "one" });
      }
    });

    it("rejects a takeover of a slug that stays with its holder, identically in dry run and apply and for any order", () => {
      for (const order of [["n", "b"], ["b", "n"]]) {
        dbHandle.exec(`DELETE FROM ops_projects`);
        seed();
        const next: Record<string, Record<string, unknown>> = { b: { id: "b", name: "Beta" }, n: { id: "n", name: "New", slug: "two" } };
        const doc = withProjects(order.map((id) => next[id] as Record<string, unknown>));
        for (const dryRun of [true, false]) assert.throws(() => pack.importPack(doc, { dryRun }), /slug "two" is already used by project "Beta"/);
        assert.deepEqual(slugsNow(), { a: "one", b: "two" });
      }
      assert.throws(() => pack.importPack(withProjects([{ id: "n", name: "New", slug: "one" }]), { dryRun: true }), /projects\[0\]\.slug "one" is already used by project "Alpha"/);
    });

    it("rejects a slug equal to another project's id and an id equal to another project's slug", () => {
      seed();
      for (const dryRun of [true, false]) {
        assert.throws(() => pack.importPack(withProjects([{ id: "n", name: "New", slug: "B" }]), { dryRun }), /slug must be/);
        assert.throws(() => pack.importPack(withProjects([{ id: "n", name: "New", slug: "b" }]), { dryRun }), /projects\[0\]\.slug "b" is the id of project "Beta"/);
        assert.throws(() => pack.importPack(withProjects([{ id: "One", name: "Newer" }]), { dryRun }), /projects\[0\]\.id "One" is the slug of project "Alpha"/);
      }
      assert.deepEqual(slugsNow(), { a: "one", b: "two" });
    });

    it("skips ids when deriving slugs for a pack without them", () => {
      const parsed = pack.parsePack(withProjects([{ id: "Acme", name: "Other" }, { id: "x", name: "Acme" }]));
      assert.deepEqual(parsed.projects.map((project) => project.slug), ["other", "acme-2"]);
    });
  });

  it("rejects an invalid slug, a duplicate within the pack and one held by a project outside the pack", () => {
    const rejects = (change: (copy: Record<string, unknown>) => void, expected: RegExp): void => {
      assert.throws(() => pack.importPack(edited(change), { dryRun: true }), expected);
    };
    rejects((copy) => void (copy.projects = [{ id: "a", name: "A", slug: "Bad Slug" }]), /projects\[0\]\.slug must be/);
    rejects((copy) => void (copy.projects = [{ id: "a", name: "A", slug: "x" }, { id: "b", name: "B", slug: "x" }]), /projects\[0\]\.slug "x" is already used by project "B"/);
    store.upsertProject("keep", "Keep", "taken");
    rejects((copy) => void (copy.projects = [{ id: "a", name: "A", slug: "taken" }]), /projects\[0\]\.slug "taken" is already used by project "Keep"/);
  });
});

describe("exportPack", () => {
  it("exports the current revision of non-archived agents without check data", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.updateAgent("weekly-review", { config: { ...(store.getAgent("weekly-review")?.config as AgentConfig), objective: "Summarise the fortnight" } });
    store.recordSourceCheck("demo-files", "ready", { ok: true, connectionChecked: true, checkedAt: 5, summary: "secret-ish summary", tools: ["t"], health: null, problems: [] });
    store.createAgent("Gone", validation.parseAgentConfig({ objective: "x" }), "gone-agent");
    store.setAgentState("gone-agent", "archived");
    const exported = pack.exportPack();
    assert.equal(exported.format, "cchub-operations-pack");
    assert.equal(exported.version, 1);
    assert.equal(typeof exported.timezone, "string");
    assert.deepEqual(exported.agents.map((agent) => agent.id), ["weekly-review"]);
    assert.equal(exported.agents[0]?.config.objective, "Summarise the fortnight");
    assert.deepEqual(exported.projects, [{ id: "acme-retail", name: "Acme Retail", slug: "acme-retail", keyMetrics: [] }]);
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

  it("keeps an archived source that an exported agent still uses so the pack imports back", () => {
    pack.importPack(loadPack(), { dryRun: false });
    store.createSource(validation.parseSourceInput({ name: "Unused", config: { kind: "path", path: "/unused" } }), "unused-source");
    store.archiveSource("unused-source");
    store.archiveSource("demo-source");
    const exported = pack.exportPack();
    assert.deepEqual(exported.sources.map((source) => source.id).sort(), ["demo-files", "demo-source"]);
    assert.doesNotThrow(() => pack.importPack(exported, { dryRun: false }));
    assert.notEqual(store.getSource("demo-source")?.archivedAt, null);

    dbHandle.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_settings;`);
    pack.importPack(exported, { dryRun: false });
    assert.deepEqual(store.getAgent("weekly-review")?.config.sources, ["demo-source"]);
    assert.equal(store.getSource("demo-source")?.archivedAt, null);
  });

  it("exports archived agents an exported agent consults and imports them back as archived", () => {
    const agentConfig = (raw: Record<string, unknown>): AgentConfig => validation.parseAgentConfig({ objective: "x", ...raw });
    store.createSource(validation.parseSourceInput({ name: "Old files", config: { kind: "path", path: "/old" } }), "old-source");
    store.archiveSource("old-source");
    store.createAgent("Older", agentConfig({}), "older", "archived");
    store.createAgent("Retired", agentConfig({ sources: ["old-source"], permissions: { level: "read", consults: ["older"] } }), "retired", "archived");
    store.createAgent("Loner", agentConfig({}), "loner", "archived");
    store.createAgent("Chief", agentConfig({ permissions: { level: "read", consults: ["retired"] } }), "chief", "active");
    const exported = pack.exportPack();
    assert.deepEqual(exported.agents.map((agent) => [agent.id, agent.archived ?? false]), [
      ["chief", false],
      ["older", true],
      ["retired", true],
    ]);
    assert.deepEqual(exported.sources.map((source) => source.id), ["old-source"]);
    assert.equal(JSON.stringify(exported).includes("state"), false);
    assert.deepEqual(pack.importPack(exported, { dryRun: true }).plan.agents, { create: [], update: [], unchanged: ["chief", "older", "retired"] });

    dbHandle.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_settings;`);
    const fresh = pack.importPack(JSON.parse(JSON.stringify(exported)) as unknown, { dryRun: false });
    assert.deepEqual(fresh.plan.agents.create, ["chief", "older", "retired"]);
    assert.equal(store.getAgent("chief")?.state, "draft");
    assert.equal(store.getAgent("retired")?.state, "archived");
    assert.equal(store.getAgent("older")?.state, "archived");
    assert.deepEqual(store.getAgent("chief")?.config.permissions?.consults, ["retired"]);
    assert.equal(store.getAgent("loner"), null);
    assert.deepEqual(pack.exportPack().agents.map((agent) => agent.id), ["chief", "older", "retired"]);

    store.setAgentState("retired", "active");
    const changed = { ...exported, agents: exported.agents.map((agent) => (agent.id === "retired" ? { ...agent, name: "Renamed", config: { ...agent.config, objective: "changed" } } : agent)) };
    const kept = pack.importPack(changed, { dryRun: false });
    assert.ok(kept.plan.agents.unchanged.includes("retired"));
    assert.equal(store.getAgent("retired")?.state, "active");
    assert.equal(store.getAgent("retired")?.name, "Retired");
    assert.equal(store.getAgent("retired")?.config.objective, "x");
    assert.throws(() => pack.importPack({ ...exported, agents: [{ id: "bad", name: "Bad", config: { objective: "x" }, archived: "yes" }] }, { dryRun: true }), /agents\[0\]\.archived must be a boolean/);
  });

  it("has no warnings when nothing needs scrubbing", () => {
    pack.importPack(loadPack(), { dryRun: false });
    assert.deepEqual(pack.exportPack().warnings, []);
  });

  it("exports a stored source with legacy secrets scrubbed and warns without echoing values", () => {
    pack.importPack(loadPack(), { dryRun: false });
    const leaked = "ghp_abcdefABCDEF1234567890";
    dbHandle.prepare(`UPDATE ops_sources SET config = ? WHERE id = 'demo-source'`).run(
      JSON.stringify({
        kind: "mcp",
        serverName: "demo-source",
        command: "node --password hunter2",
        args: ["--token=abc999", "keep"],
        env: { API_TOKEN: "leaked-value", AUTH_URL: "https://u:pw9@host.test", [leaked]: "", REGION: "north" },
        envFile: null,
      }),
    );
    const exported = pack.exportPack();
    const exportedSource = exported.sources.find((source) => source.id === "demo-source");
    assert.deepEqual(exportedSource?.config, {
      kind: "mcp",
      serverName: "demo-source",
      command: "node",
      args: ["--token=", "keep"],
      env: { API_TOKEN: "", AUTH_URL: "", REGION: "north" },
      envFile: null,
    });
    assert.deepEqual([...new Set(exported.warnings.map((warning) => warning.source))], ["demo-source"]);
    const locations = exported.warnings.map((warning) => warning.location).sort();
    assert.deepEqual(locations, ["config.args[0]", "config.command", "config.env key[3]", "config.env.API_TOKEN", "config.env.AUTH_URL"]);
    const text = JSON.stringify(exported);
    for (const secret of ["leaked-value", "pw9", "hunter2", "abc999", leaked]) assert.equal(text.includes(secret), false, secret);
    assert.doesNotThrow(() => pack.importPack(exported, { dryRun: true }));
  });

  const storeRaw = (config: Record<string, unknown>): void => {
    dbHandle.prepare(`UPDATE ops_sources SET config = ? WHERE id = 'demo-source'`).run(JSON.stringify({ kind: "mcp", serverName: "demo-source", command: "node", args: [], env: {}, envFile: null, ...config }));
  };

  const repros: [label: string, config: Record<string, unknown>, location: string, secret: string][] = [
    ["a command that is a credential url", { command: "postgres://u:pw9@h/db" }, "config.command", "pw9"],
    ["a credential flag followed by a dropped credential flag", { args: ["--token", `--api-key=ghp_${"A".repeat(40)}`, "serve"] }, "config.args[1]", "ghp_"],
    ["chained credential flags", { args: ["--pass", "--secret", "pw9", "keep"] }, "config.args[2]", "pw9"],
  ];
  for (const [label, config, location, secret] of repros) {
    it(`exports ${label} so that it imports into a fresh database`, () => {
      pack.importPack(loadPack(), { dryRun: false });
      storeRaw(config);
      const exported = pack.exportPack();
      assert.ok(exported.warnings.some((warning) => warning.source === "demo-source" && warning.location === location), JSON.stringify(exported.warnings));
      assert.equal(JSON.stringify(exported).includes(secret), false);
      dbHandle.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
      assert.doesNotThrow(() => pack.importPack(exported, { dryRun: false }));
      assert.ok(store.getSource("demo-source"));
    });
  }

  it("names the removed command in the warnings and exports the placeholder", () => {
    pack.importPack(loadPack(), { dryRun: false });
    storeRaw({ command: "postgres://u:pw9@h/db" });
    const exported = pack.exportPack();
    const source = exported.sources.find((entry) => entry.id === "demo-source");
    assert.equal((source?.config as { command: string }).command, "REPLACE_ME");
    assert.ok(exported.warnings.some((warning) => warning.location === "config.command" && /set it before using the source/.test(warning.reason)));
  });
});
