import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CHANGE_LIMIT, changeReading, changesOf, groupByScope, KEY_NUMBER_LIMIT, keyNumbersOf, projectChangesOf } from "./operations-changes";
import type { OpsMetricDelta, OpsOverviewMetric } from "./operations-types";
import { metric, projectOverview } from "./test-support/operations-fixtures";

beforeEach(() => {
  vi.stubGlobal("navigator", { language: "en-US" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const point = (from: string, to: string, value: number | null) => ({ from, to, value, completeness: "complete" as const });

const withDelta = (delta: OpsMetricDelta, overrides: Partial<OpsOverviewMetric> = {}) => metric({ completeDelta: delta, ...overrides });

const change = (pct: number | null, overrides: Partial<OpsOverviewMetric> = {}) => withDelta({ kind: "change", pct, abs: null, reason: null }, overrides);

const fromZero = (abs: number | null, value: number | null, overrides: Partial<OpsOverviewMetric> = {}) =>
  withDelta({ kind: "from_zero", pct: null, abs, reason: null }, { latestComplete: point("2026-10-01", "2026-10-31", value), previousComplete: point("2026-09-01", "2026-09-30", 0), ...overrides });

const overviewOf = (metrics: OpsOverviewMetric[], extra: Parameters<typeof projectOverview>[0] = {}) => projectOverview({ metrics, ...extra });

describe("which numbers qualify", () => {
  test("a change qualifies from 15 percent in either direction and not below it", () => {
    const items = changesOf([
      overviewOf([change(14.9, { metric: "below" }), change(15, { metric: "at_up" }), change(-15, { metric: "at_down" }), change(-14, { metric: "below_down" })]),
    ]);
    expect(items.map((item) => item.metric.metric)).toEqual(["at_up", "at_down"]);
  });

  test("a rise from zero to a known non-zero value qualifies", () => {
    const items = changesOf([overviewOf([fromZero(12, 12, { metric: "visits" })])]);
    expect(items).toHaveLength(1);
    expect(items[0]?.value).toBe(12);
    expect(items[0]?.delta.kind).toBe("from_zero");
  });

  test("from zero with no absolute value or a zero value does not qualify", () => {
    expect(changesOf([overviewOf([fromZero(null, 5), fromZero(0, 5), fromZero(5, 0)])])).toEqual([]);
  });

  test("unknown and no_change deltas never qualify", () => {
    const items = changesOf([
      overviewOf([
        withDelta({ kind: "unknown", pct: 90, abs: 10, reason: "Only one complete period so far." }, { metric: "a" }),
        withDelta({ kind: "no_change", pct: 0, abs: 0, reason: null }, { metric: "b" }),
      ]),
    ]);
    expect(items).toEqual([]);
  });

  test("a change without a finite percentage does not qualify", () => {
    expect(changesOf([overviewOf([change(null), change(Number.NaN, { metric: "nan" }), change(Number.POSITIVE_INFINITY, { metric: "inf" })])])).toEqual([]);
  });

  test("a number whose comparison has no usable current value is left out", () => {
    const noComplete = change(40, { metric: "x", latestComplete: null });
    const nullValue = change(40, { metric: "y", latestComplete: point("2026-10-01", "2026-10-31", null) });
    const noAverage = change(40, { metric: "z", kind: "daily", average: null });
    expect(changesOf([overviewOf([noComplete, nullValue, noAverage])])).toEqual([]);
  });
});

describe("the reading the card shows", () => {
  test("a periodic number reads the latest complete period", () => {
    expect(changeReading(metric())).toEqual({ value: 1000, period: "Oct 2026" });
  });

  test("a daily number reads the current 7-day average, never the last day", () => {
    const daily = metric({
      kind: "daily",
      latestComplete: point("2026-11-14", "2026-11-14", 30),
      average: {
        windowDays: 7,
        minKnown: 4,
        current: { from: "2026-11-08", to: "2026-11-14", known: 7, average: 21.5 },
        previous: { from: "2026-11-01", to: "2026-11-07", known: 7, average: 10 },
      },
    });
    expect(changeReading(daily)).toEqual({ value: 21.5, period: "last 7 days" });
  });

  test("a daily number whose current average is unknown has no reading", () => {
    const thin = metric({
      kind: "daily",
      average: {
        windowDays: 7,
        minKnown: 4,
        current: { from: "2026-11-08", to: "2026-11-14", known: 2, average: null },
        previous: { from: "2026-11-01", to: "2026-11-07", known: 7, average: 10 },
      },
    });
    expect(changeReading(thin)).toBeNull();
  });

  test("the delta is the one the server computed, never recomputed from the values", () => {
    const item = changesOf([overviewOf([change(33, { latestComplete: point("2026-10-01", "2026-10-31", 1000), previousComplete: point("2026-09-01", "2026-09-30", 999) })])])[0];
    expect(item?.delta).toEqual({ kind: "change", pct: 33, abs: null, reason: null });
  });
});

describe("order, limit and sharing", () => {
  test("changes come first by absolute percentage, then rises from zero by absolute value", () => {
    const items = changesOf([
      overviewOf([
        fromZero(5, 5, { metric: "small_zero" }),
        change(20, { metric: "twenty" }),
        fromZero(500, 500, { metric: "big_zero" }),
        change(-60, { metric: "minus_sixty" }),
        change(40, { metric: "forty" }),
      ]),
    ]);
    expect(items.map((item) => item.metric.metric)).toEqual(["minus_sixty", "forty", "twenty", "big_zero", "small_zero"]);
  });

  test("a rise from zero ranks by the size of the current value, negative or positive", () => {
    const items = changesOf([overviewOf([fromZero(-3, -3, { metric: "neg" }), fromZero(8, 8, { metric: "pos" })])]);
    expect(items.map((item) => item.metric.metric)).toEqual(["pos", "neg"]);
  });

  test("at most six items are returned, the strongest ones", () => {
    const metrics = Array.from({ length: 9 }, (_, index) => change(20 + index, { metric: `m${index}` }));
    const items = changesOf([overviewOf(metrics)]);
    expect(CHANGE_LIMIT).toBe(6);
    expect(items).toHaveLength(6);
    expect(items.map((item) => item.metric.metric)).toEqual(["m8", "m7", "m6", "m5", "m4", "m3"]);
  });

  test("an explicit limit is honoured", () => {
    const metrics = Array.from({ length: 4 }, (_, index) => change(20 + index, { metric: `m${index}` }));
    expect(changesOf([overviewOf(metrics)], 2)).toHaveLength(2);
  });

  test("the same shared number from several projects appears once, labelled with the source", () => {
    const shared = [{ sourceId: "s9", sourceName: "Billing server", metrics: [change(50, { sourceId: "s9", metric: "refunds", dimensions: {} })] }];
    const items = changesOf([
      overviewOf([], { project: { id: "p1", name: "Platform", slug: "platform" }, shared }),
      overviewOf([], { project: { id: "p2", name: "Growth", slug: "growth" }, shared }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]?.scope).toEqual({ kind: "shared", sourceId: "s9", sourceName: "Billing server" });
    expect(items[0]?.sourceName).toBe("Billing server");
  });

  test("shared numbers that differ by dimension are separate items, whatever the key order", () => {
    const shared = [
      {
        sourceId: "s9",
        sourceName: "Billing server",
        metrics: [change(50, { sourceId: "s9", metric: "refunds", dimensions: { b: "1", a: "2" } }), change(55, { sourceId: "s9", metric: "refunds", dimensions: { a: "2", b: "1" } }), change(60, { sourceId: "s9", metric: "refunds", dimensions: { a: "3" } })],
      },
    ];
    expect(changesOf([overviewOf([], { shared })])).toHaveLength(2);
  });

  test("project numbers carry the project and the name of their source", () => {
    const item = changesOf([overviewOf([change(30)])])[0];
    expect(item?.scope).toEqual({ kind: "project", projectId: "p1", projectName: "Platform" });
    expect(item?.sourceName).toBe("Metrics server");
  });

  test("a number from a source the overview does not list falls back to the source id", () => {
    const item = changesOf([overviewOf([change(30, { sourceId: "s404" })])])[0];
    expect(item?.sourceName).toBe("s404");
  });

  test("the same project number twice is kept once", () => {
    const item = change(30);
    expect(changesOf([overviewOf([item, item])])).toHaveLength(1);
  });

  test("no projects and no qualifying numbers give an empty list", () => {
    expect(changesOf([])).toEqual([]);
    expect(changesOf([overviewOf([change(5)])])).toEqual([]);
  });
});

describe("a project's own changes", () => {
  test("lists only the project's own numbers, ranked, without the shared ones and without a limit", () => {
    const shared = [{ sourceId: "s9", sourceName: "Billing server", metrics: [change(90, { sourceId: "s9", metric: "refunds" })] }];
    const own = Array.from({ length: 8 }, (_, index) => change(20 + index, { metric: `m${index}` }));
    const items = projectChangesOf(overviewOf(own, { shared }));
    expect(items).toHaveLength(8);
    expect(items[0]?.metric.metric).toBe("m7");
    expect(items.every((item) => item.scope.kind === "project")).toBe(true);
  });
});

describe("the source behind a change", () => {
  test("a change carries the state and staleness of its source", () => {
    const sources = [{ id: "s2", name: "Metrics server", state: "degraded" as const, lastCollectedAt: null, stale: true, reason: null }];
    const item = changesOf([overviewOf([change(30)], { sources })])[0];
    expect(item?.sourceState).toBe("degraded");
    expect(item?.sourceStale).toBe(true);
  });

  test("a change from a source the overview does not list reads as ready and fresh", () => {
    const item = changesOf([overviewOf([change(30, { sourceId: "s404" })])])[0];
    expect(item?.sourceState).toBe("ready");
    expect(item?.sourceStale).toBe(false);
  });

  test("a shared change carries the state of its source when the overview lists it", () => {
    const sources = [{ id: "s9", name: "Billing server", state: "paused" as const, lastCollectedAt: null, stale: false, reason: null }];
    const shared = [{ sourceId: "s9", sourceName: "Billing server", metrics: [change(50, { sourceId: "s9", metric: "refunds", dimensions: {} })] }];
    const item = changesOf([overviewOf([], { shared, sources })])[0];
    expect(item?.sourceState).toBe("paused");
  });
});

describe("grouping what changed by project", () => {
  test("rows of the same project sit together, groups ordered by their best row", () => {
    const platform = overviewOf([change(30, { metric: "a" }), change(20, { metric: "c" })]);
    const growth = overviewOf([change(25, { metric: "b" })], { project: { id: "p2", name: "Growth", slug: "growth" } });
    const ranked = changesOf([platform, growth]);
    expect(ranked.map((item) => item.metric.metric)).toEqual(["a", "b", "c"]);
    expect(groupByScope(ranked).map((item) => item.metric.metric)).toEqual(["a", "c", "b"]);
  });

  test("a shared source forms its own group", () => {
    const shared = [{ sourceId: "s9", sourceName: "Billing server", metrics: [change(50, { sourceId: "s9", metric: "refunds", dimensions: {} })] }];
    const items = changesOf([overviewOf([change(30, { metric: "a" }), change(20, { metric: "c" })], { shared })]);
    expect(items.map((item) => item.metric.metric)).toEqual(["refunds", "a", "c"]);
    expect(groupByScope(items).map((item) => item.scope.kind)).toEqual(["shared", "project", "project"]);
  });

  test("an empty list stays empty", () => {
    expect(groupByScope([])).toEqual([]);
  });
});

describe("key numbers for a project row", () => {
  const quiet = (name: string, overrides: Partial<OpsOverviewMetric> = {}) => withDelta({ kind: "no_change", pct: 0, abs: 0, reason: null }, { metric: name, ...overrides });
  const unknownMetric = (name: string) => quiet(name, { latestComplete: null, previousComplete: null, current: null, average: null, latest: null, previous: null, completeDelta: { kind: "unknown", pct: null, abs: null, reason: null } });

  test("holds at most four numbers", () => {
    expect(KEY_NUMBER_LIMIT).toBe(4);
    const list = keyNumbersOf(overviewOf(["a", "b", "c", "d", "e", "f"].map((name) => quiet(name))));
    expect(list).toHaveLength(4);
  });

  test("the numbers that moved come first, biggest move first, then the quiet ones in order", () => {
    const list = keyNumbersOf(overviewOf([quiet("calm_one"), change(20, { metric: "small" }), quiet("calm_two"), change(90, { metric: "big" })]));
    expect(list.map((item) => item.metric)).toEqual(["big", "small", "calm_one", "calm_two"]);
  });

  test("unknown numbers come after the known ones and never get a made-up value", () => {
    const list = keyNumbersOf(overviewOf([unknownMetric("gap"), quiet("known")]));
    expect(list.map((item) => item.metric)).toEqual(["known", "gap"]);
  });

  test("a project with no metrics has no key numbers, and the limit can be lowered", () => {
    expect(keyNumbersOf(overviewOf([]))).toEqual([]);
    expect(keyNumbersOf(overviewOf([quiet("a"), quiet("b")]), 1)).toHaveLength(1);
  });
});
