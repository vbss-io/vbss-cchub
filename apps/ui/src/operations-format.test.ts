import { describe, expect, test } from "vitest";
import {
  COLLECTION_STATUS_LABEL,
  COMPLETENESS_LABEL,
  deltaDirection,
  describeChange,
  dimensionChips,
  formatDelta,
  formatMetricValue,
  formatPointPeriod,
  isCollectSource,
  isCurrencyCode,
  metricLabel,
  periodText,
  summarizeChanges,
} from "./operations-format";
import { collectionRun, collectSource, folderSource, source } from "./test-support/operations-fixtures";

describe("metric values", () => {
  test("unknown or non-finite values are never shown as zero", () => {
    expect(formatMetricValue(null, "USD")).toBe("unknown");
    expect(formatMetricValue(Number.NaN, "")).toBe("unknown");
    expect(formatMetricValue(Number.POSITIVE_INFINITY, "x")).toBe("unknown");
  });

  test("a real zero is shown as zero", () => {
    expect(formatMetricValue(0, "USD")).toBe("$0.00");
    expect(formatMetricValue(0, "")).toBe("0");
  });

  test("currency codes format as money, other units follow the number", () => {
    expect(formatMetricValue(1250.5, "USD")).toBe("$1,250.50");
    expect(formatMetricValue(-3, "EUR")).toBe("-€3.00");
    expect(formatMetricValue(1234.567, "visits")).toBe("1,234.57 visits");
    expect(formatMetricValue(12.5, "%")).toBe("12.5%");
    expect(formatMetricValue(42, " ")).toBe("42");
    expect(formatMetricValue(7, "REQ")).toBe("7 REQ");
  });

  test("currency detection needs a real three letter code", () => {
    expect(isCurrencyCode("USD")).toBe(true);
    expect(isCurrencyCode("usd")).toBe(false);
    expect(isCurrencyCode("US")).toBe(false);
    expect(isCurrencyCode("REQ")).toBe(false);
  });
});

describe("deltas", () => {
  test("carry a sign and one decimal", () => {
    expect(formatDelta(25.05)).toBe("+25.1%");
    expect(formatDelta(-3.24)).toBe("-3.2%");
    expect(formatDelta(1200)).toBe("+1,200%");
  });

  test("zero and unknown", () => {
    expect(formatDelta(0)).toBe("0%");
    expect(formatDelta(0.01)).toBe("0%");
    expect(formatDelta(null)).toBe("unknown");
    expect(formatDelta(Number.NaN)).toBe("unknown");
  });

  test("direction", () => {
    expect(deltaDirection(5)).toBe("up");
    expect(deltaDirection(-5)).toBe("down");
    expect(deltaDirection(0)).toBe("flat");
    expect(deltaDirection(null)).toBe("unknown");
    expect(deltaDirection(Number.NaN)).toBe("unknown");
  });
});

describe("labels", () => {
  test("metric names become readable", () => {
    expect(metricLabel("net_revenue")).toBe("Net revenue");
    expect(metricLabel("page.views-total")).toBe("Page views total");
    expect(metricLabel("activeUsers")).toBe("Active Users");
    expect(metricLabel("___")).toBe("___");
    expect(metricLabel("cost")).toBe("Cost");
  });

  test("dimensions are sorted, labelled and can hide the project", () => {
    expect(dimensionChips({ project: "p1", channel: "web", region: "east" }, ["project"])).toEqual(["Channel: web", "Region: east"]);
    expect(dimensionChips({ b: "2", a: "1" })).toEqual(["A: 1", "B: 2"]);
    expect(dimensionChips({})).toEqual([]);
  });

  test("periods", () => {
    expect(formatPointPeriod("2026-11-01", "2026-11-17")).toBe("2026-11-01 to 2026-11-17");
    expect(formatPointPeriod("2026-11-01", "2026-11-01")).toBe("2026-11-01");
    expect(periodText(null, "2026-11-01")).toBe("unknown");
    expect(periodText("2026-11-01", null)).toBe("unknown");
    expect(periodText("2026-11-01", "2026-11-30")).toBe("2026-11-01 to 2026-11-30");
  });

  test("friendly status wording", () => {
    expect(COMPLETENESS_LABEL).toEqual({ complete: "Complete", partial: "Partial", unknown: "Completeness unknown" });
    expect(COLLECTION_STATUS_LABEL).toEqual({ ok: "New data", unchanged: "No change", failed: "Failed" });
  });
});

describe("collect sources and change summaries", () => {
  test("only mcp sources in collect mode are collectable", () => {
    expect(isCollectSource(collectSource())).toBe(true);
    expect(isCollectSource(source())).toBe(false);
    expect(isCollectSource(folderSource())).toBe(false);
    expect(isCollectSource(folderSource({ mode: "collect" }))).toBe(false);
  });

  test("summaries list the kinds that happened", () => {
    expect(summarizeChanges(null)).toBe("No change summary");
    expect(summarizeChanges({ newPoints: 0, removedPoints: 0, changedValues: 0, total: 0, items: [], truncated: false })).toBe("No changes");
    expect(summarizeChanges({ newPoints: 2, removedPoints: 1, changedValues: 3, total: 6, items: [], truncated: false })).toBe("2 new, 1 removed, 3 changed");
    expect(summarizeChanges({ newPoints: 0, removedPoints: 0, changedValues: 0, total: 4, items: [], truncated: true })).toBe("4 changes");
  });

  test("a change reads as a sentence with units, signs and unknowns", () => {
    const [created, changed] = collectionRun().changes?.items ?? [];
    expect(describeChange(created)).toBe("New: Net revenue - Channel: web, 2026-11-01 to 2026-11-17, unknown to $1,250.50");
    expect(describeChange(changed)).toBe("Changed: Visits, 2026-10-01 to 2026-10-31, 100 to 120 (+20%)");
    expect(describeChange({ ...changed, kind: "removed", current: null, deltaPct: null })).toBe("Removed: Visits, 2026-10-01 to 2026-10-31, 100 to unknown");
  });
});
