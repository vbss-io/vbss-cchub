import { humanizeMetric } from "./metric-label.js";
import { coarsest, type Granularity, type IndexedSeries, type SeriesIndex } from "./dashboard-series.js";

export const CATALOG_VALUES_PER_KEY = 12;
export const CATALOG_CAP_CHARS = 38_000;
const VALUE_STEPS = [CATALOG_VALUES_PER_KEY, 6, 3, 0] as const;
const METRIC_STEPS = [Number.POSITIVE_INFINITY, 60, 30, 15, 8, 4, 2, 1] as const;

export interface CatalogDimension {
  key: string;
  values: string[];
  total: number;
}

export interface CatalogMetric {
  metric: string;
  label: string;
  unit: string;
  granularity: Granularity | null;
  lastPeriod: { from: string; to: string } | null;
  series: number;
  dimensions: CatalogDimension[];
}

export interface CatalogSource {
  sourceId: string;
  sourceName: string;
  metrics: CatalogMetric[];
}

export interface CatalogProject {
  id: string | null;
  name: string;
  sources: CatalogSource[];
}

export interface CatalogCut {
  what: string;
  fetch: string;
}

export interface Catalog {
  collectedAt: number | null;
  projects: CatalogProject[];
  truncated: CatalogCut[];
  note: string | null;
}

export interface CatalogFilter {
  projectId?: string | null;
  sourceId?: string | null;
  metric?: string | null;
}

const UNASSIGNED = "Not tied to a project";

function metricOf(metric: string, list: readonly IndexedSeries[], valuesPerKey: number): CatalogMetric {
  const keys = new Map<string, Set<string>>();
  let last: { from: string; to: string } | null = null;
  for (const entry of list) {
    for (const [key, value] of Object.entries(entry.series.dimensions)) {
      if (key === "project") continue;
      const values = keys.get(key);
      if (values === undefined) keys.set(key, new Set([value]));
      else values.add(value);
    }
    for (const point of entry.points) if (point.value !== null && (last === null || point.to > last.to)) last = { from: point.from.slice(0, 10), to: point.to.slice(0, 10) };
  }
  return {
    metric,
    label: humanizeMetric(metric),
    unit: (list[0] as IndexedSeries).series.unit,
    granularity: coarsest(list),
    lastPeriod: last,
    series: list.length,
    dimensions: [...keys.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, values]) => ({ key, values: [...values].sort().slice(0, valuesPerKey), total: values.size })),
  };
}

function sourcesOf(entries: readonly IndexedSeries[], filter: CatalogFilter, valuesPerKey: number, metricsPerSource: number): CatalogSource[] {
  const needle = filter.metric?.toLowerCase() ?? null;
  const bySource = new Map<string, { name: string; metrics: Map<string, IndexedSeries[]> }>();
  for (const entry of entries) {
    if (filter.sourceId !== undefined && filter.sourceId !== null && entry.sourceId !== filter.sourceId) continue;
    if (needle !== null && !entry.series.metric.toLowerCase().includes(needle)) continue;
    const source = bySource.get(entry.sourceId) ?? { name: entry.sourceName, metrics: new Map<string, IndexedSeries[]>() };
    bySource.set(entry.sourceId, source);
    const bucket = source.metrics.get(entry.series.metric);
    if (bucket === undefined) source.metrics.set(entry.series.metric, [entry]);
    else bucket.push(entry);
  }
  return [...bySource.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([sourceId, source]) => ({
      sourceId,
      sourceName: source.name,
      metrics: [...source.metrics.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, metricsPerSource)
        .map(([metric, list]) => metricOf(metric, list, valuesPerKey)),
    }));
}

function build(index: SeriesIndex, filter: CatalogFilter, valuesPerKey: number, metricsPerSource: number): CatalogProject[] {
  const wanted = filter.projectId === undefined || filter.projectId === null ? null : filter.projectId;
  const known = new Set(index.projects.map((project) => project.id));
  const groups: { id: string | null; name: string; entries: IndexedSeries[] }[] = index.projects
    .filter((project) => wanted === null || project.id === wanted)
    .map((project) => ({ id: project.id, name: project.name, entries: index.entries.filter((entry) => entry.projects.includes(project.id)) }));
  if (wanted === null) groups.push({ id: null, name: UNASSIGNED, entries: index.entries.filter((entry) => !entry.projects.some((id) => known.has(id))) });
  return groups.map((group) => ({ id: group.id, name: group.name, sources: sourcesOf(group.entries, filter, valuesPerKey, metricsPerSource) })).filter((project) => project.sources.length > 0);
}

const metricsIn = (projects: readonly CatalogProject[]): number => projects.reduce((total, project) => total + project.sources.reduce((sum, source) => sum + source.metrics.length, 0), 0);

export function buildCatalog(index: SeriesIndex, filter: CatalogFilter = {}, cap: number = CATALOG_CAP_CHARS): Catalog {
  const full = build(index, filter, CATALOG_VALUES_PER_KEY, Number.POSITIVE_INFINITY);
  const total = metricsIn(full);
  for (const perSource of METRIC_STEPS) {
    for (const values of VALUE_STEPS) {
      const projects = perSource === Number.POSITIVE_INFINITY && values === CATALOG_VALUES_PER_KEY ? full : build(index, filter, values, perSource);
      const catalog: Catalog = { collectedAt: index.collectedAt, projects, truncated: [], note: null };
      if (JSON.stringify(catalog).length > cap) continue;
      const cut: CatalogCut[] = [];
      if (values < CATALOG_VALUES_PER_KEY) cut.push({ what: "dimension values", fetch: "ask for one source or one metric with sourceId or metric to see up to 12 values per key" });
      if (metricsIn(projects) < total) cut.push({ what: "metrics", fetch: "narrow the call with projectId, sourceId or metric (a substring) to list the rest" });
      return { ...catalog, truncated: cut, note: cut.length > 0 ? "The catalog was cut to fit one answer; the truncated list says what and how to see the rest." : null };
    }
  }
  return { collectedAt: index.collectedAt, projects: [], truncated: [{ what: "everything", fetch: "narrow the call with projectId, sourceId or metric" }], note: "The catalog was too large to return even when cut." };
}
