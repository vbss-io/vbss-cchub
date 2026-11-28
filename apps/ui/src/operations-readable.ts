import { formatDelta, formatMetricValue, UNKNOWN } from "./operations-format";
import type { OpsMetricDelta, OpsOverviewMetric } from "./operations-types";

const ACRONYMS: ReadonlySet<string> = new Set(["tls", "api", "ms", "ai", "url", "cpu", "vm", "mb", "gb"]);

const UNIT_WORDS: ReadonlySet<string> = new Set(["ms", "pct", "percent", "bytes", "byte", "kb", "mb", "gb", "tb", "usd", "brl", "eur"]);

export function humanMetricLabel(metric: string): string {
  const words = metric
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
  if (words.length === 0) return metric;
  const last = words[words.length - 1] ?? "";
  const kept = words.length > 1 && UNIT_WORDS.has(last) ? words.slice(0, -1) : words;
  return kept
    .map((word, index) => (ACRONYMS.has(word) ? word.toUpperCase() : index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
}

export interface PeriodOptions {
  timeZone?: string;
}

export interface HumanPeriod {
  label: string;
  short: string;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const LOCALE = "en-US";

const formatter = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => new Intl.DateTimeFormat(LOCALE, options);

interface Formatters {
  parts: Intl.DateTimeFormat;
  monthDay: Intl.DateTimeFormat;
  monthYear: Intl.DateTimeFormat;
  monthOnly: Intl.DateTimeFormat;
  yearOnly: Intl.DateTimeFormat;
  dayOnly: Intl.DateTimeFormat;
  full: Intl.DateTimeFormat;
}

const formattersByZone = new Map<string, Formatters>();

function formattersFor(timeZone: string | undefined): Formatters {
  const key = timeZone ?? "";
  let found = formattersByZone.get(key);
  if (found === undefined) {
    found = {
      parts: formatter({ timeZone, year: "numeric", month: "numeric", day: "numeric" }),
      monthDay: formatter({ timeZone, month: "short", day: "numeric" }),
      monthYear: formatter({ timeZone, month: "short", year: "numeric" }),
      monthOnly: formatter({ timeZone, month: "short" }),
      yearOnly: formatter({ timeZone, year: "numeric" }),
      dayOnly: formatter({ timeZone, day: "numeric" }),
      full: formatter({ timeZone, month: "short", day: "numeric", year: "numeric" }),
    };
    formattersByZone.set(key, found);
  }
  return found;
}

interface Day {
  year: number;
  month: number;
  day: number;
  at: Date;
}

function dayOf(instant: Date, timeZone: string | undefined): Day {
  const parts = formattersFor(timeZone).parts.formatToParts(instant);
  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: read("year"), month: read("month"), day: read("day"), at: instant };
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

const PERIOD_CACHE_MAX = 4000;

const periodCache = new Map<string, HumanPeriod>();

export function humanPeriod(from: string | null, to: string | null, options: PeriodOptions = {}): HumanPeriod {
  if (from === null || to === null) return { label: UNKNOWN, short: UNKNOWN };
  const key = `${from}|${to}|${options.timeZone ?? ""}`;
  const known = periodCache.get(key);
  if (known !== undefined) return known;
  const made = describePeriod(from, to, options);
  if (periodCache.size >= PERIOD_CACHE_MAX) periodCache.clear();
  periodCache.set(key, made);
  return made;
}

function describePeriod(from: string, to: string, options: PeriodOptions): HumanPeriod {
  const fromDate = new Date(DATE_ONLY.test(from) ? `${from}T00:00:00Z` : from);
  const toDate = new Date(DATE_ONLY.test(to) ? `${to}T00:00:00Z` : to);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    const raw = from === to ? from : `${from} to ${to}`;
    return { label: raw, short: raw };
  }
  const dateOnly = DATE_ONLY.test(from) && DATE_ONLY.test(to);
  const timeZone = dateOnly ? "UTC" : options.timeZone;
  const start = dayOf(fromDate, timeZone);
  const exclusiveEnd = !dateOnly && toDate.getTime() > fromDate.getTime();
  const end = dayOf(exclusiveEnd ? new Date(toDate.getTime() - 1) : toDate, timeZone);
  const { monthDay, monthYear, monthOnly, yearOnly, dayOnly, full } = formattersFor(timeZone);
  const sameMonth = start.year === end.year && start.month === end.month;
  if (start.year === end.year && start.month === 1 && start.day === 1 && end.month === 12 && end.day === 31) {
    const label = yearOnly.format(start.at);
    return { label, short: label };
  }
  if (sameMonth && start.day === 1 && end.day === daysInMonth(end.year, end.month)) {
    return { label: monthYear.format(start.at), short: monthOnly.format(start.at) };
  }
  if (sameMonth && start.day === end.day) {
    const label = monthDay.format(start.at);
    return { label, short: label };
  }
  if (start.year !== end.year) {
    const label = `${full.format(start.at)} - ${full.format(end.at)}`;
    return { label, short: label };
  }
  const label = sameMonth ? `${monthDay.format(start.at)} - ${dayOnly.format(end.at)}` : `${monthDay.format(start.at)} - ${monthDay.format(end.at)}`;
  return { label, short: label };
}

export const averagePeriodLabel = (days: number): string => `last ${days} days`;

export interface ShortDelta {
  text: string;
  direction: "up" | "down" | "flat";
  title: string | null;
}

export const MULTIPLIER_FROM_PCT = 999.5;

const TEN = 10;

export function formatMultiplier(pct: number): string {
  const ratio = Math.abs(1 + pct / 100);
  const rounded = ratio < TEN ? Math.round(ratio * TEN) / TEN : Math.round(ratio);
  return `x${rounded}`;
}

export function shortPercent(pct: number): string {
  if (pct === 0) return "0%";
  const sign = pct < 0 ? "-" : "+";
  const size = Math.abs(pct);
  if (size >= TEN) return `${sign}${Math.round(size)}%`;
  const rounded = Math.round(size * TEN) / TEN;
  return rounded === 0 ? `${sign}<0.1%` : `${sign}${rounded}%`;
}

const joinTitle = (parts: readonly (string | null)[]): string | null => {
  const kept = parts.filter((part): part is string => part !== null);
  return kept.length === 0 ? null : kept.join(" · ");
};

const signedValue = (abs: number, unit: string): string => `${abs < 0 ? "-" : "+"}${formatMetricValue(Math.abs(abs), unit)}`;

export function shortDelta(delta: OpsMetricDelta, unit: string, note: string | null = null): ShortDelta | null {
  if (delta.kind === "change") {
    const pct = delta.pct;
    if (pct === null || !Number.isFinite(pct)) return null;
    const direction = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
    if (pct >= MULTIPLIER_FROM_PCT) {
      const absolute = delta.abs !== null && Number.isFinite(delta.abs) ? `Change ${signedValue(delta.abs, unit)} (${formatDelta(pct)})` : `Change ${formatDelta(pct)}`;
      return { text: formatMultiplier(pct), direction, title: joinTitle([absolute, note]) };
    }
    return { text: shortPercent(pct), direction, title: note };
  }
  if (delta.kind === "no_change") return { text: "no change", direction: "flat", title: note };
  if (delta.kind === "from_zero") {
    const abs = delta.abs !== null && Number.isFinite(delta.abs) ? delta.abs : null;
    return { text: "new", direction: abs !== null && abs < 0 ? "down" : "up", title: joinTitle([abs === null ? "From 0" : `From 0 to ${formatMetricValue(Math.abs(abs), unit)}`, note]) };
  }
  return null;
}

export interface MetricReading {
  value: number | null;
  period: string;
  delta: ShortDelta | null;
  firstPeriod: boolean;
  partial: boolean;
}

export function readMetric(metric: OpsOverviewMetric, options: PeriodOptions = {}): MetricReading {
  const average = metric.average;
  if (metric.kind === "daily" && average !== null && average.current.average !== null) {
    const note = `vs previous ${average.windowDays} days`;
    return {
      value: average.current.average,
      period: averagePeriodLabel(average.windowDays),
      delta: shortDelta(metric.completeDelta, metric.unit, note),
      firstPeriod: average.previous.average === null,
      partial: false,
    };
  }
  const complete = metric.latestComplete;
  if (complete !== null && complete.value !== null) {
    const previous = metric.previousComplete;
    const note = previous === null ? null : `vs ${humanPeriod(previous.from, previous.to, options).short}`;
    return {
      value: complete.value,
      period: humanPeriod(complete.from, complete.to, options).label,
      delta: shortDelta(metric.completeDelta, metric.unit, note),
      firstPeriod: previous === null,
      partial: false,
    };
  }
  const partial = metric.current?.point ?? null;
  if (partial !== null && partial.value !== null) {
    return { value: partial.value, period: humanPeriod(partial.from, partial.to, options).label, delta: null, firstPeriod: false, partial: true };
  }
  return { value: null, period: "", delta: null, firstPeriod: false, partial: false };
}

const sortedEntries = (dimensions: Record<string, string>, hide: readonly string[]): [string, string][] =>
  Object.entries(dimensions)
    .filter(([key]) => !hide.includes(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

export const dimensionSuffix = (dimensions: Record<string, string>, hide: readonly string[] = ["project"]): string =>
  sortedEntries(dimensions, hide)
    .map(([, value]) => value)
    .join(", ");

export const dimensionTitle = (dimensions: Record<string, string>, hide: readonly string[] = ["project"]): string =>
  sortedEntries(dimensions, hide)
    .map(([key, value]) => `${humanMetricLabel(key)}: ${value}`)
    .join(", ");

export interface DimensionSplit {
  common: string[];
  suffixes: string[];
}

export function splitDimensions(metrics: readonly OpsOverviewMetric[], hide: readonly string[] = ["project"]): DimensionSplit {
  const first = metrics[0];
  if (first === undefined) return { common: [], suffixes: [] };
  const shared = new Set(sortedEntries(first.dimensions, hide).filter(([key, value]) => metrics.every((metric) => metric.dimensions[key] === value)).map(([key]) => key));
  const common = sortedEntries(first.dimensions, hide)
    .filter(([key]) => shared.has(key))
    .map(([key, value]) => `${humanMetricLabel(key)}: ${value}`);
  const suffixes = metrics.map((metric) =>
    sortedEntries(metric.dimensions, hide)
      .filter(([key]) => !shared.has(key))
      .map(([, value]) => value)
      .join(", "),
  );
  return { common, suffixes };
}

export interface ProjectsSummary {
  text: string;
  title: string | null;
}

export const PROJECTS_LISTED = 3;

export function projectsSummary(names: readonly string[], limit: number = PROJECTS_LISTED): ProjectsSummary {
  if (names.length <= limit) return { text: names.join(", "), title: null };
  return { text: `${names.length} projects`, title: names.join(", ") };
}

export const LABEL_MAX = 40;

export const truncateLabel = (text: string, max: number = LABEL_MAX): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
