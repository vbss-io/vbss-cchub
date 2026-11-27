import { expect, test } from "vitest";
import { rawSnapshot, SNAPSHOT_NOTES_SHOWN, SNAPSHOT_RAW_MAX, SNAPSHOT_SERIES_SHOWN, summarizeSnapshot } from "./operations-snapshot";
import type { OpsSnapshotRecord, OpsSnapshotSeries } from "./operations-types";

const series = (overrides: Partial<OpsSnapshotSeries> = {}): OpsSnapshotSeries => ({
  metric: "net_revenue",
  unit: "USD",
  dimensions: { channel: "web" },
  points: [
    { from: "2026-10-01", to: "2026-10-31", value: 100, completeness: "complete" },
    { from: "2026-11-01", to: "2026-11-17", value: 1250.5, completeness: "partial" },
  ],
  ...overrides,
});

const record = (overrides: Partial<OpsSnapshotRecord> = {}): OpsSnapshotRecord => ({
  id: "snap1",
  sourceId: "s2",
  collectedAt: 1,
  periodFrom: "2026-10-01",
  periodTo: "2026-11-17",
  revision: "r1",
  series: [series()],
  notes: ["One note"],
  rawRef: null,
  ...overrides,
});

test("the summary counts series and points with a value, names the period and keeps the notes", () => {
  const summary = summarizeSnapshot(record({ series: [series(), series({ metric: "visits", unit: "", dimensions: {}, points: [{ from: "2026-11-01", to: "2026-11-01", value: null, completeness: "unknown" }] })] }));
  expect(summary.seriesCount).toBe(2);
  expect(summary.nonNullPoints).toBe(2);
  expect(summary.period).toBe("Oct 1 - Nov 17");
  expect(summary.notes).toEqual(["One note"]);
  expect(summary.hiddenSeries).toBe(0);
});

test("at most 50 notes are kept and the rest are counted", () => {
  const notes = Array.from({ length: SNAPSHOT_NOTES_SHOWN + 4 }, (_, index) => `n${index}`);
  const summary = summarizeSnapshot(record({ notes }));
  expect(summary.notes).toHaveLength(SNAPSHOT_NOTES_SHOWN);
  expect(summary.hiddenNotes).toBe(4);
  expect(summarizeSnapshot(record()).hiddenNotes).toBe(0);
});

test("a row shows the metric, its dimensions, the last value and its completeness", () => {
  const [row, bare] = summarizeSnapshot(record({ series: [series(), series({ metric: "visits", unit: "", dimensions: {}, points: [{ from: "2026-11-01", to: "2026-11-01", value: null, completeness: "unknown" }] }), series({ metric: "empty", points: [] })] })).rows;
  expect(row).toEqual({ metric: "net_revenue", dimensions: "Channel: web", lastValue: "$1,250.50", completeness: "Partial" });
  expect(bare).toEqual({ metric: "visits", dimensions: "", lastValue: "unknown", completeness: "Completeness unknown" });
});

test("a series without points reads unknown with no completeness", () => {
  const rows = summarizeSnapshot(record({ series: [series({ points: [] })] })).rows;
  expect(rows[0]).toMatchObject({ lastValue: "unknown", completeness: "-" });
});

test("a snapshot with no period has none", () => {
  expect(summarizeSnapshot(record({ periodFrom: null, periodTo: null })).period).toBeNull();
});

test("at most 50 series are listed and the rest are counted", () => {
  const many = Array.from({ length: SNAPSHOT_SERIES_SHOWN + 7 }, (_, index) => series({ metric: `m${index}` }));
  const summary = summarizeSnapshot(record({ series: many }));
  expect(summary.rows).toHaveLength(SNAPSHOT_SERIES_SHOWN);
  expect(summary.seriesCount).toBe(SNAPSHOT_SERIES_SHOWN + 7);
  expect(summary.hiddenSeries).toBe(7);
});

test("the raw JSON is the pretty printed record when it fits", () => {
  const raw = rawSnapshot(record());
  expect(raw.truncated).toBe(false);
  expect(raw.text).toBe(JSON.stringify(record(), null, 2));
});

test("the raw JSON is cut at 200 KB and flagged", () => {
  const big = record({ notes: ["x".repeat(SNAPSHOT_RAW_MAX)] });
  const raw = rawSnapshot(big);
  expect(raw.truncated).toBe(true);
  expect(raw.text).toHaveLength(SNAPSHOT_RAW_MAX);
  expect(rawSnapshot(big, 10).text).toHaveLength(10);
});
