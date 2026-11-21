import { deltaPct } from "./collect-diff.js";
import type { Completeness, SnapshotPoint, SnapshotSeries } from "./source-contract.js";

export interface OverviewPoint {
  from: string;
  to: string;
  value: number | null;
  completeness: Completeness;
}

export type SeriesKind = "periodic" | "daily" | "gauge";

export type DeltaKind = "change" | "from_zero" | "no_change" | "unknown";

export interface MetricDelta {
  kind: DeltaKind;
  pct: number | null;
  abs: number | null;
  reason: string | null;
}

export interface SameElapsed {
  days: number;
  current: OverviewPoint;
  previous: OverviewPoint;
  delta: MetricDelta;
}

export interface CurrentPeriod {
  point: OverviewPoint;
  comparison: SameElapsed | null;
  reason: string | null;
}

export interface MetricComparison {
  kind: SeriesKind;
  latestComplete: OverviewPoint | null;
  previousComplete: OverviewPoint | null;
  delta: MetricDelta;
  current: CurrentPeriod | null;
}

const DAY_MS = 86_400_000;

const NON_ADDITIVE_UNITS: ReadonlySet<string> = new Set(["percent", "%", "pct", "ratio", "ms", "s", "seconds", "day", "days"]);

const day = (value: string): string => value.slice(0, 10);

const dayIndex = (value: string): number => Math.round(Date.parse(`${day(value)}T00:00:00Z`) / DAY_MS);

const spanDays = (point: SnapshotPoint): number => dayIndex(point.to) - dayIndex(point.from);

const round = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

const pad = (value: number): string => String(value).padStart(2, "0");

export const toPoint = (point: SnapshotPoint | undefined): OverviewPoint | null =>
  point ? { from: point.from, to: point.to, value: point.value, completeness: point.completeness } : null;

export const byPeriod = (a: SnapshotPoint, b: SnapshotPoint): number => (a.from === b.from ? (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) : a.from < b.from ? -1 : 1);

export const unknownDelta = (reason: string): MetricDelta => ({ kind: "unknown", pct: null, abs: null, reason });

export function metricDelta(previous: number | null, current: number | null): MetricDelta {
  if (previous === null && current === null) return unknownDelta("Both values are unknown.");
  if (previous === null) return unknownDelta("The previous value is unknown.");
  if (current === null) return unknownDelta("The current value is unknown.");
  const abs = round(current - previous);
  if (abs === 0) return { kind: "no_change", pct: 0, abs: 0, reason: null };
  if (previous === 0) return { kind: "from_zero", pct: null, abs, reason: null };
  return { kind: "change", pct: deltaPct(previous, current), abs, reason: null };
}

export function seriesKind(series: SnapshotSeries): SeriesKind {
  if (series.points.some((point) => spanDays(point) > 0)) return "periodic";
  return NON_ADDITIVE_UNITS.has(series.unit.trim().toLowerCase()) ? "gauge" : "daily";
}

function baselineDelta(latest: OverviewPoint | null, previous: OverviewPoint | null): MetricDelta {
  if (latest === null) return unknownDelta("No complete period yet.");
  if (previous === null) return unknownDelta("Only one complete period so far.");
  return metricDelta(previous.value, latest.value);
}

const PARTIAL_NO_BASELINE = "A partial period is not compared with a complete one.";

function compareDirect(kind: SeriesKind, sorted: SnapshotPoint[]): MetricComparison {
  const completeIndexes = sorted.flatMap((point, index) => (point.completeness === "complete" ? [index] : []));
  const latestIndex = completeIndexes[completeIndexes.length - 1];
  const previousIndex = completeIndexes[completeIndexes.length - 2];
  const latestComplete = toPoint(latestIndex === undefined ? undefined : sorted[latestIndex]);
  const previousComplete = toPoint(previousIndex === undefined ? undefined : sorted[previousIndex]);
  const newestIndex = sorted.length - 1;
  const newest = sorted[newestIndex];
  const open = newest !== undefined && (latestIndex === undefined || newestIndex > latestIndex);
  return {
    kind,
    latestComplete,
    previousComplete,
    delta: baselineDelta(latestComplete, previousComplete),
    current: open ? { point: toPoint(newest) as OverviewPoint, comparison: null, reason: PARTIAL_NO_BASELINE } : null,
  };
}

interface DayEntry {
  value: number | null;
  completeness: Completeness;
}

type MonthDays = Map<number, DayEntry>;

const monthKey = (value: string): string => day(value).slice(0, 7);

const daysIn = (key: string): number => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)).getUTCDate();

const previousKey = (key: string): string => {
  const date = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 2, 1));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
};

const solid = (entry: DayEntry | undefined): entry is DayEntry & { value: number } => entry !== undefined && entry.completeness === "complete" && entry.value !== null;

function groupMonths(sorted: SnapshotPoint[]): Map<string, MonthDays> {
  const months = new Map<string, MonthDays>();
  for (const point of sorted) {
    const key = monthKey(point.from);
    const days = months.get(key) ?? new Map<number, DayEntry>();
    days.set(Number(day(point.from).slice(8, 10)), { value: point.value, completeness: point.completeness });
    months.set(key, days);
  }
  return months;
}

function monthPoint(key: string, days: MonthDays): OverviewPoint {
  const numbers = [...days.keys()].sort((a, b) => a - b);
  const entries = numbers.map((number) => days.get(number) as DayEntry);
  const unknown = entries.some((entry) => entry.value === null);
  const value = unknown ? null : round(entries.reduce((sum, entry) => sum + (entry.value as number), 0));
  const complete = numbers.length === daysIn(key) && entries.every((entry) => solid(entry));
  return {
    from: `${key}-${pad(numbers[0] as number)}`,
    to: `${key}-${pad(numbers[numbers.length - 1] as number)}`,
    value,
    completeness: complete ? "complete" : value === null ? "unknown" : "partial",
  };
}

function sumDays(days: MonthDays, count: number): number | null {
  let total = 0;
  for (let number = 1; number <= count; number += 1) {
    const entry = days.get(number);
    if (!solid(entry)) return null;
    total += entry.value;
  }
  return round(total);
}

function sameElapsed(key: string, days: MonthDays, months: Map<string, MonthDays>): { comparison: SameElapsed | null; reason: string | null } {
  let elapsed = 0;
  while (solid(days.get(elapsed + 1))) elapsed += 1;
  if (elapsed === 0) return { comparison: null, reason: "No complete day in the open period yet." };
  const before = previousKey(key);
  const beforeDays = months.get(before);
  if (beforeDays === undefined) return { comparison: null, reason: "The previous period has no data to compare with." };
  if (elapsed > daysIn(before)) return { comparison: null, reason: "The previous period is shorter than the elapsed days." };
  const previousSum = sumDays(beforeDays, elapsed);
  if (previousSum === null) return { comparison: null, reason: `The previous period lacks complete data for its first ${elapsed} days.` };
  const currentSum = sumDays(days, elapsed) as number;
  return {
    comparison: {
      days: elapsed,
      current: { from: `${key}-01`, to: `${key}-${pad(elapsed)}`, value: currentSum, completeness: "partial" },
      previous: { from: `${before}-01`, to: `${before}-${pad(elapsed)}`, value: previousSum, completeness: "complete" },
      delta: metricDelta(previousSum, currentSum),
    },
    reason: null,
  };
}

function compareDaily(sorted: SnapshotPoint[]): MetricComparison {
  const months = groupMonths(sorted);
  const keys = [...months.keys()].sort();
  const points = keys.map((key) => ({ key, point: monthPoint(key, months.get(key) as MonthDays) }));
  const complete = points.filter((entry) => entry.point.completeness === "complete");
  const latestComplete = complete[complete.length - 1]?.point ?? null;
  const previousComplete = complete[complete.length - 2]?.point ?? null;
  const newest = points[points.length - 1];
  const open = newest !== undefined && newest.point.completeness !== "complete";
  if (!open) return { kind: "daily", latestComplete, previousComplete, delta: baselineDelta(latestComplete, previousComplete), current: null };
  const { comparison, reason } = sameElapsed(newest.key, months.get(newest.key) as MonthDays, months);
  return {
    kind: "daily",
    latestComplete,
    previousComplete,
    delta: baselineDelta(latestComplete, previousComplete),
    current: { point: newest.point, comparison, reason },
  };
}

export function compareSeries(series: SnapshotSeries): MetricComparison {
  const kind = seriesKind(series);
  const sorted = [...series.points].sort(byPeriod);
  return kind === "daily" ? compareDaily(sorted) : compareDirect(kind, sorted);
}
