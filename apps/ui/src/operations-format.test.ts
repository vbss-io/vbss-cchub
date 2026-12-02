import { describe, expect, test } from "vitest";
import {
  COLLECTION_STATUS_LABEL,
  COMPLETENESS_LABEL,
  deltaDirection,
  describeChange,
  describeDelta,
  dimensionChips,
  formatBytes,
  formatDelta,
  formatMetricValue,
  formatPointPeriod,
  isCollectSource,
  isCurrencyCode,
  MISSING_LABEL,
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

describe("units", () => {
  test("a count and a bare number get thousands separators and no unit word", () => {
    expect(formatMetricValue(1234567, "count")).toBe("1,234,567");
    expect(formatMetricValue(1234.5, "Count")).toBe("1,234.5");
    expect(formatMetricValue(1000, "number")).toBe("1,000");
    expect(formatMetricValue(0, "count")).toBe("0");
  });

  test("currency codes are formatted as money with separators", () => {
    expect(formatMetricValue(1234567.891, "BRL")).toBe("R$1,234,567.89");
    expect(formatMetricValue(0.5, "USD")).toBe("$0.50");
  });

  test("bytes become KB, MB, GB and TB with 1024 steps", () => {
    expect(formatMetricValue(0, "bytes")).toBe("0 B");
    expect(formatMetricValue(512, "bytes")).toBe("512 B");
    expect(formatMetricValue(1024, "bytes")).toBe("1 KB");
    expect(formatMetricValue(1536, "B")).toBe("1.5 KB");
    expect(formatMetricValue(5 * 1024 * 1024, "bytes")).toBe("5 MB");
    expect(formatMetricValue(3.25 * 1024 ** 3, "bytes")).toBe("3.25 GB");
    expect(formatMetricValue(2048 * 1024 ** 4, "bytes")).toBe("2,048 TB");
    expect(formatMetricValue(-2048, "bytes")).toBe("-2 KB");
    expect(formatBytes(1023)).toBe("1,023 B");
    expect(formatMetricValue(null, "bytes")).toBe("unknown");
  });

  test("milliseconds switch to seconds from one second", () => {
    expect(formatMetricValue(850, "ms")).toBe("850 ms");
    expect(formatMetricValue(999.5, "ms")).toBe("999.5 ms");
    expect(formatMetricValue(1000, "ms")).toBe("1 s");
    expect(formatMetricValue(12345, "MS")).toBe("12.35 s");
  });

  test("percent values keep their number and ratios are shown as percentages", () => {
    expect(formatMetricValue(99.5, "percent")).toBe("99.5%");
    expect(formatMetricValue(12, "pct")).toBe("12%");
    expect(formatMetricValue(0.5234, "ratio")).toBe("52.3%");
    expect(formatMetricValue(0, "ratio")).toBe("0%");
    expect(formatMetricValue(1, "ratio")).toBe("100%");
    expect(formatMetricValue(null, "ratio")).toBe("unknown");
  });

  test("a nonzero ratio or percent is never shown as zero", () => {
    expect(formatMetricValue(0.0004, "ratio")).toBe("0.04%");
    expect(formatMetricValue(0.00049, "ratio")).toBe("0.05%");
    expect(formatMetricValue(0.0005, "ratio")).toBe("0.05%");
    expect(formatMetricValue(0.000004, "ratio")).toBe("<0.01%");
    expect(formatMetricValue(-0.000004, "ratio")).toBe("-<0.01%");
    expect(formatMetricValue(0.05, "percent")).toBe("0.05%");
    expect(formatMetricValue(0.004, "%")).toBe("<0.01%");
    expect(formatMetricValue(0.001, "ratio")).toBe("0.1%");
    expect(formatMetricValue(0, "percent")).toBe("0%");
  });

  test("a tiny nonzero number keeps its significant digits", () => {
    expect(formatMetricValue(0.004, "count")).toBe("0.004");
    expect(formatMetricValue(0.0004, "")).toBe("0.0004");
    expect(formatMetricValue(0.004, "ms")).toBe("0.004 ms");
    expect(formatMetricValue(0.004, "points")).toBe("0.004 points");
    expect(formatMetricValue(0.01, "count")).toBe("0.01");
  });

  test("currency codes are matched without regard to case", () => {
    expect(formatMetricValue(1234.5, "usd")).toBe("$1,234.50");
    expect(formatMetricValue(10, " Eur ")).toBe("€10.00");
    expect(formatMetricValue(3, "req")).toBe("3 req");
  });

  test("other units follow the number", () => {
    expect(formatMetricValue(12, "days")).toBe("12 days");
    expect(formatMetricValue(1500, "checks")).toBe("1,500 checks");
  });
});

describe("delta views", () => {
  test("a percentage change carries its sign", () => {
    expect(describeDelta({ kind: "change", pct: 25, abs: 5, reason: null }, "count")).toEqual({ text: "+25%", direction: "up", reason: null });
    expect(describeDelta({ kind: "change", pct: -10, abs: -5, reason: null }, "count")).toEqual({ text: "-10%", direction: "down", reason: null });
  });

  test("a rise from zero shows the absolute change in the unit of the series", () => {
    expect(describeDelta({ kind: "from_zero", pct: null, abs: 12, reason: null }, "count")).toEqual({ text: "+12 from 0", direction: "up", reason: null });
    expect(describeDelta({ kind: "from_zero", pct: null, abs: 12.5, reason: null }, "USD")).toEqual({ text: "+$12.50 from 0", direction: "up", reason: null });
    expect(describeDelta({ kind: "from_zero", pct: null, abs: -3, reason: null }, "count")).toEqual({ text: "-3 from 0", direction: "down", reason: null });
    expect(describeDelta({ kind: "from_zero", pct: null, abs: 2048, reason: null }, "bytes")).toEqual({ text: "+2 KB from 0", direction: "up", reason: null });
  });

  test("a change with no usable percentage is unknown with a reason", () => {
    expect(describeDelta({ kind: "change", pct: null, abs: 3, reason: null }, "count")).toEqual({ text: "unknown", direction: "unknown", reason: "The change could not be computed." });
    expect(describeDelta({ kind: "change", pct: Number.POSITIVE_INFINITY, abs: 3, reason: null }, "count").reason).toBe("The change could not be computed.");
    expect(describeDelta({ kind: "change", pct: 0.0003, abs: 1, reason: null }, "count")).toEqual({ text: "+<0.1%", direction: "up", reason: null });
  });

  test("a tiny rise from zero keeps its digits", () => {
    expect(describeDelta({ kind: "from_zero", pct: null, abs: 0.004, reason: null }, "count").text).toBe("+0.004 from 0");
  });

  test("no change and unknown", () => {
    expect(describeDelta({ kind: "no_change", pct: 0, abs: 0, reason: null }, "count")).toEqual({ text: "No change", direction: "flat", reason: null });
    expect(describeDelta({ kind: "unknown", pct: null, abs: null, reason: "No complete period yet." }, "count")).toEqual({ text: "unknown", direction: "unknown", reason: "No complete period yet." });
    expect(describeDelta({ kind: "from_zero", pct: null, abs: null, reason: null }, "count")).toEqual({ text: "unknown", direction: "unknown", reason: null });
  });

  test("every missing-value code has a label", () => {
    expect(Object.keys(MISSING_LABEL).sort()).toEqual(["collection_failed", "never_collected", "no_pin_match", "no_points", "period_withheld", "source_not_ready", "unknown_by_source"]);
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
    expect(formatDelta(0.01)).toBe("+<0.1%");
    expect(formatDelta(-0.04)).toBe("-<0.1%");
    expect(formatDelta(0.049)).toBe("+<0.1%");
    expect(formatDelta(0.05)).toBe("+0.1%");
    expect(formatDelta(0.000001)).toBe("+<0.1%");
    expect(formatDelta(10)).toBe("+10%");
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
    expect(metricLabel("tls_days_to_expiry")).toBe("TLS days to expiry");
    expect(metricLabel("ai_cost")).toBe("AI cost");
    expect(metricLabel("api_p95_latency")).toBe("API P95 latency");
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
  test("only mcp and folder sources in collect mode are collectable", () => {
    expect(isCollectSource(collectSource())).toBe(true);
    expect(isCollectSource(source())).toBe(false);
    expect(isCollectSource(folderSource())).toBe(false);
    expect(isCollectSource(folderSource({ mode: "collect" }))).toBe(true);
    expect(isCollectSource(source({ id: "w", kind: "workspace", mode: "collect", config: { kind: "workspace", workspace: "pilot", mcpServers: [], excludePaths: [] } }))).toBe(false);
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
