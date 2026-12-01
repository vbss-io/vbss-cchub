import { resolveProjectRef, resolveProjectRefs } from "./project-slug.js";
import type { SnapshotSeries } from "./source-contract.js";
import type { ProjectRecord, SourceRecord } from "./types.js";

export const seriesProjects = (series: SnapshotSeries, source: Pick<SourceRecord, "projects">, projects: readonly ProjectRecord[]): string[] => {
  const project = series.dimensions.project;
  return project !== undefined ? [resolveProjectRef(project, projects)] : resolveProjectRefs(source.projects, projects);
};
