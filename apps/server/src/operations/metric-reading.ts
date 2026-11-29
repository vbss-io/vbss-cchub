import type { OverviewMetric } from "./overview.js";

export interface ReadingPeriod {
  from: string;
  to: string;
}

export interface MetricReading {
  value: number | null;
  period: ReadingPeriod | null;
  basis: string | null;
  previous: { value: number; period: ReadingPeriod } | null;
  delta: { kind: string; pct: number | null; abs: number | null; reason: string | null };
  completeness: string | null;
  partial: boolean;
  unknown: string | null;
}

export function latestIsUnknown(metric: OverviewMetric, reading: MetricReading): boolean {
  const latest = metric.latest;
  return latest !== null && latest.value === null && reading.period !== null && latest.to > reading.period.to;
}

export interface StoredReading {
  periodEnd: string | null;
  state: string;
}

export function readingIsStale(metric: OverviewMetric, reading: MetricReading, stored: StoredReading | null | undefined): boolean {
  if (latestIsUnknown(metric, reading)) return true;
  if (stored === null || stored === undefined) return false;
  return readingIsOlder(reading, stored.periodEnd) || (reading.value === null && stored.state !== "unknown");
}

export function readingIsOlder(reading: MetricReading, storedPeriodEnd: string | null): boolean {
  return storedPeriodEnd !== null && reading.period !== null && reading.period.to < storedPeriodEnd;
}

export function readingOf(metric: OverviewMetric): MetricReading {
  const average = metric.average;
  if (metric.kind === "daily" && average !== null && average.current.average !== null) {
    const previous = average.previous.average === null ? null : { value: average.previous.average, period: { from: average.previous.from, to: average.previous.to } };
    return {
      value: average.current.average,
      period: { from: average.current.from, to: average.current.to },
      basis: `average per day over the last ${average.windowDays} days`,
      previous,
      delta: metric.completeDelta,
      completeness: "complete",
      partial: false,
      unknown: null,
    };
  }
  const complete = metric.latestComplete;
  if (complete !== null && complete.value !== null) {
    const before = metric.previousComplete;
    return {
      value: complete.value,
      period: { from: complete.from, to: complete.to },
      basis: "latest complete period",
      previous: before !== null && before.value !== null ? { value: before.value, period: { from: before.from, to: before.to } } : null,
      delta: metric.completeDelta,
      completeness: complete.completeness,
      partial: false,
      unknown: null,
    };
  }
  const partial = metric.current?.point ?? null;
  if (partial !== null && partial.value !== null) {
    return {
      value: partial.value,
      period: { from: partial.from, to: partial.to },
      basis: "so far, the period is not complete",
      previous: null,
      delta: { kind: "unknown", pct: null, abs: null, reason: "the period is not complete yet" },
      completeness: partial.completeness,
      partial: true,
      unknown: null,
    };
  }
  return { value: null, period: null, basis: null, previous: null, delta: metric.completeDelta, completeness: null, partial: false, unknown: metric.missing?.detail ?? "no value is known" };
}
