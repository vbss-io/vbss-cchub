import type { OpsKeyMetricRef, OpsOverviewMetric } from "./operations-types";

export const PIN_LIMIT = 6;

export const PIN_LABEL_MAX = 40;

export const refCovers = (ref: OpsKeyMetricRef, metric: OpsOverviewMetric): boolean =>
  ref.sourceId === metric.sourceId && ref.metric === metric.metric && Object.entries(ref.dimensions ?? {}).every(([key, value]) => metric.dimensions[key] === value);

export const isPinned = (refs: readonly OpsKeyMetricRef[], metric: OpsOverviewMetric): boolean => refs.some((ref) => refCovers(ref, metric));

export function togglePin(refs: readonly OpsKeyMetricRef[], metric: OpsOverviewMetric): OpsKeyMetricRef[] {
  if (isPinned(refs, metric)) return refs.filter((ref) => !refCovers(ref, metric));
  const dimensions = Object.keys(metric.dimensions).length === 0 ? {} : { dimensions: { ...metric.dimensions } };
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
