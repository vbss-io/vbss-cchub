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
  rates?: Record<string, number>;
  currency?: string;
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
  note: string | null;
  carry: boolean;
  last: { total: number; period: ResolvedPeriod | null } | null;
  converted: { fromUnit: string; fromTotal: number; rate: number } | null;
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
  converted: boolean;
}

type Scope = "project" | "no-project" | "any" | "driver";

interface LineRead {
  state: "ok" | "no-series" | "no-data";
  unit: string | null;
  granularity: Granularity | null;
  periods: Map<string, { from: string; to: string; complete: boolean; length: number }>;
  byProject: Map<string, Map<string, number>>;
  headline: string | null;
  leftOut: number;
}

const explicitOwner = (entry: IndexedSeries): string | null => (entry.explicit ? (entry.projects[0] ?? null) : null);

const usageOwner = (entry: IndexedSeries): string | null => (entry.explicit || entry.projects.length === 1 ? (entry.projects[0] ?? null) : null);

const emptyRead = (state: "no-series" | "no-data", leftOut = 0): LineRead => ({ state, unit: null, granularity: null, periods: new Map(), byProject: new Map(), headline: null, leftOut });

function selectScope(found: readonly IndexedSeries[], scope: Scope): { used: IndexedSeries[]; leftOut: number } {
  if (scope === "driver") return { used: found.filter((entry) => usageOwner(entry) !== null), leftOut: 0 };
  const withProject = found.filter((entry) => explicitOwner(entry) !== null);
  const without = found.filter((entry) => explicitOwner(entry) === null);
  if (scope === "project") return { used: withProject, leftOut: without.length };
  if (scope === "no-project") return { used: without, leftOut: withProject.length };
  return { used: without.length > 0 ? without : [...found], leftOut: 0 };
}

function headlineOf(periods: ReadonlyMap<string, { from: string; complete: boolean }>): string | null {
  const ordered = [...periods.entries()].sort(([, a], [, b]) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const complete = [...ordered].reverse().find(([, period]) => period.complete);
  return (complete ?? ordered[ordered.length - 1])?.[0] ?? null;
}

function readLine(index: SeriesIndex, selector: Selector, scope: Scope): LineRead {
  const { used, leftOut } = selectScope(candidatesOf(index, selector, scopeProject(index, selector, null)), scope);
  if (used.length === 0) return emptyRead("no-series", leftOut);
  const filled = used.filter(hasPoints);
  if (filled.length === 0) return emptyRead("no-data", leftOut);
  const excluded = excludedOf(selector);
  const owner = scope === "driver" ? usageOwner : explicitOwner;
  const groups = scope === "project" || scope === "driver" ? groupBy(filled, owner) : new Map<string, IndexedSeries[]>([[UNASSIGNED_KEY, filled]]);
  const picked = [...groups.entries()].map(([key, entries]) => ({ key, series: chooseLevel(entries, excluded).series }));
  const units = new Set(picked.flatMap((group) => group.series.map((entry) => entry.series.unit)));
  if (units.size > 1) return emptyRead("no-data", leftOut);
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
  return { state: periods.size === 0 ? "no-data" : "ok", unit, granularity, periods, byProject, headline: headlineOf(periods), leftOut };
}

interface Spec {
  kind: AllocationLineKind;
  label: string;
  selector: Selector;
  by: Selector | "equal";
  carry: boolean;
}

interface Read {
  spec: Spec;
  line: LineRead;
  original: LineRead;
  rate: number | null;
  status: AllocationLineStatus;
}

const specsOf = (widget: AllocationWidget): Spec[] => [
  ...(widget.direct ?? []).map((line): Spec => ({ kind: "direct", label: line.label, selector: line.metric, by: "equal", carry: line.carry === true })),
  ...(widget.shared ?? []).map((line): Spec => ({ kind: "shared", label: line.label, selector: line.metric, by: line.by, carry: line.carry === true })),
  ...(widget.general ?? []).map((line): Spec => ({ kind: "general", label: line.label, selector: line.metric, by: "equal", carry: line.carry === true })),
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

function scaled(line: LineRead, rate: number, unit: string): LineRead {
  const byProject = new Map<string, Map<string, number>>();
  for (const [key, values] of line.byProject) byProject.set(key, new Map([...values].map(([period, value]) => [period, value * rate])));
  return { ...line, unit, byProject };
}

function totalAt(line: LineRead, kind: AllocationLineKind, key: string | null): number | null {
  if (key === null) return null;
  if (kind === "direct") return [...line.byProject.values()].reduce((acc, values) => acc + (values.get(key) ?? 0), 0);
  return line.byProject.get(UNASSIGNED_KEY)?.get(key) ?? null;
}

function leftOutNote(kind: AllocationLineKind, count: number): string | null {
  if (count === 0) return null;
  const noun = `${count} series`;
  if (kind === "direct") return `${noun} without a project ${count === 1 ? "was" : "were"} left out (put them in a shared line to split them)`;
  if (kind === "shared") return `${noun} with a project ${count === 1 ? "was" : "were"} left out (they belong in a direct line)`;
  return null;
}

export function readAllocation(index: SeriesIndex, widget: AllocationWidget): ResolvedAllocation {
  const reads: Read[] = specsOf(widget).map((spec) => {
    const line = readLine(index, spec.selector, SCOPE_OF[spec.kind]);
    return { spec, line, original: line, rate: null, status: line.state };
  });
  const notes: string[] = [];
  const base = (state: ResolvedAllocation["state"], unit: string | null): ResolvedAllocation => ({ state, unit, format: unit === null ? "number" : defaultFormat(unit), period: null, rows: [], more: 0, totals: zeroTotals(), lines: [], notes, converted: false });
  const live = reads.filter((read) => read.status === "ok");
  if (live.length === 0) {
    const state = reads.every((read) => read.status === "no-series") ? "no-series" : "no-data";
    return { ...base(state, null), lines: reads.map((read) => lineView(read, null, null, "no value is known", null, null, false)) };
  }

  const rates = new Map(Object.entries(widget.rates ?? {}).map(([code, rate]) => [code.toUpperCase(), rate]));
  const unit = (widget.currency?.toUpperCase() ?? mostCommon(live, (read) => read.line.unit as string, () => 0)?.line.unit ?? null) as string;
  for (const read of live) {
    if ((read.line.unit as string).toUpperCase() === unit.toUpperCase()) continue;
    const rate = rates.get((read.line.unit as string).toUpperCase());
    if (rate === undefined) read.status = "otherCurrency";
    else {
      read.rate = rate;
      read.line = scaled(read.line, rate, unit);
    }
  }
  const sameUnit = live.filter((read) => read.status === "ok");
  const target = mostCommon(
    sameUnit.map((read) => ({ read, key: read.line.headline as string, to: (read.line.periods.get(read.line.headline as string) as { to: string }).to })),
    (item) => item.key,
    (a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : 0),
  );
  const targetKey = target?.key ?? null;
  for (const read of sameUnit) if (targetKey !== null && !read.line.periods.has(targetKey)) read.status = "otherPeriod";
  const used = reads.filter((read) => read.status === "ok");
  const periodShown = target === null ? null : periodView(target.read.line, targetKey);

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
    const driver = readLine(index, read.spec.by, "driver");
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
    for (const key of receivers) {
      const part = byDriver ? (Math.max(weights?.get(key) ?? 0, 0) / driverTotal) * total : receivers.length === 0 ? 0 : total / receivers.length;
      sharedByProject.set(key, (sharedByProject.get(key) ?? 0) + part);
    }
    const equal = `split equally across ${receivers.length} project${receivers.length === 1 ? "" : "s"}`;
    const rule = byDriver ? `split by ${driverLabel}` : fallback ? `${equal} (${driverLabel} has no value for this period)` : equal;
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

  const generalTotal = used.filter((read) => read.spec.kind === "general").reduce((acc, read) => acc + (totalAt(read.line, "general", targetKey) ?? 0), 0);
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
      const view = lineView(read, read.status === "otherPeriod" || read.status === "otherCurrency" ? read.line.unit : null, read.line.headline, reason, null, null, false);
      const last = read.status === "otherPeriod" ? totalAt(read.line, read.spec.kind, read.line.headline) : null;
      return { ...view, last: last === null ? null : { total: last, period: view.period } };
    }
    const at = targetKey as string;
    if (read.spec.kind === "direct") return lineView(read, unit, at, "added up from the series that carry a project", read.line.byProject.size, null, false, totalAt(read.line, "direct", at));
    if (read.spec.kind === "shared") {
      const view = sharedViews.get(read);
      return lineView(read, unit, at, view?.rule ?? "no shared cost", null, view?.driver ?? null, view?.fallback ?? false, view?.total ?? null);
    }
    return lineView(read, unit, at, "not split", null, null, false, totalAt(read.line, "general", at) ?? 0);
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
    converted: lines.some((line) => line.converted !== null),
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
    const key = `${entry.sourceId} ${entry.series.metric}`;
    (explicitOwner(entry) === null ? shared : direct).set(key, { sourceId: entry.sourceId, metric: entry.series.metric });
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
  const converted = read.status === "ok" && read.rate !== null && total !== null ? { fromUnit: read.original.unit as string, fromTotal: totalAt(read.original, read.spec.kind, headline) ?? total / read.rate, rate: read.rate } : null;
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
    note: leftOutNote(read.spec.kind, read.line.leftOut),
    carry: read.spec.carry,
    last: null,
    converted,
  };
}
