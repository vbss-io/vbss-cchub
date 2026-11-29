import { HOME_PIN_LIMIT, onHome, pinStateShown } from "./operations-pins";
import { averagePeriodLabel, humanPeriod, readMetric } from "./operations-readable";
import type { OpsMetricDelta, OpsOverviewMetric, OpsOverviewSource, OpsPinLimits, OpsPinnedGoal, OpsPinState, OpsProjectOverview, OpsSourceState } from "./operations-types";

export const CHANGE_LIMIT = 6;

export const CHANGE_THRESHOLD_PCT = 15;

export type ChangeScope = { kind: "project"; projectId: string; projectName: string } | { kind: "shared"; sourceId: string; sourceName: string };

export interface ChangeItem {
  key: string;
  scope: ChangeScope;
  metric: OpsOverviewMetric;
  sourceName: string;
  sourceState: OpsSourceState;
  sourceStale: boolean;
  value: number;
  period: string;
  delta: OpsMetricDelta;
  magnitude: number;
  pinned: boolean;
}

export interface ChangeReading {
  value: number;
  period: string;
}

export function changeReading(metric: OpsOverviewMetric): ChangeReading | null {
  if (metric.kind === "daily") {
    const average = metric.average;
    if (average === null || average.current.average === null) return null;
    return { value: average.current.average, period: averagePeriodLabel(average.windowDays) };
  }
  const point = metric.latestComplete;
  if (point === null || point.value === null) return null;
  return { value: point.value, period: humanPeriod(point.from, point.to).label };
}

const isNumber = (value: number | null): value is number => value !== null && Number.isFinite(value);

function magnitudeOf(delta: OpsMetricDelta, value: number): number | null {
  if (delta.kind === "change") return isNumber(delta.pct) && Math.abs(delta.pct) >= CHANGE_THRESHOLD_PCT ? Math.abs(delta.pct) : null;
  if (delta.kind === "from_zero") return isNumber(delta.abs) && delta.abs !== 0 && value !== 0 ? Math.abs(value) : null;
  return null;
}

const ownerOf = (scope: ChangeScope): string => (scope.kind === "project" ? `project:${scope.projectId}` : `shared:${scope.sourceId}`);

function groupOnce(items: readonly ChangeItem[]): ChangeItem[] {
  const order: string[] = [];
  const groups = new Map<string, ChangeItem[]>();
  for (const item of items) {
    const owner = ownerOf(item.scope);
    const group = groups.get(owner);
    if (group === undefined) {
      order.push(owner);
      groups.set(owner, [item]);
    } else {
      group.push(item);
    }
  }
  return order.flatMap((owner) => groups.get(owner) ?? []);
}

export const groupByScope = (items: readonly ChangeItem[]): ChangeItem[] => [...groupOnce(items.filter((item) => item.pinned)), ...groupOnce(items.filter((item) => !item.pinned))];

const dimensionKey = (metric: OpsOverviewMetric): string => JSON.stringify(Object.entries(metric.dimensions).sort(([a], [b]) => a.localeCompare(b)));

function candidate(metric: OpsOverviewMetric, scope: ChangeScope, source: OpsOverviewSource | undefined, sourceName: string, pinned = false): ChangeItem | null {
  const reading = changeReading(metric);
  if (reading === null) return null;
  const magnitude = magnitudeOf(metric.completeDelta, reading.value);
  if (magnitude === null) return null;
  return { key: `${ownerOf(scope)}|${metric.sourceId}|${metric.metric}|${dimensionKey(metric)}`, scope, metric, sourceName, sourceState: source?.state ?? "ready", sourceStale: source?.stale ?? false, value: reading.value, period: reading.period, delta: metric.completeDelta, magnitude, pinned };
}

const rank = (items: readonly ChangeItem[]): ChangeItem[] =>
  [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aGroup = a.delta.kind === "change" ? 0 : 1;
    const bGroup = b.delta.kind === "change" ? 0 : 1;
    return aGroup !== bGroup ? aGroup - bGroup : b.magnitude - a.magnitude;
  });

const sourcesById = (overview: OpsProjectOverview): ReadonlyMap<string, OpsOverviewSource> => new Map(overview.sources.map((item) => [item.id, item]));

function ownChanges(overview: OpsProjectOverview): ChangeItem[] {
  const scope: ChangeScope = { kind: "project", projectId: overview.project.id, projectName: overview.project.name };
  const sources = sourcesById(overview);
  const pinned = (overview.pinned ?? []).flatMap((pin) => {
    const source = sources.get(pin.metric.sourceId);
    return candidate(pin.metric, scope, source, source?.name ?? pin.metric.sourceId, true) ?? [];
  });
  const own = overview.metrics.flatMap((metric) => {
    const source = sources.get(metric.sourceId);
    return candidate(metric, scope, source, source?.name ?? metric.sourceId) ?? [];
  });
  return [...pinned, ...own];
}

export const projectChangesOf = (overview: OpsProjectOverview): ChangeItem[] => rank(ownChanges(overview));

export function changesOf(overviews: readonly OpsProjectOverview[], limit: number = CHANGE_LIMIT): ChangeItem[] {
  const seen = new Set<string>();
  const items: ChangeItem[] = [];
  const add = (item: ChangeItem | null) => {
    if (item === null || seen.has(item.key)) return;
    seen.add(item.key);
    items.push(item);
  };
  for (const overview of overviews) {
    ownChanges(overview).forEach(add);
    const sources = sourcesById(overview);
    for (const group of overview.shared) {
      const scope: ChangeScope = { kind: "shared", sourceId: group.sourceId, sourceName: group.sourceName };
      const source = sources.get(group.sourceId);
      for (const metric of group.metrics) add(candidate(metric, scope, source, group.sourceName));
    }
  }
  return rank(items).slice(0, limit);
}

export const KEY_NUMBER_LIMIT = 4;

export interface KeyNumber {
  metric: OpsOverviewMetric;
  label: string | null;
  pinned: boolean;
  note: string | null;
  summed: boolean;
  state: OpsPinState | null;
  since: number | null;
  partial: boolean;
  limits: OpsPinLimits | null;
  goal: OpsPinnedGoal | null;
}

export function keyNumbersOf(overview: OpsProjectOverview, limit: number = KEY_NUMBER_LIMIT): OpsOverviewMetric[] {
  const changed = projectChangesOf(overview).map((item) => item.metric);
  if (changed.length >= limit) return changed.slice(0, limit);
  const taken = new Set(changed);
  const known: OpsOverviewMetric[] = [];
  const unknown: OpsOverviewMetric[] = [];
  for (const metric of overview.metrics) {
    if (taken.has(metric)) continue;
    if (readMetric(metric).value !== null) known.push(metric);
    else unknown.push(metric);
    if (changed.length + known.length >= limit) break;
  }
  return [...changed, ...known, ...unknown].slice(0, limit);
}

export function glanceNumbersOf(overview: OpsProjectOverview, limit: number = KEY_NUMBER_LIMIT): KeyNumber[] {
  const pins = (overview.pinned ?? []).filter((pin) => onHome(pin.ref));
  if (pins.length > 0) {
    return pins.slice(0, HOME_PIN_LIMIT).map((pin) => ({
      metric: pin.metric,
      label: pin.label,
      pinned: true,
      note: pin.note,
      summed: pin.combined === "sum",
      state: pinStateShown(pin),
      since: pin.since ?? null,
      partial: pin.partial === true,
      limits: pin.limits ?? null,
      goal: pin.goal ?? null,
    }));
  }
  return keyNumbersOf(overview, limit).map((metric) => ({ metric, label: null, pinned: false, note: null, summed: false, state: null, since: null, partial: false, limits: null, goal: null }));
}
