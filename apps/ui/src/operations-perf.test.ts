import { expect, test } from "vitest";
import { changesOf, groupByScope, keyNumbersOf } from "./operations-changes";
import { projectsModel } from "./operations-derived";
import { gapsByProject } from "./operations-glance";
import { needsYouItems } from "./operations-needs";
import { perfData } from "./test-support/operations-perf-fixtures";

const time = (run: () => unknown): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

const FIRST_BUDGET_MS = 150;
const SECOND_BUDGET_MS = 60;

test("the synthetic data is about the size of a real operation, 10 projects and 1,800 series", () => {
  const data = perfData();
  const size = JSON.stringify(data.overviews).length;
  expect(size).toBeGreaterThan(1_300_000);
  expect(data.overviews).toHaveLength(10);
  expect(data.overviews.reduce((sum, overview) => sum + overview.metrics.length + overview.shared.reduce((inner, group) => inner + group.metrics.length, 0), 0)).toBeGreaterThanOrEqual(1700);
});

test("each derivation of the Home data is fast on its own, so none of them is the freeze", () => {
  const data = perfData();
  expect(time(() => groupByScope(changesOf(data.overviews, Number.POSITIVE_INFINITY)))).toBeLessThan(FIRST_BUDGET_MS);
  expect(time(() => data.overviews.map((overview) => keyNumbersOf(overview)))).toBeLessThan(FIRST_BUDGET_MS);
  expect(time(() => gapsByProject(data.gaps))).toBeLessThan(FIRST_BUDGET_MS);
  expect(time(() => needsYouItems(data.decisions, data.proposals, data.notifications))).toBeLessThan(FIRST_BUDGET_MS);
});

test("everything Home derives from the loaded data takes under 150 ms the first time and almost nothing the second time", () => {
  const data = perfData();
  const derive = () => {
    projectsModel(data.overviews);
    gapsByProject(data.gaps);
    needsYouItems(data.decisions, data.proposals, data.notifications);
  };
  const first = time(derive);
  const second = time(derive);
  expect(first).toBeLessThan(FIRST_BUDGET_MS);
  expect(second).toBeLessThan(SECOND_BUDGET_MS);
  expect(second).toBeLessThan(16);
});

test("the cached derivations return the same objects for the same loaded data, and new ones for new data", () => {
  const data = perfData(4, 400);
  expect(projectsModel(data.overviews)).toBe(projectsModel(data.overviews));
  expect(projectsModel([...data.overviews])).not.toBe(projectsModel(data.overviews));
  expect(gapsByProject(data.gaps)).toBe(gapsByProject(data.gaps));
  expect(needsYouItems(data.decisions, data.proposals, data.notifications)).toBe(needsYouItems(data.decisions, data.proposals, data.notifications));
  expect(needsYouItems([...data.decisions], data.proposals, data.notifications)).not.toBe(needsYouItems(data.decisions, data.proposals, data.notifications));
});

test("the ordering puts projects with data first and keeps the key numbers per project", () => {
  const data = perfData(3, 90);
  const empty = { ...data.overviews[0]!, project: { id: "empty", name: "Empty", slug: "empty" }, metrics: [], shared: [] };
  const model = projectsModel([empty, ...data.overviews]);
  expect(model.ordered.map((item) => item.project.id)).toEqual(["p0", "p1", "p2", "empty"]);
  expect(model.keyNumbers.get("p0")!.length).toBeLessThanOrEqual(4);
  expect(model.keyNumbers.get("empty")).toEqual([]);
});
