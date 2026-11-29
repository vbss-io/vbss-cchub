import { changesOf, glanceNumbersOf, groupByScope, projectChangesOf, type ChangeItem, type KeyNumber } from "./operations-changes";
import { breachCountsOf, breachRank, summarizeLimits, worstBreach, type Breach, type BreachCounts, type LimitsSummary } from "./operations-limits";
import type { OpsProjectOverview } from "./operations-types";

export const hasData = (overview: OpsProjectOverview): boolean => overview.metrics.length > 0 || overview.shared.length > 0;

export interface ProjectsModel {
  changes: readonly ChangeItem[];
  keyNumbers: ReadonlyMap<string, readonly KeyNumber[]>;
  ordered: readonly OpsProjectOverview[];
  breaches: ReadonlyMap<string, BreachCounts>;
  worst: ReadonlyMap<string, Breach | null>;
  limits: LimitsSummary;
  hasGoals: boolean;
}

const models = new WeakMap<object, ProjectsModel>();

const projectChanges = new WeakMap<OpsProjectOverview, readonly ChangeItem[]>();

export function changesOfProject(overview: OpsProjectOverview): readonly ChangeItem[] {
  let found = projectChanges.get(overview);
  if (found === undefined) {
    found = projectChangesOf(overview);
    projectChanges.set(overview, found);
  }
  return found;
}

export function projectsModel(list: readonly OpsProjectOverview[]): ProjectsModel {
  const known = models.get(list);
  if (known !== undefined) return known;
  const breaches = new Map(list.map((overview) => [overview.project.id, breachCountsOf(overview)]));
  const worst = new Map([...breaches].map(([id, counts]) => [id, worstBreach(counts)]));
  const withData = [...list.filter(hasData), ...list.filter((item) => !hasData(item))];
  const ordered = [...withData].sort((a, b) => breachRank(worst.get(a.project.id) ?? null) - breachRank(worst.get(b.project.id) ?? null));
  const keyNumbers = new Map(list.map((overview) => [overview.project.id, glanceNumbersOf(overview)]));
  const made: ProjectsModel = {
    changes: groupByScope(changesOf(list, Number.POSITIVE_INFINITY)),
    keyNumbers,
    ordered,
    breaches,
    worst,
    limits: summarizeLimits(ordered, breaches),
    hasGoals: [...keyNumbers.values()].some((numbers) => numbers.some((number) => number.goal !== null)),
  };
  models.set(list, made);
  return made;
}
