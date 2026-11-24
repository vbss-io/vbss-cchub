import { afterEach, describe, expect, test, vi } from "vitest";
import {
  averagePeriodLabel,
  dimensionSuffix,
  dimensionTitle,
  formatMultiplier,
  humanMetricLabel,
  humanPeriod,
  LABEL_MAX,
  projectsSummary,
  readMetric,
  shortDelta,
  shortPercent,
  splitDimensions,
  truncateLabel,
} from "./operations-readable";
import { metric } from "./test-support/operations-fixtures";

const en = { locale: "en-US", timeZone: "UTC" };

const point = (from: string, to: string, value: number | null) => ({ from, to, value, completeness: "complete" as const });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("humanMetricLabel", () => {
  test("underscores and dashes become spaces in sentence case", () => {
    expect(humanMetricLabel("net_revenue")).toBe("Net revenue");
    expect(humanMetricLabel("page-views")).toBe("Page views");
    expect(humanMetricLabel("orders.paid")).toBe("Orders paid");
  });

  test("camel case is split", () => {
    expect(humanMetricLabel("openDecisions")).toBe("Open decisions");
  });

  test("known acronyms are upper-case", () => {
    expect(humanMetricLabel("tls_days_to_expiry")).toBe("TLS days to expiry");
    expect(humanMetricLabel("api_error_rate")).toBe("API error rate");
    expect(humanMetricLabel("ai_cost")).toBe("AI cost");
    expect(humanMetricLabel("cpu_vm_load")).toBe("CPU VM load");
    expect(humanMetricLabel("db_size_gb_used")).toBe("Db size GB used");
    expect(humanMetricLabel("url_checks")).toBe("URL checks");
  });

  test("a trailing unit word is dropped because the value already shows the unit", () => {
    expect(humanMetricLabel("latency_p50_ms")).toBe("Latency p50");
    expect(humanMetricLabel("uptime_pct")).toBe("Uptime");
    expect(humanMetricLabel("uptime_percent")).toBe("Uptime");
    expect(humanMetricLabel("arquivos_bytes")).toBe("Arquivos");
    expect(humanMetricLabel("cost_usd")).toBe("Cost");
    expect(humanMetricLabel("memory_mb")).toBe("Memory");
    expect(humanMetricLabel("disk_gb")).toBe("Disk");
    expect(humanMetricLabel("cache_kb")).toBe("Cache");
  });

  test("a unit word that is the whole label or sits in the middle stays", () => {
    expect(humanMetricLabel("bytes")).toBe("Bytes");
    expect(humanMetricLabel("bytes_sent_total")).toBe("Bytes sent total");
    expect(humanMetricLabel("ms_to_first_paint")).toBe("MS to first paint");
  });

  test("an empty name is returned as it came", () => {
    expect(humanMetricLabel("")).toBe("");
    expect(humanMetricLabel("__")).toBe("__");
  });
});

describe("humanPeriod", () => {
  test("a whole calendar month reads as month and year, with the bare month as the short form", () => {
    expect(humanPeriod("2026-10-01", "2026-10-31", en)).toEqual({ label: "Oct 2026", short: "Oct" });
    expect(humanPeriod("2026-02-01", "2026-02-28", en).label).toBe("Feb 2026");
  });

  test("a whole calendar year reads as the year alone", () => {
    expect(humanPeriod("2026-01-01", "2026-12-31", en)).toEqual({ label: "2026", short: "2026" });
    expect(humanPeriod("2026-01-01", "2026-11-30", en).label).toBe("Jan 1 - Nov 30");
  });

  test("a single day reads as month and day", () => {
    expect(humanPeriod("2026-11-21", "2026-11-21", en)).toEqual({ label: "Nov 21", short: "Nov 21" });
  });

  test("a range inside one month names the month once", () => {
    expect(humanPeriod("2026-11-15", "2026-11-21", en).label).toBe("Nov 15 - 21");
  });

  test("a range across months names both and across years adds the year", () => {
    expect(humanPeriod("2026-10-28", "2026-11-03", en).label).toBe("Oct 28 - Nov 3");
    expect(humanPeriod("2025-12-28", "2026-01-03", en).label).toBe("Dec 28, 2025 - Jan 3, 2026");
  });

  test("a partial month is a range, not a month", () => {
    expect(humanPeriod("2026-11-01", "2026-11-17", en).label).toBe("Nov 1 - 17");
  });

  test("a timestamp range of one day with an exclusive end is that single day", () => {
    expect(humanPeriod("2026-11-21T03:00:00.000Z", "2026-11-22T03:00:00.000Z", { locale: "en-US", timeZone: "America/Sao_Paulo" }).label).toBe("Nov 21");
  });

  test("a timestamp range of several days ends on the day before the exclusive end", () => {
    expect(humanPeriod("2026-11-15T00:00:00.000Z", "2026-11-22T00:00:00.000Z", en).label).toBe("Nov 15 - 21");
  });

  test("a month that starts at 03:00 UTC in Sao Paulo is that month", () => {
    const zone = { locale: "en-US", timeZone: "America/Sao_Paulo" };
    expect(humanPeriod("2026-10-01T03:00:00.000Z", "2026-11-01T03:00:00.000Z", zone)).toEqual({ label: "Oct 2026", short: "Oct" });
  });

  test("a timestamp month is a month", () => {
    expect(humanPeriod("2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z", en).label).toBe("Oct 2026");
  });

  test("a missing side is unknown and an unreadable one is shown as it came", () => {
    expect(humanPeriod(null, "2026-11-21", en)).toEqual({ label: "unknown", short: "unknown" });
    expect(humanPeriod("2026-11-21", null, en).label).toBe("unknown");
    expect(humanPeriod("soon", "later", en).label).toBe("soon to later");
    expect(humanPeriod("soon", "soon", en).label).toBe("soon");
  });

  test("the browser language is used when no locale is given, and English when it is unusable", () => {
    vi.stubGlobal("navigator", { language: "en-GB" });
    expect(humanPeriod("2026-11-21", "2026-11-21").label).toBe("21 Nov");
    vi.stubGlobal("navigator", { language: "" });
    expect(humanPeriod("2026-11-21", "2026-11-21").label).toMatch(/Nov/);
    vi.stubGlobal("navigator", { language: "not a locale!!" });
    expect(humanPeriod("2026-11-21", "2026-11-21").label).toBe("Nov 21");
  });

  test("the average window reads as the last N days", () => {
    expect(averagePeriodLabel(7)).toBe("last 7 days");
  });
});

describe("shortPercent and formatMultiplier", () => {
  test("ten percent and above round to a whole number, below that keep one decimal", () => {
    expect(shortPercent(12.4)).toBe("+12%");
    expect(shortPercent(-12.6)).toBe("-13%");
    expect(shortPercent(3)).toBe("+3%");
    expect(shortPercent(-3.04)).toBe("-3%");
    expect(shortPercent(3.46)).toBe("+3.5%");
  });

  test("zero reads as zero percent", () => {
    expect(shortPercent(0)).toBe("0%");
  });

  test("a change too small to show reads as less than 0.1 percent", () => {
    expect(shortPercent(0.04)).toBe("+<0.1%");
    expect(shortPercent(-0.04)).toBe("-<0.1%");
  });

  test("the multiplier starts at 999.5 percent so a rounded +1000% never shows", () => {
    expect(shortDelta({ kind: "change", pct: 999.4, abs: null, reason: null }, "count")?.text).toBe("+999%");
    expect(shortDelta({ kind: "change", pct: 999.5, abs: null, reason: null }, "count")?.text).toBe("x11");
    expect(shortDelta({ kind: "change", pct: 999.9, abs: null, reason: null }, "count")?.text).toBe("x11");
  });

  test("a decrease is always a percentage", () => {
    expect(shortDelta({ kind: "change", pct: -99.9, abs: -5, reason: null }, "count")).toEqual({ text: "-100%", direction: "down", title: null });
  });

  test("a multiplier has no decimal from x10 and one decimal below it", () => {
    expect(formatMultiplier(17_826.5)).toBe("x179");
    expect(formatMultiplier(1_100)).toBe("x12");
    expect(formatMultiplier(240)).toBe("x3.4");
    expect(formatMultiplier(200)).toBe("x3");
    expect(formatMultiplier(-50)).toBe("x0.5");
  });
});

describe("shortDelta", () => {
  test("a change is a signed rounded percentage with the comparison in the tooltip", () => {
    expect(shortDelta({ kind: "change", pct: 12.3, abs: 5, reason: null }, "count", "vs Sep")).toEqual({ text: "+12%", direction: "up", title: "vs Sep" });
    expect(shortDelta({ kind: "change", pct: -3, abs: -5, reason: null }, "count")).toEqual({ text: "-3%", direction: "down", title: null });
  });

  test("a change of zero is flat", () => {
    expect(shortDelta({ kind: "change", pct: 0, abs: 0, reason: null }, "count")?.direction).toBe("flat");
  });

  test("from 1000 percent the multiplier shows and the absolute change moves to the tooltip", () => {
    const view = shortDelta({ kind: "change", pct: 17_826.5, abs: 27_500_000, reason: null }, "bytes", "vs Sep");
    expect(view?.text).toBe("x179");
    expect(view?.direction).toBe("up");
    expect(view?.title).toBe("Change +26.23 MB (+17,826.5%) · vs Sep");
  });

  test("a huge change with no absolute value falls back to the percentage in the tooltip", () => {
    expect(shortDelta({ kind: "change", pct: 5_000, abs: null, reason: null }, "count")?.title).toBe("Change +5,000%");
  });

  test("a change without a finite percentage shows nothing", () => {
    expect(shortDelta({ kind: "change", pct: null, abs: null, reason: null }, "count")).toBeNull();
    expect(shortDelta({ kind: "change", pct: Number.NaN, abs: null, reason: null }, "count")).toBeNull();
  });

  test("a rise from zero reads new and the tooltip says from where to where", () => {
    expect(shortDelta({ kind: "from_zero", pct: null, abs: 12, reason: null }, "count", "vs Sep")).toEqual({ text: "new", direction: "up", title: "From 0 to 12 · vs Sep" });
    expect(shortDelta({ kind: "from_zero", pct: null, abs: null, reason: null }, "count")).toEqual({ text: "new", direction: "up", title: "From 0" });
    expect(shortDelta({ kind: "from_zero", pct: null, abs: -4, reason: null }, "count")?.direction).toBe("down");
  });

  test("no change reads no change and an unknown delta shows nothing", () => {
    expect(shortDelta({ kind: "no_change", pct: 0, abs: 0, reason: null }, "count")).toEqual({ text: "no change", direction: "flat", title: null });
    expect(shortDelta({ kind: "unknown", pct: null, abs: null, reason: "Only one complete period so far." }, "count")).toBeNull();
  });
});

describe("readMetric", () => {
  test("a periodic number reads its latest complete period against the one before", () => {
    const reading = readMetric(metric(), en);
    expect(reading.value).toBe(1000);
    expect(reading.period).toBe("Oct 2026");
    expect(reading.delta?.text).toBe("+25%");
    expect(reading.delta?.title).toBe("vs Sep");
    expect(reading.firstPeriod).toBe(false);
    expect(reading.partial).toBe(false);
  });

  test("a periodic number with no earlier complete period is a first period", () => {
    const reading = readMetric(metric({ previousComplete: null, completeDelta: { kind: "unknown", pct: null, abs: null, reason: "Only one complete period so far." } }), en);
    expect(reading.firstPeriod).toBe(true);
    expect(reading.delta).toBeNull();
  });

  test("a daily number reads its 7-day average against the 7 days before", () => {
    const daily = metric({
      kind: "daily",
      latestComplete: point("2026-11-14", "2026-11-14", 30),
      average: {
        windowDays: 7,
        minKnown: 4,
        current: { from: "2026-11-08", to: "2026-11-14", known: 7, average: 21.5 },
        previous: { from: "2026-11-01", to: "2026-11-07", known: 7, average: 10 },
      },
    });
    const reading = readMetric(daily, en);
    expect(reading.value).toBe(21.5);
    expect(reading.period).toBe("last 7 days");
    expect(reading.delta?.title).toBe("vs previous 7 days");
    expect(reading.firstPeriod).toBe(false);
  });

  test("a daily number with no earlier average window is a first period", () => {
    const daily = metric({
      kind: "daily",
      completeDelta: { kind: "unknown", pct: null, abs: null, reason: "Not enough history." },
      average: {
        windowDays: 7,
        minKnown: 4,
        current: { from: "2026-11-08", to: "2026-11-14", known: 7, average: 21.5 },
        previous: { from: "2026-11-01", to: "2026-11-07", known: 1, average: null },
      },
    });
    expect(readMetric(daily, en).firstPeriod).toBe(true);
  });

  test("a daily number whose average is unknown falls back to its last complete day", () => {
    const daily = metric({
      kind: "daily",
      latestComplete: point("2026-11-14", "2026-11-14", 30),
      previousComplete: point("2026-11-13", "2026-11-13", 28),
      completeDelta: { kind: "unknown", pct: null, abs: null, reason: "Not enough history." },
      average: {
        windowDays: 7,
        minKnown: 4,
        current: { from: "2026-11-08", to: "2026-11-14", known: 2, average: null },
        previous: { from: "2026-11-01", to: "2026-11-07", known: 7, average: 10 },
      },
    });
    const reading = readMetric(daily, en);
    expect(reading.value).toBe(30);
    expect(reading.period).toBe("Nov 14");
  });

  test("with no complete period the open one is shown as partial with no change", () => {
    const reading = readMetric(metric({ latestComplete: null, previousComplete: null }), en);
    expect(reading.value).toBe(1250.5);
    expect(reading.period).toBe("Nov 1 - 17");
    expect(reading.partial).toBe(true);
    expect(reading.delta).toBeNull();
    expect(reading.firstPeriod).toBe(false);
  });

  test("with no value anywhere there is nothing to show", () => {
    expect(readMetric(metric({ latestComplete: null, previousComplete: null, current: null }), en)).toEqual({ value: null, period: "", delta: null, firstPeriod: false, partial: false });
    expect(readMetric(metric({ latestComplete: point("2026-10-01", "2026-10-31", null), current: null }), en).value).toBeNull();
  });
});

describe("dimensions", () => {
  const rows = (...dimensions: Record<string, string>[]) => dimensions.map((item) => metric({ dimensions: item }));

  test("a suffix lists the values of the dimensions except the project", () => {
    expect(dimensionSuffix({ project: "p1", status: "failed", kind: "emails" })).toBe("emails, failed");
    expect(dimensionSuffix({ project: "p1" })).toBe("");
    expect(dimensionTitle({ project: "p1", status: "failed" })).toBe("Status: failed");
  });

  test("a dimension every row shares goes to the common list and the rest become suffixes", () => {
    const split = splitDimensions(rows({ target: "api", kind: "emails" }, { target: "api", kind: "failed" }));
    expect(split.common).toEqual(["Target: api"]);
    expect(split.suffixes).toEqual(["emails", "failed"]);
  });

  test("a single row shares everything with itself", () => {
    const split = splitDimensions(rows({ target: "api", project: "p1" }));
    expect(split.common).toEqual(["Target: api"]);
    expect(split.suffixes).toEqual([""]);
  });

  test("a key with the same value on every row but missing on one is not common", () => {
    const split = splitDimensions(rows({ target: "api" }, {}));
    expect(split.common).toEqual([]);
    expect(split.suffixes).toEqual(["api", ""]);
  });

  test("no rows give nothing", () => {
    expect(splitDimensions([])).toEqual({ common: [], suffixes: [] });
  });
});

describe("projectsSummary and truncateLabel", () => {
  test("up to three projects are named in full", () => {
    expect(projectsSummary(["A", "B", "C"])).toEqual({ text: "A, B, C", title: null });
    expect(projectsSummary([])).toEqual({ text: "", title: null });
  });

  test("more than three become a count with the full list for the title", () => {
    expect(projectsSummary(["A", "B", "C", "D"])).toEqual({ text: "4 projects", title: "A, B, C, D" });
    expect(projectsSummary(["A", "B"], 1)).toEqual({ text: "2 projects", title: "A, B" });
  });

  test("a label over forty characters is cut with an ellipsis and a short one is kept", () => {
    expect(LABEL_MAX).toBe(40);
    expect(truncateLabel("short")).toBe("short");
    const cut = truncateLabel("x".repeat(60));
    expect(cut).toBe(`${"x".repeat(39)}…`);
    expect(cut).toHaveLength(40);
    expect(truncateLabel("y".repeat(40))).toBe("y".repeat(40));
  });
});
