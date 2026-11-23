import { periodText } from "./operations-format";
import type { OpsMetricDelta, OpsOverviewMetric, OpsProjectOverview } from "./operations-types";

export const CHANGE_LIMIT = 6;

export const CHANGE_THRESHOLD_PCT = 15;

export type ChangeScope = { kind: "project"; projectId: string; projectName: string } | { kind: "shared"; sourceId: string; sourceName: string };

export interface ChangeItem {
  key: string;
  scope: ChangeScope;
  metric: OpsOverviewMetric;
  sourceName: string;
  value: number;
  period: string;
  delta: OpsMetricDelta;
  magnitude: number;
}

export interface ChangeReading {
  value: number;
  period: string;
}

export function changeReading(metric: OpsOverviewMetric): ChangeReading | null {
  if (metric.kind === "daily") {
    const average = metric.average;
    if (average === null || average.current.average === null) return null;
    return { value: average.current.average, period: `${average.windowDays}-day average ${periodText(average.current.from, average.current.to)}` };
  }
  const point = metric.latestComplete;
  if (point === null || point.value === null) return null;
  return { value: point.value, period: periodText(point.from, point.to) };
}

const isNumber = (value: number | null): value is number => value !== null && Number.isFinite(value);

function magnitudeOf(delta: OpsMetricDelta, value: number): number | null {
  if (delta.kind === "change") return isNumber(delta.pct) && Math.abs(delta.pct) >= CHANGE_THRESHOLD_PCT ? Math.abs(delta.pct) : null;
  if (delta.kind === "from_zero") return isNumber(delta.abs) && delta.abs !== 0 && value !== 0 ? Math.abs(value) : null;
  return null;
}

const dimensionKey = (metric: OpsOverviewMetric): string => JSON.stringify(Object.entries(metric.dimensions).sort(([a], [b]) => a.localeCompare(b)));

function candidate(metric: OpsOverviewMetric, scope: ChangeScope, sourceName: string): ChangeItem | null {
  const reading = changeReading(metric);
  if (reading === null) return null;
  const magnitude = magnitudeOf(metric.completeDelta, reading.value);
  if (magnitude === null) return null;
  const owner = scope.kind === "project" ? `project:${scope.projectId}` : `shared:${scope.sourceId}`;
  return { key: `${owner}|${metric.sourceId}|${metric.metric}|${dimensionKey(metric)}`, scope, metric, sourceName, value: reading.value, period: reading.period, delta: metric.completeDelta, magnitude };
}

const rank = (items: readonly ChangeItem[]): ChangeItem[] =>
  [...items].sort((a, b) => {
    const aGroup = a.delta.kind === "change" ? 0 : 1;
    const bGroup = b.delta.kind === "change" ? 0 : 1;
    return aGroup !== bGroup ? aGroup - bGroup : b.magnitude - a.magnitude;
  });

const sourceNameOf = (overview: OpsProjectOverview, sourceId: string): string => overview.sources.find((source) => source.id === sourceId)?.name ?? sourceId;

function ownChanges(overview: OpsProjectOverview): ChangeItem[] {
  const scope: ChangeScope = { kind: "project", projectId: overview.project.id, projectName: overview.project.name };
  return overview.metrics.flatMap((metric) => candidate(metric, scope, sourceNameOf(overview, metric.sourceId)) ?? []);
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
    for (const group of overview.shared) {
      const scope: ChangeScope = { kind: "shared", sourceId: group.sourceId, sourceName: group.sourceName };
      for (const metric of group.metrics) add(candidate(metric, scope, group.sourceName));
    }
  }
  return rank(items).slice(0, limit);
}
