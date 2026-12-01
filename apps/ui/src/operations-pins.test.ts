import { expect, test } from "vitest";
import { glanceNumbersOf, groupByScope, changesOf, type ChangeItem } from "./operations-changes";
import { applyPinForm, isPinned, movePin, PIN_LABEL_MAX, PIN_LIMIT, pinFormOf, refCovers, renamePin, togglePin } from "./operations-pins";
import type { OpsKeyMetricRef, OpsMetricDelta, OpsOverviewMetric, OpsPinnedMetric, OpsProjectOverview } from "./operations-types";
import { metric, projectOverview } from "./test-support/operations-fixtures";

const web = metric({ metric: "visits", sourceId: "s1", dimensions: { project: "p1", channel: "web" } });

const refs = (...names: string[]): OpsKeyMetricRef[] => names.map((name) => ({ sourceId: "s1", metric: name }));

const change = (pct: number): OpsMetricDelta => ({ kind: "change", pct, abs: pct, reason: null });

const pin = (overrides: Partial<OpsOverviewMetric>, label: string | null = null): OpsPinnedMetric => {
  const made = metric(overrides);
  return { ref: { sourceId: made.sourceId, metric: made.metric }, label, matched: 1, combined: "single", note: null, metric: made };
};

test("a ref covers exactly one series: the same source, name and dimensions, leaving out the project mapping", () => {
  expect(refCovers({ sourceId: "s1", metric: "visits", dimensions: { channel: "web" } }, web)).toBe(true);
  expect(refCovers({ sourceId: "s1", metric: "visits", dimensions: { project: "p1", channel: "web" } }, web)).toBe(true);
  expect(refCovers({ sourceId: "s1", metric: "visits" }, web)).toBe(false);
  expect(refCovers({ sourceId: "s1", metric: "visits" }, metric({ metric: "visits", sourceId: "s1", dimensions: { project: "p1" } }))).toBe(true);
  expect(refCovers({ sourceId: "s1", metric: "visits", dimensions: { channel: "mail" } }, web)).toBe(false);
  expect(refCovers({ sourceId: "s2", metric: "visits", dimensions: { channel: "web" } }, web)).toBe(false);
  expect(refCovers({ sourceId: "s1", metric: "orders", dimensions: { channel: "web" } }, web)).toBe(false);
  expect(isPinned([{ sourceId: "s1", metric: "visits", dimensions: { channel: "web" } }], web)).toBe(true);
  expect(isPinned([], web)).toBe(false);
});

test("an aggregate ref covers the breakdown rows it adds and nothing else", () => {
  const ref: OpsKeyMetricRef = { sourceId: "s1", metric: "visits", aggregate: "sum", by: "channel" };
  expect(refCovers(ref, web)).toBe(true);
  expect(refCovers(ref, metric({ metric: "visits", sourceId: "s1", dimensions: { project: "p1" } }))).toBe(false);
  expect(refCovers(ref, metric({ metric: "visits", sourceId: "s1", dimensions: { project: "p1", channel: "web", device: "phone" } }))).toBe(false);
  expect(refCovers(ref, metric({ metric: "visits", sourceId: "s1", dimensions: { project: "p1", device: "phone" } }))).toBe(false);
  expect(refCovers({ ...ref, dimensions: { device: "phone" } }, metric({ metric: "visits", sourceId: "s1", dimensions: { project: "p1", channel: "web", device: "phone" } }))).toBe(true);
  expect(togglePin([ref], web)).toEqual([]);
});

test("toggling pins the exact series dimensions without the project mapping and unpins every ref that covers the metric", () => {
  expect(togglePin([], web)).toEqual([{ sourceId: "s1", metric: "visits", dimensions: { channel: "web" } }]);
  expect(togglePin([], metric({ sourceId: "s1", metric: "total", dimensions: { project: "p1" } }))).toEqual([{ sourceId: "s1", metric: "total" }]);
  expect(togglePin(refs("orders"), metric({ sourceId: "s1", metric: "plain", dimensions: {} }))).toEqual([...refs("orders"), { sourceId: "s1", metric: "plain" }]);
  const both: OpsKeyMetricRef[] = [{ sourceId: "s1", metric: "visits", dimensions: { channel: "web" } }, { sourceId: "s1", metric: "visits", dimensions: { project: "p1", channel: "web" } }, ...refs("orders")];
  expect(togglePin(both, web)).toEqual(refs("orders"));
});

test("moving a pin swaps it with its neighbour and ignores moves off either end", () => {
  const list = refs("a", "b", "c");
  expect(movePin(list, 1, -1).map((ref) => ref.metric)).toEqual(["b", "a", "c"]);
  expect(movePin(list, 1, 1).map((ref) => ref.metric)).toEqual(["a", "c", "b"]);
  expect(movePin(list, 0, -1).map((ref) => ref.metric)).toEqual(["a", "b", "c"]);
  expect(movePin(list, 2, 1).map((ref) => ref.metric)).toEqual(["a", "b", "c"]);
  expect(movePin(list, 9, 1).map((ref) => ref.metric)).toEqual(["a", "b", "c"]);
  expect(list.map((ref) => ref.metric)).toEqual(["a", "b", "c"]);
});

test("renaming trims and bounds the label and an empty label removes it", () => {
  const list: OpsKeyMetricRef[] = [{ sourceId: "s1", metric: "a", label: "Old" }, { sourceId: "s1", metric: "b" }];
  expect(renamePin(list, 0, "  New  ")[0]).toEqual({ sourceId: "s1", metric: "a", label: "New" });
  expect(renamePin(list, 0, "   ")[0]).toEqual({ sourceId: "s1", metric: "a" });
  expect(renamePin(list, 1, "x".repeat(60))[1]?.label).toHaveLength(PIN_LABEL_MAX);
  expect(renamePin(list, 1, "Kept")[0]).toBe(list[0]);
  expect(PIN_LIMIT).toBe(12);
});

test("the Home numbers are exactly the pins, in order and with their labels, up to six", () => {
  const pins = ["a", "b", "c", "d", "e", "f", "g"].map((name, index) => pin({ metric: name }, index === 0 ? "Revenue" : null));
  const overview: OpsProjectOverview = projectOverview({ pinned: pins, metrics: ["x", "y", "z", "w", "v"].map((name) => metric({ metric: name })) });
  const numbers = glanceNumbersOf(overview);
  expect(numbers.map((item) => item.metric.metric)).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(numbers.map((item) => item.label)).toEqual(["Revenue", null, null, null, null, null]);
  expect(numbers.every((item) => item.pinned)).toBe(true);
});

test("a pin that adds a breakdown is marked as a sum for the Home row", () => {
  const summed: OpsPinnedMetric = { ...pin({ metric: "gens" }), combined: "sum", note: "sum of 2 series by kind" };
  const [number] = glanceNumbersOf(projectOverview({ pinned: [summed] }));
  expect([number?.summed, number?.note]).toEqual([true, "sum of 2 series by kind"]);
  expect(glanceNumbersOf(projectOverview({ pinned: [pin({ metric: "x" })] }))[0]?.summed).toBe(false);
});

test("a project with one pin shows only that pin, and a project with none falls back to the automatic picks up to four", () => {
  const one = projectOverview({ pinned: [pin({ metric: "only" }, null)], metrics: [metric({ metric: "other" })] });
  expect(glanceNumbersOf(one).map((item) => item.metric.metric)).toEqual(["only"]);
  const auto = projectOverview({ pinned: [], metrics: ["a", "b", "c", "d", "e"].map((name) => metric({ metric: name, completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null } })) });
  const numbers = glanceNumbersOf(auto);
  expect(numbers).toHaveLength(4);
  expect(numbers.every((item) => !item.pinned && item.label === null && item.note === null)).toBe(true);
  const older = projectOverview({ metrics: [metric({ metric: "a" })] });
  expect(glanceNumbersOf({ ...older, pinned: undefined }).map((item) => item.metric.metric)).toEqual(["a"]);
});

test("changes of pinned metrics come first and are marked, then the rest, and a pinned series is not listed twice", () => {
  const loud = metric({ metric: "loud", dimensions: {}, completeDelta: change(90) });
  const calm = metric({ metric: "calm", dimensions: {}, completeDelta: change(20) });
  const other = projectOverview({ project: { id: "p2", name: "Other", slug: "other" }, metrics: [loud], pinned: [] });
  const mine = projectOverview({ metrics: [calm, metric({ metric: "plain", dimensions: {}, completeDelta: change(40) })], pinned: [{ ...pin({ metric: "calm", dimensions: {}, completeDelta: change(20) }), ref: { sourceId: "s2", metric: "calm" } }] });
  const items = changesOf([other, mine]);
  expect(items.map((item) => [item.metric.metric, item.pinned])).toEqual([["calm", true], ["loud", false], ["plain", false]]);
});

test("grouping by scope keeps every pinned change ahead of the unpinned ones of any project", () => {
  const make = (project: string, name: string, pinned: boolean): ChangeItem => ({
    key: `${project}-${name}`,
    scope: { kind: "project", projectId: project, projectName: project },
    metric: metric({ metric: name }),
    sourceName: "S",
    sourceState: "ready",
    sourceStale: false,
    value: 1,
    period: "x",
    delta: change(50),
    magnitude: 50,
    pinned,
  });
  const ordered = groupByScope([make("a", "a-pin", true), make("b", "b-pin", true), make("a", "a-plain", false), make("b", "b-plain", false)]);
  expect(ordered.map((item) => item.key)).toEqual(["a-a-pin", "b-b-pin", "a-a-plain", "b-b-plain"]);
});

test("editing a pin keeps the change watch and the metric it is compared with", () => {
  const ref: OpsKeyMetricRef = { sourceId: "s1", metric: "forecast", limits: { min: 1, maxMetric: { sourceId: "s2", metric: "budget" } }, watch: { changePct: 20, direction: "down" } };
  const form = pinFormOf(ref);
  const edited = applyPinForm(ref, { ...form, min: "5" }, []);
  expect(edited).toEqual({ sourceId: "s1", metric: "forecast", limits: { min: 5, maxMetric: { sourceId: "s2", metric: "budget" } }, watch: { changePct: 20, direction: "down" } });
  const bare: OpsKeyMetricRef = { sourceId: "s1", metric: "forecast", limits: { maxMetric: { sourceId: "s2", metric: "budget" } } };
  const cleared = applyPinForm(bare, { ...pinFormOf(bare), min: "" }, []);
  expect(cleared).toEqual({ sourceId: "s1", metric: "forecast", limits: { maxMetric: { sourceId: "s2", metric: "budget" } } });
});

test("the change watch and the comparison are validated and the base needs a percent", () => {
  const ref: OpsKeyMetricRef = { sourceId: "s1", metric: "m" };
  const form = pinFormOf(ref);
  expect(applyPinForm(ref, { ...form, watchMinBase: "5" }, [])).toBe("Give the percent change to watch, or clear the base.");
  expect(applyPinForm(ref, { ...form, watchPct: "0" }, [])).toMatch(/above 0/);
  expect(applyPinForm(ref, { ...form, watchPct: "10", watchMinBase: "x" }, [])).toBe("The minimum base must be a number.");
  expect(applyPinForm(ref, { ...form, watchPct: "10", watchDirection: "any" }, [])).toEqual({ ...ref, watch: { changePct: 10, direction: "any" } });
  expect(applyPinForm(ref, { ...form, compareMetric: "b" }, [])).toBe("Pick both the source and the number to compare with.");
  expect(applyPinForm(ref, { ...form, max: "5", compareSource: "s2", compareMetric: "b" }, [])).toMatch(/not both/);
  expect(applyPinForm(ref, { ...form, compareSource: "s2", compareMetric: "b" }, [])).toEqual({ ...ref, limits: { maxMetric: { sourceId: "s2", metric: "b" } } });
  expect(applyPinForm({ ...ref, watch: { changePct: 5, direction: "up" } }, { ...form, watchPct: "" }, [])).toEqual(ref);
});
