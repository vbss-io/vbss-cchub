import { LAYOUT_ALLOCATION_LINES_MAX, type AllocationLine, type AllocationSharedLine, type Selector, type SelectorFormat } from "./dashboard-layout.js";
import { isCurrencyCode } from "./metric-format.js";
import {
  candidatesOf,
  chooseLevel,
  coarsest,
  combine,
  defaultAggregate,
  defaultFormat,
  excludedOf,
  groupBy,
  hasPoints,
  periodKey,
  periodOf,
  projectRef,
  scopeProject,
  type CombinedPeriod,
  type Granularity,
  type IndexedSeries,
  type ResolvedPeriod,
  type SeriesIndex,
} from "./dashboard-series.js";

export const ALLOCATION_ROWS_MAX = 30;
export const UNASSIGNED_NAME = "Not tied to a project";
const UNASSIGNED_KEY = "";

export interface AllocationWidget {
  direct?: AllocationLine[];
  shared?: AllocationSharedLine[];
  general?: AllocationLine[];
  projects?: string[];
}

export type AllocationLineKind = "direct" | "shared" | "general";

export type AllocationLineStatus = "ok" | "no-series" | "no-data" | "otherPeriod" | "otherCurrency";

export interface AllocationLineView {
  kind: AllocationLineKind;
  label: string;
  status: AllocationLineStatus;
  total: number | null;
  unit: string | null;
  period: ResolvedPeriod | null;
  rule: string;
  projects: number | null;
  driver: string | null;
  fallback: boolean;
}

export interface AllocationRow {
  projectId: string | null;
  name: string;
  direct: number;
  shared: number;
  total: number;
  pctOfSplit: number | null;
}

export interface AllocationTotals {
  direct: number;
  shared: number;
  split: number;
  general: number;
  grand: number;
}

export interface ResolvedAllocation {
  state: "ok" | "no-series" | "no-data";
  unit: string | null;
  format: SelectorFormat;
  period: ResolvedPeriod | null;
  rows: AllocationRow[];
  more: number;
  totals: AllocationTotals;
  lines: AllocationLineView[];
  notes: string[];
}

type Scope = "project" | "no-project" | "any";

interface LineRead {
  state: "ok" | "no-series" | "no-data";
  unit: string | null;
  granularity: Granularity | null;
  periods: Map<string, { from: string; to: string; complete: boolean; length: number }>;
  byProject: Map<string, Map<string, number>>;
  headline: string | null;
}

const ownerOf = (entry: IndexedSeries): string | null => (entry.explicit || entry.projects.length === 1 ? (entry.projects[0] ?? null) : null);

const emptyRead = (state: "no-series" | "no-data"): LineRead => ({ state, unit: null, granularity: null, periods: new Map(), byProject: new Map(), headline: null });

function selectScope(found: readonly IndexedSeries[], scope: Scope): IndexedSeries[] {
  if (scope === "project") return found.filter((entry) => ownerOf(entry) !== null);
  const loose = found.filter((entry) => ownerOf(entry) === null);
  if (scope === "no-project") return loose;
  return loose.length > 0 ? loose : [...found];
}

function headlineOf(periods: ReadonlyMap<string, { from: string; complete: boolean }>): string | null {
  const ordered = [...periods.entries()].sort(([, a], [, b]) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const complete = [...ordered].reverse().find(([, period]) => period.complete);
  return (complete ?? ordered[ordered.length - 1])?.[0] ?? null;
}

function readLine(index: SeriesIndex, selector: Selector, scope: Scope): LineRead {
  const found = selectScope(candidatesOf(index, selector, scopeProject(index, selector, null)), scope);
  if (found.length === 0) return emptyRead("no-series");
  const filled = found.filter(hasPoints);
  if (filled.length === 0) return emptyRead("no-data");
  const excluded = excludedOf(selector);
  const groups = scope === "project" ? groupBy(filled, ownerOf) : new Map<string, IndexedSeries[]>([[UNASSIGNED_KEY, filled]]);
  const picked = [...groups.entries()].map(([key, entries]) => ({ key, series: chooseLevel(entries, excluded).series }));
  const units = new Set(picked.flatMap((group) => group.series.map((entry) => entry.series.unit)));
  if (units.size > 1) return emptyRead("no-data");
  const unit = (picked[0]?.series[0] as IndexedSeries).series.unit;
  const aggregate = selector.aggregate ?? defaultAggregate(unit);
  const granularity = coarsest(picked.flatMap((group) => group.series));
  const periods = new Map<string, { from: string; to: string; complete: boolean; length: number }>();
  const byProject = new Map<string, Map<string, number>>();
  for (const group of picked) {
    const combined = combine(group.series, aggregate, granularity);
    const values = new Map<string, number>();
    for (const period of combined?.periods ?? []) {
      const key = periodKey(period);
      values.set(key, period.value);
      const known = periods.get(key);
      periods.set(key, { from: period.from, to: period.to, complete: known === undefined ? period.complete : known.complete && period.complete, length: period.length });
    }
    byProject.set(group.key, values);
  }
  return { state: periods.size === 0 ? "no-data" : "ok", unit, granularity, periods, byProject, headline: headlineOf(periods) };
}

interface Spec {
  kind: AllocationLineKind;
  label: string;
  selector: Selector;
  by: Selector | "equal";
}

interface Read {
  spec: Spec;
  line: LineRead;
  status: AllocationLineStatus;
}

const specsOf = (widget: AllocationWidget): Spec[] => [
  ...(widget.direct ?? []).map((line): Spec => ({ kind: "direct", label: line.label, selector: line.metric, by: "equal" })),
  ...(widget.shared ?? []).map((line): Spec => ({ kind: "shared", label: line.label, selector: line.metric, by: line.by })),
  ...(widget.general ?? []).map((line): Spec => ({ kind: "general", label: line.label, selector: line.metric, by: "equal" })),
];

const SCOPE_OF: Readonly<Record<AllocationLineKind, Scope>> = { direct: "project", shared: "no-project", general: "any" };

function mostCommon<T>(items: readonly T[], key: (item: T) => string, tie: (a: T, b: T) => number): T | null {
  const counts = new Map<string, { item: T; count: number }>();
  for (const item of items) {
    const entry = counts.get(key(item));
    if (entry === undefined) counts.set(key(item), { item, count: 1 });
    else entry.count += 1;
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || tie(a.item, b.item))[0]?.item ?? null;
}

const periodView = (line: LineRead, key: string | null): ResolvedPeriod | null => {
  const period = key === null ? undefined : line.periods.get(key);
  if (period === undefined || line.granularity === null) return null;
  const combined: CombinedPeriod = { from: period.from, to: period.to, value: 0, complete: period.complete, length: period.length, used: 1 };
  return periodOf(combined, line.granularity);
};

const zeroTotals = (): AllocationTotals => ({ direct: 0, shared: 0, split: 0, general: 0, grand: 0 });

export function readAllocation(index: SeriesIndex, widget: AllocationWidget): ResolvedAllocation {
  const reads: Read[] = specsOf(widget).map((spec) => {
    const line = readLine(index, spec.selector, SCOPE_OF[spec.kind]);
    return { spec, line, status: line.state };
  });
  const notes: string[] = [];
  const base = (state: ResolvedAllocation["state"], unit: string | null): ResolvedAllocation => ({ state, unit, format: unit === null ? "number" : defaultFormat(unit), period: null, rows: [], more: 0, totals: zeroTotals(), lines: [], notes });
  const live = reads.filter((read) => read.status === "ok");
  if (live.length === 0) {
    const state = reads.every((read) => read.status === "no-series") ? "no-series" : "no-data";
    return { ...base(state, null), lines: reads.map((read) => lineView(read, null, null, "no value is known", null, null, false)) };
  }

  const unit = (mostCommon(live, (read) => read.line.unit as string, () => 0)?.line.unit ?? null) as string;
  for (const read of live) {
    if (read.line.unit !== unit) {
      read.status = "otherCurrency";
      notes.push(`"${read.spec.label}" is in ${read.line.unit} and the others are in ${unit}; it is listed apart and not added (currencies are never converted).`);
    }
  }
  const sameUnit = live.filter((read) => read.status === "ok");
  const target = mostCommon(
    sameUnit.map((read) => ({ read, key: read.line.headline as string, to: (read.line.periods.get(read.line.headline as string) as { to: string }).to })),
    (item) => item.key,
    (a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : 0),
  );
  const targetKey = target?.key ?? null;
  const targetLabel = target === null ? "" : (periodView(target.read.line, targetKey)?.label ?? "");
  for (const read of sameUnit) {
    if (targetKey !== null && !read.line.periods.has(targetKey)) {
      read.status = "otherPeriod";
      notes.push(`"${read.spec.label}" has no number for the period shown (${targetLabel}); its latest is ${periodView(read.line, read.line.headline)?.label ?? "unknown"}, so it is not added.`);
    }
  }
  const used = reads.filter((read) => read.status === "ok");
  const periodShown = used[0] === undefined ? null : periodView(used[0].line, targetKey);

  const known = new Map(index.projects.map((project) => [project.id, project.name]));
  const limited = widget.projects === undefined ? null : [...new Set(widget.projects.map((reference) => projectRef(index, reference)))];
  const inScope = (key: string): boolean => (limited === null ? true : limited.includes(key));

  const directValues = new Map<string, number>();
  const unassignedPresent = { value: false };
  for (const read of used.filter((item) => item.spec.kind === "direct")) {
    for (const [key, values] of read.line.byProject) {
      const value = targetKey === null ? undefined : values.get(targetKey);
      if (value === undefined) continue;
      if (limited === null && !known.has(key)) {
        directValues.set(UNASSIGNED_KEY, (directValues.get(UNASSIGNED_KEY) ?? 0) + value);
        unassignedPresent.value = true;
      } else if (inScope(key)) directValues.set(key, (directValues.get(key) ?? 0) + value);
    }
  }
  if (unassignedPresent.value) notes.push("Some direct costs belong to a project that does not exist in the Hub; they are shown under \"Not tied to a project\" and receive no shared cost.");

  const drivers = new Map<number, Map<string, number>>();
  const sharedReads = used.filter((item) => item.spec.kind === "shared");
  sharedReads.forEach((read, at) => {
    if (read.spec.by === "equal" || targetKey === null) return;
    const driver = readLine(index, read.spec.by, "project");
    if (driver.state !== "ok" || !driver.periods.has(targetKey)) return;
    const weights = new Map<string, number>();
    for (const [key, values] of driver.byProject) {
      const value = values.get(targetKey);
      if (value !== undefined && known.has(key) && inScope(key)) weights.set(key, value);
    }
    drivers.set(at, weights);
  });

  const projectKeys = new Set<string>(directValues.keys());
  for (const weights of drivers.values()) for (const [key, value] of weights) if (value > 0) projectKeys.add(key);
  if (limited !== null) for (const key of limited) projectKeys.add(key);
  if (projectKeys.size === 0 && sharedReads.length > 0) for (const project of index.projects) projectKeys.add(project.id);
  projectKeys.delete(UNASSIGNED_KEY);
  const receivers = [...projectKeys];

  const sharedByProject = new Map<string, number>();
  const sharedViews = new Map<Read, { rule: string; driver: string | null; fallback: boolean; total: number | null }>();
  sharedReads.forEach((read, at) => {
    const total = targetKey === null ? undefined : read.line.byProject.get(UNASSIGNED_KEY)?.get(targetKey);
    const weights = drivers.get(at);
    const driverTotal = weights === undefined ? 0 : sum(weights);
    const driverLabel = read.spec.by === "equal" ? null : `${read.spec.by.metric}`;
    if (total === undefined) return;
    const byDriver = read.spec.by !== "equal" && weights !== undefined && driverTotal > 0;
    const fallback = read.spec.by !== "equal" && !byDriver;
    if (fallback) notes.push(`"${read.spec.label}" falls back to an equal split because ${driverLabel} has no value for the period shown.`);
    for (const key of receivers) {
      const part = byDriver ? (Math.max(weights?.get(key) ?? 0, 0) / driverTotal) * total : receivers.length === 0 ? 0 : total / receivers.length;
      sharedByProject.set(key, (sharedByProject.get(key) ?? 0) + part);
    }
    const rule = byDriver ? `split by ${driverLabel}` : `split equally across ${receivers.length} project${receivers.length === 1 ? "" : "s"}`;
    sharedViews.set(read, { rule, driver: byDriver ? driverLabel : null, fallback, total });
  });
  if (sharedReads.length > 0 && receivers.length === 0) notes.push("There is no project to receive the shared costs.");

  const names = (key: string): string => (key === UNASSIGNED_KEY ? UNASSIGNED_NAME : (known.get(key) ?? key));
  const keys = [...new Set<string>([...receivers, ...(directValues.has(UNASSIGNED_KEY) ? [UNASSIGNED_KEY] : [])])];
  const rowsAll = keys.map((key) => {
    const direct = directValues.get(key) ?? 0;
    const shared = sharedByProject.get(key) ?? 0;
    return { projectId: key === UNASSIGNED_KEY ? null : key, name: names(key), direct, shared, total: direct + shared, pctOfSplit: null as number | null };
  });
  const split = rowsAll.reduce((acc, row) => acc + row.total, 0);
  for (const row of rowsAll) row.pctOfSplit = split > 0 ? (row.total / split) * 100 : null;
  rowsAll.sort((a, b) => b.total - a.total || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const generalTotal = used.filter((read) => read.spec.kind === "general").reduce((acc, read) => acc + (targetKey === null ? 0 : (read.line.byProject.get(UNASSIGNED_KEY)?.get(targetKey) ?? 0)), 0);
  const totals: AllocationTotals = {
    direct: rowsAll.reduce((acc, row) => acc + row.direct, 0),
    shared: rowsAll.reduce((acc, row) => acc + row.shared, 0),
    split,
    general: generalTotal,
    grand: split + generalTotal,
  };

  const lines = reads.map((read): AllocationLineView => {
    if (read.status !== "ok") {
      const reason = read.status === "no-series" ? "nothing matches this line" : read.status === "no-data" ? "no value is known" : read.status === "otherPeriod" ? "another period" : "another currency";
      return lineView(read, read.status === "otherPeriod" || read.status === "otherCurrency" ? read.line.unit : null, read.line.headline, reason, null, null, false);
    }
    const at = targetKey as string;
    if (read.spec.kind === "direct") {
      const total = [...read.line.byProject.values()].reduce((acc, values) => acc + (values.get(at) ?? 0), 0);
      return lineView(read, unit, at, "added up from the series that carry a project", read.line.byProject.size, null, false, total);
    }
    if (read.spec.kind === "shared") {
      const view = sharedViews.get(read);
      return lineView(read, unit, at, view?.rule ?? "no shared cost", null, view?.driver ?? null, view?.fallback ?? false, view?.total ?? null);
    }
    return lineView(read, unit, at, "not split", null, null, false, read.line.byProject.get(UNASSIGNED_KEY)?.get(at) ?? 0);
  });

  const rows = rowsAll.slice(0, ALLOCATION_ROWS_MAX);
  return {
    state: rowsAll.length === 0 && generalTotal === 0 ? "no-data" : "ok",
    unit,
    format: defaultFormat(unit),
    period: periodShown,
    rows,
    more: rowsAll.length - rows.length,
    totals,
    lines,
    notes,
  };
}

export interface CostMetric {
  sourceId: string;
  metric: string;
}

export interface CostHints {
  direct: CostMetric[];
  shared: CostMetric[];
}

export function costHints(index: SeriesIndex): CostHints {
  const direct = new Map<string, CostMetric>();
  const shared = new Map<string, CostMetric>();
  for (const entry of index.entries) {
    if (!isCurrencyCode(entry.series.unit.trim().toUpperCase()) || !hasPoints(entry)) continue;
    const key = `${entry.sourceId} ${entry.series.metric}`;
    (ownerOf(entry) === null ? shared : direct).set(key, { sourceId: entry.sourceId, metric: entry.series.metric });
  }
  const ordered = (items: Map<string, CostMetric>): CostMetric[] => [...items.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, item]) => item).slice(0, LAYOUT_ALLOCATION_LINES_MAX);
  return { direct: ordered(direct), shared: ordered(shared) };
}

function sum(values: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const value of values.values()) if (value > 0) total += value;
  return total;
}

function lineView(read: Read, unit: string | null, headline: string | null, rule: string, projects: number | null, driver: string | null, fallback: boolean, total: number | null = null): AllocationLineView {
  return {
    kind: read.spec.kind,
    label: read.spec.label,
    status: read.status,
    total,
    unit,
    period: periodView(read.line, headline),
    rule,
    projects,
    driver,
    fallback,
  };
}
