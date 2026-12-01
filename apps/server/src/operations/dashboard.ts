import { NotFoundError } from "../delegation-launch.js";
import { buildCatalog, type Catalog } from "./dashboard-catalog.js";
import { defaultLayout } from "./dashboard-default.js";
import { parseLayout, type KnownReferences, type Layout, type LayoutWarning, type Page, type ParsedLayout, type Section, type Selector, type Widget } from "./dashboard-layout.js";
import { collectNeeds, needsFor, type NeedItem, type NeedsView } from "./dashboard-needs.js";
import { buildSeriesIndex, readBreakdown, readSelector, readShare, readTrend, SHARE_TOP_DEFAULT, type Breakdown, type ResolvedShare, type ResolvedTrend, type ResolvedValue, type SeriesIndex } from "./dashboard-series.js";
import { currentLayout, listVersions, pendingProposals, getProposal, type DashboardProposal, type DashboardVersion } from "./dashboard-store.js";
import { pinnedByProject } from "./overview.js";
import { getAgent, getSource, listSources } from "./store.js";

export const RENDER_CAP_CHARS = 60_000;

export interface EffectiveLayout {
  layout: Layout;
  source: "default" | "custom";
  updatedAt: number | null;
}

export interface ProposalView {
  id: string;
  createdAt: number;
  agentId: string | null;
  agentName: string | null;
  note: string | null;
  warnings: LayoutWarning[];
  pages: number;
}

export interface DashboardView extends EffectiveLayout {
  versions: DashboardVersion[];
  proposals: ProposalView[];
  warnings: LayoutWarning[];
}

export function knownReferences(index: SeriesIndex): KnownReferences {
  const sources = new Map(listSources({ includeArchived: true }).map((source) => [source.id, source.archivedAt !== null]));
  const projects = new Set(index.projects.map((project) => project.id));
  const slugs = new Set(index.projects.map((project) => project.slug));
  return {
    source: (id) => (!sources.has(id) ? "missing" : sources.get(id) === true ? "archived" : "ok"),
    project: (id) => projects.has(id) || slugs.has(id),
    metric: (sourceId, metric) => (index.bySourceMetric.get(`${sourceId}\u0000${metric}`)?.length ?? 0) > 0,
  };
}

export function effectiveLayout(index: SeriesIndex): EffectiveLayout {
  const stored = currentLayout();
  if (stored.layout !== null) return { layout: stored.layout, source: "custom", updatedAt: stored.updatedAt };
  return { layout: defaultLayout({ projects: index.projects, catalog: buildCatalog(index, {}, Number.MAX_SAFE_INTEGER) }), source: "default", updatedAt: stored.updatedAt };
}

export function validateLayout(raw: unknown, index: SeriesIndex = buildSeriesIndex()): ParsedLayout {
  return parseLayout(raw, knownReferences(index));
}

const proposalView = (proposal: DashboardProposal): ProposalView => ({
  id: proposal.id,
  createdAt: proposal.createdAt,
  agentId: proposal.agentId,
  agentName: proposal.agentId === null ? null : (getAgent(proposal.agentId)?.name ?? proposal.agentId),
  note: proposal.note,
  warnings: proposal.warnings,
  pages: proposal.layout.pages.length,
});

export function dashboardView(now: number = Date.now()): DashboardView {
  const index = buildSeriesIndex(now);
  const effective = effectiveLayout(index);
  return { ...effective, versions: listVersions(), proposals: pendingProposals().map(proposalView), warnings: parseLayout(effective.layout, knownReferences(index)).warnings };
}

export type Resolved = ResolvedValue | ResolvedShare | ResolvedTrend | NeedsView | { rows: { value: ResolvedValue; breakdown: Breakdown | null }[] } | null;

export type RenderedWidget = Widget & { resolved: Resolved };

export interface RenderedSection extends Omit<Section, "widgets"> {
  widgets: RenderedWidget[];
}

export interface RenderedPage extends Omit<Page, "sections"> {
  sections: RenderedSection[];
}

export interface PageSummary {
  id: string;
  title: string;
  projectId: string | null;
  needs: number;
}

export interface RenderResult {
  page: RenderedPage;
  pages: PageSummary[];
  source: "default" | "custom" | "proposal";
  proposalId: string | null;
  updatedAt: number | null;
  collectedAt: number | null;
  generatedAt: number;
}

function resolveWidget(widget: Widget, page: Page, index: SeriesIndex, needs: readonly NeedItem[]): Resolved {
  const projectId = page.projectId ?? null;
  const read = (selector: Selector): ResolvedValue => readSelector(index, selector, projectId);
  if (widget.type === "kpi") return read(widget.metric);
  if (widget.type === "trend") return readTrend(index, widget.metric, projectId);
  if (widget.type === "share") return readShare(index, widget.metric, widget.by, widget.top ?? SHARE_TOP_DEFAULT);
  if (widget.type === "needs") return needsFor(needs, (widget.scope ?? (projectId === null ? "all" : "project")) === "project" ? projectId : null);
  if (widget.type === "table") {
    return {
      rows: widget.rows.map((row) => {
        const value = read(row.metric);
        return { value, breakdown: row.breakdownBy === undefined ? null : readBreakdown(index, row.metric, row.breakdownBy, projectId, value) };
      }),
    };
  }
  return null;
}

export function renderLayout(layout: Layout, pageId: string | null, index: SeriesIndex, needs: readonly NeedItem[]): { page: RenderedPage; pages: PageSummary[] } {
  const page = pageId === null ? layout.pages[0] : layout.pages.find((item) => item.id === pageId);
  if (page === undefined) throw new NotFoundError("page not found");
  const rendered: RenderedPage = {
    ...page,
    sections: page.sections.map((section) => ({ ...section, widgets: section.widgets.map((widget) => ({ ...widget, resolved: resolveWidget(widget, page, index, needs) })) })),
  };
  const pages = layout.pages.map((item) => ({ id: item.id, title: item.title, projectId: item.projectId ?? null, needs: needsFor(needs, item.projectId ?? null, 0).total }));
  return { page: rendered, pages };
}

export function renderDashboard(options: { page?: string | null; proposalId?: string | null; now?: number } = {}): RenderResult {
  const now = options.now ?? Date.now();
  const index = buildSeriesIndex(now);
  const proposal = options.proposalId === undefined || options.proposalId === null ? null : getProposal(options.proposalId);
  if (options.proposalId !== undefined && options.proposalId !== null && proposal === null) throw new NotFoundError("proposal not found");
  const effective: EffectiveLayout = proposal === null ? effectiveLayout(index) : { layout: proposal.layout, source: "custom", updatedAt: proposal.createdAt };
  const needs = collectNeeds(pinnedByProject(now), now);
  const { page, pages } = renderLayout(effective.layout, options.page ?? null, index, needs);
  return { page, pages, source: proposal === null ? effective.source : "proposal", proposalId: proposal?.id ?? null, updatedAt: effective.updatedAt, collectedAt: index.collectedAt, generatedAt: now };
}

export interface BriefingKpi {
  label: string;
  value: number | null;
  unit: string | null;
  period: string | null;
  partial: boolean;
  changePct: number | null;
  current: { value: number | null; period: string; elapsedPct: number | null } | null;
  better: string;
  state: string;
}

export const BRIEFING_KPIS_MAX = 12;

export function overviewKpis(now: number = Date.now()): BriefingKpi[] {
  const index = buildSeriesIndex(now);
  const { layout } = effectiveLayout(index);
  const page = layout.pages.find((item) => item.id === "overview") ?? layout.pages[0];
  if (page === undefined) return [];
  return page.sections
    .flatMap((section) => section.widgets)
    .flatMap((widget) => (widget.type === "kpi" ? [{ label: widget.label, value: readSelector(index, widget.metric, page.projectId ?? null) }] : []))
    .slice(0, BRIEFING_KPIS_MAX)
    .map(({ label, value }) => ({
      label,
      value: value.value,
      unit: value.unit,
      period: value.period === null ? null : value.period.label,
      partial: value.period?.partial ?? false,
      changePct: value.change?.comparable === true ? value.change.pct : null,
      current: value.current === null ? null : { value: value.current.value, period: value.current.period.label, elapsedPct: value.current.elapsedPct },
      better: value.better,
      state: value.state,
    }));
}

export function catalogFor(options: { projectId?: string | null; sourceId?: string | null; metric?: string | null; sourceIds?: ReadonlySet<string> | null; cap?: number; now?: number }): Catalog {
  const index = buildSeriesIndex(options.now);
  const scoped = options.sourceIds === undefined || options.sourceIds === null ? index : { ...index, entries: index.entries.filter((entry) => options.sourceIds?.has(entry.sourceId) === true) };
  if (options.sourceId !== undefined && options.sourceId !== null && getSource(options.sourceId) === null) throw new NotFoundError("source not found");
  return buildCatalog(scoped, { projectId: options.projectId ?? null, sourceId: options.sourceId ?? null, metric: options.metric ?? null }, options.cap);
}
