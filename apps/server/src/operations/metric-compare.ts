import type { MissingReason } from "./metric-reason.js";
import type { Completeness, SnapshotPoint, SnapshotSeries } from "./source-contract.js";

export interface OverviewPoint {
  from: string;
  to: string;
  value: number | null;
  completeness: Completeness;
}

export type SeriesKind = "periodic" | "daily";

export type DeltaKind = "change" | "from_zero" | "no_change" | "unknown";

export interface MetricDelta {
  kind: DeltaKind;
  pct: number | null;
  abs: number | null;
  reason: string | null;
}

export interface CurrentPeriod {
  point: OverviewPoint;
  reason: string | null;
  missing: MissingReason | null;
}

export interface AverageWindow {
  from: string;
  to: string;
  known: number;
  average: number | null;
}

export interface AverageComparison {
  windowDays: number;
  minKnown: number;
  current: AverageWindow;
  previous: AverageWindow;
}

export interface MetricComparison {
  kind: SeriesKind;
  latestComplete: OverviewPoint | null;
  previousComplete: OverviewPoint | null;
  delta: MetricDelta;
  current: CurrentPeriod | null;
  average: AverageComparison | null;
}

export const AVERAGE_WINDOW_DAYS = 7;

export const AVERAGE_MIN_KNOWN = 4;

const DAY_MS = 86_400_000;

const day = (value: string): string => value.slice(0, 10);

const dayIndex = (value: string): number => Math.round(Date.parse(`${day(value)}T00:00:00Z`) / DAY_MS);

const dayText = (index: number): string => new Date(index * DAY_MS).toISOString().slice(0, 10);

const spanDays = (point: SnapshotPoint): number => dayIndex(point.to) - dayIndex(point.from);

const round2 = (value: number): number => Math.round(value * 100) / 100;

export const toPoint = (point: SnapshotPoint | undefined): OverviewPoint | null =>
  point ? { from: point.from, to: point.to, value: point.value, completeness: point.completeness } : null;

export const byPeriod = (a: SnapshotPoint, b: SnapshotPoint): number => (a.from === b.from ? (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) : a.from < b.from ? -1 : 1);

const TOO_LARGE = "The change is too large to show.";

export const unknownDelta = (reason: string): MetricDelta => ({ kind: "unknown", pct: null, abs: null, reason });

export function metricDelta(previous: number | null, current: number | null): MetricDelta {
  if (previous === null && current === null) return unknownDelta("Both values are unknown.");
  if (previous === null) return unknownDelta("The previous value is unknown.");
  if (current === null) return unknownDelta("The current value is unknown.");
  if (previous === current) return { kind: "no_change", pct: 0, abs: 0, reason: null };
  const abs = current - previous;
  if (previous === 0) return Number.isFinite(abs) ? { kind: "from_zero", pct: null, abs, reason: null } : unknownDelta(TOO_LARGE);
  const raw = (abs / Math.abs(previous)) * 100;
  if (!Number.isFinite(abs) || !Number.isFinite(raw)) return unknownDelta(TOO_LARGE);
  const rounded = round2(raw);
  return { kind: "change", pct: rounded !== 0 ? rounded : raw, abs, reason: null };
}

export function seriesKind(series: SnapshotSeries): SeriesKind {
  const seen = new Set<number>();
  for (const point of series.points) {
    const index = dayIndex(point.from);
    if (spanDays(point) > 0 || seen.has(index)) return "periodic";
    seen.add(index);
  }
  return "daily";
}

export const NOT_COMPARABLE = "The periods are not comparable.";

const monthKey = (value: string): string => day(value).slice(0, 7);

const daysInMonth = (key: string): number => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)).getUTCDate();

const isWholeMonth = (point: OverviewPoint): boolean =>
  monthKey(point.from) === monthKey(point.to) && day(point.from).slice(8, 10) === "01" && Number(day(point.to).slice(8, 10)) === daysInMonth(monthKey(point.to));

const lengthOf = (point: OverviewPoint): number => dayIndex(point.to) - dayIndex(point.from) + 1;

const LONG_PERIOD_DAYS = 28;

const LONG_PERIOD_TOLERANCE_DAYS = 3;

export function periodsComparable(previous: OverviewPoint, latest: OverviewPoint): string | null {
  if (dayIndex(previous.to) + 1 !== dayIndex(latest.from)) return NOT_COMPARABLE;
  if (isWholeMonth(previous) && isWholeMonth(latest)) return null;
  const before = lengthOf(previous);
  const after = lengthOf(latest);
  if (before === after) return null;
  return before >= LONG_PERIOD_DAYS && after >= LONG_PERIOD_DAYS && Math.abs(before - after) <= LONG_PERIOD_TOLERANCE_DAYS ? null : NOT_COMPARABLE;
}

function baselineDelta(latest: OverviewPoint | null, previous: OverviewPoint | null): MetricDelta {
  if (latest === null) return unknownDelta("No complete period yet.");
  if (previous === null) return unknownDelta("Only one complete period so far.");
  const mismatch = periodsComparable(previous, latest);
  return mismatch === null ? metricDelta(previous.value, latest.value) : unknownDelta(mismatch);
}

export type MissingFor = (point: OverviewPoint) => MissingReason | null;

const currentOf = (point: SnapshotPoint | undefined, reason: string, missingFor: MissingFor): CurrentPeriod => {
  const shown = toPoint(point) as OverviewPoint;
  return { point: shown, reason, missing: missingFor(shown) };
};

function comparePeriodic(sorted: SnapshotPoint[], missingFor: MissingFor): MetricComparison {
  const completeIndexes = sorted.flatMap((point, index) => (point.completeness === "complete" ? [index] : []));
  const latestIndex = completeIndexes[completeIndexes.length - 1];
  const previousIndex = completeIndexes[completeIndexes.length - 2];
  const latestComplete = toPoint(latestIndex === undefined ? undefined : sorted[latestIndex]);
  const previousComplete = toPoint(previousIndex === undefined ? undefined : sorted[previousIndex]);
  const newestIndex = sorted.length - 1;
  const newest = sorted[newestIndex];
  const open = newest !== undefined && (latestIndex === undefined || newestIndex > latestIndex);
  return {
    kind: "periodic",
    latestComplete,
    previousComplete,
    delta: baselineDelta(latestComplete, previousComplete),
    current: open ? currentOf(newest, "A partial period is not compared with a complete one.", missingFor) : null,
    average: null,
  };
}

function averageWindow(byDay: ReadonlyMap<number, SnapshotPoint>, from: number, to: number): AverageWindow {
  const known: number[] = [];
  for (let index = from; index <= to; index += 1) {
    const point = byDay.get(index);
    if (point !== undefined && point.completeness === "complete" && point.value !== null) known.push(point.value);
  }
  const first = known[0];
  const flat = known.every((value) => value === first);
  const average = known.length < AVERAGE_MIN_KNOWN ? null : flat ? (first as number) : known.reduce((sum, value) => sum + value, 0) / known.length;
  return { from: dayText(from), to: dayText(to), known: known.length, average };
}

function compareDaily(sorted: SnapshotPoint[], missingFor: MissingFor): MetricComparison {
  const byDay = new Map<number, SnapshotPoint>();
  for (const point of sorted) byDay.set(dayIndex(point.from), point);
  const days = [...byDay.keys()].sort((a, b) => a - b);
  const completeDays = days.filter((index) => (byDay.get(index) as SnapshotPoint).completeness === "complete");
  const latestDay = completeDays[completeDays.length - 1];
  const previousDay = completeDays[completeDays.length - 2];
  const newestDay = days[days.length - 1];
  const open = newestDay !== undefined && (latestDay === undefined || newestDay > latestDay);
  const base = {
    kind: "daily" as const,
    latestComplete: toPoint(latestDay === undefined ? undefined : byDay.get(latestDay)),
    previousComplete: toPoint(previousDay === undefined ? undefined : byDay.get(previousDay)),
    current: open ? currentOf(byDay.get(newestDay), "A partial day is not compared.", missingFor) : null,
  };
  if (latestDay === undefined) return { ...base, delta: unknownDelta("No complete period yet."), average: null };
  const average: AverageComparison = {
    windowDays: AVERAGE_WINDOW_DAYS,
    minKnown: AVERAGE_MIN_KNOWN,
    current: averageWindow(byDay, latestDay - AVERAGE_WINDOW_DAYS + 1, latestDay),
    previous: averageWindow(byDay, latestDay - 2 * AVERAGE_WINDOW_DAYS + 1, latestDay - AVERAGE_WINDOW_DAYS),
  };
  const delta =
    average.current.average === null || average.previous.average === null
      ? unknownDelta(`Not enough history: at least ${AVERAGE_MIN_KNOWN} known days are needed in each ${AVERAGE_WINDOW_DAYS}-day window.`)
      : metricDelta(average.previous.average, average.current.average);
  return { ...base, delta, average };
}

export function compareSeries(series: SnapshotSeries, missingFor: MissingFor = () => null): MetricComparison {
  const sorted = [...series.points].sort(byPeriod);
  return seriesKind(series) === "daily" ? compareDaily(sorted, missingFor) : comparePeriodic(sorted, missingFor);
}
