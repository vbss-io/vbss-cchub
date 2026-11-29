export const UNKNOWN_VALUE = "unknown";

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const ratioFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const significantFormat = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2 });
const preciseFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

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

export const isCurrencyCode = (unit: string): boolean => /^[A-Z]{3}$/.test(unit) && (CURRENCIES === null || CURRENCIES.has(unit));

const BYTE_STEPS = ["B", "KB", "MB", "GB", "TB"] as const;
const BYTE_BASE = 1024;
const MS_PER_SECOND = 1000;
const PLAIN_UNITS: ReadonlySet<string> = new Set(["count", "number"]);
const BYTE_UNITS: ReadonlySet<string> = new Set(["bytes", "byte", "b"]);
const PERCENT_UNITS: ReadonlySet<string> = new Set(["%", "percent", "pct"]);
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

function formatBytes(value: number): string {
  let size = Math.abs(value);
  let step = 0;
  while (size >= BYTE_BASE && step < BYTE_STEPS.length - 1) {
    size /= BYTE_BASE;
    step += 1;
  }
  return `${value < 0 ? "-" : ""}${numberFormat.format(size)} ${BYTE_STEPS[step]}`;
}

export function formatMetricValue(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return UNKNOWN_VALUE;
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
