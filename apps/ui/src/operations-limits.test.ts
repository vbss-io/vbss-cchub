import { describe, expect, test } from "vitest";
import { glanceNumbersOf } from "./operations-changes";
import { projectsModel } from "./operations-derived";
import { breachCountsOf, goalLine, limitsSummaryText, limitsTileValue, numberStateSentence, pinStateSentence, summarizeLimits, worstBreach } from "./operations-limits";
import { applyPinForm, counterText, goalFrom, hasLimits, HOME_PIN_LIMIT, isIsoDate, limitsFrom, onHome, PIN_LIMIT, pinFormOf, pinStateShown, swapPins, togglePin, type PinForm } from "./operations-pins";
import type { OpsKeyMetricRef, OpsOverviewMetric, OpsPinnedMetric, OpsPinState, OpsProjectOverview } from "./operations-types";
import { metric, NOW, projectOverview } from "./test-support/operations-fixtures";

const base = (): PinForm => pinFormOf({ sourceId: "s1", metric: "visits" });

const form = (change: Partial<PinForm>): PinForm => ({ ...base(), ...change });

const pin = (name: string, state: OpsPinState | undefined, extra: Partial<OpsPinnedMetric> = {}, ref: Partial<OpsKeyMetricRef> = {}, overrides: Partial<OpsOverviewMetric> = {}): OpsPinnedMetric => {
  const made = metric({ metric: name, unit: "", ...overrides });
  return { ref: { sourceId: made.sourceId, metric: name, ...ref }, label: null, matched: 1, combined: "single", note: null, metric: made, ...(state === undefined ? {} : { state }), ...extra };
};

const overviewOf = (id: string, pins: OpsPinnedMetric[]): OpsProjectOverview => projectOverview({ project: { id, name: id.toUpperCase(), slug: id }, pinned: pins });

describe("limits validation mirrors the server", () => {
  test.each([
    ["nothing set", {}, {}],
    ["each side alone", { min: "5" }, { min: 5 }],
    ["a full chain in order", { criticalMin: "1", min: "5", max: "10", criticalMax: "20" }, { criticalMin: 1, min: 5, max: 10, criticalMax: 20 }],
    ["equal neighbours are fine", { min: "5", max: "5" }, { min: 5, max: 5 }],
    ["negative and decimal values", { min: "-2.5", max: "3.75" }, { min: -2.5, max: 3.75 }],
    ["a gap in the chain keeps the order of what is given", { criticalMin: "1", criticalMax: "9" }, { criticalMin: 1, criticalMax: 9 }],
  ])("accepts %s", (_name, change, expected) => {
    expect(limitsFrom(form(change))).toEqual(expected);
  });

  test.each([
    ["text", { min: "abc" }, "Warn below must be a number."],
    ["infinity", { max: "Infinity" }, "Warn above must be a number."],
    ["an exponent", { criticalMax: "1e9" }, "Critical above must be a number."],
    ["min above max", { min: "10", max: "5" }, "Warn below cannot be above warn above."],
    ["critical below above min", { criticalMin: "6", min: "5" }, "Critical below cannot be above warn below."],
    ["max above critical above", { max: "30", criticalMax: "20" }, "Warn above cannot be above critical above."],
    ["critical below above max with no min", { criticalMin: "50", max: "5" }, "Critical below cannot be above warn above."],
  ])("refuses %s", (_name, change, message) => {
    expect(limitsFrom(form(change))).toBe(message);
  });

  test("dates must be real", () => {
    expect(isIsoDate("2026-12-31")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-2-3")).toBe(false);
    expect(isIsoDate("")).toBe(false);
  });

  test.each([
    ["no goal", {}, null],
    ["a goal", { goalValue: "100" }, { value: 100, direction: "at-least" }],
    ["an at-most goal with a date", { goalValue: "50.5", goalDirection: "at-most" as const, goalBy: "2026-12-31" }, { value: 50.5, direction: "at-most", by: "2026-12-31" }],
    ["a date without a value", { goalBy: "2026-12-31" }, "Give the goal value, or clear the date."],
    ["a bad value", { goalValue: "lots" }, "The goal must be a number."],
    ["a bad date", { goalValue: "1", goalBy: "2026-13-01" }, "The goal date must be a real date as YYYY-MM-DD."],
  ])("goal: %s", (_name, change, expected) => {
    expect(goalFrom(form(change))).toEqual(expected);
  });
});

describe("applying the form to a pin", () => {
  const ref: OpsKeyMetricRef = { sourceId: "s1", metric: "visits", label: "Visits", dimensions: { channel: "web" } };

  test("keeps the identity of the pin and writes only what is set", () => {
    expect(applyPinForm(ref, form({ min: "5", goalValue: "100" }), [])).toEqual({ ...ref, limits: { min: 5 }, goal: { value: 100, direction: "at-least" } });
    expect(applyPinForm({ ...ref, limits: { min: 1 }, goal: { value: 2, direction: "at-most" } }, base(), [])).toEqual(ref);
  });

  test("a watch is written with showOnHome false and a pin on Home leaves the field out", () => {
    expect(applyPinForm(ref, form({ showOnHome: false }), [])).toEqual({ ...ref, showOnHome: false });
    expect(applyPinForm({ ...ref, showOnHome: false }, form({ showOnHome: true }), [])).toEqual(ref);
  });

  test("turning Home on is refused when six others are already there", () => {
    const six = Array.from({ length: 6 }, (_, at) => ({ sourceId: "s1", metric: `m${at}` }));
    expect(applyPinForm({ ...ref, showOnHome: false }, form({ showOnHome: true }), six)).toBe("Home shows at most 6 pins. Turn another one off first.");
    expect(applyPinForm(ref, form({ showOnHome: true }), six)).toEqual(ref);
  });

  test("a validation error is returned as text", () => {
    expect(applyPinForm(ref, form({ min: "x" }), [])).toBe("Warn below must be a number.");
    expect(applyPinForm(ref, form({ goalValue: "x" }), [])).toBe("The goal must be a number.");
  });
});

describe("the pin list", () => {
  test("pinning when Home already shows six keeps the new pin as a watch, and the counter says so", () => {
    const six = Array.from({ length: HOME_PIN_LIMIT }, (_, at) => ({ sourceId: "s1", metric: `m${at}` }));
    const next = togglePin(six, metric({ metric: "extra", sourceId: "s1", dimensions: { project: "p1" } }));
    expect(next).toHaveLength(7);
    expect(next[6]).toEqual({ sourceId: "s1", metric: "extra", showOnHome: false });
    expect(onHome(next[6] as OpsKeyMetricRef)).toBe(false);
    expect(counterText(next)).toBe("7 of 12 pins, 6 of 6 on Home");
    expect(PIN_LIMIT).toBe(12);
  });

  test("swapping exchanges two positions and ignores bad indexes", () => {
    const list: OpsKeyMetricRef[] = ["a", "b", "c"].map((name) => ({ sourceId: "s1", metric: name }));
    expect(swapPins(list, 0, 2).map((item) => item.metric)).toEqual(["c", "b", "a"]);
    expect(swapPins(list, 1, 1)).toEqual(list);
    expect(swapPins(list, 0, 9)).toEqual(list);
    expect(swapPins(list, -1, 0)).toEqual(list);
  });

  test("the state is shown only when limits exist or the pin is breaching", () => {
    expect(pinStateShown(pin("a", "ok"))).toBeNull();
    expect(pinStateShown(pin("a", "ok", { limits: { max: 3 } }))).toBe("ok");
    expect(pinStateShown(pin("a", "unknown", {}, { limits: { max: 3 } }))).toBe("unknown");
    expect(pinStateShown(pin("a", "warning"))).toBe("warning");
    expect(pinStateShown(pin("a", undefined, { limits: { max: 3 } }))).toBeNull();
    expect(pinStateShown({ ...pin("a", "ok"), state: "weird" as OpsPinState })).toBeNull();
    expect(hasLimits({})).toBe(false);
    expect(hasLimits(null)).toBe(false);
  });
});

describe("Home numbers", () => {
  test("watches are not drawn, the six on Home keep their state, goal and limits", () => {
    const goal = { value: 100, direction: "at-least" as const, by: null, met: false, progressPct: 40 };
    const pins = [pin("a", "critical", { goal, limits: { max: 3 }, since: NOW - 3_600_000 }), pin("w", "warning", {}, { showOnHome: false }), pin("b", "ok")];
    const numbers = glanceNumbersOf(overviewOf("p1", pins));
    expect(numbers.map((item) => item.metric.metric)).toEqual(["a", "b"]);
    expect(numbers[0]).toMatchObject({ state: "critical", goal, limits: { max: 3 }, since: NOW - 3_600_000, partial: false });
    expect(numbers[1]?.state).toBeNull();
  });

  test("an older hub with no new fields gives numbers with no state and no goal", () => {
    const numbers = glanceNumbersOf(overviewOf("p1", [pin("a", undefined)]));
    expect(numbers[0]).toMatchObject({ state: null, goal: null, limits: null, since: null });
  });

  test("with only watches the Home falls back to the automatic numbers", () => {
    const numbers = glanceNumbersOf(overviewOf("p1", [pin("w", "warning", {}, { showOnHome: false })]));
    expect(numbers.every((item) => !item.pinned)).toBe(true);
  });
});

describe("breaches and ordering", () => {
  const critical = overviewOf("crit", [pin("a", "critical", { limits: { max: 1 } }), pin("b", "warning", { limits: { max: 1 } })]);
  const warning = overviewOf("warn", [pin("a", "warning", { limits: { max: 1 } }), pin("w", "ok", { limits: { max: 1 } })]);
  const quiet = overviewOf("quiet", [pin("a", "ok", { limits: { max: 1 } }), pin("b", "unknown", { limits: { max: 1 } })]);
  const none = overviewOf("none", []);
  const empty = { ...overviewOf("empty", []), metrics: [], shared: [] };

  test("counts every pin including watches and picks the worst", () => {
    expect(breachCountsOf(critical)).toEqual({ warning: 1, critical: 1 });
    expect(worstBreach(breachCountsOf(critical))).toBe("critical");
    expect(worstBreach(breachCountsOf(warning))).toBe("warning");
    expect(worstBreach(breachCountsOf(quiet))).toBeNull();
    expect(worstBreach(breachCountsOf(overviewOf("x", [pin("w", "critical", {}, { showOnHome: false })])))).toBe("critical");
  });

  test("critical projects sort first, then warning, then the rest in their existing order with empty ones last", () => {
    const model = projectsModel([empty, none, quiet, warning, critical]);
    expect(model.ordered.map((item) => item.project.id)).toEqual(["crit", "warn", "none", "quiet", "empty"]);
    expect(model.worst.get("crit")).toBe("critical");
    expect(model.worst.get("quiet")).toBeNull();
  });

  test("the model with no breach keeps the old order exactly", () => {
    expect(projectsModel([none, quiet, empty]).ordered.map((item) => item.project.id)).toEqual(["none", "quiet", "empty"]);
  });

  test("the summary counts pins, the unknown ones and the first project to open", () => {
    const model = projectsModel([quiet, warning, critical]);
    expect(model.limits).toEqual({ watched: 6, unknown: 1, warning: 2, critical: 1, firstBreaching: "crit", firstWatched: "crit" });
    expect(limitsTileValue(model.limits)).toBe("2 warning, 1 critical");
    const calm = summarizeLimits(projectsModel([quiet]).ordered, projectsModel([quiet]).breaches);
    expect(limitsTileValue(calm)).toBe("All within limits");
    expect(calm).toMatchObject({ firstBreaching: null, firstWatched: "quiet", watched: 2, unknown: 1 });
    expect(limitsTileValue({ ...calm, critical: 3 })).toBe("3 critical");
    expect(projectsModel([none]).limits).toMatchObject({ watched: 0, firstWatched: null });
  });

  test("the model is derived once for the same list", () => {
    const list = [quiet, warning, critical];
    expect(projectsModel(list)).toBe(projectsModel(list));
    expect(projectsModel(list).limits).toBe(projectsModel(list).limits);
  });
});

describe("wording", () => {
  test("a state sentence names the limit that was crossed, the value and since when", () => {
    const high = pin("a", "warning", { limits: { max: 1000, criticalMax: 2000 }, since: NOW - 7_200_000 }, {}, { latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 1500, completeness: "complete" } });
    const sentence = pinStateSentence(high);
    expect(sentence).toContain("Warning");
    expect(sentence).toContain("1,500");
    expect(sentence).toContain("above the limit 1,000");
    const severe = pin("a", "critical", { limits: { min: 10, criticalMin: 5 } }, {}, { latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 2, completeness: "complete" } });
    expect(pinStateSentence(severe)).toContain("below the critical limit 5");
  });

  test("a change watch or a comparison with another number explains itself with the reason from the Hub", () => {
    const watched = pin("a", "warning", { crossed: { severity: "warning", text: "-30% against the previous complete period (a drop of 20% or more is watched)" } }, {}, { latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 70, completeness: "complete" } });
    expect(pinStateSentence(watched)).toContain("is -30% against the previous complete period");
    const unexplained = pin("a", "warning", {}, {}, { latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 70, completeness: "complete" } });
    expect(pinStateSentence(unexplained)).toContain("outside the limits");
  });

  test("a partial value is marked and an unknown one says no limit is checked", () => {
    const partial = pin("a", "warning", { limits: { max: 1 }, partial: true }, {}, { latestComplete: null, previousComplete: null, completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null } });
    expect(pinStateSentence(partial)).toContain("So far");
    const unknown = pin("a", "unknown", { limits: { max: 1 } }, {}, { latest: null, latestComplete: null, current: null, missing: { code: "no_pin_match", detail: "x" } });
    expect(pinStateSentence(unknown)).toBe("Unknown: the value is not known, so no limit is checked.");
    expect(pinStateSentence(pin("a", "ok", { limits: { max: 1 } }))).toBe("Within limits.");
    expect(numberStateSentence({ state: null, limits: null, metric: metric(), since: null, partial: false })).toBe("");
  });

  test("the goal line for at-least shows value of goal and for at-most only met or not", () => {
    expect(goalLine({ value: 2000, direction: "at-least", by: null, met: false, progressPct: 62.5 }, 1250, "")).toMatchObject({ text: "1,250 of 2,000", pct: 62.5, bar: true, met: false });
    expect(goalLine({ value: 2000, direction: "at-least", by: null, met: true, progressPct: 100 }, 2100, "").text).toBe("2,100 of 2,000 · met");
    expect(goalLine({ value: 2000, direction: "at-least", by: null, met: false, progressPct: null }, null, "")).toMatchObject({ text: "unknown of 2,000", pct: null });
    expect(goalLine({ value: 90, direction: "at-least", by: null, met: false, progressPct: 400 }, 1, "").pct).toBe(100);
    expect(goalLine({ value: 90, direction: "at-least", by: null, met: false, progressPct: -5 }, 1, "").pct).toBe(0);
    expect(goalLine({ value: 50, direction: "at-most", by: "2026-12-31", met: true, progressPct: null }, 10, "")).toMatchObject({ text: "limit 50 · met", bar: false, title: "Goal: at most 50 by 2026-12-31" });
    expect(goalLine({ value: 50, direction: "at-most", by: null, met: false, progressPct: null }, 70, "").text).toBe("limit 50 · not met");
  });

  test("the limits summary lists what is set in a fixed order", () => {
    expect(limitsSummaryText({ criticalMax: 9, min: 1 }, "")).toBe("Limits: warn below 1, critical above 9");
    expect(limitsSummaryText({}, "")).toBeNull();
    expect(limitsSummaryText(undefined, "")).toBeNull();
  });
});
