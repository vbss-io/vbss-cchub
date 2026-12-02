import type { CostHints } from "./dashboard-allocation.js";
import type { Catalog, CatalogMetric } from "./dashboard-catalog.js";
import type { Layout, Page, Section, Selector, TableRow, Widget } from "./dashboard-layout.js";
import { isCurrencyCode } from "./metric-format.js";
import { humanizeMetric } from "./metric-label.js";
import type { KeyMetricRef, ProjectRecord } from "./types.js";

export const DEFAULT_KPI_MAX = 8;
export const DEFAULT_SHARES_MAX = 6;
export const DEFAULT_ROWS_MAX = 12;
export const DEFAULT_BREAKDOWN_VALUES_MAX = 8;
export const DEFAULT_COST_ROWS_MAX = 20;
export const DEFAULT_COST_TABLES_MAX = 4;
const PROJECT_PAGES_MAX = 23;
const SOURCE_SECTIONS_MAX = 10;
const PROJECT_KPI_MAX = 12;
const OVERVIEW_ID = "overview";

export interface DefaultInput {
  projects: readonly Pick<ProjectRecord, "id" | "name" | "slug" | "keyMetrics">[];
  catalog: Catalog;
  costs?: CostHints;
}

const sameKey = (ref: KeyMetricRef): string => JSON.stringify([ref.sourceId, ref.metric, Object.entries(ref.dimensions ?? {}).filter(([key]) => key !== "project").sort(([a], [b]) => (a < b ? -1 : 1))]);

function selectorOf(ref: KeyMetricRef, projectId: string | null | undefined): Selector {
  const where = Object.fromEntries(Object.entries(ref.dimensions ?? {}).filter(([key]) => key !== "project"));
  return { sourceId: ref.sourceId, metric: ref.metric, ...(projectId === undefined ? {} : { projectId }), ...(Object.keys(where).length === 0 ? {} : { where }) };
}

interface PinGroup {
  ref: KeyMetricRef;
  projectIds: string[];
  home: boolean;
}

function groupPins(projects: DefaultInput["projects"]): PinGroup[] {
  const groups = new Map<string, PinGroup>();
  for (const project of projects) {
    for (const ref of project.keyMetrics) {
      const key = sameKey(ref);
      const group = groups.get(key);
      if (group === undefined) groups.set(key, { ref, projectIds: [project.id], home: ref.showOnHome !== false });
      else {
        if (!group.projectIds.includes(project.id)) group.projectIds.push(project.id);
        group.home = group.home || ref.showOnHome !== false;
      }
    }
  }
  return [...groups.values()];
}

const labelOf = (ref: KeyMetricRef): string => ref.label ?? humanizeMetric(ref.metric);

function overviewKpis(groups: readonly PinGroup[]): Widget[] {
  return groups
    .filter((group) => group.home)
    .slice(0, DEFAULT_KPI_MAX)
    .map((group): Widget => ({ type: "kpi", label: labelOf(group.ref), metric: selectorOf(group.ref, group.projectIds.length === 1 ? (group.projectIds[0] as string) : null) }));
}

function overviewShares(groups: readonly PinGroup[]): Widget[] {
  return groups
    .filter((group) => group.projectIds.length >= 2)
    .slice(0, DEFAULT_SHARES_MAX)
    .map((group): Widget => ({ type: "share", title: `${labelOf(group.ref)} by project`, metric: selectorOf(group.ref, undefined), by: "project" }));
}

interface Located extends CatalogMetric {
  sourceId: string;
  sourceName: string;
}

function currencyMetrics(catalog: Catalog): Located[] {
  const seen = new Set<string>();
  const found: Located[] = [];
  for (const project of catalog.projects) {
    for (const source of project.sources) {
      for (const metric of source.metrics) {
        const key = `${source.sourceId}\u0000${metric.metric}`;
        if (seen.has(key) || !isCurrencyCode(metric.unit.trim().toUpperCase())) continue;
        seen.add(key);
        found.push({ ...metric, sourceId: source.sourceId, sourceName: source.sourceName });
      }
    }
  }
  return found;
}

function costsSection(catalog: Catalog): Section | null {
  const costs = currencyMetrics(catalog);
  if (costs.length === 0) return null;
  const bySource = new Map<string, Located[]>();
  for (const metric of costs) bySource.set(metric.sourceId, [...(bySource.get(metric.sourceId) ?? []), metric]);
  const tables = [...bySource.values()].slice(0, DEFAULT_COST_TABLES_MAX).map(
    (list): Widget => ({
      type: "table",
      title: (list[0] as Located).sourceName,
      rows: list.slice(0, DEFAULT_COST_ROWS_MAX).map((metric): TableRow => ({ label: humanizeMetric(metric.metric), metric: { sourceId: metric.sourceId, metric: metric.metric } })),
    }),
  );
  const counts = new Map<string, number>();
  for (const metric of costs) for (const dimension of metric.dimensions) counts.set(dimension.key, (counts.get(dimension.key) ?? 0) + 1);
  const [common] = [...counts.entries()].sort(([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : 1));
  const widgets = [...tables];
  if (common !== undefined) {
    const carrier = costs.filter((metric) => metric.dimensions.some((dimension) => dimension.key === common[0])).sort((a, b) => b.series - a.series || (a.metric < b.metric ? -1 : 1))[0] as Located;
    widgets.push({ type: "share", title: `${humanizeMetric(carrier.metric)} by ${common[0]}`, metric: { sourceId: carrier.sourceId, metric: carrier.metric }, by: { dimension: common[0] } });
  }
  return { title: "Costs", columns: 2, widgets };
}

const section = (title: string, widgets: Widget[], columns?: Section["columns"]): Section[] => (widgets.length === 0 ? [] : [{ title, ...(columns === undefined ? {} : { columns }), widgets }]);

function allocationSection(costs: CostHints | undefined): Section[] {
  if (costs === undefined || costs.direct.length === 0 || costs.shared.length === 0) return [];
  const line = (item: { sourceId: string; metric: string }): { label: string; metric: Selector } => ({ label: humanizeMetric(item.metric), metric: { sourceId: item.sourceId, metric: item.metric } });
  return [{ title: "Cost by project", widgets: [{ type: "allocation", title: "Cost by project", direct: costs.direct.map(line), shared: costs.shared.map((item) => ({ ...line(item), by: "equal" as const })) }] }];
}

function overviewPage(input: DefaultInput): Page {
  const groups = groupPins(input.projects);
  const costs = costsSection(input.catalog);
  const sections: Section[] = [
    { title: "Needs you", widgets: [{ type: "needs", scope: "all" }] },
    ...section("Key numbers", overviewKpis(groups), 4),
    ...section("Shared across projects", overviewShares(groups), 2),
    ...allocationSection(input.costs),
    ...(costs === null ? [] : [costs]),
  ];
  if (sections.length === 1) sections.push({ title: "Numbers", widgets: [{ type: "text", markdown: "Nothing is collected or pinned yet. Add a source and pin the numbers that matter in Manage, or ask an assistant to set them up." }] });
  return { id: OVERVIEW_ID, title: "Overview", projectId: null, sections };
}

function firstBreakdown(metric: CatalogMetric): string | undefined {
  return metric.dimensions.find((dimension) => dimension.total >= 2 && dimension.total <= DEFAULT_BREAKDOWN_VALUES_MAX)?.key;
}

function projectPage(project: DefaultInput["projects"][number], id: string, catalog: Catalog): Page {
  const entry = catalog.projects.find((item) => item.id === project.id);
  const pins = project.keyMetrics.slice(0, PROJECT_KPI_MAX).map((ref): Widget => ({ type: "kpi", label: labelOf(ref), metric: selectorOf(ref, undefined) }));
  const tables = (entry?.sources ?? []).slice(0, SOURCE_SECTIONS_MAX).map((source): Section => {
    const rows = source.metrics.slice(0, DEFAULT_ROWS_MAX).map((metric): TableRow => {
      const breakdownBy = firstBreakdown(metric);
      return { label: humanizeMetric(metric.metric), metric: { sourceId: source.sourceId, metric: metric.metric }, ...(breakdownBy === undefined ? {} : { breakdownBy }) };
    });
    return { title: source.sourceName, widgets: [{ type: "table", rows }] };
  });
  return {
    id,
    title: project.name,
    projectId: project.id,
    sections: [...section("Key numbers", pins, 4), ...tables, { title: "Needs you", widgets: [{ type: "needs", scope: "project" }] }],
  };
}

export function defaultLayout(input: DefaultInput): Layout {
  const taken = new Set<string>([OVERVIEW_ID]);
  const pages: Page[] = [overviewPage(input)];
  for (const project of [...input.projects].sort((a, b) => a.name.localeCompare(b.name)).slice(0, PROJECT_PAGES_MAX)) {
    let id = project.slug;
    for (let attempt = 2; taken.has(id); attempt += 1) id = `${project.slug.slice(0, 35)}-${attempt}`;
    taken.add(id);
    pages.push(projectPage(project, id, input.catalog));
  }
  return { version: 1, pages };
}
