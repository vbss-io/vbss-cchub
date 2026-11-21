import { NotFoundError } from "../delegation-launch.js";
import { deltaPct } from "./collect-diff.js";
import { countOpenDecisions, lastSuccessfulCollectionAt, latestSnapshot, type SnapshotRecord } from "./collect-store.js";
import { collectSettingsOf, isCollectSource } from "./collector.js";
import { resolveProjectRef, resolveProjectRefs } from "./project-slug.js";
import type { Completeness, SnapshotPoint, SnapshotSeries } from "./source-contract.js";
import { getProject, listAgents, listProjects, listReports, listSources } from "./store.js";
import type { ProjectRecord, SourceRecord, SourceState } from "./types.js";

const HOUR_MS = 3_600_000;
const STALE_FACTOR = 2;
const LATEST_REPORTS = 5;

export interface OverviewSource {
  id: string;
  name: string;
  state: SourceState;
  lastCollectedAt: number | null;
  stale: boolean;
}

export interface OverviewPoint {
  from: string;
  to: string;
  value: number | null;
  completeness: Completeness;
}

export interface OverviewMetric {
  sourceId: string;
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  latest: OverviewPoint | null;
  previous: OverviewPoint | null;
  deltaPct: number | null;
}

export interface OverviewReport {
  id: string;
  agentId: string;
  title: string;
  createdAt: number;
  read: boolean;
}

export interface ProjectOverview {
  project: { id: string; name: string; slug: string };
  sources: OverviewSource[];
  metrics: OverviewMetric[];
  latestReports: OverviewReport[];
  openDecisions: number;
}

export interface OverviewSnapshot {
  sourceId: string;
  snapshotId: string;
  collectedAt: number;
  periodFrom: string | null;
  periodTo: string | null;
  revision: string;
  series: SnapshotSeries[];
  notes: string[];
}

export interface ProjectDetail extends ProjectOverview {
  snapshots: OverviewSnapshot[];
}

interface TaggedSeries {
  series: SnapshotSeries;
  projects: string[];
}

interface SourceData {
  source: SourceRecord;
  snapshot: SnapshotRecord | null;
  stale: boolean;
  owners: string[];
  tagged: TaggedSeries[];
}

export function isStale(source: SourceRecord, now: number): boolean {
  if (!isCollectSource(source) || source.lastCollectedAt === null) return false;
  if (source.lastCollectionStatus === "failed") return true;
  const success = lastSuccessfulCollectionAt(source.id);
  return success === null || now - success > STALE_FACTOR * collectSettingsOf(source.config).everyHours * HOUR_MS;
}

export const seriesProjects = (series: SnapshotSeries, source: SourceRecord, projects: readonly ProjectRecord[]): string[] => {
  const project = series.dimensions.project;
  return project !== undefined ? [resolveProjectRef(project, projects)] : resolveProjectRefs(source.projects, projects);
};

const seriesOf = (data: SourceData, projectId: string): SnapshotSeries[] => data.tagged.filter((entry) => entry.projects.includes(projectId)).map((entry) => entry.series);

const belongs = (data: SourceData, projectId: string): boolean => data.owners.includes(projectId) || seriesOf(data, projectId).length > 0;

const toPoint = (point: SnapshotPoint | undefined): OverviewPoint | null =>
  point ? { from: point.from, to: point.to, value: point.value, completeness: point.completeness } : null;

const byPeriod = (a: SnapshotPoint, b: SnapshotPoint): number => (a.from === b.from ? (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) : a.from < b.from ? -1 : 1);

export function metricOf(sourceId: string, series: SnapshotSeries): OverviewMetric {
  const points = [...series.points].sort(byPeriod);
  const latest = toPoint(points[points.length - 1]);
  const previous = toPoint(points[points.length - 2]);
  return {
    sourceId,
    metric: series.metric,
    unit: series.unit,
    dimensions: series.dimensions,
    latest,
    previous,
    deltaPct: latest && previous ? deltaPct(previous.value, latest.value) : null,
  };
}

function latestReportsFor(projectId: string): OverviewReport[] {
  const agents = listAgents({ includeArchived: true }).filter((agent) => agent.config.projects.includes(projectId));
  return agents
    .flatMap((agent) => listReports({ agentId: agent.id, limit: LATEST_REPORTS }))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, LATEST_REPORTS)
    .map((report) => ({ id: report.id, agentId: report.agentId, title: report.title, createdAt: report.createdAt, read: report.readAt !== null }));
}

function sourceData(projects: readonly ProjectRecord[], now: number): SourceData[] {
  return listSources().map((source) => {
    const snapshot = latestSnapshot(source.id);
    return {
      source,
      snapshot,
      stale: isStale(source, now),
      owners: resolveProjectRefs(source.projects, projects),
      tagged: (snapshot?.series ?? []).map((series) => ({ series, projects: seriesProjects(series, source, projects) })),
    };
  });
}

function overviewOf(project: ProjectRecord, data: SourceData[], now: number): ProjectOverview {
  const own = data.filter((entry) => belongs(entry, project.id));
  return {
    project: { id: project.id, name: project.name, slug: project.slug },
    sources: own.map(({ source, stale }) => ({ id: source.id, name: source.name, state: source.state, lastCollectedAt: source.lastCollectedAt, stale })),
    metrics: own.flatMap((entry) => seriesOf(entry, project.id).map((series) => metricOf(entry.source.id, series))),
    latestReports: latestReportsFor(project.id),
    openDecisions: countOpenDecisions(project.id, now),
  };
}

export function projectsOverview(now: number = Date.now()): ProjectOverview[] {
  const projects = listProjects();
  const data = sourceData(projects, now);
  return projects.map((project) => overviewOf(project, data, now));
}

export function projectOverview(projectId: string, now: number = Date.now()): ProjectDetail {
  const project = getProject(projectId);
  if (!project) throw new NotFoundError("project not found");
  const data = sourceData(listProjects(), now);
  const overview = overviewOf(project, data, now);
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
        series: seriesOf(entry, project.id),
        notes: snapshot.notes,
      };
    });
  return { ...overview, snapshots };
}
