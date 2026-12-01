import { NotFoundError } from "../delegation-launch.js";
import { deltaPct } from "./collect-diff.js";
import { countOpenDecisions, lastSuccessfulCollectionAt, latestSnapshot, listCollectionRuns, type SnapshotRecord } from "./collect-store.js";
import { collectSettingsOf, isCollectSource } from "./collector.js";
import { byPeriod, compareSeries, periodsComparable, toPoint, type AverageComparison, type CurrentPeriod, type MetricDelta, type OverviewPoint, type SeriesKind } from "./metric-compare.js";
import { explainMissing, explainPoint, sourceProblem, type MissingReason, type ReasonContext } from "./metric-reason.js";
import { combineMatches, NO_PIN_MATCH, pinKeyOf, refMatches, SOURCE_ARCHIVED, SOURCE_MISSING, type CombineMode } from "./key-metrics.js";
import { readingIsStale, readingOf } from "./metric-reading.js";
import { indexOf, indexedSeries, readSelector, type SeriesIndex } from "./dashboard-series.js";
import { evaluatePinReading, type PinEvaluation, type PinWatchView } from "./pin-eval.js";
import { goalView, type CrossedLimit, type PinGoalView } from "./pin-limits.js";
import { listPinStates } from "./pin-state-store.js";
import { resolveProjectRefs } from "./project-slug.js";
import { seriesProjects } from "./series-projects.js";
import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";
import { getProject, getSource, listAgents, listProjects, listReports, listSources } from "./store.js";
import type { KeyMetricRef, PinLimits, PinState, ProjectRecord, SourceRecord, SourceState } from "./types.js";

const HOUR_MS = 3_600_000;
const STALE_FACTOR = 2;
const LATEST_REPORTS = 5;

export type { OverviewPoint } from "./metric-compare.js";

export interface OverviewSource {
  id: string;
  sourceId: string;
  name: string;
  state: SourceState;
  lastCollectedAt: number | null;
  stale: boolean;
  reason: string | null;
}

export interface PointMissing {
  latest: MissingReason | null;
  previous: MissingReason | null;
  latestComplete: MissingReason | null;
  previousComplete: MissingReason | null;
}

export interface OverviewMetric {
  sourceId: string;
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  latest: OverviewPoint | null;
  previous: OverviewPoint | null;
  deltaPct: number | null;
  kind: SeriesKind;
  latestComplete: OverviewPoint | null;
  previousComplete: OverviewPoint | null;
  completeDelta: MetricDelta;
  current: CurrentPeriod | null;
  average: AverageComparison | null;
  missing: MissingReason | null;
  pointMissing: PointMissing;
}

export interface SharedGroup {
  sourceId: string;
  sourceName: string;
  metrics: OverviewMetric[];
}

export interface UnmatchedSeries {
  sourceId: string;
  sourceName: string;
  sourceState: SourceState;
  project: string | null;
  markedFor: string[];
  metric: OverviewMetric;
}

export interface MissingSource {
  id: string;
  sourceId: string;
  name: string;
  state: SourceState;
  reason: string;
  projectIds: string[];
}

export interface ProjectGaps {
  unmatched: UnmatchedSeries[];
  missingSources: MissingSource[];
}

export interface OverviewReport {
  id: string;
  agentId: string;
  title: string;
  createdAt: number;
  read: boolean;
}

export interface PinnedMetric {
  ref: KeyMetricRef;
  label: string | null;
  matched: number;
  combined: CombineMode | "none";
  note: string | null;
  metric: OverviewMetric;
  state: PinState;
  since: number | null;
  partial: boolean;
  limits: PinLimits | null;
  goal: PinGoalView | null;
  showOnHome: boolean;
  stale: boolean;
  liveState: PinState;
  crossed: CrossedLimit | null;
  watch: PinWatchView | null;
  cannotEvaluate: string | null;
}

export interface ProjectOverview {
  project: { id: string; name: string; slug: string; keyMetrics: KeyMetricRef[] };
  sources: OverviewSource[];
  metrics: OverviewMetric[];
  shared: SharedGroup[];
  pinned: PinnedMetric[];
  latestReports: OverviewReport[];
  openDecisions: number;
}

export interface AnnotatedPoint extends SnapshotPoint {
  missing: MissingReason | null;
}

export interface AnnotatedSeries extends Omit<SnapshotSeries, "points"> {
  points: AnnotatedPoint[];
}

export interface OverviewSnapshot {
  sourceId: string;
  snapshotId: string;
  collectedAt: number;
  periodFrom: string | null;
  periodTo: string | null;
  revision: string;
  series: AnnotatedSeries[];
  notes: string[];
}

export interface ProjectDetail extends ProjectOverview {
  snapshots: OverviewSnapshot[];
}

interface TaggedSeries {
  series: SnapshotSeries;
  projects: string[];
  explicit: boolean;
}

interface SourceData {
  source: SourceRecord;
  snapshot: SnapshotRecord | null;
  stale: boolean;
  owners: string[];
  tagged: TaggedSeries[];
  problem: MissingReason | null;
  projects: readonly ProjectRecord[];
}

export function isStale(source: SourceRecord, now: number): boolean {
  if (!isCollectSource(source) || source.lastCollectedAt === null) return false;
  if (source.lastCollectionStatus === "failed") return true;
  const success = lastSuccessfulCollectionAt(source.id);
  return success === null || now - success > STALE_FACTOR * collectSettingsOf(source.config).everyHours * HOUR_MS;
}

export { seriesProjects };

const seriesOf = (data: SourceData, projectId: string): SnapshotSeries[] => data.tagged.filter((entry) => entry.projects.includes(projectId)).map((entry) => entry.series);

const ownSeriesOf = (data: SourceData, projectId: string): SnapshotSeries[] => data.tagged.filter((entry) => entry.explicit && entry.projects.includes(projectId)).map((entry) => entry.series);

const sharedSeriesOf = (data: SourceData, projectId: string): SnapshotSeries[] => data.tagged.filter((entry) => !entry.explicit && entry.projects.includes(projectId)).map((entry) => entry.series);

const belongs = (data: SourceData, projectId: string): boolean => data.owners.includes(projectId) || seriesOf(data, projectId).length > 0;

export type MetricContext = ReasonContext;

const NO_CONTEXT: MetricContext = { problem: null, notes: [], names: [], projects: [] };

const isComplete = (point: OverviewPoint | null): point is OverviewPoint => point !== null && point.completeness === "complete";

function legacyDeltaPct(previous: OverviewPoint | null, latest: OverviewPoint | null): number | null {
  if (!isComplete(previous) || !isComplete(latest) || periodsComparable(previous, latest) !== null) return null;
  return deltaPct(previous.value, latest.value);
}

export function metricOf(sourceId: string, series: SnapshotSeries, context: MetricContext = NO_CONTEXT): OverviewMetric {
  const points = [...series.points].sort(byPeriod);
  const latest = toPoint(points[points.length - 1]);
  const previous = toPoint(points[points.length - 2]);
  const reasonFor = (point: OverviewPoint | null): MissingReason | null => (point !== null && point.value === null ? explainPoint(point, series, context) : null);
  const comparison = compareSeries(series, (point) => reasonFor(point));
  const shown = comparison.latestComplete?.value ?? comparison.current?.point.value ?? null;
  return {
    sourceId,
    metric: series.metric,
    unit: series.unit,
    dimensions: series.dimensions,
    latest,
    previous,
    deltaPct: legacyDeltaPct(previous, latest),
    pointMissing: {
      latest: reasonFor(latest),
      previous: reasonFor(previous),
      latestComplete: reasonFor(comparison.latestComplete),
      previousComplete: reasonFor(comparison.previousComplete),
    },
    kind: comparison.kind,
    latestComplete: comparison.latestComplete,
    previousComplete: comparison.previousComplete,
    completeDelta: comparison.delta,
    current: comparison.current,
    average: comparison.average,
    missing: shown === null ? explainMissing(series, context) : null,
  };
}

const contextOf = (entry: SourceData): MetricContext => ({
  problem: entry.problem,
  notes: entry.snapshot?.notes ?? [],
  names: (entry.snapshot?.series ?? []).map((other) => other.metric),
  projects: entry.projects,
});

const metricsOf = (entry: SourceData, series: SnapshotSeries[]): OverviewMetric[] => series.map((item) => metricOf(entry.source.id, item, contextOf(entry)));

function annotate(entry: SourceData, series: SnapshotSeries): AnnotatedSeries {
  const context = contextOf(entry);
  return { ...series, points: series.points.map((point) => ({ ...point, missing: point.value === null ? explainPoint(point, series, context) : null })) };
}

function latestReportsFor(projectId: string): OverviewReport[] {
  const agents = listAgents({ includeArchived: true }).filter((agent) => agent.config.projects.includes(projectId));
  return agents
    .flatMap((agent) => listReports({ agentId: agent.id, limit: LATEST_REPORTS }))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, LATEST_REPORTS)
    .map((report) => ({ id: report.id, agentId: report.agentId, title: report.title, createdAt: report.createdAt, read: report.readAt !== null }));
}

function lastFailure(source: SourceRecord): string | null {
  const failed = isCollectSource(source) && source.state === "ready" && source.lastCollectionStatus === "failed";
  return failed ? (listCollectionRuns(source.id, 1)[0]?.error ?? null) : null;
}

function sourceData(projects: readonly ProjectRecord[], now: number, only: readonly string[] | null = null): SourceData[] {
  return listSources()
    .filter((source) => only === null || only.includes(source.id))
    .map((source) => {
      const snapshot = latestSnapshot(source.id);
      return {
        source,
        snapshot,
        stale: isStale(source, now),
        owners: resolveProjectRefs(source.projects, projects),
        tagged: (snapshot?.series ?? []).map((series) => ({ series, projects: seriesProjects(series, source, projects), explicit: series.dimensions.project !== undefined })),
        problem: sourceProblem(source, lastFailure(source)),
        projects,
      };
    });
}

type PinBase = Omit<PinnedMetric, "state" | "since" | "partial" | "limits" | "goal" | "showOnHome" | "stale" | "liveState" | "crossed" | "watch" | "cannotEvaluate">;

export const RECOVERY_EVALUATIONS = 2;

function unknownPin(ref: KeyMetricRef, detail: string, entry: SourceData | undefined): PinBase {
  const empty: SnapshotSeries = { metric: ref.metric, unit: "", dimensions: ref.dimensions ?? {}, points: [] };
  const metric = { ...metricOf(ref.sourceId, empty, entry === undefined ? NO_CONTEXT : contextOf(entry)), missing: { code: "no_pin_match" as const, detail } };
  return { ref, label: ref.label ?? null, matched: 0, combined: "none", note: null, metric };
}

function resolvePin(project: ProjectRecord, ref: KeyMetricRef, data: SourceData[]): PinBase {
  const entry = data.find((item) => item.source.id === ref.sourceId);
  if (entry === undefined) return unknownPin(ref, getSource(ref.sourceId) === null ? SOURCE_MISSING : SOURCE_ARCHIVED, entry);
  const matches = seriesOf(entry, project.id).filter((series) => refMatches(ref, series));
  const combined = combineMatches(matches, ref);
  if (combined === null) return unknownPin(ref, NO_PIN_MATCH, entry);
  if (combined.series === null) return { ...unknownPin(ref, combined.reason, entry), matched: matches.length };
  return { ref, label: ref.label ?? null, matched: matches.length, combined: combined.mode, note: combined.note, metric: metricOf(ref.sourceId, combined.series, contextOf(entry)) };
}

type IndexOf = () => SeriesIndex;

function otherOf(project: ProjectRecord, ref: KeyMetricRef, index: IndexOf) {
  const selector = ref.limits?.maxMetric;
  return selector === undefined ? null : readSelector(index(), selector, project.id);
}

function pinnedOf(project: ProjectRecord, data: SourceData[], index: IndexOf): PinnedMetric[] {
  const stored = new Map(listPinStates(project.id).map((row) => [row.pinKey, row]));
  return project.keyMetrics.map((ref) => {
    const base = resolvePin(project, ref, data);
    const reading = readingOf(base.metric);
    const evaluation: PinEvaluation = evaluatePinReading(ref, reading, base.metric.unit, otherOf(project, ref, index));
    const live = evaluation.state;
    const previous = stored.get(pinKeyOf(ref));
    const stale = (ref.limits !== undefined || ref.watch !== undefined) && readingIsStale(base.metric, reading, previous);
    const breached = previous !== undefined && (previous.state === "warning" || previous.state === "critical");
    const held = previous !== undefined && (stale || (breached && live === "ok"));
    const state = held && previous !== undefined ? previous.state : live;
    return {
      ...base,
      state,
      stale,
      since: previous !== undefined && previous.state === state ? previous.since : null,
      partial: reading.partial,
      limits: ref.limits ?? null,
      goal: goalView(ref.goal, reading.value),
      showOnHome: ref.showOnHome !== false,
      liveState: live,
      crossed: evaluation.crossed,
      watch: evaluation.watch,
      cannotEvaluate: evaluation.cannotEvaluate,
    };
  });
}

export function seriesIndexOf(data: readonly SourceData[], projects: readonly ProjectRecord[], now: number): SeriesIndex {
  return indexOf(
    data.flatMap((entry) => entry.tagged.map((item) => indexedSeries(entry.source.id, entry.source.name, item.series, item.projects, item.explicit, entry.snapshot?.collectedAt ?? null))),
    projects,
    now,
  );
}

export interface ProjectPins {
  project: { id: string; name: string };
  pinned: PinnedMetric[];
}

export function pinnedByProject(now: number = Date.now()): ProjectPins[] {
  const projects = listProjects();
  const withPins = projects.filter((project) => project.keyMetrics.length > 0);
  if (withPins.length === 0) return [];
  const data = sourceData(projects, now);
  const index = lazyIndex(data, projects, now);
  return withPins.map((project) => ({ project: { id: project.id, name: project.name }, pinned: pinnedOf(project, data, index) }));
}

export function pinnedMetricsOf(project: ProjectRecord, now: number = Date.now(), sourceIds: readonly string[] | null = null): PinnedMetric[] {
  const scoped = sourceIds === null ? project : { ...project, keyMetrics: project.keyMetrics.filter((ref) => sourceIds.includes(ref.sourceId)) };
  const projects = listProjects();
  return pinnedOf(scoped, sourceData(projects, now, sourceIds), () => seriesIndexOf(sourceData(projects, now, null), projects, now));
}

function overviewOf(project: ProjectRecord, data: SourceData[], now: number, index: IndexOf): ProjectOverview {
  const own = data.filter((entry) => belongs(entry, project.id));
  return {
    project: { id: project.id, name: project.name, slug: project.slug, keyMetrics: project.keyMetrics },
    sources: own.map(({ source, stale, problem }) => ({ id: source.id, sourceId: source.id, name: source.name, state: source.state, lastCollectedAt: source.lastCollectedAt, stale, reason: problem?.detail ?? null })),
    metrics: own.flatMap((entry) => metricsOf(entry, ownSeriesOf(entry, project.id))),
    shared: own
      .map((entry) => ({ sourceId: entry.source.id, sourceName: entry.source.name, metrics: metricsOf(entry, sharedSeriesOf(entry, project.id)) }))
      .filter((group) => group.metrics.length > 0),
    pinned: pinnedOf(project, data, index),
    latestReports: latestReportsFor(project.id),
    openDecisions: countOpenDecisions(project.id, now),
  };
}

function lazyIndex(data: SourceData[], projects: readonly ProjectRecord[], now: number): IndexOf {
  let built: SeriesIndex | null = null;
  return () => {
    built ??= seriesIndexOf(data, projects, now);
    return built;
  };
}

export function breachCounts(overviews: readonly ProjectOverview[]): { warning: number; critical: number } {
  const counts = { warning: 0, critical: 0 };
  for (const pin of overviews.flatMap((overview) => overview.pinned)) {
    if (pin.state === "warning") counts.warning += 1;
    if (pin.state === "critical") counts.critical += 1;
  }
  return counts;
}

export function projectsOverview(now: number = Date.now()): ProjectOverview[] {
  const projects = listProjects();
  const data = sourceData(projects, now);
  const index = lazyIndex(data, projects, now);
  return projects.map((project) => overviewOf(project, data, now, index));
}

export function projectGaps(now: number = Date.now()): ProjectGaps {
  const projects = listProjects();
  const known = new Set(projects.map((project) => project.id));
  const data = sourceData(projects, now);
  return {
    unmatched: data.flatMap((entry) =>
      entry.tagged
        .filter((item) => !item.projects.some((id) => known.has(id)))
        .flatMap((item) =>
          metricsOf(entry, [item.series]).map((metric) => ({
            sourceId: entry.source.id,
            sourceName: entry.source.name,
            sourceState: entry.source.state,
            project: item.explicit ? (item.series.dimensions.project as string) : null,
            markedFor: item.explicit ? [] : entry.source.projects,
            metric,
          })),
        ),
    ),
    missingSources: data.flatMap((entry) =>
      entry.problem === null ? [] : [{ id: entry.source.id, sourceId: entry.source.id, name: entry.source.name, state: entry.source.state, reason: entry.problem.detail, projectIds: entry.owners.filter((id) => known.has(id)) }],
    ),
  };
}

export function projectOverview(projectId: string, now: number = Date.now()): ProjectDetail {
  const project = getProject(projectId);
  if (!project) throw new NotFoundError("project not found");
  const projects = listProjects();
  const data = sourceData(projects, now);
  const overview = overviewOf(project, data, now, lazyIndex(data, projects, now));
  const snapshots = data
    .filter((entry) => entry.snapshot !== null && belongs(entry, project.id))
    .map((entry) => {
      const snapshot = entry.snapshot as SnapshotRecord;
      return {
        sourceId: entry.source.id,
        snapshotId: snapshot.id,
        collectedAt: snapshot.collectedAt,
        periodFrom: snapshot.periodFrom,
        periodTo: snapshot.periodTo,
        revision: snapshot.revision,
        series: seriesOf(entry, project.id).map((series) => annotate(entry, series)),
        notes: snapshot.notes,
      };
    });
  return { ...overview, snapshots };
}
