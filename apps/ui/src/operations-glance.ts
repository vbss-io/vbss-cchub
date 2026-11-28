import type { OpsProjectGaps } from "./operations-types";

const counted = new WeakMap<OpsProjectGaps, ReadonlyMap<string, number>>();

export function gapsByProject(gaps: OpsProjectGaps | null): ReadonlyMap<string, number> | null {
  if (gaps === null) return null;
  const known = counted.get(gaps);
  if (known !== undefined) return known;
  const counts = new Map<string, number>();
  const add = (projectId: string) => counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  for (const missing of gaps.missingSources) for (const projectId of new Set(missing.projectIds)) add(projectId);
  for (const series of gaps.unmatched) for (const projectId of new Set(series.markedFor)) add(projectId);
  counted.set(gaps, counts);
  return counts;
}
