import type { OpsKeyMetricRef, OpsOverviewMetric } from "./operations-types";

export const PIN_LIMIT = 6;

export const PIN_LABEL_MAX = 40;

export const MAPPING_DIMENSIONS: readonly string[] = ["project"];

const substantive = (dimensions: Record<string, string>): [string, string][] =>
  Object.entries(dimensions)
    .filter(([key]) => !MAPPING_DIMENSIONS.includes(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const sameEntries = (a: readonly [string, string][], b: readonly [string, string][]): boolean => a.length === b.length && a.every(([key, value], index) => b[index]?.[0] === key && b[index]?.[1] === value);

export function refCovers(ref: OpsKeyMetricRef, metric: OpsOverviewMetric): boolean {
  if (ref.sourceId !== metric.sourceId || ref.metric !== metric.metric) return false;
  const wanted = substantive(ref.dimensions ?? {});
  const have = substantive(metric.dimensions);
  if (ref.aggregate !== "sum") return sameEntries(wanted, have);
  return have.length === wanted.length + 1 && have.some(([key]) => key === ref.by) && sameEntries(wanted, have.filter(([key]) => key !== ref.by));
}

export const isPinned = (refs: readonly OpsKeyMetricRef[], metric: OpsOverviewMetric): boolean => refs.some((ref) => refCovers(ref, metric));

export function togglePin(refs: readonly OpsKeyMetricRef[], metric: OpsOverviewMetric): OpsKeyMetricRef[] {
  if (isPinned(refs, metric)) return refs.filter((ref) => !refCovers(ref, metric));
  const own = Object.fromEntries(substantive(metric.dimensions));
  const dimensions = Object.keys(own).length === 0 ? {} : { dimensions: own };
  return [...refs, { sourceId: metric.sourceId, metric: metric.metric, ...dimensions }];
}

export function movePin(refs: readonly OpsKeyMetricRef[], index: number, offset: -1 | 1): OpsKeyMetricRef[] {
  const target = index + offset;
  if (index < 0 || index >= refs.length || target < 0 || target >= refs.length) return [...refs];
  const next = [...refs];
  const [moved] = next.splice(index, 1) as [OpsKeyMetricRef];
  next.splice(target, 0, moved);
  return next;
}

export function renamePin(refs: readonly OpsKeyMetricRef[], index: number, label: string): OpsKeyMetricRef[] {
  const text = label.trim().slice(0, PIN_LABEL_MAX);
  return refs.map((ref, at) => {
    if (at !== index) return ref;
    const { label: _previous, ...rest } = ref;
    return text === "" ? rest : { ...rest, label: text };
  });
}
