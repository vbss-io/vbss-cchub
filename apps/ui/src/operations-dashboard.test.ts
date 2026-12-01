import { describe, expect, test } from "vitest";
import {
  agoText,
  changeView,
  coverageText,
  soFarText,
  dashNumber,
  layoutText,
  missingText,
  pageIdAfterChange,
  parseLayoutText,
  periodChip,
  staleText,
  trendPath,
  valueText,
  type DashChange,
  type DashPeriod,
  type DashValue,
} from "./operations-dashboard";

const period = (partial: boolean): DashPeriod => ({ from: "2026-11-01", to: "2026-11-30", partial, granularity: "month", label: "Nov 2026" });

const value = (extra: Partial<DashValue> = {}): DashValue => ({
  state: "ok",
  sourceId: "billing",
  metric: "cost",
  sourceName: "Billing",
  value: 1234.5,
  unit: "USD",
  format: "currency",
  period: period(false),
  previous: null,
  change: null,
  matched: 1,
  stale: null,
  note: null,
  ...extra,
});

const change = (extra: Partial<DashChange>): DashChange => ({ kind: "change", pct: 12.34, abs: 5, comparable: true, partial: false, reason: null, ...extra });

describe("dashboard helpers", () => {
  test("a missing number says which source and metric were not collected, never a zero", () => {
    expect(missingText(value({ state: "no-series", value: null }))).toBe("no data collected: Billing / cost");
    expect(missingText(value({ state: "no-data", sourceName: null, note: "different units" }))).toBe("no data collected: billing / cost (different units)");
  });

  test("values use the unit formatter and an unknown value reads unknown", () => {
    expect(valueText(value())).toBe("$1,234.50");
    expect(valueText(value({ value: null }))).toBe("unknown");
    expect(valueText(value({ unit: null, value: 7 }))).toBe("7");
  });

  test("the period chip says partial", () => {
    expect(periodChip(period(false))).toBe("Nov 2026");
    expect(periodChip(period(true))).toBe("Nov 2026, partial");
    expect(periodChip(null)).toBeNull();
  });

  test("the change is signed and rounded, muted when partial and explained when not comparable", () => {
    expect(changeView(change({}), "USD")).toEqual({ text: "+12.3%", direction: "up", tone: "good", muted: false, title: null });
    expect(changeView(change({ pct: -4 }), "USD")).toMatchObject({ text: "-4%", direction: "down" });
    expect(changeView(change({ pct: 0 }), "USD")).toMatchObject({ text: "0%", direction: "flat" });
    expect(changeView(change({ partial: true }), "USD")).toMatchObject({ muted: true, title: expect.stringContaining("not complete") });
    expect(changeView(change({ kind: "no_change", pct: 0 }), "USD")).toMatchObject({ text: "no change", direction: "flat" });
    expect(changeView(change({ kind: "from_zero", pct: null, abs: 50 }), "USD")).toMatchObject({ text: "was 0", direction: "up", tone: "neutral", muted: true, title: "From zero by +$50.00" });
    expect(changeView(change({ kind: "from_zero", pct: null, abs: -2 }), "USD")).toMatchObject({ direction: "down" });
    expect(changeView(change({ comparable: false, reason: "The periods are not consecutive." }), "USD")).toEqual({ text: "no comparison", direction: "none", tone: "neutral", muted: true, title: "The periods are not consecutive." });
    expect(changeView(change({ kind: "unknown", pct: null, reason: "Both values are unknown." }), "USD")).toMatchObject({ text: "no comparison", muted: true });
    expect(changeView(null, "USD")).toEqual({ text: "", direction: "none", tone: "neutral", muted: true, title: null });
    expect(changeView(change({ pct: -30 }), "USD", "down")).toMatchObject({ text: "-30%", tone: "good" });
    expect(changeView(change({ pct: 30 }), "USD", "down")).toMatchObject({ tone: "bad" });
    expect(changeView(change({ pct: 30 }), "USD", "neutral")).toMatchObject({ tone: "neutral" });
    expect(changeView(change({ pct: -30 }), "USD", "up")).toMatchObject({ tone: "bad" });
    expect(changeView(change({ pct: 0 }), "USD", "down")).toMatchObject({ tone: "neutral" });
    expect(changeView(change({ kind: "from_zero", pct: null, abs: 4 }), "USD", "down")).toMatchObject({ tone: "neutral", text: "was 0" });
  });

  test("a stale reading names its age", () => {
    expect(staleText({ ageDays: 72 })).toBe("Last data is 72 days old");
    expect(staleText(null)).toBeNull();
  });

  test("the trend path scales the points into the box and handles flat, single and empty series", () => {
    expect(trendPath([], 100, 20)).toBe("");
    expect(trendPath([{ value: 5 }], 100, 20)).toBe("M2 10");
    expect(trendPath([{ value: 5 }, { value: 5 }], 100, 20)).toBe("M2 10 L98 10");
    expect(trendPath([{ value: 0 }, { value: 10 }], 100, 20)).toBe("M2 18 L98 2");
  });

  test("ago text counts minutes, hours and days", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    expect(agoText(null, now)).toBe("never");
    expect(agoText(now - 10_000, now)).toBe("just now");
    expect(agoText(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(agoText(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(agoText(now - 72 * 3_600_000, now)).toBe("3 days ago");
  });

  test("numbers keep currency, percent, duration and bytes and drop every other unit word", () => {
    expect(dashNumber(259, "clicks")).toBe("259");
    expect(dashNumber(15937, "credits")).toBe("15,937");
    expect(dashNumber(12, "%")).toBe("12%");
    expect(dashNumber(1500, "ms")).toBe("1.5 s");
    expect(dashNumber(2048, "bytes")).toBe("2 KB");
    expect(dashNumber(5, "usd")).toBe("$5.00");
    expect(dashNumber(7, "days")).toBe("7 days");
    expect(dashNumber(null, "USD")).toBe("unknown");
    expect(dashNumber(3, null)).toBe("3");
  });

  test("the open period reads as so far with the share of the period that has passed", () => {
    const current = { value: 7, period: { from: "2026-12-01", to: "2026-12-01", partial: true, granularity: "month", label: "Dec 2026" }, elapsedPct: 3 };
    expect(soFarText(current, null)).toBe("Dec so far: 7 (3% of the month)");
    expect(soFarText({ ...current, value: 0 }, "USD")).toBe("Dec so far: $0.00 (3% of the month)");
    expect(soFarText({ ...current, value: null, elapsedPct: null }, null)).toBe("Dec so far");
    expect(soFarText({ ...current, period: { ...current.period, granularity: "week", label: "Nov 23 to 25" } }, null)).toBe("Nov 23 to 25 so far: 7 (3% of the week)");
    expect(soFarText(null, null)).toBeNull();
    expect(soFarText(undefined, null)).toBeNull();
  });

  test("a coverage hint only shows when some series have no value for the period", () => {
    expect(coverageText({ coverage: { used: 3, total: 6 } })).toBe("3 of 6 series");
    expect(coverageText({ coverage: { used: 6, total: 6 } })).toBeNull();
    expect(coverageText({ coverage: null })).toBeNull();
    expect(coverageText({})).toBeNull();
  });

  test("the page stays when it still exists and falls back to the first one", () => {
    const pages = [
      { id: "overview", title: "Overview", projectId: null, needs: 0 },
      { id: "alpha", title: "Alpha", projectId: "alpha", needs: 2 },
    ];
    expect(pageIdAfterChange(pages, "alpha")).toBe("alpha");
    expect(pageIdAfterChange(pages, "gone")).toBe("overview");
    expect(pageIdAfterChange(pages, null)).toBe("overview");
    expect(pageIdAfterChange([], "alpha")).toBeNull();
  });

  test("layout text round-trips and an invalid text says why", () => {
    const layout = { version: 1 as const, pages: [] };
    expect(parseLayoutText(layoutText(layout))).toEqual({ layout });
    expect(parseLayoutText("{ nope")).toMatchObject({ error: expect.stringContaining("not valid JSON") });
  });
});
