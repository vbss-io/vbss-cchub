import type { Tone } from "./operations-model";
import type { OpsChangeItem, OpsChangeSummary, OpsCollectionStatus, OpsCompleteness, OpsSource } from "./operations-types";

export const UNKNOWN = "unknown";

export const COMPLETENESS_LABEL: Readonly<Record<OpsCompleteness, string>> = {
  complete: "Complete",
  partial: "Partial",
  unknown: "Completeness unknown",
};

export const COMPLETENESS_TONE: Readonly<Record<OpsCompleteness, Tone>> = {
  complete: "go",
  partial: "pend",
  unknown: "muted",
};

export const COLLECTION_STATUS_LABEL: Readonly<Record<OpsCollectionStatus, string>> = {
  ok: "New data",
  unchanged: "No change",
  failed: "Failed",
};

export const COLLECTION_STATUS_TONE: Readonly<Record<OpsCollectionStatus, Tone>> = {
  ok: "go",
  unchanged: "muted",
  failed: "hold",
};

const CHANGE_KIND_LABEL: Readonly<Record<OpsChangeItem["kind"], string>> = {
  new: "New",
  removed: "Removed",
  changed: "Changed",
};

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const deltaFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

const currencyCodes = (): ReadonlySet<string> | null => {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  return typeof supported === "function" ? new Set(supported("currency")) : null;
};

const CURRENCIES = currencyCodes();

export function isCurrencyCode(unit: string): boolean {
  return /^[A-Z]{3}$/.test(unit) && (CURRENCIES === null || CURRENCIES.has(unit));
}

export function formatMetricValue(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return UNKNOWN;
  const trimmed = unit.trim();
  if (trimmed.length === 0) return numberFormat.format(value);
  if (isCurrencyCode(trimmed)) return new Intl.NumberFormat("en-US", { style: "currency", currency: trimmed }).format(value);
  if (trimmed === "%") return `${numberFormat.format(value)}%`;
  return `${numberFormat.format(value)} ${trimmed}`;
}

const roundedDelta = (pct: number): number => Math.round(pct * 10) / 10;

export function formatDelta(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return UNKNOWN;
  const rounded = roundedDelta(pct);
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : "-"}${deltaFormat.format(Math.abs(rounded))}%`;
}

export function deltaDirection(pct: number | null): "up" | "down" | "flat" | "unknown" {
  if (pct === null || !Number.isFinite(pct)) return "unknown";
  const rounded = roundedDelta(pct);
  return rounded > 0 ? "up" : rounded < 0 ? "down" : "flat";
}

export function metricLabel(metric: string): string {
  const spaced = metric
    .replace(/[_.-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
  return spaced.length === 0 ? metric : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function dimensionChips(dimensions: Record<string, string>, hide: readonly string[] = []): string[] {
  return Object.entries(dimensions)
    .filter(([key]) => !hide.includes(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${metricLabel(key)}: ${value}`);
}

export const formatPointPeriod = (from: string, to: string): string => (from === to ? from : `${from} to ${to}`);

export const periodText = (from: string | null, to: string | null): string => (from === null || to === null ? UNKNOWN : formatPointPeriod(from, to));

export const isCollectSource = (source: OpsSource): boolean => source.kind === "mcp" && source.mode === "collect";

export function summarizeChanges(changes: OpsChangeSummary | null): string {
  if (changes === null) return "No change summary";
  if (changes.total === 0) return "No changes";
  const parts = [
    changes.newPoints > 0 ? `${changes.newPoints} new` : null,
    changes.removedPoints > 0 ? `${changes.removedPoints} removed` : null,
    changes.changedValues > 0 ? `${changes.changedValues} changed` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(", ") : `${changes.total} changes`;
}

export function describeChange(item: OpsChangeItem): string {
  const where = [metricLabel(item.metric), ...dimensionChips(item.dimensions)].join(" - ");
  const before = formatMetricValue(item.previous, item.unit);
  const after = formatMetricValue(item.current, item.unit);
  const delta = item.deltaPct === null ? "" : ` (${formatDelta(item.deltaPct)})`;
  return `${CHANGE_KIND_LABEL[item.kind]}: ${where}, ${formatPointPeriod(item.from, item.to)}, ${before} to ${after}${delta}`;
}
