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

interface KeyedPoint {
  series: SnapshotSeries;
  point: SnapshotPoint;
}

export const sortedDimensions = (dimensions: Record<string, string>): [string, string][] =>
  Object.entries(dimensions).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

export const seriesKey = (series: SnapshotSeries): string => JSON.stringify([series.metric, sortedDimensions(series.dimensions)]);

const pointKey = (series: SnapshotSeries, point: SnapshotPoint): string => JSON.stringify([series.metric, sortedDimensions(series.dimensions), point.from, point.to]);

function keyed(series: SnapshotSeries[]): Map<string, KeyedPoint> {
  const out = new Map<string, KeyedPoint>();
  for (const entry of series) for (const point of entry.points) out.set(pointKey(entry, point), { series: entry, point });
  return out;
}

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

const item = (kind: ChangeKind, { series, point }: KeyedPoint, previous: number | null, current: number | null): ChangeItem => ({
  kind,
  metric: series.metric,
  unit: series.unit,
  dimensions: series.dimensions,
  from: point.from,
  to: point.to,
  previous,
  current,
  deltaPct: deltaPct(previous, current),
});

const day = (value: string): string => value.slice(0, 10);

const month = (value: string): string => value.slice(0, 7);

const startsBefore = (point: SnapshotPoint, windowFrom: string): boolean => day(point.from) < day(windowFrom);

function clippedCounterpart(entry: KeyedPoint, windowFrom: string, before: Map<string, KeyedPoint>, after: Map<string, KeyedPoint>, claimed: Set<string>): string | null {
  if (day(entry.point.from) !== day(windowFrom)) return null;
  const wanted = seriesKey(entry.series);
  for (const [key, old] of before) {
    if (claimed.has(key) || after.has(key) || seriesKey(old.series) !== wanted) continue;
    if (startsBefore(old.point, windowFrom) && month(old.point.from) === month(entry.point.from) && day(old.point.to) > day(windowFrom)) return key;
  }
  return null;
}

export function diffSnapshots(previous: SnapshotSeries[], current: SnapshotSeries[], thresholdPct: number, windowFrom: string | null = null): ChangeSummary {
  const before = keyed(previous);
  const after = keyed(current);
  const items: ChangeItem[] = [];
  const claimed = new Set<string>();
  let newPoints = 0;
  let removedPoints = 0;
  let changedValues = 0;
  for (const [key, entry] of after) {
    const old = before.get(key);
    if (!old) {
      const twin = windowFrom === null ? null : clippedCounterpart(entry, windowFrom, before, after, claimed);
      if (twin !== null) {
        claimed.add(twin);
        continue;
      }
      newPoints += 1;
      items.push(item("new", entry, null, entry.point.value));
    } else if (valueChanged(old.point.value, entry.point.value, thresholdPct)) {
      changedValues += 1;
      items.push(item("changed", entry, old.point.value, entry.point.value));
    }
  }
  for (const [key, entry] of before) {
    if (after.has(key) || claimed.has(key) || (windowFrom !== null && startsBefore(entry.point, windowFrom))) continue;
    removedPoints += 1;
    items.push(item("removed", entry, entry.point.value, null));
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
