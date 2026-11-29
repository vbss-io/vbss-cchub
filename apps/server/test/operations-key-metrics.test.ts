import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { PinnedMetric, ProjectOverview } from "../src/operations/overview.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { KeyMetricRef, ProjectRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-pins-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const pack = await import("../src/operations/pack.js");
const keyMetrics = await import("../src/operations/key-metrics.js");
const overview = await import("../src/operations/overview.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const HOUR = 3_600_000;
let web: S1Listening;

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use("/ops", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DROP TABLE IF EXISTS ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
});

const monthly = (values: (number | null)[], completeness: SnapshotPoint["completeness"] = "complete"): SnapshotPoint[] =>
  values.map((value, index) => ({ from: `2026-0${index + 1}-01`, to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10), value, completeness: value === null ? "unknown" : completeness }));

const series = (metric: string, dimensions: Record<string, string>, values: (number | null)[], unit = "count"): SnapshotSeries => ({ metric, unit, dimensions, points: monthly(values) });

const snapshot = (items: SnapshotSeries[]): SourceSnapshot => ({ contractVersion: 1, revision: "r1", period: { from: "2026-01-01", to: "2026-03-31" }, generatedAt: "2026-04-01T00:00:00Z", series: items, rawRef: null, notes: [] });

function makeSource(id: string, projects: string[], items: SnapshotSeries[]): string {
  store.createSource(
    { name: `Source ${id}`, kind: "mcp", projects, config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" },
    id,
  );
  const at = Date.now() - HOUR;
  const stored = collectStore.insertSnapshot(id, snapshot(items), at);
  collectStore.insertCollectionRun({ sourceId: id, startedAt: at, finishedAt: at + 1, status: "ok", snapshotId: stored.id, error: null, changes: null });
  store.recordSourceCollection(id, at, "ok");
  return id;
}

const pins = (id: string): PinnedMetric[] => overview.projectsOverview().find((entry) => entry.project.id === id)?.pinned ?? [];

const put = (id: string, body: unknown) => s1Request(web.base, "PUT", `/ops/projects/${id}`, body);

describe("parseKeyMetrics", () => {
  const known = (id: string): boolean => id === "s1";

  it("accepts up to 12 pins and returns trimmed, bounded refs", () => {
    const parsed = keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "revenue", dimensions: { currency: "usd" }, label: " Revenue " }, { sourceId: "s1", metric: "visits" }], "keyMetrics", known);
    assert.deepEqual(parsed, [{ sourceId: "s1", metric: "revenue", dimensions: { currency: "usd" }, label: "Revenue" }, { sourceId: "s1", metric: "visits" }]);
    assert.equal(keyMetrics.parseKeyMetrics([], "keyMetrics").length, 0);
  });

  it("refuses more than 12 pins, unknown sources and malformed items", () => {
    const many12 = Array.from({ length: 13 }, (_, index) => ({ sourceId: "s1", metric: `m${index}`, showOnHome: false }));
    assert.throws(() => keyMetrics.parseKeyMetrics(many12, "keyMetrics", known), /at most 12 items/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "nope", metric: "m" }], "keyMetrics", known), /keyMetrics\[0\]\.sourceId references unknown source "nope"/);
    assert.throws(() => keyMetrics.parseKeyMetrics("x", "keyMetrics"), /must be an array/);
    assert.throws(() => keyMetrics.parseKeyMetrics(["x"], "keyMetrics"), /\[0\] must be an object/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "", metric: "m" }], "keyMetrics"), /sourceId must be a non-empty string/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "x".repeat(201) }], "keyMetrics"), /metric must be at most 200 characters/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", label: "x".repeat(41) }], "keyMetrics"), /label must be at most 40 characters/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", dimensions: [] }], "keyMetrics"), /dimensions must be an object of strings/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", dimensions: { a: 1 } }], "keyMetrics"), /dimensions\.a must be a string/);
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`k${index}`, "v"]));
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", dimensions: many }], "keyMetrics"), /at most 10 entries/);
  });

  it("removes duplicates whatever the dimension order, treats empty label and dimensions as absent", () => {
    const parsed = keyMetrics.parseKeyMetrics(
      [
        { sourceId: "s1", metric: "m", dimensions: { a: "1", b: "2" } },
        { sourceId: "s1", metric: "m", dimensions: { b: "2", a: "1" }, label: "again" },
        { sourceId: "s1", metric: "m", dimensions: {}, label: "" },
        { sourceId: "s1", metric: "m", label: null },
      ],
      "keyMetrics",
    );
    assert.deepEqual(parsed, [{ sourceId: "s1", metric: "m", dimensions: { a: "1", b: "2" } }, { sourceId: "s1", metric: "m" }]);
  });
});

describe("parseKeyMetrics edge cases", () => {
  it("trims the label before checking its length", () => {
    const label = `  ${"x".repeat(39)}  `;
    assert.equal(keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", label }], "keyMetrics")[0]?.label, "x".repeat(39));
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", label: "x".repeat(41) }], "keyMetrics"), /label must be at most 40 characters/);
    assert.equal(keyMetrics.parseKeyMetrics([{ sourceId: "  s1 ", metric: " m " }], "keyMetrics")[0]?.metric, "m");
  });

  it("refuses prototype-polluting dimension keys instead of dropping them", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const dimensions = JSON.parse(`{ "${key}": "x" }`) as Record<string, string>;
      assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", dimensions }], "keyMetrics"), new RegExp(`must not use the name "${key}"`));
      assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", aggregate: "sum", by: key }], "keyMetrics"), new RegExp(`must not use the name "${key}"`));
    }
  });

  it("validates the aggregate: only sum, with a by that the pin does not already fix", () => {
    const ok = keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", dimensions: { channel: "web" }, aggregate: "sum", by: "kind" }], "keyMetrics");
    assert.deepEqual(ok, [{ sourceId: "s1", metric: "m", dimensions: { channel: "web" }, aggregate: "sum", by: "kind" }]);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", aggregate: "avg", by: "kind" }], "keyMetrics"), /aggregate must be "sum"/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", aggregate: "sum" }], "keyMetrics"), /\.by must be a non-empty string/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", by: "kind" }], "keyMetrics"), /\.by needs aggregate "sum"/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", dimensions: { kind: "a" }, aggregate: "sum", by: "kind" }], "keyMetrics"), /not already fixed/);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", aggregate: "sum", by: "project" }], "keyMetrics"), /not already fixed/);
    assert.equal(keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", dimensions: { toString: "a" }, aggregate: "sum", by: "valueOf" }], "keyMetrics").length, 1);
    assert.equal(keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", aggregate: "sum", by: "a" }, { sourceId: "s1", metric: "m", aggregate: "sum", by: "b" }, { sourceId: "s1", metric: "m" }, { sourceId: "s1", metric: "m", aggregate: null, by: null }], "keyMetrics").length, 3);
  });

  it("checks only new or changed pins against live sources", () => {
    const previous = [{ sourceId: "gone", metric: "m" }];
    assert.equal(keyMetrics.parseKeyMetrics([{ sourceId: "gone", metric: "m", label: "Kept" }], "keyMetrics", () => false, previous).length, 1);
    assert.throws(() => keyMetrics.parseKeyMetrics([{ sourceId: "gone", metric: "other" }], "keyMetrics", () => false, previous), /unknown source "gone"/);
  });
});

describe("project routes with pins", () => {
  beforeEach(() => void makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [10, 20, 30])]));

  it("stores pins on create, returns them from GET /projects and keeps the name when only pins are sent", async () => {
    const created = await s1Request(web.base, "POST", "/ops/projects", { name: "Gamma", keyMetrics: [{ sourceId: "s1", metric: "visits", label: "Traffic" }] });
    assert.equal(created.status, 201, created.text);
    const gamma = created.json as ProjectRecord;
    assert.deepEqual(gamma.keyMetrics, [{ sourceId: "s1", metric: "visits", label: "Traffic" }]);
    const listed = (await s1Request(web.base, "GET", "/ops/projects")).json as ProjectRecord[];
    assert.deepEqual(listed.find((item) => item.id === gamma.id)?.keyMetrics, gamma.keyMetrics);
    assert.deepEqual(listed.find((item) => item.id === "alpha")?.keyMetrics, []);
    const updated = await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits" }] });
    assert.equal(updated.status, 200, updated.text);
    assert.equal((updated.json as ProjectRecord).name, "Alpha");
    assert.deepEqual((updated.json as ProjectRecord).keyMetrics, [{ sourceId: "s1", metric: "visits" }]);
  });

  it("keeps pins when a rename or a slug change does not mention them, and clears them with an empty list", async () => {
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits" }] });
    const renamed = await put("alpha", { name: "Alpha Prime" });
    assert.deepEqual((renamed.json as ProjectRecord).keyMetrics, [{ sourceId: "s1", metric: "visits" }]);
    const slugged = await put("alpha", { slug: "alpha-prime" });
    assert.equal((slugged.json as ProjectRecord).name, "Alpha Prime");
    assert.equal((slugged.json as ProjectRecord).keyMetrics.length, 1);
    const cleared = await put("alpha", { keyMetrics: [] });
    assert.deepEqual((cleared.json as ProjectRecord).keyMetrics, []);
  });

  it("answers 400 for invalid pins and for a source that does not exist or is archived", async () => {
    const unknown = await put("alpha", { keyMetrics: [{ sourceId: "ghost", metric: "visits" }] });
    assert.equal(unknown.status, 400);
    assert.match(String((unknown.json as { error: string }).error), /unknown source "ghost"/);
    store.archiveSource("s1");
    const archived = await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits" }] });
    assert.equal(archived.status, 400);
    const create = await s1Request(web.base, "POST", "/ops/projects", { name: "Delta", keyMetrics: "no" });
    assert.equal(create.status, 400);
    assert.equal((await put("alpha", {})).status, 400);
    assert.equal((await put("missing", { keyMetrics: [] })).status, 404);
  });
});

describe("resolving pins in the overview", () => {
  it("resolves a pin to the matching series with value, previous and honest delta, in pinned order with labels", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha", channel: "web" }, [100, 120, 150]), series("orders", { project: "alpha" }, [5, 5, 5])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "orders" }, { sourceId: "s1", metric: "visits", dimensions: { channel: "web" }, label: "Web visits" }] });
    const list = pins("alpha");
    assert.deepEqual(list.map((pin) => [pin.ref.metric, pin.label, pin.matched, pin.combined]), [["orders", null, 1, "single"], ["visits", "Web visits", 1, "single"]]);
    const visits = list[1] as PinnedMetric;
    assert.equal(visits.metric.latestComplete?.value, 150);
    assert.equal(visits.metric.previousComplete?.value, 120);
    assert.equal(visits.metric.completeDelta.kind, "change");
    assert.equal(visits.metric.completeDelta.pct, 25);
    assert.equal(visits.metric.missing, null);
    assert.equal(visits.note, null);
  });

  it("matches exactly: a pin with no dimensions selects the total series only, never the total plus its breakdowns", async () => {
    makeSource("s1", ["alpha"], [
      series("clicks", { project: "alpha" }, [100, 100, 100]),
      series("clicks", { project: "alpha", country: "x" }, [60, 60, 60]),
      series("clicks", { project: "alpha", country: "y" }, [40, 40, 40]),
      series("clicks", { project: "alpha", device: "phone" }, [70, 70, 70]),
    ]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "clicks" }, { sourceId: "s1", metric: "clicks", dimensions: { country: "x" } }, { sourceId: "s1", metric: "clicks", dimensions: { country: "x", device: "phone" } }] });
    const [total, country, none] = pins("alpha");
    assert.deepEqual([total?.matched, total?.combined, total?.metric.latestComplete?.value], [1, "single", 100]);
    assert.deepEqual([country?.matched, country?.metric.latestComplete?.value], [1, 60]);
    assert.equal(none?.matched, 0);
  });

  it("ignores the dimensions that only map a series to its project, on both sides", async () => {
    makeSource("s1", ["alpha", "beta"], [series("visits", { project: "alpha", channel: "web" }, [1, 2, 3]), series("visits", { project: "beta", channel: "web" }, [90, 90, 90])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits", dimensions: { channel: "web" } }, { sourceId: "s1", metric: "visits", dimensions: { project: "alpha", channel: "web" } }] });
    const list = pins("alpha");
    assert.deepEqual(list.map((pin) => [pin.matched, pin.metric.latestComplete?.value]), [[1, 3], [1, 3]]);
  });

  it("adds a breakdown only with an explicit aggregate by one key, and only the series with exactly the pin's dimensions plus that key", async () => {
    makeSource("s1", ["alpha"], [
      series("generations", { project: "alpha" }, [100, 100, 100]),
      series("generations", { project: "alpha", kind: "image" }, [10, 20, 30]),
      series("generations", { project: "alpha", kind: "video" }, [1, 2, 3]),
      series("generations", { project: "alpha", plan: "pro" }, [500, 500, 500]),
      series("generations", { project: "alpha", kind: "image", plan: "pro" }, [999, 999, 999]),
    ]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "generations", aggregate: "sum", by: "kind" }] });
    const [pin] = pins("alpha");
    assert.deepEqual([pin?.matched, pin?.combined, pin?.metric.latestComplete?.value, pin?.metric.previousComplete?.value], [2, "sum", 33, 22]);
    assert.equal(pin?.note, "sum of 2 series by kind");
    assert.deepEqual(pin?.metric.dimensions, { project: "alpha" });
  });

  it("an aggregate with a fixed dimension adds only the breakdown under it", async () => {
    makeSource("s1", ["alpha"], [series("sessions", { project: "alpha", channel: "web", device: "phone" }, [4, 4, 4]), series("sessions", { project: "alpha", channel: "web", device: "desktop" }, [6, 6, 6]), series("sessions", { project: "alpha", channel: "mail", device: "phone" }, [50, 50, 50])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "sessions", dimensions: { channel: "web" }, aggregate: "sum", by: "device" }] });
    assert.equal(pins("alpha")[0]?.metric.latestComplete?.value, 10);
  });

  it("never adds different currencies or periods: the pin is unknown with the reason", async () => {
    makeSource("s1", ["alpha"], [series("revenue", { project: "alpha", currency: "usd" }, [10, 20, 30], "USD"), series("revenue", { project: "alpha", currency: "brl" }, [1, 2, 3], "BRL")]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "revenue", aggregate: "sum", by: "currency" }] });
    let [pin] = pins("alpha");
    assert.deepEqual([pin?.matched, pin?.combined, pin?.metric.latestComplete], [2, "none", null]);
    assert.deepEqual(pin?.metric.missing, { code: "no_pin_match", detail: "the series to add have different units or periods, so they are not added" });
    store.archiveSource("s1");
    makeSource("s2", ["alpha"], [series("revenue", { project: "alpha", plan: "a" }, [10, 20, 30]), series("revenue", { project: "alpha", plan: "b" }, [1, 2])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s2", metric: "revenue", aggregate: "sum", by: "plan" }] });
    [pin] = pins("alpha");
    assert.equal(pin?.combined, "none");
  });

  it("an aggregate sum is unknown when any addend is unknown and never counts it as 0", async () => {
    makeSource("s1", ["alpha"], [series("revenue", { project: "alpha", plan: "a" }, [10, 20, null], "usd"), series("revenue", { project: "alpha", plan: "b" }, [1, 2, 3], "usd")]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "revenue", aggregate: "sum", by: "plan" }] });
    const [pin] = pins("alpha");
    assert.equal(pin?.combined, "sum");
    assert.equal(pin?.metric.latestComplete?.value, 22);
    assert.equal(pin?.metric.latest?.value, null);
    assert.equal(pin?.metric.latest?.completeness, "unknown");
  });

  it("with duplicated series of exactly the same dimensions the first one is shown and the note says so", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [1, 2, 3]), series("visits", { project: "alpha" }, [9, 9, 9])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits" }] });
    const [pin] = pins("alpha");
    assert.deepEqual([pin?.combined, pin?.metric.latestComplete?.value, pin?.note], ["first", 3, "2 series carry exactly these dimensions, so only the first one is shown"]);
  });

  it("a pin that matches nothing comes back unknown with the reason and never 0", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [1, 2, 3])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "revenue" }, { sourceId: "s1", metric: "visits", dimensions: { channel: "web" } }] });
    const list = pins("alpha");
    for (const pin of list) {
      assert.equal(pin.matched, 0);
      assert.equal(pin.combined, "none");
      assert.deepEqual(pin.metric.missing, { code: "no_pin_match", detail: "no series matches this pin" });
      assert.equal(pin.metric.latest, null);
      assert.equal(pin.metric.latestComplete, null);
      assert.equal(pin.metric.current, null);
    }
    assert.deepEqual(list[1]?.metric.dimensions, { channel: "web" });
  });

  it("a pin on a source that was archived afterwards is unknown with the reason, not an error", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [1, 2, 3])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits" }] });
    store.archiveSource("s1");
    const [pin] = pins("alpha");
    assert.equal(pin?.matched, 0);
    assert.deepEqual(pin?.metric.missing, { code: "no_pin_match", detail: "source archived" });
    db.exec(`DELETE FROM ops_sources WHERE id = 's1'`);
    assert.equal(pins("alpha")[0]?.metric.missing?.detail, "source no longer exists");
  });

  it("reorders and renames the remaining pins after one source was archived, and refuses only new pins on archived sources", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [1, 2, 3])]);
    makeSource("s2", ["alpha"], [series("orders", { project: "alpha" }, [4, 5, 6])]);
    const pinsList = [{ sourceId: "s1", metric: "visits" }, { sourceId: "s2", metric: "orders" }];
    await put("alpha", { keyMetrics: pinsList });
    store.archiveSource("s1");
    const reordered = await put("alpha", { keyMetrics: [pinsList[1], { ...pinsList[0], label: "Visits" }] });
    assert.equal(reordered.status, 200, reordered.text);
    assert.deepEqual((reordered.json as ProjectRecord).keyMetrics.map((ref) => ref.sourceId), ["s2", "s1"]);
    const added = await put("alpha", { keyMetrics: [...pinsList, { sourceId: "s1", metric: "new_metric" }] });
    assert.equal(added.status, 400);
    assert.match((added.json as { error: string }).error, /unknown source "s1"/);
  });

  it("is exposed by the project overview and the project detail routes with the pinned refs", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [1, 2, 3])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits", label: "Traffic" }] });
    const all = (await s1Request(web.base, "GET", "/ops/projects/overview")).json as ProjectOverview[];
    const alpha = all.find((entry) => entry.project.id === "alpha") as ProjectOverview;
    assert.deepEqual(alpha.project.keyMetrics, [{ sourceId: "s1", metric: "visits", label: "Traffic" }]);
    assert.equal(alpha.pinned[0]?.label, "Traffic");
    assert.deepEqual(all.find((entry) => entry.project.id === "beta")?.pinned, []);
    const detail = (await s1Request(web.base, "GET", "/ops/projects/alpha/overview")).json as ProjectOverview;
    assert.equal(detail.pinned[0]?.metric.latestComplete?.value, 3);
  });

  it("resolves pins against the series of the project only", async () => {
    makeSource("s1", ["alpha", "beta"], [series("visits", { project: "beta" }, [50, 50, 50])]);
    await put("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits" }] });
    assert.equal(pins("alpha")[0]?.matched, 0);
  });
});

describe("packs carry pins", () => {
  const refs: KeyMetricRef[] = [{ sourceId: "s1", metric: "visits", dimensions: { channel: "web" }, label: "Web" }];

  it("round-trips pins through export and import and reports an update in the dry run", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha", channel: "web" }, [1, 2, 3])]);
    await put("alpha", { keyMetrics: refs });
    const exported = pack.exportPack();
    assert.deepEqual(exported.projects.find((project) => project.id === "alpha")?.keyMetrics, refs);
    assert.deepEqual(exported.projects.find((project) => project.id === "beta")?.keyMetrics, []);
    await put("alpha", { keyMetrics: [] });
    const dry = pack.importPack(exported, { dryRun: true });
    assert.deepEqual(dry.plan.projects.update, ["alpha"]);
    assert.deepEqual(store.getProject("alpha")?.keyMetrics, []);
    pack.importPack(exported, { dryRun: false });
    assert.deepEqual(store.getProject("alpha")?.keyMetrics, refs);
    assert.deepEqual(pack.importPack(exported, { dryRun: true }).plan.projects.unchanged.sort(), ["alpha", "beta"]);
  });

  it("keeps the stored pins when an older pack has no keyMetrics, and clears them when the pack says []", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha", channel: "web" }, [1, 2, 3])]);
    await put("alpha", { keyMetrics: refs });
    const exported = pack.exportPack();
    const older = { ...exported, projects: exported.projects.map(({ keyMetrics: _dropped, ...rest }) => rest) };
    pack.importPack(older, { dryRun: false });
    assert.deepEqual(store.getProject("alpha")?.keyMetrics, refs);
    const cleared = { ...exported, projects: exported.projects.map((project) => ({ ...project, keyMetrics: [] })) };
    pack.importPack(cleared, { dryRun: false });
    assert.deepEqual(store.getProject("alpha")?.keyMetrics, []);
  });

  it("refuses pins that are invalid or point to a source that is neither stored nor in the pack", async () => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [1, 2, 3])]);
    const exported = pack.exportPack();
    const withPins = (keyMetrics: unknown) => ({ ...exported, projects: exported.projects.map((project) => (project.id === "alpha" ? { ...project, keyMetrics } : project)) });
    assert.throws(() => pack.importPack(withPins([{ sourceId: "ghost", metric: "m" }]), { dryRun: true }), /project "alpha" pins a metric of unknown source "ghost"/);
    assert.throws(() => pack.importPack(withPins("x"), { dryRun: true }), /projects\[\d\]\.keyMetrics must be an array/);
    const imported = pack.importPack(withPins([{ sourceId: "s1", metric: "m" }]), { dryRun: true });
    assert.deepEqual(imported.plan.projects.update, ["alpha"]);
  });
});
