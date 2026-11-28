import type { OpsMetricDelta, OpsOverviewMetric, OpsOverviewPoint, OpsProjectGaps, OpsProjectOverview } from "../operations-types";
import { decision, metric, notification, proposal } from "./operations-fixtures";

const point = (index: number, value: number | null): OpsOverviewPoint => ({ from: `2026-${String((index % 9) + 1).padStart(2, "0")}-01`, to: `2026-${String((index % 9) + 1).padStart(2, "0")}-28`, value, completeness: "complete" });

const deltaOf = (index: number): OpsMetricDelta => {
  const mod = index % 5;
  if (mod === 0) return { kind: "change", pct: 20 + (index % 40), abs: 100 + index, reason: null };
  if (mod === 1) return { kind: "change", pct: 3, abs: 5, reason: null };
  if (mod === 2) return { kind: "unknown", pct: null, abs: null, reason: "no previous period" };
  if (mod === 3) return { kind: "no_change", pct: 0, abs: 0, reason: null };
  return { kind: "from_zero", pct: null, abs: 40 + index, reason: null };
};

export function syntheticMetric(index: number, projectSlug: string, sourceId: string): OpsOverviewMetric {
  const daily = index % 4 === 0;
  const value = 1000 + index * 3.7;
  return metric({
    sourceId,
    metric: `metric_${index % 60}_with_a_long_realistic_name`,
    unit: index % 3 === 0 ? "USD" : "count",
    dimensions: { project: projectSlug, channel: `channel-${index % 7}`, country: `country-${index % 11}` },
    kind: daily ? "daily" : "periodic",
    latest: point(index, value),
    previous: point(index + 1, value * 0.9),
    latestComplete: point(index, value),
    previousComplete: point(index + 1, value * 0.9),
    completeDelta: deltaOf(index),
    deltaPct: 12.5,
    current: { point: point(index, value), reason: "A partial period is not compared with a complete one.", missing: null },
    average: daily
      ? { windowDays: 7, minKnown: 5, current: { from: "2026-11-10", to: "2026-11-16", known: 7, average: value / 7 }, previous: { from: "2026-11-03", to: "2026-11-09", known: 7, average: value / 8 } }
      : null,
  });
}

export interface PerfData {
  overviews: OpsProjectOverview[];
  gaps: OpsProjectGaps;
  decisions: ReturnType<typeof decision>[];
  proposals: ReturnType<typeof proposal>[];
  notifications: ReturnType<typeof notification>[];
}

export function perfData(projects = 10, series = 1800): PerfData {
  const perProject = Math.floor(series / projects);
  const sourceIds = Array.from({ length: 18 }, (_, at) => `s${at}`);
  const overviews = Array.from({ length: projects }, (_, p) => {
    const slug = `project-${p}`;
    const sources = sourceIds.slice(0, 8).map((id, at) => ({ id: `${id}`, name: `Source ${at}`, state: "ready" as const, lastCollectedAt: 1, stale: false, reason: null }));
    const own = Array.from({ length: Math.floor(perProject * 0.75) }, (_, at) => syntheticMetric(p * 1000 + at, slug, sourceIds[at % 8]!));
    const shared = [0, 1].map((group) => ({ sourceId: sourceIds[10 + group]!, sourceName: `Shared ${group}`, metrics: Array.from({ length: Math.floor(perProject * 0.125) }, (_, at) => syntheticMetric(p * 1000 + 500 + group * 100 + at, slug, sourceIds[10 + group]!)) }));
    return { project: { id: `p${p}`, name: `Project ${p}`, slug }, sources, metrics: own, shared, latestReports: [], openDecisions: p % 3 };
  });
  const gaps: OpsProjectGaps = {
    unmatched: Array.from({ length: 40 }, (_, at) => ({ sourceId: sourceIds[at % 8]!, sourceName: "Source", sourceState: "ready" as const, project: null, markedFor: [`p${at % projects}`], metric: syntheticMetric(at, "x", sourceIds[at % 8]!) })),
    missingSources: Array.from({ length: 6 }, (_, at) => ({ id: sourceIds[at + 12]!, name: `Missing ${at}`, state: "not-configured" as const, reason: "Not set up", projectIds: [`p${at}`, `p${at + 1}`] })),
  };
  return {
    overviews,
    gaps,
    decisions: Array.from({ length: 120 }, (_, at) => decision({ id: `d${at}`, question: `Decision ${at}?`, due: at % 3 === 0 ? `2026-1${at % 3}-${String((at % 27) + 1).padStart(2, "0")}` : null, createdAt: at })),
    proposals: Array.from({ length: 40 }, (_, at) => proposal({ id: `pr${at}`, createdAt: at })),
    notifications: Array.from({ length: 60 }, (_, at) => notification({ id: `n${at}`, createdAt: at, severity: at % 9 === 0 ? "critical" : "info" })),
  };
}
