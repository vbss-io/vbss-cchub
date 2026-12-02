import type { Tone } from "./operations-model";
import type { OpsChangeItem, OpsChangeSummary, OpsCollectionStatus, OpsCompleteness, OpsMetricDelta, OpsMissingCode, OpsSource } from "./operations-types";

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

const currencyFormats = new Map<string, Intl.NumberFormat>();

const currencyFormat = (code: string): Intl.NumberFormat => {
  let found = currencyFormats.get(code);
  if (found === undefined) {
    found = new Intl.NumberFormat("en-US", { style: "currency", currency: code });
    currencyFormats.set(code, found);
  }
  return found;
};

export function isCurrencyCode(unit: string): boolean {
  return /^[A-Z]{3}$/.test(unit) && (CURRENCIES === null || CURRENCIES.has(unit));
}

const ratioFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

const BYTE_STEPS = ["B", "KB", "MB", "GB", "TB"] as const;

const BYTE_BASE = 1024;

const MS_PER_SECOND = 1000;

const PLAIN_UNITS: ReadonlySet<string> = new Set(["count", "number"]);

const BYTE_UNITS: ReadonlySet<string> = new Set(["bytes", "byte", "b"]);

const PERCENT_UNITS: ReadonlySet<string> = new Set(["%", "percent", "pct"]);

const significantFormat = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2 });

const preciseFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const PRECISE_BELOW = 0.1;

const TINY_BELOW = 0.01;

function plainNumber(value: number): string {
  const text = numberFormat.format(value);
  return value !== 0 && Number(text.replace(/,/g, "")) === 0 ? significantFormat.format(value) : text;
}

function percentText(percent: number, format: Intl.NumberFormat): string {
  const size = Math.abs(percent);
  if (percent === 0) return "0%";
  if (size < TINY_BELOW) return `${percent < 0 ? "-" : ""}<${TINY_BELOW}%`;
  return `${(size < PRECISE_BELOW ? preciseFormat : format).format(percent)}%`;
}

export function formatBytes(value: number): string {
  let size = Math.abs(value);
  let step = 0;
  while (size >= BYTE_BASE && step < BYTE_STEPS.length - 1) {
    size /= BYTE_BASE;
    step += 1;
  }
  return `${value < 0 ? "-" : ""}${numberFormat.format(size)} ${BYTE_STEPS[step]}`;
}

export function formatMetricValue(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return UNKNOWN;
  const trimmed = unit.trim();
  const key = trimmed.toLowerCase();
  const code = trimmed.toUpperCase();
  if (trimmed.length === 0 || PLAIN_UNITS.has(key)) return plainNumber(value);
  if (isCurrencyCode(code)) return currencyFormat(code).format(value);
  if (PERCENT_UNITS.has(key)) return percentText(value, numberFormat);
  if (key === "ratio") return percentText(value * 100, ratioFormat);
  if (BYTE_UNITS.has(key)) return formatBytes(value);
  if (key === "ms") return Math.abs(value) >= MS_PER_SECOND ? `${numberFormat.format(value / MS_PER_SECOND)} s` : `${plainNumber(value)} ms`;
  return `${plainNumber(value)} ${trimmed}`;
}

const roundedDelta = (pct: number): number => Math.round(pct * 10) / 10;

export function formatDelta(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return UNKNOWN;
  if (pct === 0) return "0%";
  const rounded = roundedDelta(pct);
  if (rounded === 0) return `${pct > 0 ? "+" : "-"}<0.1%`;
  return `${rounded > 0 ? "+" : "-"}${deltaFormat.format(Math.abs(rounded))}%`;
}

export function deltaDirection(pct: number | null): "up" | "down" | "flat" | "unknown" {
  if (pct === null || !Number.isFinite(pct)) return "unknown";
  return pct > 0 ? "up" : pct < 0 ? "down" : "flat";
}

export interface DeltaView {
  text: string;
  direction: "up" | "down" | "flat" | "unknown";
  reason: string | null;
}

export function describeDelta(delta: OpsMetricDelta, unit: string): DeltaView {
  if (delta.kind === "change") {
    if (delta.pct === null || !Number.isFinite(delta.pct)) return { text: UNKNOWN, direction: "unknown", reason: "The change could not be computed." };
    return { text: formatDelta(delta.pct), direction: deltaDirection(delta.pct), reason: null };
  }
  if (delta.kind === "no_change") return { text: "No change", direction: "flat", reason: null };
  if (delta.kind === "from_zero" && delta.abs !== null && Number.isFinite(delta.abs)) {
    return { text: `${delta.abs > 0 ? "+" : "-"}${formatMetricValue(Math.abs(delta.abs), unit)} from 0`, direction: delta.abs > 0 ? "up" : "down", reason: null };
  }
  return { text: UNKNOWN, direction: "unknown", reason: delta.reason };
}

export const MISSING_LABEL: Readonly<Record<OpsMissingCode, string>> = {
  source_not_ready: "Source not ready",
  never_collected: "Never collected",
  collection_failed: "Collection failed",
  unknown_by_source: "Unknown at the source",
  period_withheld: "Period withheld or partial",
  no_points: "No data points",
  no_pin_match: "No matching data",
};

const LABEL_ACRONYMS: ReadonlySet<string> = new Set(["tls", "ci", "ai", "mrr", "api", "cpu", "url", "p50", "p95", "arr", "ssl", "dns", "http", "https", "sql", "sdk", "ui", "ux", "id", "ip", "gpu", "ram", "seo", "roi", "kpi", "vm"]);

export function metricLabel(metric: string): string {
  const spaced = metric
    .replace(/[_.-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .split(" ")
    .map((word) => (LABEL_ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : word))
    .join(" ");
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

export const isCollectSource = (source: OpsSource): boolean => (source.kind === "mcp" || source.kind === "path") && source.mode === "collect";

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
