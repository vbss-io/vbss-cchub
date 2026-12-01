import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { KeyMetricRef, NotificationRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-watch-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const actions = await import("../src/operations/hub-actions.js");
const keyMetrics = await import("../src/operations/key-metrics.js");
const monitor = await import("../src/operations/pin-monitor.js");
const overview = await import("../src/operations/overview.js");
const { db } = await import("../src/db.js");

let clock = Date.parse("2026-04-10T10:00:00Z");

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
  });
});

after(() => {
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_notifications; DELETE FROM ops_pin_states;`);
  store.upsertProject("alpha", "Alpha");
  clock = Date.parse("2026-04-10T10:00:00Z");
});

const month = (index: number, value: number | null, completeness: SnapshotPoint["completeness"] = "complete"): SnapshotPoint => ({
  from: `2026-0${index + 1}-01`,
  to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10),
  value,
  completeness: value === null ? "unknown" : completeness,
});

const series = (metric: string, points: SnapshotPoint[], unit = "USD"): SnapshotSeries => ({ metric, unit, dimensions: {}, points });

const snapshot = (items: SnapshotSeries[]): SourceSnapshot => ({ contractVersion: 1, revision: `r${clock}`, period: { from: "2026-01-01", to: "2026-04-30" }, generatedAt: "2026-04-01T00:00:00Z", series: items, rawRef: null, notes: [] });

function makeSource(id: string): void {
  store.createSource({ name: `Source ${id}`, kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, id);
}

function collect(sourceId: string, items: SnapshotSeries[]): void {
  clock += 3_600_000;
  const stored = collectStore.insertSnapshot(sourceId, snapshot(items), clock);
  collectStore.insertCollectionRun({ sourceId, startedAt: clock, finishedAt: clock + 1, status: "ok", snapshotId: stored.id, error: null, changes: null });
  store.recordSourceCollection(sourceId, clock, "ok");
  monitor.monitorSource({ sourceId, collectedAt: clock });
}

const sent = (): NotificationRecord[] => actions.listNotifications({ limit: 500 }).reverse();

const pinned = () => overview.projectOverview("alpha").pinned[0] as ReturnType<typeof overview.projectOverview>["pinned"][number];

const parse = (extra: Record<string, unknown>): KeyMetricRef[] => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "revenue", ...extra }], "keyMetrics");

describe("change watch validation", () => {
  it("keeps a valid watch on the pin", () => {
    assert.deepEqual(parse({ watch: { changePct: 20, direction: "down", minBase: 100 } })[0]?.watch, { changePct: 20, direction: "down", minBase: 100 });
    assert.deepEqual(parse({ watch: { changePct: 5.5, direction: "any" } })[0]?.watch, { changePct: 5.5, direction: "any" });
    assert.equal(parse({ watch: null })[0]?.watch, undefined);
  });

  const refused: [string, unknown, RegExp][] = [
    ["a missing percent", { direction: "up" }, /watch\.changePct must be a finite number/],
    ["a zero percent", { changePct: 0, direction: "up" }, /above 0/],
    ["a huge percent", { changePct: 5000, direction: "up" }, /at most 1000/],
    ["a bad direction", { changePct: 10, direction: "sideways" }, /watch\.direction must be one of: down, up, any/],
    ["an unknown field", { changePct: 10, direction: "up", extra: 1 }, /unknown field "extra"/],
    ["a text minBase", { changePct: 10, direction: "up", minBase: "5" }, /watch\.minBase must be a finite number/],
    ["a non object", "down", /watch must be an object/],
  ];
  for (const [name, watch, expected] of refused) it(`refuses ${name}`, () => assert.throws(() => parse({ watch }), expected));

  it("accepts maxMetric as an alternative to max and refuses both", () => {
    const [ref] = parse({ limits: { maxMetric: { sourceId: "s2", metric: "budget" }, min: 1 } });
    assert.deepEqual(ref?.limits, { min: 1, maxMetric: { sourceId: "s2", metric: "budget" } });
    assert.throws(() => parse({ limits: { max: 5, maxMetric: { sourceId: "s2", metric: "budget" } } }), /alternatives/);
    assert.throws(() => parse({ limits: { maxMetric: { metric: "budget" } } }), /maxMetric\.sourceId/);
    assert.deepEqual(parse({ limits: { maxMetric: { sourceId: "s2", metric: "budget" } } })[0]?.limits, { maxMetric: { sourceId: "s2", metric: "budget" } });
  });
});

describe("change watch evaluation", () => {
  const revenue = (previous: number, latest: number, completeness: SnapshotPoint["completeness"] = "complete"): SnapshotSeries[] => [series("revenue", [month(0, 50), month(1, previous), month(2, latest, completeness)])];
  const watch = (extra: Record<string, unknown> = {}): KeyMetricRef => ({ sourceId: "s1", metric: "revenue", label: "Revenue", watch: { changePct: 20, direction: "down", ...extra } }) as KeyMetricRef;

  it("warns once when the latest complete period dropped by the watched percent, with a recovery", () => {
    makeSource("s1");
    store.updateProject("alpha", { keyMetrics: [watch()] });
    collect("s1", revenue(100, 90));
    assert.deepEqual(sent(), []);
    assert.equal(pinned().state, "ok");
    assert.equal(pinned().watch?.breached, false);
    collect("s1", revenue(100, 70));
    const [alert, ...rest] = sent();
    assert.equal(rest.length, 0);
    assert.equal(alert?.severity, "warning");
    assert.match(alert?.title ?? "", /^Alpha: Revenue is \$70\.00 \(-30% against the previous complete period \(a drop of 20% or more is watched\)\)$/);
    assert.match(alert?.body ?? "", /Watch triggered: -30% against/);
    assert.equal(pinned().state, "warning");
    assert.equal(pinned().watch?.pct, -30);
    collect("s1", revenue(100, 70));
    assert.equal(sent().length, 1);
    collect("s1", revenue(100, 95));
    collect("s1", revenue(100, 95));
    const messages = sent();
    assert.equal(messages.length, 2);
    assert.equal(messages[1]?.severity, "info");
    assert.match(messages[1]?.title ?? "", /is back within limits/);
  });

  const directions: [string, "down" | "up" | "any", number, number, boolean][] = [
    ["down on a drop of exactly the percent", "down", 100, 80, true],
    ["down ignores a rise", "down", 100, 150, false],
    ["up on a rise", "up", 100, 125, true],
    ["up ignores a drop", "up", 100, 10, false],
    ["any on a drop", "any", 100, 70, true],
    ["any on a rise", "any", 100, 130, true],
    ["any inside the band", "any", 100, 110, false],
  ];
  for (const [name, direction, previous, latest, breached] of directions) {
    it(`${name}`, () => {
      makeSource("s1");
      store.updateProject("alpha", { keyMetrics: [watch({ direction })] });
      collect("s1", revenue(previous, latest));
      assert.equal(pinned().watch?.breached, breached);
      assert.equal(pinned().state, breached ? "warning" : "ok");
    });
  }

  it("does not watch when the previous value is under minBase", () => {
    makeSource("s1");
    store.updateProject("alpha", { keyMetrics: [watch({ minBase: 50 })] });
    collect("s1", revenue(40, 10));
    assert.equal(pinned().watch?.breached, false);
    assert.deepEqual(sent(), []);
    collect("s1", revenue(60, 10));
    assert.equal(pinned().watch?.breached, true);
  });

  it("never watches an open period or an unknown previous, and never from zero", () => {
    makeSource("s1");
    store.updateProject("alpha", { keyMetrics: [watch()] });
    collect("s1", [series("revenue", [month(0, 100), month(1, 100), month(2, 1, "partial")])]);
    assert.equal(pinned().watch?.breached, false);
    assert.equal(pinned().watch?.pct, null);
    collect("s1", [series("revenue", [month(1, 0), month(2, 0)])]);
    assert.equal(pinned().watch?.breached, false);
    collect("s1", [series("revenue", [month(2, 5)])]);
    assert.equal(pinned().watch?.breached, false);
    assert.deepEqual(sent(), []);
  });

  it("combines with limits and keeps the worst state and the limit text", () => {
    makeSource("s1");
    store.updateProject("alpha", { keyMetrics: [{ ...watch(), limits: { criticalMin: 50 } }] });
    collect("s1", revenue(100, 40));
    assert.equal(pinned().state, "critical");
    assert.match(pinned().crossed?.text ?? "", /below the critical minimum/);
    assert.equal(pinned().watch?.breached, true);
  });

  it("is listed with the other pins of a source that is not collected any more as stale", () => {
    makeSource("s1");
    store.updateProject("alpha", { keyMetrics: [watch()] });
    collect("s1", revenue(100, 70));
    assert.equal(pinned().state, "warning");
    collect("s1", [series("revenue", [month(2, null)])]);
    assert.equal(pinned().state, "warning");
    assert.equal(pinned().stale, true);
  });
});

describe("maxMetric", () => {
  const forecast = (value: number | null): SnapshotSeries[] => [series("forecast", [month(1, 50), month(2, value)])];
  const budget = (value: number | null, unit = "USD"): SnapshotSeries[] => [series("budget", [month(1, 80), month(2, value)], unit)];
  const pin = (): KeyMetricRef => ({ sourceId: "s1", metric: "forecast", label: "Forecast", limits: { maxMetric: { sourceId: "s2", metric: "budget" } } });

  it("breaches when the value is above the other metric and recovers when it is not", () => {
    makeSource("s1");
    makeSource("s2");
    store.updateProject("alpha", { keyMetrics: [pin()] });
    collect("s2", budget(100));
    collect("s1", forecast(90));
    assert.equal(pinned().state, "ok");
    assert.deepEqual(sent(), []);
    collect("s1", forecast(130));
    assert.equal(pinned().state, "warning");
    assert.equal(pinned().crossed?.text, "above budget of $100.00");
    const [alert] = sent();
    assert.equal(alert?.severity, "warning");
    assert.match(alert?.title ?? "", /Forecast is \$130\.00 \(above budget of \$100\.00\)/);
  });

  it("re-evaluates when the other source changes", () => {
    makeSource("s1");
    makeSource("s2");
    store.updateProject("alpha", { keyMetrics: [pin()] });
    collect("s1", forecast(130));
    assert.equal(pinned().state, "ok");
    assert.match(pinned().cannotEvaluate ?? "", /cannot evaluate: no value is known for s2\/budget/);
    collect("s2", budget(100));
    assert.equal(pinned().state, "warning");
    assert.equal(pinned().cannotEvaluate, null);
    assert.equal(sent().length, 1);
  });

  it("is no breach and flagged when the other metric is unknown", () => {
    makeSource("s1");
    makeSource("s2");
    store.updateProject("alpha", { keyMetrics: [pin()] });
    collect("s2", [series("budget", [month(2, null)])]);
    collect("s1", forecast(130));
    assert.equal(pinned().state, "ok");
    assert.match(pinned().cannotEvaluate ?? "", /cannot evaluate/);
    assert.deepEqual(sent(), []);
  });

  it("is flagged when the units differ", () => {
    makeSource("s1");
    makeSource("s2");
    store.updateProject("alpha", { keyMetrics: [pin()] });
    collect("s2", budget(100, "EUR"));
    collect("s1", forecast(130));
    assert.equal(pinned().state, "ok");
    assert.match(pinned().cannotEvaluate ?? "", /is in EUR, not USD/);
  });

  it("combines with a numeric min", () => {
    makeSource("s1");
    makeSource("s2");
    store.updateProject("alpha", { keyMetrics: [{ ...pin(), limits: { min: 200, maxMetric: { sourceId: "s2", metric: "budget" } } }] });
    collect("s2", budget(100));
    collect("s1", forecast(130));
    assert.equal(pinned().state, "warning");
    assert.equal(pinned().crossed?.text, "below the minimum of $200.00");
    assert.deepEqual(monitor.pinSourcesFor(store.getProject("alpha") as never, "s2"), ["s1"]);
    assert.deepEqual(monitor.pinSourcesFor(store.getProject("alpha") as never, "s9"), []);
  });
});
