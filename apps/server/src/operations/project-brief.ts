import { NotFoundError } from "../delegation-launch.js";
import { listDecisions } from "./decision-store.js";
import { humanizeMetric } from "./metric-label.js";
import { readingOf, type MetricReading } from "./metric-reading.js";
import { projectGaps, projectOverview, type OverviewMetric, type PinnedMetric, type ProjectOverview } from "./overview.js";
import type { PinGoalView } from "./pin-limits.js";
import { resolveProjectRef } from "./project-slug.js";
import { listProjects, listSources } from "./store.js";
import type { PinLimits, PinState } from "./types.js";

export const CHANGE_THRESHOLD_PCT = 15;
export const NOTABLE_CHANGES_MAX = 10;
const GAPS_MAX = 10;
const DECISIONS_MAX = 10;
const SOURCES_MAX = 25;

const cutText = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}...` : text);

export interface PinReading extends MetricReading {
  label: string;
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  sourceId: string;
  sourceName: string;
  matched: number;
  note: string | null;
  state: PinState;
  since: number | null;
  limits: PinLimits | null;
  goal: PinGoalView | null;
  showOnHome: boolean;
}

const sourceNames = (): Map<string, string> => new Map(listSources({ includeArchived: true }).map((source) => [source.id, source.name]));

export function pinReadings(pinned: readonly PinnedMetric[], names: ReadonlyMap<string, string> = sourceNames()): PinReading[] {
  return pinned.map((pin) => ({
    label: pin.label ?? humanizeMetric(pin.ref.metric),
    metric: pin.ref.metric,
    unit: pin.metric.unit,
    dimensions: pin.ref.dimensions ?? {},
    sourceId: pin.ref.sourceId,
    sourceName: names.get(pin.ref.sourceId) ?? pin.ref.sourceId,
    matched: pin.matched,
    note: pin.note,
    state: pin.state,
    since: pin.since,
    limits: pin.limits,
    goal: pin.goal,
    showOnHome: pin.showOnHome,
    ...readingOf(pin.metric),
  }));
}

const magnitudeOf = (metric: OverviewMetric): number | null => {
  const delta = metric.completeDelta;
  if (delta.kind === "change") return delta.pct !== null && Math.abs(delta.pct) >= CHANGE_THRESHOLD_PCT ? Math.abs(delta.pct) : null;
  if (delta.kind === "from_zero") return delta.abs !== null && delta.abs !== 0 ? Math.abs(delta.abs) : null;
  return null;
};

function notableChanges(overview: ProjectOverview, names: ReadonlyMap<string, string>): unknown[] {
  const rows = [
    ...overview.metrics.map((metric) => ({ metric, shared: false })),
    ...overview.shared.flatMap((group) => group.metrics.map((metric) => ({ metric, shared: true }))),
  ].flatMap((row) => {
    const magnitude = magnitudeOf(row.metric);
    return magnitude === null ? [] : [{ ...row, magnitude, change: row.metric.completeDelta.kind === "change" }];
  });
  return rows
    .sort((a, b) => (a.change === b.change ? b.magnitude - a.magnitude : a.change ? -1 : 1))
    .slice(0, NOTABLE_CHANGES_MAX)
    .map(({ metric, shared }) => ({ metric: metric.metric, unit: metric.unit, dimensions: metric.dimensions, sourceId: metric.sourceId, sourceName: names.get(metric.sourceId) ?? metric.sourceId, sourceLevelNumber: shared, ...readingOf(metric) }));
}

export function projectBrief(reference: string): unknown {
  const projects = listProjects();
  const id = resolveProjectRef(reference, projects);
  if (!projects.some((project) => project.id === id)) throw new NotFoundError("project not found");
  const overview = projectOverview(id);
  const names = sourceNames();
  const gaps = projectGaps();
  const unmatched = gaps.unmatched.filter((entry) => entry.markedFor.includes(id));
  const missing = gaps.missingSources.filter((entry) => entry.projectIds.includes(id));
  const decisions = [...listDecisions({ status: "open", projectId: id }), ...listDecisions({ status: "acknowledged", projectId: id })];
  return {
    project: overview.project,
    pinned: pinReadings(overview.pinned, names),
    pinnedNote: overview.project.keyMetrics.length === 0 ? "This project has no pinned key metrics. Ask the person which 3-6 numbers matter and pin them with ops_save_project (keyMetrics)." : null,
    notableChanges: notableChanges(overview, names),
    openDecisions: {
      total: decisions.length,
      items: decisions.slice(0, DECISIONS_MAX).map((item) => ({ id: item.id, status: item.status, question: cutText(item.question, 500), options: item.options.slice(0, 8).map((option) => cutText(option, 120)), due: item.due, raisedCount: item.raisedCount })),
    },
    dataGaps: {
      missingSources: missing.slice(0, GAPS_MAX).map((entry) => ({ id: entry.id, sourceId: entry.id, name: entry.name, state: entry.state, reason: entry.reason })),
      unmatchedSeries: { total: unmatched.length, items: unmatched.slice(0, GAPS_MAX).map((entry) => ({ sourceId: entry.sourceId, sourceName: entry.sourceName, metric: entry.metric.metric, dimensions: entry.metric.dimensions })) },
    },
    sourcesTotal: overview.sources.length,
    sources: overview.sources.slice(0, SOURCES_MAX).map((source) => ({ id: source.id, sourceId: source.id, name: source.name, state: source.state, stale: source.stale, lastCollectedAt: source.lastCollectedAt, reason: source.reason })),
    latestReports: overview.latestReports.slice(0, 3),
  };
}
