import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { ChangeItem } from "../src/operations/collect-diff.js";
import type { SnapshotSeries } from "../src/operations/source-contract.js";
import type { AgentConfig, McpSourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-collect-config-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const validation = await import("../src/operations/validation.js");
const pack = await import("../src/operations/pack.js");
const diff = await import("../src/operations/collect-diff.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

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
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
});

const mcp = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "mcp", serverName: "demo-store", command: "node", args: ["demo.js"], env: {}, envFile: null, ...extra });
const loadPack = (): Record<string, unknown> => JSON.parse(readFileSync(join(fixtures, "operations", "pack-basic.json"), "utf8")) as Record<string, unknown>;

describe("collect settings validation", () => {
  it("fills defaults, keeps the field absent when not given and accepts null as absent", () => {
    assert.deepEqual((validation.parseSourceConfig(mcp({ collect: { everyHours: 6 } })) as McpSourceConfig).collect, { everyHours: 6, lookbackDays: 35, changeThresholdPct: 10 });
    assert.deepEqual((validation.parseSourceConfig(mcp({ collect: {} })) as McpSourceConfig).collect, { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 });
    assert.equal("collect" in validation.parseSourceConfig(mcp()), false);
    assert.equal("collect" in validation.parseSourceConfig(mcp({ collect: null })), false);
    assert.deepEqual((validation.parseSourceConfig(mcp({ collect: { everyHours: 168, lookbackDays: 400, changeThresholdPct: 0 } })) as McpSourceConfig).collect, {
      everyHours: 168,
      lookbackDays: 400,
      changeThresholdPct: 0,
    });
  });

  it("rejects out-of-range values and collect on non-mcp sources", () => {
    const cases: [unknown, RegExp][] = [
      [{ everyHours: 0 }, /config\.collect\.everyHours must be a number between 1 and 168/],
      [{ everyHours: 169 }, /everyHours/],
      [{ everyHours: "24" }, /everyHours/],
      [{ lookbackDays: 1.5 }, /config\.collect\.lookbackDays must be an integer between 1 and 400/],
      [{ lookbackDays: 401 }, /lookbackDays/],
      [{ changeThresholdPct: -1 }, /config\.collect\.changeThresholdPct must be a number between 0 and 1000/],
      [{ changeThresholdPct: 1001 }, /changeThresholdPct/],
      [{ changeThresholdPct: Number.NaN }, /changeThresholdPct/],
      [[], /config\.collect must be an object/],
    ];
    for (const [collect, pattern] of cases) assert.throws(() => validation.parseSourceConfig(mcp({ collect })), pattern);
    assert.throws(() => validation.parseSourceConfig({ kind: "path", path: "/data", collect: {} }), /config\.collect is only supported for mcp sources/);
    assert.throws(() => validation.parseSourceConfig({ kind: "workspace", workspace: "pilot", collect: {} }), /only supported for mcp/);
  });
});

describe("agent triggers validation", () => {
  const base = { objective: "Watch" };

  it("keeps triggers absent by default and fills debounce when given", () => {
    assert.equal("triggers" in validation.parseAgentConfig(base), false);
    assert.equal("triggers" in validation.parseAgentConfig({ ...base, triggers: null }), false);
    assert.deepEqual(validation.parseAgentConfig({ ...base, triggers: {} }).triggers, { onSourceChange: [], debounceHours: 6 });
    assert.deepEqual(validation.parseAgentConfig({ ...base, triggers: { onSourceChange: ["a", "a", "b"], debounceHours: 0 } }).triggers, { onSourceChange: ["a", "b"], debounceHours: 0 });
    const config = validation.parseAgentConfig({ ...base, sources: ["a"], triggers: { onSourceChange: ["a", "c"] } });
    assert.deepEqual(validation.agentSourceIds(config), ["a", "c"]);
  });

  it("rejects invalid triggers", () => {
    assert.throws(() => validation.parseAgentConfig({ ...base, triggers: "x" }), /config\.triggers must be an object/);
    assert.throws(() => validation.parseAgentConfig({ ...base, triggers: { onSourceChange: "a" } }), /config\.triggers\.onSourceChange must be an array/);
    assert.throws(() => validation.parseAgentConfig({ ...base, triggers: { debounceHours: -1 } }), /config\.triggers\.debounceHours must be a number between 0 and 720/);
    assert.throws(() => validation.parseAgentConfig({ ...base, triggers: { debounceHours: 721 } }), /debounceHours/);
  });
});

describe("source updates", () => {
  it("keeps the state and last check when only collect settings change", () => {
    const source = store.createSource(validation.parseSourceInput({ name: "Demo", config: mcp({ collect: { everyHours: 6 } }), mode: "collect" }));
    store.recordSourceCheck(source.id, "ready", { ok: true, checkedAt: 1, summary: "ok", tools: [], health: null, problems: [] });
    const tuned = store.updateSource(source.id, validation.parseSourceInput({ name: "Demo", config: mcp({ collect: { everyHours: 12 } }), mode: "collect" }));
    assert.equal(tuned.state, "ready");
    assert.equal(tuned.lastCheck?.summary, "ok");
    assert.equal((tuned.config as McpSourceConfig).collect?.everyHours, 12);
    const changed = store.updateSource(source.id, validation.parseSourceInput({ name: "Demo", config: mcp({ command: "node2", collect: { everyHours: 12 } }), mode: "collect" }));
    assert.equal(changed.state, "not-configured");
    assert.equal(changed.lastCheck, null);
    const folder = store.createSource(validation.parseSourceInput({ name: "Folder", config: { kind: "path", path: "/data" } }));
    assert.equal(store.updateSource(folder.id, validation.parseSourceInput({ name: "Folder", config: { kind: "path", path: "/data2" } })).state, "not-configured");
  });

  it("PUT /sources/:id with new collect settings keeps the source ready", async () => {
    const source = store.createSource(validation.parseSourceInput({ name: "Demo", config: mcp(), mode: "collect" }));
    store.recordSourceCheck(source.id, "ready", { ok: true, checkedAt: 1, summary: "ok", tools: [], health: null, problems: [] });
    const res = await s1Request(web.base, "PUT", `/ops/sources/${source.id}`, { config: mcp({ collect: { everyHours: 2, lookbackDays: 10, changeThresholdPct: 5 } }) });
    assert.equal(res.status, 200, res.text);
    const body = res.json as { state: string; config: McpSourceConfig; lastCollectedAt: number | null; lastCollectionStatus: string | null };
    assert.equal(body.state, "ready");
    assert.deepEqual(body.config.collect, { everyHours: 2, lookbackDays: 10, changeThresholdPct: 5 });
    assert.equal(body.lastCollectedAt, null);
    assert.equal(body.lastCollectionStatus, null);
    const invalid = await s1Request(web.base, "PUT", `/ops/sources/${source.id}`, { config: mcp({ collect: { everyHours: 0 } }) });
    assert.equal(invalid.status, 400);
  });
});

describe("agent routes with triggers", () => {
  it("validates trigger sources on create and update", async () => {
    const source = store.createSource(validation.parseSourceInput({ name: "Demo", config: mcp(), mode: "collect" }), "demo-store");
    const unknown = await s1Request(web.base, "POST", "/ops/agents", { name: "Watcher", config: { objective: "Watch", triggers: { onSourceChange: ["missing"] } } });
    assert.equal(unknown.status, 400);
    assert.match(unknown.text, /config\.triggers\.onSourceChange references unknown source \\"missing\\"/);
    const unknownSource = await s1Request(web.base, "POST", "/ops/agents", { name: "Watcher", config: { objective: "Watch", sources: ["missing"] } });
    assert.match(unknownSource.text, /config\.sources references unknown source/);
    const created = await s1Request(web.base, "POST", "/ops/agents", { name: "Watcher", config: { objective: "Watch", triggers: { onSourceChange: [source.id], debounceHours: 3 } } });
    assert.equal(created.status, 201, created.text);
    const agent = created.json as { id: string; config: AgentConfig };
    assert.deepEqual(agent.config.triggers, { onSourceChange: [source.id], debounceHours: 3 });
    store.archiveSource(source.id);
    const update = await s1Request(web.base, "PUT", `/ops/agents/${agent.id}`, { config: { objective: "Watch", triggers: { onSourceChange: [source.id] } } });
    assert.equal(update.status, 400);
  });
});

describe("pack with collect and triggers", () => {
  it("imports and exports collect settings, triggers and the timezone", () => {
    const doc = loadPack();
    doc.timezone = "Asia/Tokyo";
    const sources = doc.sources as Record<string, unknown>[];
    (sources[0] as { mode: string; config: Record<string, unknown> }).mode = "collect";
    (sources[0] as { config: Record<string, unknown> }).config.collect = { everyHours: 12 };
    const agents = doc.agents as { config: Record<string, unknown> }[];
    (agents[0] as { config: Record<string, unknown> }).config.triggers = { onSourceChange: ["demo-source"] };
    const dry = pack.importPack(doc, { dryRun: true });
    assert.deepEqual(dry.plan.agents.create, ["weekly-review"]);
    assert.notEqual(store.getTimezone(), "Asia/Tokyo");
    pack.importPack(doc, { dryRun: false });
    assert.equal(store.getTimezone(), "Asia/Tokyo");
    assert.deepEqual((store.getSource("demo-source")?.config as McpSourceConfig).collect, { everyHours: 12, lookbackDays: 35, changeThresholdPct: 10 });
    assert.deepEqual(store.getAgent("weekly-review")?.config.triggers, { onSourceChange: ["demo-source"], debounceHours: 6 });
    const exported = pack.exportPack();
    assert.equal(exported.timezone, "Asia/Tokyo");
    assert.deepEqual((exported.sources.find((item) => item.id === "demo-source")?.config as McpSourceConfig).collect, { everyHours: 12, lookbackDays: 35, changeThresholdPct: 10 });
    assert.deepEqual(exported.agents[0]?.config.triggers, { onSourceChange: ["demo-source"], debounceHours: 6 });
    const again = pack.importPack(JSON.parse(JSON.stringify(exported)), { dryRun: false });
    assert.deepEqual(again.plan.agents.unchanged, ["weekly-review"]);
    assert.deepEqual(again.plan.sources.unchanged.sort(), ["demo-files", "demo-source"]);
  });

  it("still imports an old pack without the new fields and rejects unknown trigger sources", () => {
    const result = pack.importPack(loadPack(), { dryRun: false });
    assert.deepEqual(result.plan.agents.create, ["weekly-review"]);
    assert.equal("triggers" in (store.getAgent("weekly-review")?.config ?? {}), false);
    assert.equal("collect" in (store.getSource("demo-source")?.config ?? {}), false);
    assert.deepEqual(pack.importPack(loadPack(), { dryRun: false }).plan.agents.unchanged, ["weekly-review"]);
    const doc = loadPack();
    ((doc.agents as { config: Record<string, unknown> }[])[0] as { config: Record<string, unknown> }).config.triggers = { onSourceChange: ["nowhere"] };
    assert.throws(() => pack.parsePack(doc), /agent "weekly-review" references unknown source "nowhere"/);
  });
});

describe("snapshot diff", () => {
  const series = (values: (number | null)[], dimensions: Record<string, string> = { b: "2", a: "1" }): SnapshotSeries[] => [
    { metric: "m", unit: "u", dimensions, points: values.map((value, index) => ({ from: `2026-01-0${index + 1}`, to: `2026-01-0${index + 2}`, value, completeness: "complete" })) },
  ];

  it("counts changes from null, 0 and to null, and ignores changes at or under the threshold", () => {
    const result = diff.diffSnapshots(series([null, 0, 5, 100, 100, 100]), series([1, 3, null, 110, 111, 100]), 10);
    assert.equal(result.changedValues, 4);
    assert.deepEqual(
      result.items.map((item) => [item.from, item.previous, item.current, item.deltaPct]),
      [
        ["2026-01-01", null, 1, null],
        ["2026-01-02", 0, 3, null],
        ["2026-01-03", 5, null, null],
        ["2026-01-05", 100, 111, 11],
      ],
    );
    assert.equal(diff.diffSnapshots(series([1]), series([1], { a: "1", b: "2" }), 0).total, 0, "dimension order does not matter");
    assert.equal(diff.diffSnapshots(series([1]), series([1], { a: "1" }), 0).total, 2);
    assert.equal(diff.seriesKey(series([])[0] as SnapshotSeries), JSON.stringify(["m", [["a", "1"], ["b", "2"]]]));
  });

  it("ignores removed points that end at or before the start of the new window", () => {
    const days = (count: number): SnapshotSeries[] => [
      { metric: "m", unit: "u", dimensions: {}, points: Array.from({ length: count }, (_, index) => ({ from: `2026-01-0${index + 1}`, to: `2026-01-0${index + 2}`, value: index, completeness: "complete" as const })) },
    ];
    const previous = days(5);
    const current = days(5).map((entry) => ({ ...entry, points: entry.points.slice(3) }));
    assert.equal(diff.diffSnapshots(previous, current, 10).removedPoints, 3);
    assert.equal(diff.diffSnapshots(previous, current, 10, null).removedPoints, 3);
    assert.equal(diff.diffSnapshots(previous, current, 10, "2026-01-04").removedPoints, 0);
    assert.equal(diff.diffSnapshots(previous, current, 10, "2026-01-04T00:00:00Z").removedPoints, 0);
    assert.equal(diff.diffSnapshots(previous, current, 10, "2026-01-03").removedPoints, 1);
    assert.equal(diff.diffSnapshots(previous, current, 10, "2026-01-01").removedPoints, 3);
    assert.equal(diff.diffSnapshots(previous, current, 10, "2026-01-04").total, 0);
  });

  describe("clipped window start", () => {
    const line = (metric: string, points: [string, string, number][]): SnapshotSeries => ({
      metric,
      unit: "USD",
      dimensions: {},
      points: points.map(([from, to, value]) => ({ from, to, value, completeness: "complete" as const })),
    });

    it("treats a re-clipped first month as the same point, not removed plus new", () => {
      const previous = [line("cost", [["2026-10-14", "2026-10-31", 80], ["2026-11-01", "2026-11-18", 50]])];
      const current = [line("cost", [["2026-10-15", "2026-10-31", 76], ["2026-11-01", "2026-11-18", 50]])];
      const result = diff.diffSnapshots(previous, current, 1, "2026-10-15");
      assert.deepEqual([result.newPoints, result.removedPoints, result.changedValues, result.total], [0, 0, 0, 0]);
      assert.deepEqual(result.items, []);
      const withoutWindow = diff.diffSnapshots(previous, current, 1);
      assert.deepEqual([withoutWindow.newPoints, withoutWindow.removedPoints], [1, 1]);
    });

    it("keeps a real change after the clipped month visible", () => {
      const previous = [line("cost", [["2026-10-14", "2026-10-31", 80], ["2026-11-01", "2026-11-18", 50]])];
      const current = [line("cost", [["2026-10-15", "2026-10-31", 76], ["2026-11-01", "2026-11-18", 90]])];
      const result = diff.diffSnapshots(previous, current, 10, "2026-10-15");
      assert.deepEqual([result.newPoints, result.removedPoints, result.changedValues], [0, 0, 1]);
      assert.equal(result.items[0]?.from, "2026-11-01");
    });

    it("does not pair points of another month or another series", () => {
      const previous = [line("cost", [["2026-10-14", "2026-10-31", 80], ["2026-11-01", "2026-11-18", 50]])];
      const otherMonth = diff.diffSnapshots(previous, [line("cost", [["2026-12-15", "2026-12-18", 1]])], 1, "2026-12-15");
      assert.deepEqual([otherMonth.newPoints, otherMonth.removedPoints], [1, 0]);
      const otherSeries = diff.diffSnapshots(previous, [line("tokens", [["2026-10-15", "2026-10-31", 76]])], 1, "2026-10-15");
      assert.deepEqual([otherSeries.newPoints, otherSeries.removedPoints], [1, 1]);
      assert.equal(otherSeries.items.find((entry) => entry.kind === "removed")?.from, "2026-11-01");
    });

    it("ignores points that left a window moved forward by 24 h without pairing daily points", () => {
      const previous = [line("cost", [["2026-11-01", "2026-11-02", 1], ["2026-11-02", "2026-11-03", 2], ["2026-11-03", "2026-11-04", 3]])];
      const current = [line("cost", [["2026-11-02", "2026-11-03", 2], ["2026-11-03", "2026-11-04", 3], ["2026-11-04", "2026-11-05", 4]])];
      const result = diff.diffSnapshots(previous, current, 10, "2026-11-02");
      assert.deepEqual([result.newPoints, result.removedPoints, result.changedValues], [1, 0, 0]);
      assert.equal(result.items[0]?.from, "2026-11-04");
    });

    it("ignores points that left a window moved forward by the lookback", () => {
      const previous = [line("cost", [["2026-09-10", "2026-09-30", 7], ["2026-10-01", "2026-10-31", 8]])];
      const current = [line("cost", [["2026-10-01", "2026-10-31", 8]])];
      assert.equal(diff.diffSnapshots(previous, current, 10, "2026-10-01").total, 0);
      assert.equal(diff.diffSnapshots(previous, current, 10).removedPoints, 1);
    });
  });

  it("describes each kind of change", () => {
    const [changed] = diff.diffSnapshots(series([100]), series([40]), 10).items;
    assert.equal(diff.describeChange(changed as ChangeItem), "changed m {a=1, b=2} 2026-01-01..2026-01-02: 100 -> 40 u (-60%)");
    const [missing] = diff.diffSnapshots(series([100]), series([null]), 10).items;
    assert.equal(diff.describeChange(missing as ChangeItem), "changed m {a=1, b=2} 2026-01-01..2026-01-02: 100 -> no value u");
    const [added] = diff.diffSnapshots(series([], {}), series([7], {}), 10).items;
    assert.equal(diff.describeChange(added as ChangeItem), "new point m 2026-01-01..2026-01-02: 7 u");
    const [removed] = diff.diffSnapshots(series([null], {}), series([], {}), 10).items;
    assert.equal(diff.describeChange(removed as ChangeItem), "removed point m 2026-01-01..2026-01-02 (was no value u)");
    assert.equal(diff.deltaPct(-50, -25), 50);
  });
});
