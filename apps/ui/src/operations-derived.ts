import { changesOf, groupByScope, keyNumbersOf, projectChangesOf, type ChangeItem } from "./operations-changes";
import type { OpsOverviewMetric, OpsProjectOverview } from "./operations-types";

export const hasData = (overview: OpsProjectOverview): boolean => overview.metrics.length > 0 || overview.shared.length > 0;

export interface ProjectsModel {
  changes: readonly ChangeItem[];
  keyNumbers: ReadonlyMap<string, readonly OpsOverviewMetric[]>;
  ordered: readonly OpsProjectOverview[];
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
  const made: ProjectsModel = {
    changes: groupByScope(changesOf(list, Number.POSITIVE_INFINITY)),
    keyNumbers: new Map(list.map((overview) => [overview.project.id, keyNumbersOf(overview)])),
    ordered: [...list.filter(hasData), ...list.filter((item) => !hasData(item))],
  };
  models.set(list, made);
  return made;
}
