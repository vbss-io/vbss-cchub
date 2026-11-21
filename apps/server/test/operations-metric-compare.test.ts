import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareSeries, metricDelta, periodsComparable, seriesKind, unknownDelta } from "../src/operations/metric-compare.js";
import type { Completeness, SnapshotPoint, SnapshotSeries } from "../src/operations/source-contract.js";

const point = (from: string, to: string, value: number | null, completeness: Completeness = "complete"): SnapshotPoint => ({ from, to, value, completeness });

const series = (unit: string, points: SnapshotPoint[]): SnapshotSeries => ({ metric: "m", unit, dimensions: {}, points });

const dayAt = (start: string, offset: number): string => new Date(Date.parse(`${start}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

const run = (start: string, values: (number | null)[], partialLast = false): SnapshotPoint[] =>
  values.map((value, index) => {
    const date = dayAt(start, index);
    const last = index === values.length - 1;
    return point(date, date, value, value === null ? "unknown" : partialLast && last ? "partial" : "complete");
  });

describe("metricDelta", () => {
  it("reports a percentage and an absolute change for a normal baseline", () => {
    assert.deepEqual(metricDelta(100, 125), { kind: "change", pct: 25, abs: 25, reason: null });
    assert.deepEqual(metricDelta(-50, -25), { kind: "change", pct: 50, abs: 25, reason: null });
  });

  it("reports the absolute rise from a zero baseline instead of unknown", () => {
    assert.deepEqual(metricDelta(0, 12), { kind: "from_zero", pct: null, abs: 12, reason: null });
    assert.deepEqual(metricDelta(0, -3), { kind: "from_zero", pct: null, abs: -3, reason: null });
  });

  it("reports no change for zero to zero and for equal values", () => {
    assert.deepEqual(metricDelta(0, 0), { kind: "no_change", pct: 0, abs: 0, reason: null });
    assert.deepEqual(metricDelta(7, 7), { kind: "no_change", pct: 0, abs: 0, reason: null });
  });

  it("keeps unknown on either side, with the reason", () => {
    assert.deepEqual(metricDelta(null, 5), unknownDelta("The previous value is unknown."));
    assert.deepEqual(metricDelta(5, null), unknownDelta("The current value is unknown."));
    assert.deepEqual(metricDelta(null, null), unknownDelta("Both values are unknown."));
  });
});

describe("seriesKind", () => {
  it("is periodic when any point spans several days", () => {
    assert.equal(seriesKind(series("count", [point("2026-10-01", "2026-10-31", 1)])), "periodic");
    assert.equal(seriesKind(series("count", [point("2026-10-01", "2026-10-01", 1), point("2026-10-02", "2026-10-31", 1)])), "periodic");
  });

  it("is daily for single-day points whatever the unit", () => {
    for (const unit of ["count", "USD", "days", "Percent", "ratio", "ms", "bytes"]) assert.equal(seriesKind(series(unit, [point("2026-10-01", "2026-10-01", 1)])), "daily", unit);
    assert.equal(seriesKind(series("count", [])), "daily");
  });
});

describe("periodic series", () => {
  it("compares only the last two complete periods and shows the partial one apart without a change", () => {
    const result = compareSeries(
      series("count", [point("2026-08-01", "2026-08-31", 100), point("2026-09-01", "2026-09-30", 80), point("2026-10-01", "2026-10-31", 120), point("2026-11-01", "2026-11-10", 30, "partial")]),
    );
    assert.equal(result.kind, "periodic");
    assert.equal(result.latestComplete?.value, 120);
    assert.equal(result.previousComplete?.value, 80);
    assert.deepEqual(result.delta, { kind: "change", pct: 50, abs: 40, reason: null });
    assert.deepEqual(result.current, {
      point: { from: "2026-11-01", to: "2026-11-10", value: 30, completeness: "partial" },
      reason: "A partial period is not compared with a complete one.",
      missing: null,
    });
  });

  it("has no current period when the newest point is complete", () => {
    const result = compareSeries(series("count", [point("2026-09-01", "2026-09-30", 80), point("2026-10-01", "2026-10-31", 0)]));
    assert.equal(result.current, null);
    assert.deepEqual(result.delta, { kind: "change", pct: -100, abs: -80, reason: null });
  });

  it("reports from zero when the previous complete period is zero", () => {
    const result = compareSeries(series("count", [point("2026-09-01", "2026-09-30", 0), point("2026-10-01", "2026-10-31", 12)]));
    assert.deepEqual(result.delta, { kind: "from_zero", pct: null, abs: 12, reason: null });
  });

  it("explains the unknown change when fewer than two complete periods exist", () => {
    const partialOnly = compareSeries(series("count", [point("2026-11-01", "2026-11-10", 30, "partial")]));
    assert.equal(partialOnly.latestComplete, null);
    assert.equal(partialOnly.delta.reason, "No complete period yet.");
    assert.equal(partialOnly.current?.point.value, 30);
    const single = compareSeries(series("count", [point("2026-10-01", "2026-10-31", 5)]));
    assert.equal(single.delta.reason, "Only one complete period so far.");
    assert.equal(single.current, null);
    const empty = compareSeries(series("count", []));
    assert.equal(empty.latestComplete, null);
    assert.equal(empty.current, null);
  });

  it("keeps an unknown value unknown instead of treating it as zero", () => {
    const result = compareSeries(series("count", [point("2026-09-01", "2026-09-30", null, "complete"), point("2026-10-01", "2026-10-31", 9)]));
    assert.deepEqual(result.delta, unknownDelta("The previous value is unknown."));
    const unknown = compareSeries(series("count", [point("2026-09-01", "2026-09-30", 4), point("2026-10-01", "2026-10-31", 9), point("2026-11-01", "2026-11-05", null, "unknown")]));
    assert.equal(unknown.current?.point.value, null);
    assert.equal(unknown.current?.point.completeness, "unknown");
  });

  it("sorts points by period before picking the complete ones", () => {
    const result = compareSeries(series("count", [point("2026-10-01", "2026-10-31", 20), point("2026-08-01", "2026-08-31", 10), point("2026-09-01", "2026-09-30", 15)]));
    assert.equal(result.latestComplete?.value, 20);
    assert.equal(result.previousComplete?.value, 15);
  });
});

describe("daily series", () => {
  const FIRST = "2026-11-01";

  it("takes the last complete day as the headline and compares the 7-day average with the 7 days before", () => {
    const values = [...Array.from({ length: 7 }, () => 10), ...Array.from({ length: 7 }, () => 20), 5];
    const result = compareSeries(series("count", run(FIRST, values, true)));
    assert.equal(result.kind, "daily");
    assert.deepEqual(result.latestComplete, { from: "2026-11-14", to: "2026-11-14", value: 20, completeness: "complete" });
    assert.deepEqual(result.previousComplete, { from: "2026-11-13", to: "2026-11-13", value: 20, completeness: "complete" });
    assert.deepEqual(result.average, {
      windowDays: 7,
      minKnown: 4,
      current: { from: "2026-11-08", to: "2026-11-14", known: 7, average: 20 },
      previous: { from: "2026-11-01", to: "2026-11-07", known: 7, average: 10 },
    });
    assert.deepEqual(result.delta, { kind: "change", pct: 100, abs: 10, reason: null });
    assert.deepEqual(result.current, { point: { from: "2026-11-15", to: "2026-11-15", value: 5, completeness: "partial" }, reason: "A partial day is not compared.", missing: null });
  });

  it("never sums a stock series: a constant balance averages to itself and reads as no change", () => {
    const result = compareSeries(series("count", run(FIRST, Array.from({ length: 14 }, () => 1000))));
    assert.equal(result.average?.current.average, 1000);
    assert.equal(result.average?.previous.average, 1000);
    assert.deepEqual(result.delta, { kind: "no_change", pct: 0, abs: 0, reason: null });
    assert.equal(result.latestComplete?.value, 1000);
    assert.equal(result.current, null);
  });

  it("works the same for point-in-time series in any unit", () => {
    const result = compareSeries(series("days", run(FIRST, [30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17])));
    assert.equal(result.average?.current.average, 20);
    assert.equal(result.average?.previous.average, 27);
    assert.equal(result.delta.kind, "change");
    assert.equal(result.delta.pct, -25.93);
    assert.equal(result.latestComplete?.value, 17);
  });

  it("needs at least 4 known days in each window and says there is not enough history", () => {
    const thin = compareSeries(series("count", run(FIRST, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((value, index) => (index >= 7 && index < 11 ? null : value)))));
    assert.equal(thin.average?.current.known, 3);
    assert.equal(thin.average?.current.average, null);
    assert.equal(thin.average?.previous.average, 4);
    assert.equal(thin.delta.kind, "unknown");
    assert.match(thin.delta.reason ?? "", /^Not enough history/);
    const exact = compareSeries(series("count", run(FIRST, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((value, index) => (index >= 7 && index < 10 ? null : value)))));
    assert.equal(exact.average?.current.known, 4);
    assert.equal(exact.average?.current.average, 12.5);
    assert.equal(exact.delta.kind, "change");
  });

  it("is not enough history while only one window of days exists", () => {
    const result = compareSeries(series("count", run(FIRST, [5, 5, 5, 5, 5, 5, 5])));
    assert.equal(result.average?.current.average, 5);
    assert.equal(result.average?.previous.known, 0);
    assert.equal(result.average?.previous.average, null);
    assert.match(result.delta.reason ?? "", /^Not enough history/);
    assert.equal(result.latestComplete?.value, 5);
  });

  it("counts calendar windows, so missing days and unknown days are not known days", () => {
    const points = run(FIRST, Array.from({ length: 14 }, () => 10)).filter((_, index) => ![2, 9, 10, 11].includes(index));
    const result = compareSeries(series("count", points));
    assert.equal(result.average?.previous.known, 6);
    assert.equal(result.average?.current.known, 4);
    assert.equal(result.delta.kind, "no_change");
    const unknown = compareSeries(series("count", run(FIRST, Array.from({ length: 14 }, (_, index) => (index >= 7 ? null : 3)))));
    assert.equal(unknown.latestComplete?.from, "2026-11-07");
    assert.equal(unknown.average?.previous.known, 0);
    assert.match(unknown.delta.reason ?? "", /^Not enough history/);
  });

  it("shows an absolute rise from a zero baseline of averages", () => {
    const result = compareSeries(series("count", run(FIRST, [...Array.from({ length: 7 }, () => 0), ...Array.from({ length: 7 }, () => 5)])));
    assert.deepEqual(result.delta, { kind: "from_zero", pct: null, abs: 5, reason: null });
  });

  it("shows zero to zero as no change", () => {
    const result = compareSeries(series("count", run(FIRST, Array.from({ length: 14 }, () => 0))));
    assert.deepEqual(result.delta, { kind: "no_change", pct: 0, abs: 0, reason: null });
  });

  it("keeps the partial day apart when nothing complete exists yet", () => {
    const result = compareSeries(series("count", run(FIRST, [4], true)));
    assert.equal(result.latestComplete, null);
    assert.equal(result.previousComplete, null);
    assert.equal(result.average, null);
    assert.deepEqual(result.delta, unknownDelta("No complete period yet."));
    assert.equal(result.current?.point.value, 4);
    const empty = compareSeries(series("count", []));
    assert.equal(empty.latestComplete, null);
    assert.equal(empty.current, null);
    assert.equal(empty.average, null);
  });

  it("keeps an unknown partial day unknown", () => {
    const points = [...run(FIRST, Array.from({ length: 14 }, () => 2)), point("2026-11-15", "2026-11-15", null, "unknown")];
    const result = compareSeries(series("count", points));
    assert.equal(result.current?.point.value, null);
    assert.equal(result.latestComplete?.from, "2026-11-14");
  });

  it("treats a series with several points on one day as periodic, with no average", () => {
    const points = [...run(FIRST, Array.from({ length: 14 }, () => 1)), point("2026-11-14", "2026-11-14", 8)];
    const result = compareSeries(series("count", points));
    assert.equal(result.kind, "periodic");
    assert.equal(result.average, null);
    assert.equal(result.delta.reason, "The periods are not comparable.");
  });

  it("keeps tiny values exact: a 10% rise of a very small average, and exactly equal averages as no change", () => {
    const tiny = compareSeries(series("count", run(FIRST, [...Array.from({ length: 7 }, () => 0.000003), ...Array.from({ length: 7 }, () => 0.0000033)])));
    assert.equal(tiny.delta.kind, "change");
    assert.equal(tiny.delta.pct, 10);
    const same = compareSeries(series("count", run(FIRST, Array.from({ length: 14 }, () => 0.1))));
    assert.equal(same.average?.current.average, 0.1);
    assert.equal(same.delta.kind, "no_change");
  });

  it("builds the window bounds across a year boundary", () => {
    const result = compareSeries(series("count", run("2026-12-20", Array.from({ length: 14 }, () => 1))));
    assert.deepEqual([result.average?.current.from, result.average?.current.to, result.average?.previous.from, result.average?.previous.to], ["2026-12-27", "2027-01-02", "2026-12-20", "2026-12-26"]);
  });

  it("does not use averages for periodic series", () => {
    assert.equal(compareSeries(series("count", [point("2026-10-01", "2026-10-31", 1)])).average, null);
  });
});

describe("period comparability", () => {
  const p = (from: string, to: string, value: number, completeness: Completeness = "complete") => point(from, to, value, completeness);

  it("compares adjacent whole calendar months of any length", () => {
    const result = compareSeries(series("count", [p("2026-02-01", "2026-02-28", 10), p("2026-03-01", "2026-03-31", 15)]));
    assert.deepEqual(result.delta, { kind: "change", pct: 50, abs: 5, reason: null });
  });

  it("refuses periods that are not adjacent", () => {
    const result = compareSeries(series("count", [p("2026-01-01", "2026-01-31", 10), p("2026-03-01", "2026-03-31", 15)]));
    assert.deepEqual(result.delta, unknownDelta("The periods are not comparable."));
    assert.equal(result.latestComplete?.value, 15);
    assert.equal(result.previousComplete?.value, 10);
  });

  it("refuses a month against a week and a partial month window against a whole month", () => {
    assert.equal(compareSeries(series("count", [p("2026-10-25", "2026-10-31", 3), p("2026-11-01", "2026-11-30", 9)])).delta.kind, "unknown");
    assert.equal(compareSeries(series("count", [p("2026-10-10", "2026-10-31", 3), p("2026-11-01", "2026-11-30", 9)])).delta.reason, "The periods are not comparable.");
  });

  it("compares adjacent windows of equal span, within one day", () => {
    const weeks = compareSeries(series("count", [p("2026-11-02", "2026-11-08", 10), p("2026-11-09", "2026-11-15", 12)]));
    assert.equal(weeks.delta.pct, 20);
    const thirty = compareSeries(series("count", [p("2026-10-02", "2026-10-31", 10), p("2026-11-01", "2026-12-01", 12)]));
    assert.equal(thirty.delta.pct, 20);
    const uneven = compareSeries(series("count", [p("2026-11-02", "2026-11-08", 10), p("2026-11-09", "2026-11-17", 12)]));
    assert.equal(uneven.delta.kind, "unknown");
  });

  it("works from timestamps and says the periods are not comparable for overlapping windows", () => {
    const stamps = compareSeries(series("count", [p("2026-10-01T00:00:00Z", "2026-10-31T23:59:59Z", 4), p("2026-11-01T00:00:00Z", "2026-11-30T23:59:59Z", 6)]));
    assert.equal(stamps.delta.pct, 50);
    const overlap = compareSeries(series("count", [p("2026-10-01", "2026-10-31", 4), p("2026-10-15", "2026-11-14", 6)]));
    assert.equal(overlap.delta.reason, "The periods are not comparable.");
  });

  it("exposes the guard directly", () => {
    const a = { from: "2026-01-01", to: "2026-01-31", value: 1, completeness: "complete" as const };
    const b = { from: "2026-02-01", to: "2026-02-28", value: 1, completeness: "complete" as const };
    assert.equal(periodsComparable(a, b), null);
    assert.equal(periodsComparable(b, a), "The periods are not comparable.");
  });
});

describe("single-day detection", () => {
  it("is daily only for single-day points with at most one point per day", () => {
    assert.equal(seriesKind(series("count", [point("2026-11-01", "2026-11-01", 1), point("2026-11-02", "2026-11-02", 1)])), "daily");
    assert.equal(seriesKind(series("count", [point("2026-11-01", "2026-11-01", 1), point("2026-11-01", "2026-11-01", 2)])), "periodic");
    assert.equal(seriesKind(series("count", [point("2026-11-01T10:00:00Z", "2026-11-01T10:59:59Z", 1), point("2026-11-01T11:00:00Z", "2026-11-01T11:59:59Z", 2)])), "periodic");
  });

  it("treats inclusive two-day and longer buckets as periodic", () => {
    assert.equal(seriesKind(series("count", [point("2026-11-01", "2026-11-02", 1)])), "periodic");
    assert.equal(seriesKind(series("count", [point("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", 1)])), "periodic");
    assert.equal(seriesKind(series("count", [point("2026-11-01", "2026-11-03", 1)])), "periodic");
  });

  it("compares sub-daily points only when adjacent and of equal length, with no 7-day average", () => {
    const sameDay = compareSeries(series("count", [point("2026-11-01T10:00:00Z", "2026-11-01T10:59:59Z", 1), point("2026-11-01T11:00:00Z", "2026-11-01T11:59:59Z", 2)]));
    assert.equal(sameDay.kind, "periodic");
    assert.equal(sameDay.average, null);
    assert.equal(sameDay.delta.reason, "The periods are not comparable.");
    const nextDays = compareSeries(series("count", [point("2026-11-01", "2026-11-02", 10), point("2026-11-03", "2026-11-04", 12)]));
    assert.equal(nextDays.kind, "periodic");
    assert.equal(nextDays.delta.pct, 20);
    assert.equal(nextDays.average, null);
  });
});

describe("comparable lengths", () => {
  const p = (from: string, to: string, value: number) => point(from, to, value);

  it("accepts equal lengths exactly and refuses short periods that differ", () => {
    assert.equal(compareSeries(series("count", [p("2026-11-01", "2026-11-07", 1), p("2026-11-08", "2026-11-14", 2)])).delta.pct, 100);
    assert.equal(compareSeries(series("count", [p("2026-11-01", "2026-11-14", 1), p("2026-11-15", "2026-11-29", 2)])).delta.reason, "The periods are not comparable.");
  });

  it("accepts long periods that differ by at most 3 days and refuses more", () => {
    assert.equal(compareSeries(series("count", [p("2026-10-04", "2026-10-31", 10), p("2026-11-01", "2026-12-01", 12)])).delta.pct, 20);
    assert.equal(compareSeries(series("count", [p("2026-10-04", "2026-10-31", 10), p("2026-11-01", "2026-12-02", 12)])).delta.reason, "The periods are not comparable.");
    assert.equal(compareSeries(series("count", [p("2026-10-05", "2026-10-31", 10), p("2026-11-01", "2026-12-01", 12)])).delta.reason, "The periods are not comparable.");
  });
});

describe("reason for the open point", () => {
  it("attaches the reason the caller gives for a displayed null point", () => {
    const reason = { code: "unknown_by_source" as const, detail: "why" };
    const periodic = compareSeries(series("count", [point("2026-10-01", "2026-10-31", 4), point("2026-11-01", "2026-11-10", null, "unknown")]), (entry) => (entry.value === null ? reason : null));
    assert.deepEqual(periodic.current?.missing, reason);
    const daily = compareSeries(series("count", [...run("2026-11-01", Array.from({ length: 14 }, () => 1)), point("2026-11-15", "2026-11-15", null, "unknown")]), (entry) => (entry.value === null ? reason : null));
    assert.deepEqual(daily.current?.missing, reason);
    assert.equal(compareSeries(series("count", [point("2026-10-01", "2026-10-31", 4), point("2026-11-01", "2026-11-10", 3, "partial")]), () => reason).current?.missing, reason);
  });
});

describe("delta precision", () => {
  it("reports no change only for exactly equal values", () => {
    assert.equal(metricDelta(1, 1).kind, "no_change");
    const near = metricDelta(1, 1.0000001);
    assert.equal(near.kind, "change");
    assert.ok((near.pct ?? 0) > 0 && (near.pct ?? 1) < 0.01);
    assert.ok((near.abs ?? 0) > 0);
  });

  it("computes the change on raw values, so a tiny series still shows its relative change", () => {
    assert.deepEqual(metricDelta(0.000003, 0.0000033), { kind: "change", pct: 10, abs: 0.0000033 - 0.000003, reason: null });
    assert.equal(metricDelta(0.0000001, 0.0000003).pct, 200);
  });

  it("gives a reason when the change overflows", () => {
    assert.deepEqual(metricDelta(1e-320, 1e308), unknownDelta("The change is too large to show."));
    assert.deepEqual(metricDelta(0, Number.MAX_VALUE), { kind: "from_zero", pct: null, abs: Number.MAX_VALUE, reason: null });
    assert.deepEqual(metricDelta(-Number.MAX_VALUE, Number.MAX_VALUE), unknownDelta("The change is too large to show."));
  });
});
