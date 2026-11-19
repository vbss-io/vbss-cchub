import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";

export const CHANGE_ITEMS_MAX = 20;

export type ChangeKind = "new" | "removed" | "changed";

export interface ChangeItem {
  kind: ChangeKind;
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  from: string;
  to: string;
  previous: number | null;
  current: number | null;
  deltaPct: number | null;
}

export interface ChangeSummary {
  newPoints: number;
  removedPoints: number;
  changedValues: number;
  total: number;
  items: ChangeItem[];
  truncated: boolean;
}

export interface DiffWindow {
  from: string | null;
  to: string | null;
}

export interface DiffWindows {
  previous: DiffWindow;
  current: DiffWindow;
}

export const OPEN_WINDOW: DiffWindow = { from: null, to: null };

const OPEN_WINDOWS: DiffWindows = { previous: OPEN_WINDOW, current: OPEN_WINDOW };

interface Bucket {
  series: SnapshotSeries;
  daily: boolean;
  from: string;
  to: string;
  first: string;
  last: string;
  value: number | null;
  days: number;
}

const DAY_MS = 86_400_000;

export const sortedDimensions = (dimensions: Record<string, string>): [string, string][] =>
  Object.entries(dimensions).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

export const seriesKey = (series: SnapshotSeries): string => JSON.stringify([series.metric, sortedDimensions(series.dimensions)]);

const day = (value: string): string => value.slice(0, 10);

const dayIndex = (value: string): number => Math.round(Date.parse(`${day(value)}T00:00:00Z`) / DAY_MS);

const spanDays = (point: SnapshotPoint): number => dayIndex(point.to) - dayIndex(point.from);

const coveredDays = (point: SnapshotPoint): number => Math.max(1, spanDays(point) + 1);

const earlier = (a: string, b: string): string => (day(b) < day(a) ? b : a);

const later = (a: string, b: string): string => (day(b) > day(a) ? b : a);

function calendarSeries(...snapshots: SnapshotSeries[][]): Set<string> {
  const out = new Set<string>();
  for (const series of snapshots.flat()) if (series.points.some((point) => spanDays(point) > 1)) out.add(seriesKey(series));
  return out;
}

function exactBucket(series: SnapshotSeries, point: SnapshotPoint): Bucket {
  return { series, daily: true, from: point.from, to: point.to, first: day(point.from), last: day(point.from), value: point.value, days: 1 };
}

function monthBucket(series: SnapshotSeries, point: SnapshotPoint, known: Bucket | undefined): Bucket {
  const own: Bucket = { series, daily: false, from: point.from, to: point.to, first: day(point.from), last: later(day(point.from), day(point.to)), value: point.value, days: coveredDays(point) };
  if (!known) return own;
  return {
    series,
    daily: false,
    from: earlier(known.from, own.from),
    to: later(known.to, own.to),
    first: earlier(known.first, own.first),
    last: later(known.last, own.last),
    value: known.value === null || own.value === null ? null : known.value + own.value,
    days: known.days + own.days,
  };
}

function buckets(series: SnapshotSeries[], calendar: ReadonlySet<string>): Map<string, Bucket> {
  const out = new Map<string, Bucket>();
  for (const entry of series) {
    const key = seriesKey(entry);
    const byMonth = calendar.has(key);
    for (const point of entry.points) {
      const id = byMonth ? JSON.stringify([key, day(point.from).slice(0, 7)]) : JSON.stringify([key, point.from, point.to]);
      out.set(id, byMonth ? monthBucket(entry, point, out.get(id)) : exactBucket(entry, point));
    }
  }
  return out;
}

const overlaps = (bucket: Bucket, window: DiffWindow): boolean =>
  (window.from === null || bucket.last >= day(window.from)) && (window.to === null || bucket.first <= day(window.to));

const rate = (bucket: Bucket): number | null => (bucket.value === null ? null : bucket.value / bucket.days);

const round2 = (value: number): number => Math.round(value * 100) / 100;

export function deltaPct(previous: number | null, current: number | null): number | null {
  if (previous === null || previous === 0 || current === null) return null;
  return round2(((current - previous) / Math.abs(previous)) * 100);
}

function valueChanged(previous: number | null, current: number | null, thresholdPct: number): boolean {
  if (previous === current) return false;
  if (previous === null || previous === 0 || current === null) return true;
  return (Math.abs(current - previous) / Math.abs(previous)) * 100 > thresholdPct;
}

const item = (kind: ChangeKind, bucket: Bucket, previous: number | null, current: number | null, delta: number | null): ChangeItem => ({
  kind,
  metric: bucket.series.metric,
  unit: bucket.series.unit,
  dimensions: bucket.series.dimensions,
  from: bucket.from,
  to: bucket.to,
  previous,
  current,
  deltaPct: delta,
});

export function diffSnapshots(previous: SnapshotSeries[], current: SnapshotSeries[], thresholdPct: number, windows: DiffWindows = OPEN_WINDOWS): ChangeSummary {
  const calendar = calendarSeries(previous, current);
  const before = buckets(previous, calendar);
  const after = buckets(current, calendar);
  const items: ChangeItem[] = [];
  let newPoints = 0;
  let removedPoints = 0;
  let changedValues = 0;
  for (const [key, entry] of after) {
    const old = before.get(key);
    if (!old) {
      if (!entry.daily && !overlaps(entry, windows.previous)) continue;
      newPoints += 1;
      items.push(item("new", entry, null, entry.value, null));
      continue;
    }
    const was = rate(old);
    const now = rate(entry);
    if (!valueChanged(was, now, thresholdPct)) continue;
    changedValues += 1;
    items.push(item("changed", entry, old.value, entry.value, deltaPct(was, now)));
  }
  for (const [key, entry] of before) {
    if (after.has(key) || !overlaps(entry, windows.current)) continue;
    removedPoints += 1;
    items.push(item("removed", entry, entry.value, null, null));
  }
  const total = newPoints + removedPoints + changedValues;
  return { newPoints, removedPoints, changedValues, total, items: items.slice(0, CHANGE_ITEMS_MAX), truncated: items.length > CHANGE_ITEMS_MAX };
}

const formatValue = (value: number | null): string => (value === null ? "no value" : String(value));

export function describeChange(change: ChangeItem): string {
  const dimensions = sortedDimensions(change.dimensions)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
  const where = `${change.metric}${dimensions ? ` {${dimensions}}` : ""} ${change.from}..${change.to}`;
  if (change.kind === "new") return `new point ${where}: ${formatValue(change.current)} ${change.unit}`;
  if (change.kind === "removed") return `removed point ${where} (was ${formatValue(change.previous)} ${change.unit})`;
  const delta = change.deltaPct === null ? "" : ` (${change.deltaPct > 0 ? "+" : ""}${change.deltaPct}%)`;
  return `changed ${where}: ${formatValue(change.previous)} -> ${formatValue(change.current)} ${change.unit}${delta}`;
}
