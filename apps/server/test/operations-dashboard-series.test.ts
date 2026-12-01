import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { Completeness, SnapshotPoint } from "../src/operations/source-contract.js";
import type { ProjectRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-dash-series-", { HUB_DELEGATION: "1" });
const series = await import("../src/operations/dashboard-series.js");
const { db } = await import("../src/db.js");

after(() => {
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const NOW = Date.parse("2026-12-05T10:00:00Z");

const projects: ProjectRecord[] = [
  { id: "alpha", name: "Alpha", slug: "alpha", keyMetrics: [], createdAt: 0, updatedAt: 0 },
  { id: "beta", name: "Beta", slug: "beta-app", keyMetrics: [], createdAt: 0, updatedAt: 0 },
];

const pt = (from: string, to: string, value: number | null, completeness: Completeness = "complete"): SnapshotPoint => ({ from, to, value, completeness: value === null ? "unknown" : completeness });

const OCT = pt("2026-10-01", "2026-10-31", 100);
const NOV = pt("2026-11-01", "2026-11-30", 150);

interface Spec {
  metric?: string;
  unit?: string;
  dimensions?: Record<string, string>;
  points: SnapshotPoint[];
  source?: string;
  projects?: string[];
}

function build(specs: Spec[], now = NOW): ReturnType<typeof series.indexOf> {
  const entries = specs.map((spec) => {
    const dimensions = spec.dimensions ?? {};
    return {
      sourceId: spec.source ?? "src",
      sourceName: `Name of ${spec.source ?? "src"}`,
      series: { metric: spec.metric ?? "cost", unit: spec.unit ?? "USD", dimensions, points: spec.points },
      points: [...spec.points],
      projects: spec.projects ?? (dimensions.project === undefined ? ["alpha"] : [dimensions.project]),
      explicit: dimensions.project !== undefined,
    };
  });
  return series.indexOf(entries, projects, now, now);
}

const sel = (extra: Record<string, unknown> = {}) => ({ sourceId: "src", metric: "cost", ...extra }) as import("../src/operations/dashboard-layout.js").Selector;

describe("readSelector states", () => {
  it("says no-series when nothing matches, never zero", () => {
    const value = series.readSelector(build([{ points: [OCT] }]), sel({ metric: "other" }));
    assert.equal(value.state, "no-series");
    assert.equal(value.value, null);
    assert.equal(value.matched, 0);
    assert.equal(value.sourceName, "Name of src");
    assert.equal(value.metric, "other");
  });

  it("says no-series for a source nobody collected", () => {
    const value = series.readSelector(build([{ points: [OCT] }]), sel({ sourceId: "ghost" }));
    assert.equal(value.state, "no-series");
    assert.equal(value.sourceName, null);
  });

  it("says no-data when the series has no points or only unknown ones", () => {
    assert.equal(series.readSelector(build([{ points: [] }]), sel()).state, "no-data");
    const unknown = series.readSelector(build([{ points: [pt("2026-11-01", "2026-11-30", null)] }]), sel());
    assert.equal(unknown.state, "no-data");
    assert.equal(unknown.value, null);
    assert.equal(unknown.matched, 1);
  });

  it("reads the latest period with its previous and the change", () => {
    const value = series.readSelector(build([{ points: [OCT, NOV] }]), sel());
    assert.equal(value.state, "ok");
    assert.equal(value.value, 150);
    assert.equal(value.unit, "USD");
    assert.equal(value.format, "currency");
    assert.deepEqual(value.period, { from: "2026-11-01", to: "2026-11-30", partial: false, granularity: "month", label: "Nov 2026" });
    assert.deepEqual(value.previous, { value: 100, period: { from: "2026-10-01", to: "2026-10-31", partial: false, granularity: "month", label: "Oct 2026" } });
    assert.deepEqual(value.change, { kind: "change", pct: 50, abs: 50, comparable: true, partial: false, reason: null });
    assert.equal(value.stale, null);
    assert.equal(value.sourceName, "Name of src");
  });

  it("headlines the latest complete period and returns the partial one next to it as current", () => {
    const partial = pt("2026-11-01", "2026-11-14", 60, "partial");
    const value = series.readSelector(build([{ points: [pt("2026-09-01", "2026-09-30", 80), OCT, partial] }], Date.parse("2026-11-14T10:00:00Z")), sel());
    assert.equal(value.value, 100);
    assert.equal(value.period?.label, "Oct 2026");
    assert.equal(value.period?.partial, false);
    assert.equal(value.previous?.value, 80);
    assert.deepEqual([value.change?.comparable, value.change?.partial, value.change?.pct], [true, false, 25]);
    assert.deepEqual([value.current?.value, value.current?.period.label, value.current?.period.partial, value.current?.elapsedPct], [60, "Nov 2026", true, 47]);
  });

  it("is a complete-versus-complete change on the first day of a month, with the day so far beside it", () => {
    const dec = pt("2026-12-01", "2026-12-01", 0, "partial");
    const value = series.readSelector(build([{ points: [OCT, NOV, dec] }], Date.parse("2026-12-01T10:00:00Z")), sel());
    assert.equal(value.value, 150);
    assert.equal(value.change?.pct, 50);
    assert.deepEqual([value.current?.value, value.current?.elapsedPct], [0, 3]);
    assert.equal(value.stale, null);
  });

  it("falls back to the partial period when no complete one exists, flagged as before", () => {
    const value = series.readSelector(build([{ points: [pt("2026-11-01", "2026-11-14", 60, "partial")] }]), sel());
    assert.equal(value.value, 60);
    assert.equal(value.period?.partial, true);
    assert.equal(value.current, null);
  });

  it("keeps the latest point of a gauge and takes the latest complete day of an additive daily series", () => {
    const gauge = series.readSelector(build([{ unit: "%", points: [pt("2026-12-01", "2026-12-01", 40), pt("2026-12-02", "2026-12-02", 55, "partial")] }]), sel());
    assert.deepEqual([gauge.value, gauge.current], [55, null]);
    const alerts = series.readSelector(build([{ metric: "dependabot_open", unit: "count", points: [pt("2026-12-01", "2026-12-01", 4), pt("2026-12-02", "2026-12-02", 6, "partial")] }]), sel({ metric: "dependabot_open" }));
    assert.equal(alerts.value, 6);
    const clicks = series.readSelector(build([{ unit: "count", points: [pt("2026-12-01", "2026-12-01", 40), pt("2026-12-02", "2026-12-02", 5, "partial")] }]), sel());
    assert.deepEqual([clicks.value, clicks.current?.value, clicks.current?.elapsedPct], [40, 5, 100]);
  });

  it("derives elapsed time for a week from the earlier period length", () => {
    const value = series.readSelector(build([{ points: [pt("2026-11-16", "2026-11-22", 10), pt("2026-11-23", "2026-11-25", 4, "partial")] }], Date.parse("2026-11-26T00:00:00Z")), sel());
    assert.deepEqual([value.value, value.current?.elapsedPct], [10, 57]);
  });

  it("settles a period that ended before the day of the collection unless it is unknown", () => {
    const entry = (completeness: "partial" | "unknown", to: string) => series.indexedSeries("src", "S", { metric: "cost", unit: "USD", dimensions: {}, points: [{ from: "2026-11-01", to, value: 5, completeness }] }, ["alpha"], false, Date.parse("2026-12-01T08:00:00Z"));
    assert.equal(entry("partial", "2026-11-30").points[0]?.completeness, "complete");
    assert.equal(entry("partial", "2026-12-01").points[0]?.completeness, "partial");
    assert.equal(entry("unknown", "2026-11-30").points[0]?.completeness, "unknown");
    assert.equal(series.indexedSeries("src", "S", { metric: "cost", unit: "USD", dimensions: {}, points: [{ from: "2026-11-01", to: "2026-11-30", value: 5, completeness: "partial" }] }, [], false).points[0]?.completeness, "partial");
  });

  it("measures the time that has passed from the calendar and the collection day, never from the point range", () => {
    const full = pt("2026-12-01", "2026-12-31", 1, "partial");
    const value = series.readSelector(build([{ points: [NOV, full] }], Date.parse("2026-12-01T10:00:00Z")), sel());
    assert.deepEqual([value.value, value.current?.elapsedPct], [150, 3]);
    const entry = series.indexedSeries("src", "S", { metric: "cost", unit: "USD", dimensions: {}, points: [NOV, full] }, ["alpha"], false, Date.parse("2026-12-16T08:00:00Z"));
    const later = series.readSelector(series.indexOf([entry], projects, Date.parse("2026-12-30T00:00:00Z")), sel());
    assert.equal(later.current?.elapsedPct, 52);
  });

  it("infers down is better from Portuguese and Spanish cost and failure words", () => {
    for (const metric of ["custo", "custos_mensais", "gasto", "gastos", "falha", "falhas", "erro", "erros", "Custo Total"]) assert.equal(series.defaultBetter(metric), "down", metric);
    assert.equal(series.defaultBetter("receita"), "up");
  });

  it("renders a value of zero as zero, never as missing", () => {
    const value = series.readSelector(build([{ points: [OCT, pt("2026-11-01", "2026-11-30", 0)] }]), sel());
    assert.deepEqual([value.state, value.value, value.change?.pct], ["ok", 0, -100]);
    const share = series.readShare(build([{ dimensions: { project: "alpha" }, points: [pt("2026-11-01", "2026-11-30", 0)] }]), sel(), "project");
    assert.deepEqual([share.state, share.rows[0]?.value, share.total], ["ok", 0, 0]);
  });

  it("lists zero breakdown items only when fewer than four items exist", () => {
    const split = (service: string, amount: number): Spec => ({ dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", amount)] });
    const few = build([{ points: [NOV] }, split("a", 5), split("b", 0), split("c", 0)]);
    assert.deepEqual(series.readBreakdown(few, sel(), "service", null, series.readSelector(few, sel()))?.items.map((item) => item.value), ["a", "b", "c"]);
    const many = build([{ points: [NOV] }, split("a", 5), split("b", 0), split("c", 0), split("d", 1)]);
    assert.deepEqual(series.readBreakdown(many, sel(), "service", null, series.readSelector(many, sel()))?.items.map((item) => item.value), ["a", "d"]);
    const allZero = build([{ points: [NOV] }, split("a", 0), split("b", 0), split("c", 0), split("d", 0)]);
    assert.equal(series.readBreakdown(allZero, sel(), "service", null, series.readSelector(allZero, sel())), null);
  });

  it("shares the latest complete period and shows the partial one as current", () => {
    const grp = (project: string, nov: number, dec: number): Spec => ({ dimensions: { project }, points: [pt("2026-11-01", "2026-11-30", nov), pt("2026-12-01", "2026-12-02", dec, "partial")] });
    const share = series.readShare(build([grp("alpha", 30, 1), grp("beta", 10, 0)], Date.parse("2026-12-02T10:00:00Z")), sel(), "project");
    assert.deepEqual([share.period?.label, share.total, share.current?.value, share.current?.period.label, share.current?.elapsedPct], ["Nov 2026", 40, 1, "Dec 2026", 6]);
    const onlyPartial = series.readShare(build([{ dimensions: { project: "alpha" }, points: [pt("2026-12-01", "2026-12-02", 3, "partial")] }]), sel(), "project");
    assert.deepEqual([onlyPartial.period?.partial, onlyPartial.current], [true, null]);
  });

  it("infers the direction of good from the metric name and lets the selector decide", () => {
    const cases: [string, string][] = [["failed_runs", "down"], ["http_5xx", "down"], ["Latency", "down"], ["cost", "down"], ["dependabot_open", "down"], ["open alerts", "down"], ["rage_clicks", "down"], ["dead-clicks", "down"], ["past_due", "down"], ["refunds", "down"], ["avg_position", "neutral"], ["deployments", "neutral"], ["tokens_used", "neutral"], ["runs", "neutral"], ["revenue", "up"], ["clicks", "up"]];
    for (const [metric, better] of cases) assert.equal(series.defaultBetter(metric), better, metric);
    assert.equal(series.readSelector(build([{ metric: "errors", points: [NOV] }]), sel({ metric: "errors" })).better, "down");
    assert.equal(series.readSelector(build([{ metric: "errors", points: [NOV] }]), sel({ metric: "errors", better: "up" })).better, "up");
    assert.equal(series.readSelector(build([]), sel({ metric: "latency" })).better, "down");
  });

  it("has no change when there is a single period", () => {
    const value = series.readSelector(build([{ points: [NOV] }]), sel());
    assert.equal(value.previous, null);
    assert.equal(value.change?.comparable, false);
    assert.equal(value.change?.pct, null);
  });

  it("does not compare periods that are not consecutive", () => {
    const aug = pt("2026-08-01", "2026-08-31", 80);
    const value = series.readSelector(build([{ points: [aug, NOV] }]), sel());
    assert.equal(value.previous?.value, 80);
    assert.equal(value.change?.comparable, false);
    assert.equal(value.change?.reason, "The periods are not consecutive.");
  });

  it("does not compare with an earlier period that is itself incomplete", () => {
    const value = series.readSelector(build([{ points: [pt("2026-10-01", "2026-10-31", 100, "partial"), NOV] }]), sel());
    assert.equal(value.change?.comparable, false);
  });

  it("keeps a latest value of zero as zero and reports a rise from zero", () => {
    const value = series.readSelector(build([{ points: [pt("2026-10-01", "2026-10-31", 0), NOV] }]), sel());
    assert.equal(value.change?.kind, "from_zero");
    assert.equal(value.change?.abs, 150);
    assert.equal(series.readSelector(build([{ points: [pt("2026-11-01", "2026-11-30", 0)] }]), sel()).value, 0);
  });
});

describe("granularity", () => {
  const days = (count: number): SnapshotPoint[] => Array.from({ length: count }, (_, index) => pt(`2026-12-0${index + 1}`, `2026-12-0${index + 1}`, 10 + index));

  it("prefers the coarsest granularity a series has and never compares a month with a day", () => {
    const value = series.readSelector(build([{ points: [OCT, NOV, ...days(3)] }]), sel());
    assert.equal(value.period?.granularity, "month");
    assert.equal(value.value, 150);
    assert.equal(value.previous?.value, 100);
  });

  it("reads daily series by day", () => {
    const value = series.readSelector(build([{ points: days(3) }]), sel());
    assert.equal(value.period?.granularity, "day");
    assert.equal(value.period?.label, "Dec 3");
    assert.equal(value.value, 12);
    assert.equal(value.previous?.value, 11);
    assert.equal(value.change?.comparable, true);
  });

  it("classifies week, month, quarter and year lengths", () => {
    const cases: [string, string, string][] = [
      ["2026-12-01", "2026-12-01", "day"],
      ["2026-12-01", "2026-12-07", "week"],
      ["2026-02-01", "2026-02-28", "month"],
      ["2026-01-01", "2026-03-31", "quarter"],
      ["2026-01-01", "2026-12-31", "year"],
    ];
    for (const [from, to, expected] of cases) assert.equal(series.granularityOf({ from, to }), expected);
  });

  it("compares February with January as whole months", () => {
    const jan = pt("2026-01-01", "2026-01-31", 100);
    const feb = pt("2026-02-01", "2026-02-28", 110);
    const value = series.readSelector(build([{ points: [jan, feb] }], Date.parse("2026-03-05T00:00:00Z")), sel());
    assert.equal(value.change?.comparable, true);
    assert.equal(value.change?.pct, 10);
  });
});

describe("stale data", () => {
  it("flags a latest period older than twice its own length with the age", () => {
    const value = series.readSelector(build([{ points: [OCT, NOV] }], Date.parse("2027-02-10T00:00:00Z")), sel());
    assert.deepEqual(value.stale, { ageDays: 72 });
  });

  it("does not flag a month that ended two weeks ago", () => {
    assert.equal(series.readSelector(build([{ points: [OCT, NOV] }], Date.parse("2026-12-14T00:00:00Z")), sel()).stale, null);
  });

  it("flags a daily series that is three days old", () => {
    const value = series.readSelector(build([{ points: [pt("2026-12-01", "2026-12-01", 5)] }], Date.parse("2026-12-04T10:00:00Z")), sel());
    assert.deepEqual(value.stale, { ageDays: 3 });
  });
});

describe("combining several series", () => {
  const byProject = (project: string, value: number, extra: Record<string, string> = {}): Spec => ({ dimensions: { project, ...extra }, points: [pt("2026-10-01", "2026-10-31", value / 2), pt("2026-11-01", "2026-11-30", value)] });

  it("sums additive units across projects", () => {
    const value = series.readSelector(build([byProject("alpha", 10), byProject("beta", 20)]), sel());
    assert.equal(value.value, 30);
    assert.equal(value.matched, 2);
    assert.equal(value.aggregate, "sum");
    assert.equal(value.previous?.value, 15);
  });

  it("uses only the series of the selector project", () => {
    const value = series.readSelector(build([byProject("alpha", 10), byProject("beta", 20)]), sel({ projectId: "beta" }));
    assert.equal(value.value, 20);
    assert.equal(value.matched, 1);
  });

  it("takes the page project as default and lets an explicit null widen it", () => {
    const index = build([byProject("alpha", 10), byProject("beta", 20)]);
    assert.equal(series.readSelector(index, sel(), "alpha").value, 10);
    assert.equal(series.readSelector(index, sel({ projectId: null }), "alpha").value, 30);
    assert.equal(series.readSelector(index, sel({ projectId: "beta-app" }), "alpha").value, 20);
  });

  it("filters by every where pair and never mixes the total with its breakdown", () => {
    const total: Spec = { points: [NOV] };
    const split = (service: string, value: number): Spec => ({ dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", value)] });
    const index = build([total, split("compute", 100), split("storage", 50)]);
    assert.equal(series.readSelector(index, sel()).value, 150);
    assert.equal(series.readSelector(index, sel()).matched, 1);
    assert.equal(series.readSelector(index, sel({ where: { service: "compute" } })).value, 100);
    assert.equal(series.readSelector(index, sel({ where: { service: "none" } })).state, "no-series");
  });

  it("sums the slices of the coarsest breakdown when there is no total", () => {
    const split = (service: string, value: number): Spec => ({ dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", value)] });
    const deeper: Spec = { dimensions: { service: "compute", region: "eu" }, points: [pt("2026-11-01", "2026-11-30", 999)] };
    const value = series.readSelector(build([split("compute", 100), split("storage", 50), deeper]), sel());
    assert.equal(value.value, 150);
    assert.equal(value.matched, 2);
  });

  it("applies where on the project dimension through the project reference", () => {
    const index = build([byProject("alpha", 10), byProject("beta", 20)]);
    assert.equal(series.readSelector(index, sel({ where: { project: "beta-app" } })).value, 20);
  });

  it("leaves out a period one of the series does not have, never counting it as zero", () => {
    const only: Spec = { dimensions: { project: "alpha" }, points: [pt("2026-10-01", "2026-10-31", 5), pt("2026-11-01", "2026-11-30", 7)] };
    const lagging: Spec = { dimensions: { project: "beta" }, points: [pt("2026-10-01", "2026-10-31", 3)] };
    const value = series.readSelector(build([only, lagging]), sel());
    assert.equal(value.value, 7);
    assert.equal(value.period?.label, "Nov 2026");
    assert.deepEqual(value.coverage, { used: 1, total: 2 });
    assert.equal(value.previous?.value, 8);
  });

  it("ignores series without points, counts them, and shows the newest period of any series", () => {
    const specs: Spec[] = [
      { dimensions: { project: "alpha" }, points: [NOV] },
      { dimensions: { project: "beta" }, points: [OCT] },
      { dimensions: { project: "gamma" }, points: [] },
      { dimensions: { project: "delta" }, points: [pt("2026-11-01", "2026-11-30", null)] },
    ];
    const value = series.readSelector(build(specs), sel());
    assert.equal(value.state, "ok");
    assert.equal(value.value, 150);
    assert.equal(value.withoutData, 2);
    assert.deepEqual(value.coverage, { used: 1, total: 4 });
    assert.equal(value.previous?.value, 100);
    assert.equal(value.stale, null);
  });

  it("is no-data when every matching series is empty and keeps the count", () => {
    const value = series.readSelector(build([{ dimensions: { project: "alpha" }, points: [] }, { dimensions: { project: "beta" }, points: [] }]), sel());
    assert.deepEqual([value.state, value.withoutData, value.matched], ["no-data", 2, 2]);
  });

  it("averages, takes the min and the max over only the series that have the latest period", () => {
    const specs: Spec[] = [10, 30].map((value, index) => ({ unit: "%", dimensions: { project: index === 0 ? "alpha" : "beta" }, points: [pt("2026-10-01", "2026-10-31", value), ...(index === 0 ? [pt("2026-11-01", "2026-11-30", 50)] : [])] }));
    assert.equal(series.readSelector(build(specs), sel()).value, 50);
    const both: Spec[] = [10, 30].map((value, index) => ({ dimensions: { project: index === 0 ? "alpha" : "beta" }, points: [pt("2026-11-01", "2026-11-30", value)] }));
    for (const [aggregate, expected] of [["avg", 20], ["min", 10], ["max", 30]] as const) assert.equal(series.readSelector(build(both), sel({ aggregate })).value, expected);
  });

  it("does not let an empty total hide the breakdown that has data", () => {
    const index = build([{ points: [] }, { dimensions: { service: "a" }, points: [NOV] }, { dimensions: { service: "b" }, points: [NOV] }]);
    const value = series.readSelector(index, sel());
    assert.equal(value.value, 300);
    assert.equal(value.matched, 2);
  });

  it("marks the sum partial when one slice is partial", () => {
    const a: Spec = { dimensions: { project: "alpha" }, points: [pt("2026-11-01", "2026-11-14", 5, "partial")] };
    const b: Spec = { dimensions: { project: "beta" }, points: [pt("2026-11-01", "2026-11-14", 7)] };
    assert.equal(series.readSelector(build([a, b]), sel()).period?.partial, true);
  });

  it("refuses to combine different units", () => {
    const a: Spec = { dimensions: { project: "alpha" }, unit: "USD", points: [NOV] };
    const b: Spec = { dimensions: { project: "beta" }, unit: "EUR", points: [NOV] };
    const value = series.readSelector(build([a, b]), sel());
    assert.equal(value.state, "no-data");
    assert.match(value.note ?? "", /different units/);
    assert.equal(value.value, null);
  });

  it("notes several breakdown levels of the same size", () => {
    const a: Spec = { dimensions: { service: "x" }, points: [NOV] };
    const b: Spec = { dimensions: { region: "eu" }, points: [NOV] };
    assert.match(series.readSelector(build([a, b]), sel()).note ?? "", /coarsest/);
  });
});

describe("aggregate by unit", () => {
  const table: [string, string, number[], number][] = [
    ["USD", "sum", [10, 20], 30],
    ["count", "sum", [3, 4], 7],
    ["", "sum", [3, 4], 7],
    ["bytes", "sum", [3, 4], 7],
    ["requests", "sum", [3, 4], 7],
    ["%", "avg", [40, 60], 50],
    ["ratio", "avg", [0.2, 0.4], 0.3],
    ["ms", "avg", [100, 300], 200],
    ["days", "avg", [10, 20], 15],
  ];
  for (const [unit, aggregate, values, expected] of table) {
    it(`combines ${unit === "" ? "(empty unit)" : unit} with ${aggregate}`, () => {
      const specs: Spec[] = values.map((value, index) => ({ dimensions: { project: index === 0 ? "alpha" : "beta" }, unit, points: [pt("2026-11-01", "2026-11-30", value)] }));
      const value = series.readSelector(build(specs), sel());
      assert.equal(value.aggregate, aggregate);
      assert.ok(Math.abs((value.value as number) - expected) < 1e-9);
    });
  }

  it("honours an explicit aggregate", () => {
    const specs: Spec[] = [10, 40].map((value, index) => ({ dimensions: { project: index === 0 ? "alpha" : "beta" }, points: [pt("2026-11-01", "2026-11-30", value)] }));
    for (const [aggregate, expected] of [["avg", 25], ["min", 10], ["max", 40], ["sum", 50]] as const) assert.equal(series.readSelector(build(specs), sel({ aggregate })).value, expected);
  });

  it("derives the format from the unit unless the selector says one", () => {
    const cases: [string, string][] = [["USD", "currency"], ["%", "percent"], ["ms", "duration"], ["bytes", "bytes"], ["orders", "number"]];
    for (const [unit, format] of cases) assert.equal(series.readSelector(build([{ unit, points: [NOV] }]), sel()).format, format);
    assert.equal(series.readSelector(build([{ points: [NOV] }]), sel({ format: "number" })).format, "number");
  });
});

describe("readTrend", () => {
  it("returns the combined points oldest first, capped", () => {
    const points = Array.from({ length: 40 }, (_, index) => pt(`2026-10-${String((index % 28) + 1).padStart(2, "0")}`, `2026-10-${String((index % 28) + 1).padStart(2, "0")}`, index));
    const unique = [...new Map(points.map((item) => [item.from, item])).values()];
    const trend = series.readTrend(build([{ points: unique }]), sel());
    assert.equal(trend.points.length, unique.length);
    assert.equal(trend.points[0]?.from, unique[0]?.from);
    const many = Array.from({ length: 50 }, (_, index) => pt(new Date(Date.UTC(2022, index, 1)).toISOString().slice(0, 10), new Date(Date.UTC(2022, index + 1, 0)).toISOString().slice(0, 10), index));
    assert.equal(series.readTrend(build([{ points: many }]), sel()).points.length, series.TREND_POINTS_MAX);
  });

  it("carries the empty state with no points", () => {
    const trend = series.readTrend(build([]), sel());
    assert.equal(trend.state, "no-series");
    assert.deepEqual(trend.points, []);
  });

  it("flags the partial last point", () => {
    const trend = series.readTrend(build([{ points: [OCT, pt("2026-11-01", "2026-11-10", 20, "partial")] }]), sel());
    assert.deepEqual(trend.points.map((item) => item.partial), [false, true]);
  });

  it("keeps a short partial month in the month series when it follows a complete month", () => {
    const early = pt("2026-11-01", "2026-11-03", 4, "partial");
    assert.equal(series.readSelector(build([{ points: [OCT, early] }]), sel()).period?.granularity, "month");
    const mid = pt("2026-10-20", "2026-10-25", 4, "partial");
    assert.equal(series.readSelector(build([{ points: [pt("2026-09-01", "2026-09-30", 1), pt("2026-10-01", "2026-10-19", 3), mid] }]), sel()).period?.granularity, "month");
  });
});

describe("readShare", () => {
  const dimensioned = (project: string, value: number, extra: Record<string, string> = {}): Spec => ({ dimensions: { project, ...extra }, points: [pt("2026-11-01", "2026-11-30", value)] });

  it("shares a metric by project with value and percent and a total", () => {
    const share = series.readShare(build([dimensioned("alpha", 30), dimensioned("beta", 10)]), sel(), "project");
    assert.equal(share.state, "ok");
    assert.equal(share.total, 40);
    assert.deepEqual(share.rows.map((row) => [row.key, row.label, row.value, row.pct]), [["alpha", "Alpha", 30, 75], ["beta", "Beta", 10, 25]]);
    assert.equal(share.period?.label, "Nov 2026");
  });

  it("counts a source-level series for a single project and skips the one shared by several", () => {
    const single: Spec = { points: [pt("2026-11-01", "2026-11-30", 5)], projects: ["alpha"] };
    const shared: Spec = { metric: "cost", points: [pt("2026-11-01", "2026-11-30", 999)], projects: ["alpha", "beta"], dimensions: { kind: "x" } };
    const share = series.readShare(build([single, shared]), sel(), "project");
    assert.deepEqual(share.rows.map((row) => row.key), ["alpha"]);
    assert.equal(share.total, 5);
  });

  it("shares by a dimension, using the coarsest level inside each value", () => {
    const slice = (service: string, value: number): Spec => ({ dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", value)] });
    const deep: Spec = { dimensions: { service: "compute", region: "eu" }, points: [pt("2026-11-01", "2026-11-30", 500)] };
    const share = series.readShare(build([slice("compute", 60), slice("storage", 40), deep]), sel(), { dimension: "service" });
    assert.deepEqual(share.rows.map((row) => [row.label, row.value, row.pct]), [["compute", 60, 60], ["storage", 40, 40]]);
  });

  it("groups the tail into Other when top is smaller", () => {
    const specs = ["a", "b", "c", "d"].map((service, index) => ({ dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", 40 - index * 10)] }));
    const share = series.readShare(build(specs), sel(), { dimension: "service" }, 2);
    assert.deepEqual(share.rows.map((row) => row.label), ["a", "b", "Other"]);
    assert.equal(share.rows[2]?.value, 30);
    assert.equal(share.more, 2);
  });

  it("has no percentages for a ratio unit", () => {
    const specs = ["a", "b"].map((service, index) => ({ unit: "%", dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", 40 + index)] }));
    const share = series.readShare(build(specs), sel(), { dimension: "service" });
    assert.equal(share.total, null);
    assert.ok(share.rows.every((row) => row.pct === null));
  });

  it("omits groups that lack the newest period and counts them", () => {
    const old: Spec = { dimensions: { project: "beta" }, points: [pt("2026-10-01", "2026-10-31", 9)] };
    const share = series.readShare(build([dimensioned("alpha", 30), old]), sel(), "project");
    assert.deepEqual(share.rows.map((row) => row.key), ["alpha"]);
    assert.equal(share.omitted, 1);
  });

  it("marks the period partial when a group is partial", () => {
    const partial: Spec = { dimensions: { project: "alpha" }, points: [pt("2026-11-01", "2026-11-14", 5, "partial")] };
    assert.equal(series.readShare(build([partial]), sel(), "project").period?.partial, true);
  });

  it("answers no-series and refuses different units", () => {
    assert.equal(series.readShare(build([]), sel(), "project").state, "no-series");
    const a: Spec = { dimensions: { project: "alpha" }, unit: "USD", points: [NOV] };
    const b: Spec = { dimensions: { project: "beta" }, unit: "EUR", points: [NOV] };
    assert.equal(series.readShare(build([a, b]), sel(), "project").state, "no-data");
  });

  it("is no-data when the groups have no usable points", () => {
    assert.equal(series.readShare(build([{ dimensions: { project: "alpha" }, points: [] }]), sel(), "project").state, "no-data");
  });
});

describe("readBreakdown", () => {
  const split = (service: string, value: number): Spec => ({ dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", value)] });

  it("lists the top values of a dimension at the period of the main reading", () => {
    const index = build([{ points: [NOV] }, split("compute", 90), split("storage", 60)]);
    const main = series.readSelector(index, sel());
    const breakdown = series.readBreakdown(index, sel(), "service", null, main);
    assert.deepEqual(breakdown?.items.map((item) => [item.value, item.amount, item.share]), [["compute", 90, 60], ["storage", 60, 40]]);
    assert.equal(breakdown?.more, 0);
  });

  it("keeps only the top five and counts the rest", () => {
    const specs = ["a", "b", "c", "d", "e", "f", "g"].map((service, index) => split(service, 10 + index));
    const index = build([{ points: [NOV] }, ...specs]);
    const breakdown = series.readBreakdown(index, sel(), "service", null, series.readSelector(index, sel()));
    assert.equal(breakdown?.items.length, series.BREAKDOWN_MAX);
    assert.equal(breakdown?.more, 2);
  });

  it("is null when the main reading is empty or the dimension does not exist", () => {
    const index = build([{ points: [NOV] }]);
    assert.equal(series.readBreakdown(index, sel(), "service", null, series.readSelector(index, sel())), null);
    assert.equal(series.readBreakdown(index, sel({ metric: "x" }), "service", null, series.readSelector(index, sel({ metric: "x" }))), null);
  });
});

describe("defaults and speed", () => {
  it("reads sixty selectors over two thousand series in well under 150 ms", () => {
    const specs: Spec[] = [];
    for (let metric = 0; metric < 40; metric += 1) {
      for (let slice = 0; slice < 50; slice += 1) specs.push({ metric: `metric-${metric}`, dimensions: { project: slice % 2 === 0 ? "alpha" : "beta", slice: `s${slice}` }, points: [OCT, NOV] });
    }
    const index = build(specs);
    assert.equal(index.entries.length, 2000);
    const started = performance.now();
    for (let metric = 0; metric < 40; metric += 1) {
      series.readSelector(index, sel({ metric: `metric-${metric}` }));
      series.readSelector(index, sel({ metric: `metric-${metric}`, where: { slice: "s2" } }), "alpha");
    }
    for (let metric = 0; metric < 20; metric += 1) series.readShare(index, sel({ metric: `metric-${metric}` }), { dimension: "slice" });
    assert.ok(performance.now() - started < 150, "the selectors read within the budget");
  });

  it("exposes the default aggregate and format tables", () => {
    assert.equal(series.defaultAggregate("EUR"), "sum");
    assert.equal(series.defaultAggregate(" Percent "), "avg");
    assert.equal(series.defaultFormat("GBP"), "currency");
  });
});

describe("labels and edge cases", () => {
  it("labels weeks, quarters and years by their range or year", () => {
    const week = series.readSelector(build([{ points: [pt("2026-11-23", "2026-11-29", 5)] }], Date.parse("2026-11-30T00:00:00Z")), sel());
    assert.deepEqual([week.period?.granularity, week.period?.label], ["week", "Nov 23 to 29"]);
    const quarter = series.readSelector(build([{ points: [pt("2026-07-01", "2026-09-30", 5)] }], Date.parse("2026-10-05T00:00:00Z")), sel());
    assert.deepEqual([quarter.period?.granularity, quarter.period?.label], ["quarter", "Jul 1 to Sep 30"]);
    const year = series.readSelector(build([{ points: [pt("2026-01-01", "2026-12-31", 5)] }], Date.parse("2027-01-05T00:00:00Z")), sel());
    assert.deepEqual([year.period?.granularity, year.period?.label], ["year", "2026"]);
    const across = series.readSelector(build([{ points: [pt("2026-12-28", "2027-01-03", 5)] }], Date.parse("2027-01-04T00:00:00Z")), sel());
    assert.equal(across.period?.label, "Dec 28, 2026 to Jan 3, 2027");
    const day = series.readSelector(build([{ points: [pt("2026-12-01", "2026-12-01", 5, "partial")] }]), sel());
    assert.deepEqual([day.period?.label, day.period?.partial], ["Dec 1", true]);
  });

  it("drops a zero Other row and the zero rows of a long share, and says how many", () => {
    const values = [50, 40, 30, 20, 10, 5, 0, 0, 0];
    const specs: Spec[] = values.map((value, index) => ({ dimensions: { service: `s${index}` }, points: [NOV].map((point) => ({ ...point, value })) }));
    const share = series.readShare(build(specs), sel(), { dimension: "service" }, 6);
    assert.deepEqual(share.rows.map((row) => row.label), ["s0", "s1", "s2", "s3", "s4", "s5"]);
    assert.equal(share.zero, 3);
    assert.equal(share.more, 0);
    const few = series.readShare(build(specs.slice(4, 7)), sel(), { dimension: "service" });
    assert.equal(few.zero, 0);
    assert.equal(few.rows.length, 3);
    const zeroTail = series.readShare(build(specs.slice(0, 5).concat([{ dimensions: { service: "z" }, points: [{ ...NOV, value: 0 }] }])), sel(), { dimension: "service" }, 3);
    assert.deepEqual(zeroTail.rows.map((row) => row.label), ["s0", "s1", "s2", "Other"]);
    const noOther = series.readShare(build(specs.slice(0, 3).concat([{ dimensions: { service: "z" }, points: [{ ...NOV, value: 0 }] }])), sel(), { dimension: "service" }, 3);
    assert.deepEqual(noOther.rows.map((row) => row.label), ["s0", "s1", "s2"]);
  });

  it("drops the tail instead of grouping it when the unit cannot be added", () => {
    const specs = ["a", "b", "c"].map((service, index) => ({ unit: "%", dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", 40 - index)] }));
    const share = series.readShare(build(specs), sel(), { dimension: "service" }, 2);
    assert.deepEqual(share.rows.map((row) => row.label), ["a", "b"]);
    assert.equal(share.more, 1);
  });

  it("does not add a negative number to a share and has no breakdown shares then", () => {
    const specs = ["a", "b"].map((service, index) => ({ dimensions: { service }, points: [pt("2026-11-01", "2026-11-30", index === 0 ? 10 : -5)] }));
    const share = series.readShare(build(specs), sel(), { dimension: "service" });
    assert.equal(share.total, null);
    const index = build([{ points: [pt("2026-11-01", "2026-11-30", 5)] }, ...specs]);
    const breakdown = series.readBreakdown(index, sel(), "service", null, series.readSelector(index, sel()));
    assert.ok(breakdown?.items.every((item) => item.share === null));
  });

  it("ignores series of another unit in a breakdown", () => {
    const main: Spec = { points: [NOV] };
    const other: Spec = { unit: "EUR", dimensions: { service: "x" }, points: [NOV] };
    const index = build([main, other]);
    assert.equal(series.readBreakdown(index, sel(), "service", null, series.readSelector(index, sel())), null);
  });

  it("skips a breakdown group that has no point at the main period", () => {
    const index = build([{ points: [NOV] }, { dimensions: { service: "old" }, points: [pt("2026-10-01", "2026-10-31", 3)] }, { dimensions: { service: "new" }, points: [NOV] }]);
    const breakdown = series.readBreakdown(index, sel(), "service", null, series.readSelector(index, sel()));
    assert.deepEqual(breakdown?.items.map((item) => item.value), ["new"]);
  });

  it("reads a series whose points all exist but with unknown completeness as partial", () => {
    const value = series.readSelector(build([{ points: [{ ...NOV, completeness: "unknown" as const }] }]), sel());
    assert.equal(value.period?.partial, true);
  });
});
