import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareSeries, metricDelta, seriesKind, unknownDelta } from "../src/operations/metric-compare.js";
import type { Completeness, SnapshotPoint, SnapshotSeries } from "../src/operations/source-contract.js";

const point = (from: string, to: string, value: number | null, completeness: Completeness = "complete"): SnapshotPoint => ({ from, to, value, completeness });

const series = (unit: string, points: SnapshotPoint[]): SnapshotSeries => ({ metric: "m", unit, dimensions: {}, points });

const pad = (value: number): string => String(value).padStart(2, "0");

const days = (month: string, count: number, value: (day: number) => number | null, partialFrom = Infinity): SnapshotPoint[] =>
  Array.from({ length: count }, (_, index) => {
    const day = index + 1;
    const amount = value(day);
    return point(`${month}-${pad(day)}`, `${month}-${pad(day)}`, amount, amount === null ? "unknown" : day >= partialFrom ? "partial" : "complete");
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
  });

  it("is daily for additive single-day points and gauge for non-additive units", () => {
    assert.equal(seriesKind(series("count", [point("2026-10-01", "2026-10-01", 1)])), "daily");
    assert.equal(seriesKind(series("USD", [point("2026-10-01", "2026-10-01", 1)])), "daily");
    assert.equal(seriesKind(series("days", [point("2026-10-01", "2026-10-01", 1)])), "gauge");
    assert.equal(seriesKind(series("Percent", [point("2026-10-01", "2026-10-01", 1)])), "gauge");
    assert.equal(seriesKind(series("ratio", [point("2026-10-01", "2026-10-01", 1)])), "gauge");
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
      comparison: null,
      reason: "A partial period is not compared with a complete one.",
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
  it("compares the open month with the same number of complete days of the previous month", () => {
    const result = compareSeries(
      series("count", [...days("2026-09", 30, () => 1), ...days("2026-10", 31, () => 1), ...days("2026-11", 10, () => 2, 10)]),
    );
    assert.equal(result.kind, "daily");
    assert.deepEqual(result.latestComplete, { from: "2026-10-01", to: "2026-10-31", value: 31, completeness: "complete" });
    assert.deepEqual(result.previousComplete, { from: "2026-09-01", to: "2026-09-30", value: 30, completeness: "complete" });
    assert.equal(result.delta.kind, "change");
    assert.equal(result.delta.abs, 1);
    assert.deepEqual(result.current?.point, { from: "2026-11-01", to: "2026-11-10", value: 20, completeness: "partial" });
    assert.deepEqual(result.current?.comparison, {
      days: 9,
      current: { from: "2026-11-01", to: "2026-11-09", value: 18, completeness: "partial" },
      previous: { from: "2026-10-01", to: "2026-10-09", value: 9, completeness: "complete" },
      delta: { kind: "change", pct: 100, abs: 9, reason: null },
    });
    assert.equal(result.current?.reason, null);
  });

  it("never compares the open month with the whole previous month", () => {
    const result = compareSeries(series("count", [...days("2026-10", 31, () => 10), ...days("2026-11", 5, () => 10)]));
    assert.equal(result.current?.comparison?.delta.kind, "no_change");
    assert.equal(result.current?.comparison?.previous.value, 50);
    assert.equal(result.current?.comparison?.current.value, 50);
  });

  it("shows an absolute rise from a zero baseline for the elapsed days", () => {
    const result = compareSeries(series("count", [...days("2026-10", 31, () => 0), ...days("2026-11", 4, () => 3)]));
    assert.deepEqual(result.current?.comparison?.delta, { kind: "from_zero", pct: null, abs: 12, reason: null });
  });

  it("shows zero to zero as no change", () => {
    const result = compareSeries(series("count", [...days("2026-10", 31, () => 0), ...days("2026-11", 4, () => 0)]));
    assert.deepEqual(result.current?.comparison?.delta, { kind: "no_change", pct: 0, abs: 0, reason: null });
  });

  it("labels the open month partial without a change when the previous month is missing or incomplete", () => {
    const alone = compareSeries(series("count", days("2026-11", 6, () => 1)));
    assert.equal(alone.latestComplete, null);
    assert.equal(alone.current?.point.value, 6);
    assert.equal(alone.current?.comparison, null);
    assert.equal(alone.current?.reason, "The previous period has no data to compare with.");
    const truncated = compareSeries(series("count", [...days("2026-10", 31, () => 1).slice(10), ...days("2026-11", 6, () => 1)]));
    assert.equal(truncated.current?.comparison, null);
    assert.equal(truncated.current?.reason, "The previous period lacks complete data for its first 6 days.");
  });

  it("keeps the open month without a change while no day of it is complete", () => {
    const result = compareSeries(series("count", [...days("2026-10", 31, () => 1), ...days("2026-11", 3, () => 1, 1)]));
    assert.equal(result.current?.comparison, null);
    assert.equal(result.current?.reason, "No complete day in the open period yet.");
    assert.equal(result.current?.point.value, 3);
  });

  it("keeps an unknown day unknown: the sum is unknown and no change is claimed", () => {
    const result = compareSeries(series("count", [...days("2026-10", 31, () => 1), ...days("2026-11", 5, (day) => (day === 3 ? null : 1))]));
    assert.equal(result.current?.point.value, null);
    assert.equal(result.current?.point.completeness, "unknown");
    assert.equal(result.current?.comparison?.days, 2);
  });

  it("does not call a month complete when a day is missing", () => {
    const result = compareSeries(series("count", [...days("2026-09", 30, () => 1).filter((entry) => entry.from !== "2026-09-15"), ...days("2026-10", 31, () => 1)]));
    assert.equal(result.latestComplete?.from, "2026-10-01");
    assert.equal(result.previousComplete, null);
  });

  it("refuses a comparison when the previous month is shorter than the elapsed days", () => {
    const result = compareSeries(series("count", [...days("2027-02", 28, () => 1), ...days("2027-03", 30, () => 1, 30)]));
    assert.equal(result.current?.comparison, null);
    assert.equal(result.current?.reason, "The previous period is shorter than the elapsed days.");
  });

  it("handles a year boundary and a complete newest month", () => {
    const result = compareSeries(series("count", [...days("2026-12", 31, () => 2), ...days("2027-01", 3, () => 2)]));
    assert.equal(result.current?.comparison?.previous.from, "2026-12-01");
    const closed = compareSeries(series("count", [...days("2026-11", 30, () => 1), ...days("2026-12", 31, () => 2)]));
    assert.equal(closed.current, null);
    assert.equal(closed.delta.pct, 106.67);
  });
});

describe("gauge series", () => {
  const gauge = (points: SnapshotPoint[]): SnapshotSeries => series("days", points);

  it("compares the last two complete points by date and keeps a partial newest reading apart", () => {
    const result = compareSeries(
      gauge([point("2026-11-03", "2026-11-03", 25), point("2026-11-01", "2026-11-01", 27), point("2026-11-02", "2026-11-02", 26), point("2026-11-04", "2026-11-04", 24, "partial")]),
    );
    assert.equal(result.kind, "gauge");
    assert.equal(result.latestComplete?.value, 25);
    assert.equal(result.previousComplete?.value, 26);
    assert.deepEqual(result.delta, { kind: "change", pct: -3.85, abs: -1, reason: null });
    assert.equal(result.current?.point.value, 24);
    assert.equal(result.current?.comparison, null);
  });

  it("reports from zero for a gauge that rose from 0", () => {
    const result = compareSeries(series("ratio", [point("2026-11-01", "2026-11-01", 0), point("2026-11-02", "2026-11-02", 0.4)]));
    assert.deepEqual(result.delta, { kind: "from_zero", pct: null, abs: 0.4, reason: null });
  });
});
