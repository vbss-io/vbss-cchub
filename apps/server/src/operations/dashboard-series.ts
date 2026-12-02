import { latestSnapshot } from "./collect-store.js";
import { byPeriod, metricDelta, periodsComparable } from "./metric-compare.js";
import { isCurrencyCode } from "./metric-format.js";
import { seriesProjects } from "./series-projects.js";
import { resolveProjectRef } from "./project-slug.js";
import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";
import { listProjects, listSources } from "./store.js";
import type { ProjectRecord } from "./types.js";
import type { SelectorAggregate, SelectorBetter, SelectorFormat, Selector, ShareBy } from "./dashboard-layout.js";

const DAY_MS = 86_400_000;
const STALE_FACTOR = 2;
export const TREND_POINTS_MAX = 36;
export const BREAKDOWN_MAX = 5;
export const SHARE_TOP_DEFAULT = 8;
const BREAKDOWN_ZEROS_BELOW = 4;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const GRANULARITIES = ["day", "week", "month", "quarter", "year"] as const;
export type Granularity = (typeof GRANULARITIES)[number];

const GRANULARITY_LIMITS: readonly { name: Granularity; upTo: number }[] = [
  { name: "day", upTo: 1 },
  { name: "week", upTo: 10 },
  { name: "month", upTo: 45 },
  { name: "quarter", upTo: 135 },
  { name: "year", upTo: Number.POSITIVE_INFINITY },
];

export const AVERAGED_UNITS: ReadonlySet<string> = new Set(["%", "percent", "pct", "ratio", "ms", "s", "sec", "seconds", "min", "minutes", "h", "hours", "days"]);
export const BYTE_UNITS: ReadonlySet<string> = new Set(["bytes", "byte", "b"]);
const DURATION_UNITS: ReadonlySet<string> = new Set(["ms", "s", "sec", "seconds", "min", "minutes", "h", "hours", "days"]);
const PERCENT_UNITS: ReadonlySet<string> = new Set(["%", "percent", "pct", "ratio"]);

const DOWN_IS_BETTER = /(^|_)(failures?|errors?|failed|5xx|4xx|latency|duration|costs?|billed|disputes?|refunds?|churn|canceled|cancelled|past_due|rage|dead_clicks?)(_|$)|dependabot_open|open_alerts?|alerts?_open/;
const DOWN_WORDS_PT = /(^|_)(custos?|gastos?|falhas?|erros?)(_|$)/;
const NEUTRAL = /(^|_)(position|rank|runs?|deployments?|tokens?)(_|$)/;
const GAUGE_NAME = /(^|_)(alerts?|open|backlog|queue|balance)(_|$)/;

export function defaultBetter(metric: string): SelectorBetter {
  const name = metric.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  if (DOWN_IS_BETTER.test(name) || DOWN_WORDS_PT.test(name)) return "down";
  return NEUTRAL.test(name) ? "neutral" : "up";
}

export const defaultAggregate = (unit: string): SelectorAggregate => (AVERAGED_UNITS.has(unit.trim().toLowerCase()) ? "avg" : "sum");

export function defaultFormat(unit: string): SelectorFormat {
  const key = unit.trim().toLowerCase();
  if (isCurrencyCode(unit.trim().toUpperCase())) return "currency";
  if (PERCENT_UNITS.has(key)) return "percent";
  if (DURATION_UNITS.has(key)) return "duration";
  if (BYTE_UNITS.has(key)) return "bytes";
  return "number";
}

export interface IndexedSeries {
  sourceId: string;
  sourceName: string;
  series: SnapshotSeries;
  points: SnapshotPoint[];
  projects: string[];
  explicit: boolean;
  collectedAt?: number | null;
}

export interface SeriesIndex {
  entries: IndexedSeries[];
  bySourceMetric: Map<string, IndexedSeries[]>;
  projects: readonly ProjectRecord[];
  collectedAt: number | null;
  now: number;
}

const settled = (points: readonly SnapshotPoint[], collectedAt: number | null): SnapshotPoint[] => {
  const today = collectedAt === null ? null : new Date(collectedAt).toISOString().slice(0, 10);
  return [...points].sort(byPeriod).map((point) => (today !== null && point.completeness === "partial" && point.to.slice(0, 10) < today ? { ...point, completeness: "complete" as const } : point));
};

export const indexedSeries = (sourceId: string, sourceName: string, series: SnapshotSeries, projects: string[], explicit: boolean, collectedAt: number | null = null): IndexedSeries => ({
  sourceId,
  sourceName,
  series,
  points: settled(series.points, collectedAt),
  projects,
  explicit,
  collectedAt,
});

const keyOf = (sourceId: string, metric: string): string => `${sourceId}\u0000${metric}`;

export function indexOf(entries: readonly IndexedSeries[], projects: readonly ProjectRecord[], now: number, collectedAt: number | null = null): SeriesIndex {
  const bySourceMetric = new Map<string, IndexedSeries[]>();
  for (const entry of entries) {
    const key = keyOf(entry.sourceId, entry.series.metric);
    const bucket = bySourceMetric.get(key);
    if (bucket === undefined) bySourceMetric.set(key, [entry]);
    else bucket.push(entry);
  }
  return { entries: [...entries], bySourceMetric, projects, collectedAt, now };
}

export function buildSeriesIndex(now: number = Date.now()): SeriesIndex {
  const projects = listProjects();
  const entries: IndexedSeries[] = [];
  let collectedAt: number | null = null;
  for (const source of listSources()) {
    const snapshot = latestSnapshot(source.id);
    if (snapshot === null) continue;
    collectedAt = collectedAt === null ? snapshot.collectedAt : Math.max(collectedAt, snapshot.collectedAt);
    for (const series of snapshot.series) {
      entries.push(indexedSeries(source.id, source.name, series, seriesProjects(series, source, projects), series.dimensions.project !== undefined, snapshot.collectedAt));
    }
  }
  return indexOf(entries, projects, now, collectedAt);
}

const day = (value: string): string => value.slice(0, 10);
const dayIndex = (value: string): number => Math.round(Date.parse(`${day(value)}T00:00:00Z`) / DAY_MS);
const lengthOf = (from: string, to: string): number => dayIndex(to) - dayIndex(from) + 1;

export function granularityOf(point: Pick<SnapshotPoint, "from" | "to">): Granularity {
  const length = lengthOf(point.from, point.to);
  return (GRANULARITY_LIMITS.find((item) => length <= item.upTo) as { name: Granularity }).name;
}

const rankOf = (granularity: Granularity): number => GRANULARITIES.indexOf(granularity);

const grainCache = new WeakMap<readonly SnapshotPoint[], Granularity[]>();

function grainsOf(points: readonly SnapshotPoint[]): Granularity[] {
  const cached = grainCache.get(points);
  if (cached !== undefined) return cached;
  const grains = points.map((point) => {
    const own = granularityOf(point);
    if (point.completeness === "complete") return own;
    const sameMonth = own !== "day" && day(point.from).slice(8, 10) === "01" && day(point.from).slice(0, 7) === day(point.to).slice(0, 7);
    if (sameMonth && rankOf(own) < rankOf("month")) return "month";
    const before = points.find((other) => other.completeness === "complete" && dayIndex(other.to) + 1 === dayIndex(point.from));
    const inherited = before === undefined ? own : granularityOf(before);
    return rankOf(inherited) > rankOf(own) && lengthOf(point.from, point.to) <= (GRANULARITY_LIMITS[rankOf(inherited)] as { upTo: number }).upTo ? inherited : own;
  });
  grainCache.set(points, grains);
  return grains;
}

export interface ResolvedPeriod {
  from: string;
  to: string;
  partial: boolean;
  granularity: Granularity;
  label: string;
}

function labelOf(from: string, to: string, granularity: Granularity): string {
  const start = day(from);
  const end = day(to);
  const month = (text: string): string => MONTHS[Number(text.slice(5, 7)) - 1] ?? text.slice(5, 7);
  const dayOf = (text: string): number => Number(text.slice(8, 10));
  if (granularity === "day") return `${month(start)} ${dayOf(start)}`;
  if (granularity === "month" && start.slice(0, 7) === end.slice(0, 7)) return `${month(start)} ${start.slice(0, 4)}`;
  if (granularity === "year" && start.slice(0, 4) === end.slice(0, 4)) return start.slice(0, 4);
  if (start.slice(0, 4) !== end.slice(0, 4)) return `${month(start)} ${dayOf(start)}, ${start.slice(0, 4)} to ${month(end)} ${dayOf(end)}, ${end.slice(0, 4)}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${month(start)} ${dayOf(start)} to ${dayOf(end)}`;
  return `${month(start)} ${dayOf(start)} to ${month(end)} ${dayOf(end)}`;
}

export const periodOf = (period: CombinedPeriod, granularity: Granularity): ResolvedPeriod => ({ from: period.from, to: period.to, partial: !period.complete, granularity, label: labelOf(period.from, period.to, granularity) });

export interface ResolvedChange {
  kind: "change" | "from_zero" | "no_change" | "unknown";
  pct: number | null;
  abs: number | null;
  comparable: boolean;
  partial: boolean;
  reason: string | null;
}

export type ResolvedState = "ok" | "no-series" | "no-data";

export interface CurrentReading {
  value: number | null;
  period: ResolvedPeriod;
  elapsedPct: number | null;
}

export interface ResolvedValue {
  state: ResolvedState;
  withoutData: number;
  coverage: { used: number; total: number } | null;
  sourceId: string;
  metric: string;
  sourceName: string | null;
  value: number | null;
  unit: string | null;
  format: SelectorFormat;
  aggregate: SelectorAggregate;
  period: ResolvedPeriod | null;
  previous: { value: number; period: ResolvedPeriod } | null;
  change: ResolvedChange | null;
  current: CurrentReading | null;
  better: SelectorBetter;
  matched: number;
  stale: { ageDays: number } | null;
  note: string | null;
}

export interface CombinedPeriod {
  from: string;
  to: string;
  value: number;
  complete: boolean;
  length: number;
  used: number;
}

export interface Combined {
  granularity: Granularity;
  periods: CombinedPeriod[];
}

export const periodKey = (point: Pick<SnapshotPoint, "from" | "to">): string => `${day(point.from)}|${day(point.to)}`;

function combineValues(values: readonly number[], aggregate: SelectorAggregate): number {
  if (aggregate === "min") return Math.min(...values);
  if (aggregate === "max") return Math.max(...values);
  const total = values.reduce((sum, value) => sum + value, 0);
  return aggregate === "avg" ? total / values.length : total;
}

export function coarsest(series: readonly IndexedSeries[]): Granularity | null {
  let best: Granularity | null = null;
  for (const entry of series) {
    const grains = grainsOf(entry.points);
    entry.points.forEach((point, at) => {
      if (point.value === null) return;
      const granularity = grains[at] as Granularity;
      if (best === null || rankOf(granularity) > rankOf(best)) best = granularity;
    });
  }
  return best;
}

export function combine(series: readonly IndexedSeries[], aggregate: SelectorAggregate, granularity: Granularity | null = coarsest(series)): Combined | null {
  if (granularity === null || series.length === 0) return null;
  const byStart = new Map<string, SnapshotPoint[]>();
  for (const entry of series) {
    const grains = grainsOf(entry.points);
    const own = new Map<string, SnapshotPoint>();
    entry.points.forEach((point, at) => {
      if (point.value !== null && grains[at] === granularity) own.set(day(point.from), point);
    });
    for (const [key, point] of own) byStart.set(key, [...(byStart.get(key) ?? []), point]);
  }
  const periods: CombinedPeriod[] = [...byStart.values()].map((points) => {
    const end = points.reduce((best, point) => (day(point.to) > best ? day(point.to) : best), day((points[0] as SnapshotPoint).to));
    const from = day((points[0] as SnapshotPoint).from);
    return {
      from,
      to: end,
      value: combineValues(points.map((point) => point.value as number), aggregate),
      complete: points.every((point) => point.completeness === "complete"),
      length: lengthOf(from, end),
      used: points.length,
    };
  });
  periods.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return { granularity, periods };
}

function changeOf(previous: CombinedPeriod | undefined, latest: CombinedPeriod): ResolvedChange {
  const partial = !latest.complete;
  if (previous === undefined) return { kind: "unknown", pct: null, abs: null, comparable: false, partial, reason: "There is no earlier period of the same length." };
  const adjacent = dayIndex(previous.to) + 1 === dayIndex(latest.from);
  const mismatch = adjacent
    ? !previous.complete
      ? "The previous period is not complete."
      : partial
        ? null
        : periodsComparable({ from: previous.from, to: previous.to, value: previous.value, completeness: "complete" }, { from: latest.from, to: latest.to, value: latest.value, completeness: "complete" })
    : "The periods are not consecutive.";
  if (mismatch !== null) return { kind: "unknown", pct: null, abs: null, comparable: false, partial, reason: mismatch };
  const delta = metricDelta(previous.value, latest.value);
  return { kind: delta.kind, pct: delta.pct, abs: delta.abs, comparable: true, partial, reason: delta.reason };
}

interface Chosen {
  series: IndexedSeries[];
  ambiguous: boolean;
}

const extraKeys = (entry: IndexedSeries, excluded: ReadonlySet<string>): string[] =>
  Object.keys(entry.series.dimensions)
    .filter((key) => key !== "project" && !excluded.has(key))
    .sort();

export function chooseLevel(entries: readonly IndexedSeries[], excluded: ReadonlySet<string>): Chosen {
  const groups = new Map<string, IndexedSeries[]>();
  for (const entry of entries) {
    const key = JSON.stringify(extraKeys(entry, excluded));
    const bucket = groups.get(key);
    if (bucket === undefined) groups.set(key, [entry]);
    else bucket.push(entry);
  }
  const ranked = [...groups.entries()].sort(([a, listA], [b, listB]) => (JSON.parse(a) as string[]).length - (JSON.parse(b) as string[]).length || listB.length - listA.length || (a < b ? -1 : a > b ? 1 : 0));
  const best = ranked[0];
  if (best === undefined) return { series: [], ambiguous: false };
  const level = (JSON.parse(best[0]) as string[]).length;
  const same = ranked.filter(([key]) => (JSON.parse(key) as string[]).length === level);
  return { series: best[1], ambiguous: same.length > 1 };
}

export const projectRef = (index: SeriesIndex, reference: string): string => resolveProjectRef(reference, index.projects);

function matchesWhere(index: SeriesIndex, entry: IndexedSeries, where: Record<string, string> | undefined): boolean {
  if (where === undefined) return true;
  return Object.entries(where).every(([key, value]) => (key === "project" ? entry.projects.includes(projectRef(index, value)) : entry.series.dimensions[key] === value));
}

export function scopeProject(index: SeriesIndex, selector: Selector, pageProjectId: string | null): string | null {
  const wanted = selector.projectId === undefined ? pageProjectId : selector.projectId;
  return wanted === null ? null : projectRef(index, wanted);
}

export function candidatesOf(index: SeriesIndex, selector: Selector, projectId: string | null): IndexedSeries[] {
  return (index.bySourceMetric.get(keyOf(selector.sourceId, selector.metric)) ?? []).filter((entry) => (projectId === null || entry.projects.includes(projectId)) && matchesWhere(index, entry, selector.where));
}

export const excludedOf = (selector: Selector, extra: readonly string[] = []): Set<string> => new Set([...Object.keys(selector.where ?? {}), ...extra]);

export const hasPoints = (entry: IndexedSeries): boolean => entry.points.some((point) => point.value !== null);

const empty = (selector: Selector, state: ResolvedState, sourceName: string | null, note: string | null = null, matched = 0): ResolvedValue => ({
  state,
  sourceId: selector.sourceId,
  metric: selector.metric,
  sourceName,
  value: null,
  unit: null,
  format: selector.format ?? "number",
  aggregate: selector.aggregate ?? "sum",
  period: null,
  previous: null,
  change: null,
  current: null,
  better: selector.better ?? defaultBetter(selector.metric),
  matched,
  withoutData: 0,
  coverage: null,
  stale: null,
  note,
});

export const MIXED_UNITS = "the matching series have different units, so they are not combined; narrow the selector with where";

export const nameOfSource = (index: SeriesIndex, selector: Selector): string | null => index.entries.find((entry) => entry.sourceId === selector.sourceId)?.sourceName ?? null;

interface Resolution {
  chosen: IndexedSeries[];
  withoutData: number;
  unit: string;
  aggregate: SelectorAggregate;
  note: string | null;
}

function resolveSeries(index: SeriesIndex, selector: Selector, pageProjectId: string | null): Resolution | ResolvedValue {
  const found = candidatesOf(index, selector, scopeProject(index, selector, pageProjectId));
  const sourceName = nameOfSource(index, selector);
  if (found.length === 0) return empty(selector, "no-series", sourceName);
  const filled = found.filter(hasPoints);
  if (filled.length === 0) return { ...empty(selector, "no-data", sourceName, null, found.length), withoutData: found.length };
  const excluded = excludedOf(selector);
  const chosen = chooseLevel(filled, excluded);
  const level = JSON.stringify(extraKeys(chosen.series[0] as IndexedSeries, excluded));
  const withoutData = found.filter((entry) => !hasPoints(entry) && JSON.stringify(extraKeys(entry, excluded)) === level).length;
  const units = new Set(chosen.series.map((entry) => entry.series.unit));
  if (units.size > 1) return { ...empty(selector, "no-data", sourceName, MIXED_UNITS, chosen.series.length), withoutData };
  const unit = (chosen.series[0] as IndexedSeries).series.unit;
  return {
    chosen: chosen.series,
    withoutData,
    unit,
    aggregate: selector.aggregate ?? defaultAggregate(unit),
    note: chosen.ambiguous ? "several breakdown levels match; the coarsest one is used, add where to choose another" : null,
  };
}

const isResolution = (value: Resolution | ResolvedValue): value is Resolution => "chosen" in value;

function staleOf(index: SeriesIndex, latest: CombinedPeriod): { ageDays: number } | null {
  const ageDays = Math.floor(index.now / DAY_MS) - dayIndex(latest.to);
  return ageDays > STALE_FACTOR * latest.length ? { ageDays } : null;
}

const monthDays = (from: string): number => new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).getUTCDate();

function elapsedOf(current: CombinedPeriod, headline: CombinedPeriod | undefined, granularity: Granularity, collectedAt: number): number | null {
  const through = Math.floor(collectedAt / DAY_MS) - dayIndex(current.from) + 1;
  const total = granularity === "month" ? monthDays(current.from) : (headline?.length ?? null);
  return total === null || total <= 0 ? null : Math.min(100, Math.max(0, Math.round((through / total) * 100)));
}

const collectedOf = (entries: readonly IndexedSeries[], index: SeriesIndex): number => entries.reduce((best, entry) => Math.max(best, entry.collectedAt ?? 0), 0) || index.now;

const isGauge = (resolution: Resolution, granularity: Granularity, selector: Selector): boolean => granularity === "day" && (AVERAGED_UNITS.has(resolution.unit.trim().toLowerCase()) || GAUGE_NAME.test(selector.metric.toLowerCase().replace(/[^a-z0-9]+/g, "_")));

function headlineIndex(periods: readonly CombinedPeriod[], gauge: boolean): number {
  if (gauge) return periods.length - 1;
  for (let at = periods.length - 1; at >= 0; at -= 1) if ((periods[at] as CombinedPeriod).complete) return at;
  return periods.length - 1;
}

function valueOf(index: SeriesIndex, selector: Selector, resolution: Resolution, combined: Combined | null): ResolvedValue {
  const sourceName = (resolution.chosen[0] as IndexedSeries).sourceName;
  const base = { ...empty(selector, "no-data", sourceName, resolution.note, resolution.chosen.length), withoutData: resolution.withoutData, unit: resolution.unit, format: selector.format ?? defaultFormat(resolution.unit), aggregate: resolution.aggregate };
  if (combined === null || combined.periods.length === 0) return base;
  const latest = combined.periods[combined.periods.length - 1] as CombinedPeriod;
  const at = headlineIndex(combined.periods, isGauge(resolution, combined.granularity, selector));
  const head = combined.periods[at] as CombinedPeriod;
  const before = combined.periods[at - 1];
  return {
    ...base,
    state: "ok",
    value: head.value,
    coverage: { used: head.used, total: resolution.chosen.length + resolution.withoutData },
    period: periodOf(head, combined.granularity),
    previous: before === undefined ? null : { value: before.value, period: periodOf(before, combined.granularity) },
    change: changeOf(before, head),
    current: at < combined.periods.length - 1 ? { value: latest.value, period: periodOf(latest, combined.granularity), elapsedPct: elapsedOf(latest, head, combined.granularity, collectedOf(resolution.chosen, index)) } : null,
    stale: staleOf(index, latest),
  };
}

export function readSelector(index: SeriesIndex, selector: Selector, pageProjectId: string | null = null): ResolvedValue {
  const resolution = resolveSeries(index, selector, pageProjectId);
  if (!isResolution(resolution)) return resolution;
  return valueOf(index, selector, resolution, combine(resolution.chosen, resolution.aggregate));
}

export interface TrendPoint {
  from: string;
  to: string;
  value: number;
  partial: boolean;
}

export interface ResolvedTrend extends ResolvedValue {
  points: TrendPoint[];
}

export function readTrend(index: SeriesIndex, selector: Selector, pageProjectId: string | null = null): ResolvedTrend {
  const resolution = resolveSeries(index, selector, pageProjectId);
  if (!isResolution(resolution)) return { ...resolution, points: [] };
  const combined = combine(resolution.chosen, resolution.aggregate);
  const points = (combined?.periods ?? []).slice(-TREND_POINTS_MAX).map((period) => ({ from: period.from, to: period.to, value: period.value, partial: !period.complete }));
  return { ...valueOf(index, selector, resolution, combined), points };
}

export interface BreakdownItem {
  value: string;
  amount: number;
  share: number | null;
}

export interface Breakdown {
  dimension: string;
  items: BreakdownItem[];
  more: number;
}

const additive = (aggregate: SelectorAggregate): boolean => aggregate === "sum";

export function groupBy(entries: readonly IndexedSeries[], keyFor: (entry: IndexedSeries) => string | null): Map<string, IndexedSeries[]> {
  const groups = new Map<string, IndexedSeries[]>();
  for (const entry of entries) {
    const key = keyFor(entry);
    if (key === null) continue;
    const bucket = groups.get(key);
    if (bucket === undefined) groups.set(key, [entry]);
    else bucket.push(entry);
  }
  return groups;
}

export function readBreakdown(index: SeriesIndex, selector: Selector, dimension: string, pageProjectId: string | null, main: ResolvedValue): Breakdown | null {
  if (main.state !== "ok" || main.period === null) return null;
  const found = candidatesOf(index, selector, scopeProject(index, selector, pageProjectId)).filter((entry) => entry.series.dimensions[dimension] !== undefined && entry.series.unit === main.unit && hasPoints(entry));
  const groups = groupBy(found, (entry) => entry.series.dimensions[dimension] ?? null);
  const period = main.period;
  const rows: { value: string; amount: number }[] = [];
  for (const [value, entries] of groups) {
    const chosen = chooseLevel(entries, excludedOf(selector, [dimension])).series;
    const combined = combine(chosen, main.aggregate, period.granularity);
    const at = combined?.periods.find((item) => item.from === period.from);
    if (at !== undefined) rows.push({ value, amount: at.value });
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => b.amount - a.amount || (a.value < b.value ? -1 : 1));
  const kept = rows.length < BREAKDOWN_ZEROS_BELOW ? rows : rows.filter((row) => row.amount !== 0);
  if (kept.length === 0) return null;
  rows.splice(0, rows.length, ...kept);
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const useShare = additive(main.aggregate) && total > 0 && rows.every((row) => row.amount >= 0);
  return { dimension, items: rows.slice(0, BREAKDOWN_MAX).map((row) => ({ value: row.value, amount: row.amount, share: useShare ? (row.amount / total) * 100 : null })), more: Math.max(rows.length - BREAKDOWN_MAX, 0) };
}

export interface ShareRow {
  key: string;
  label: string;
  value: number;
  pct: number | null;
}

export interface ResolvedShare {
  state: ResolvedState;
  sourceId: string;
  metric: string;
  sourceName: string | null;
  unit: string | null;
  format: SelectorFormat;
  aggregate: SelectorAggregate;
  period: ResolvedPeriod | null;
  total: number | null;
  rows: ShareRow[];
  more: number;
  zero: number;
  current: CurrentReading | null;
  omitted: number;
  matched: number;
  stale: { ageDays: number } | null;
  note: string | null;
}

const emptyShare = (selector: Selector, state: ResolvedState, sourceName: string | null, note: string | null = null): ResolvedShare => ({
  state,
  sourceId: selector.sourceId,
  metric: selector.metric,
  sourceName,
  unit: null,
  format: selector.format ?? "number",
  aggregate: selector.aggregate ?? "sum",
  period: null,
  total: null,
  rows: [],
  more: 0,
  zero: 0,
  current: null,
  omitted: 0,
  matched: 0,
  stale: null,
  note,
});

const OTHER_LABEL = "Other";
const ZERO_ROWS_ABOVE = 6;

export function readShare(index: SeriesIndex, selector: Selector, by: ShareBy, top: number = SHARE_TOP_DEFAULT): ResolvedShare {
  const sourceName = nameOfSource(index, selector);
  const found = candidatesOf(index, selector, null);
  const dimension = by === "project" ? null : by.dimension;
  const keyFor = (entry: IndexedSeries): string | null => {
    if (dimension !== null) return entry.series.dimensions[dimension] ?? null;
    return entry.explicit || entry.projects.length === 1 ? (entry.projects[0] ?? null) : null;
  };
  const keyed = found.filter((entry) => keyFor(entry) !== null);
  if (keyed.length === 0) return emptyShare(selector, "no-series", sourceName);
  const pool = keyed.filter(hasPoints);
  if (pool.length === 0) return emptyShare(selector, "no-data", sourceName);
  const groups = groupBy(pool, keyFor);
  const excluded = excludedOf(selector, dimension === null ? [] : [dimension]);
  const picked = [...groups.entries()].map(([key, entries]) => ({ key, series: chooseLevel(entries, excluded).series }));
  const units = new Set(picked.flatMap((group) => group.series.map((entry) => entry.series.unit)));
  if (units.size > 1) return emptyShare(selector, "no-data", sourceName, MIXED_UNITS);
  const unit = (picked[0]?.series[0] as IndexedSeries).series.unit;
  const aggregate = selector.aggregate ?? defaultAggregate(unit);
  const granularity = coarsest(picked.flatMap((group) => group.series));
  const combined = picked.map((group) => ({ key: group.key, combined: combine(group.series, aggregate, granularity) }));
  const starts = [...new Set(combined.flatMap((group) => group.combined?.periods.map((item) => item.from) ?? []))].sort();
  const lastStart = starts[starts.length - 1];
  const completeStart = [...starts].reverse().find((start) => combined.some((group) => group.combined?.periods.some((item) => item.from === start && item.complete) === true));
  const gauge = granularity === "day" && (AVERAGED_UNITS.has(unit.trim().toLowerCase()) || GAUGE_NAME.test(selector.metric.toLowerCase().replace(/[^a-z0-9]+/g, "_")));
  const headStart = gauge ? lastStart : (completeStart ?? lastStart);
  const periodsAt = (start: string | undefined): CombinedPeriod[] => combined.flatMap((group) => group.combined?.periods.filter((item) => item.from === start) ?? []);
  const newest = periodsAt(headStart).sort((a, b) => (a.to < b.to ? 1 : -1))[0];
  const base: ResolvedShare = { ...emptyShare(selector, "no-data", sourceName), unit, format: selector.format ?? defaultFormat(unit), aggregate, matched: pool.length };
  if (newest === undefined || granularity === null) return base;
  const rows = combined.flatMap((group) => {
    const at = group.combined?.periods.find((item) => item.from === newest.from);
    return at === undefined ? [] : [{ key: group.key, value: at.value, complete: at.complete }];
  });
  const names = new Map(index.projects.map((project) => [project.id, project.name]));
  const labelFor = (key: string): string => (dimension === null ? (names.get(key) ?? key) : key);
  const ordered = rows.sort((a, b) => b.value - a.value || (a.key < b.key ? -1 : 1));
  const dropZeros = ordered.length > ZERO_ROWS_ABOVE;
  const sorted = dropZeros ? ordered.filter((row) => row.value !== 0) : ordered;
  const zero = ordered.length - sorted.length;
  const canTotal = additive(aggregate) && sorted.every((row) => row.value >= 0);
  const total = canTotal ? sorted.reduce((sum, row) => sum + row.value, 0) : null;
  const pctOf = (value: number): number | null => (total !== null && total > 0 ? (value / total) * 100 : null);
  const shown: ShareRow[] = sorted.slice(0, top).map((row) => ({ key: row.key, label: labelFor(row.key), value: row.value, pct: pctOf(row.value) }));
  const rest = sorted.slice(top);
  const sum = rest.reduce((acc, row) => acc + row.value, 0);
  if (rest.length > 0 && canTotal && sum !== 0) {
    shown.push({ key: "", label: OTHER_LABEL, value: sum, pct: pctOf(sum) });
  }
  const latestPeriods = lastStart !== undefined && lastStart !== headStart ? periodsAt(lastStart) : [];
  const latestEnd = latestPeriods.sort((a, b) => (a.to < b.to ? 1 : -1))[0];
  const current: CurrentReading | null =
    latestEnd === undefined
      ? null
      : {
          value: canTotal && additive(aggregate) ? latestPeriods.reduce((acc, item) => acc + item.value, 0) : null,
          period: periodOf(latestEnd, granularity),
          elapsedPct: elapsedOf(latestEnd, newest, granularity, collectedOf(pool, index)),
        };
  return {
    ...base,
    state: shown.length === 0 ? "no-data" : "ok",
    current,
    period: periodOf({ from: newest.from, to: newest.to, value: newest.value, complete: rows.every((row) => row.complete), length: newest.length, used: rows.length }, granularity),
    total,
    rows: shown,
    more: rest.length,
    zero,
    omitted: combined.length - rows.length,
    stale: staleOf(index, newest),
  };
}
