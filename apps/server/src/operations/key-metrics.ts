import { createHash } from "node:crypto";
import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";
import { parseSelector } from "./dashboard-layout.js";
import { GOAL_DIRECTIONS, WATCH_DIRECTIONS, type KeyMetricRef, type PinGoal, type PinLimits, type PinWatch } from "./types.js";
import { bad, isObject } from "./validation.js";

export const KEY_METRICS_MAX = 12;
export const KEY_METRICS_HOME_MAX = 6;
export const KEY_METRIC_LABEL_MAX = 40;
export const KEY_METRIC_DIMENSIONS_MAX = 10;
const KEY_METRIC_TEXT_MAX = 200;

export const MAPPING_DIMENSIONS: readonly string[] = ["project"];

export const NO_PIN_MATCH = "no series matches this pin";
export const SOURCE_ARCHIVED = "source archived";
export const SOURCE_MISSING = "source no longer exists";
export const NOT_SUMMABLE = "the series to add have different units or periods, so they are not added";

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

const boundedText = (value: unknown, path: string, max: number): string => {
  if (typeof value !== "string") return bad(`${path} must be a non-empty string`);
  const text = value.trim();
  if (text.length === 0) return bad(`${path} must be a non-empty string`);
  return text.length > max ? bad(`${path} must be at most ${max} characters`) : text;
};

const safeKey = (key: string, path: string): string => (FORBIDDEN_KEYS.has(key) ? bad(`${path} must not use the name "${key}"`) : key);

function parseDimensions(value: unknown, path: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) return bad(`${path} must be an object of strings`);
  const entries = Object.entries(value);
  if (entries.length > KEY_METRIC_DIMENSIONS_MAX) return bad(`${path} must have at most ${KEY_METRIC_DIMENSIONS_MAX} entries`);
  const parsed: Record<string, string> = {};
  for (const [key, entry] of entries) {
    safeKey(key, `${path} key`);
    boundedText(key, `${path} key`, KEY_METRIC_TEXT_MAX);
    parsed[key] = typeof entry === "string" && entry.length <= KEY_METRIC_TEXT_MAX ? entry : bad(`${path}.${key} must be a string of at most ${KEY_METRIC_TEXT_MAX} characters`);
  }
  return entries.length === 0 ? undefined : parsed;
}

const LIMIT_FIELDS = ["criticalMin", "min", "max", "criticalMax"] as const;
const LIMIT_KEYS = [...LIMIT_FIELDS, "maxMetric"] as const;
export const WATCH_PCT_MAX = 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isIsoDate = (value: string): boolean => DATE_RE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

function finiteNumber(value: unknown, path: string): number {
  return typeof value === "number" && Number.isFinite(value) ? value : bad(`${path} must be a finite number`);
}

function parseLimits(value: unknown, path: string): PinLimits | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) return bad(`${path} must be an object`);
  for (const key of Object.keys(value)) if (!(LIMIT_KEYS as readonly string[]).includes(key)) bad(`${path} has an unknown field "${key}"; allowed: ${LIMIT_KEYS.join(", ")}`);
  const limits: PinLimits = {};
  for (const field of LIMIT_FIELDS) if (value[field] !== undefined && value[field] !== null) limits[field] = finiteNumber(value[field], `${path}.${field}`);
  if (value.maxMetric !== undefined && value.maxMetric !== null) {
    if (limits.max !== undefined) bad(`${path}.max and ${path}.maxMetric are alternatives; use only one`);
    limits.maxMetric = parseSelector(value.maxMetric, `${path}.maxMetric`);
  }
  const given = LIMIT_FIELDS.filter((field) => limits[field] !== undefined);
  for (let index = 1; index < given.length; index += 1) {
    const before = given[index - 1] as (typeof LIMIT_FIELDS)[number];
    const after = given[index] as (typeof LIMIT_FIELDS)[number];
    if ((limits[before] as number) > (limits[after] as number)) bad(`${path}.${before} must not be above ${path}.${after} (criticalMin <= min <= max <= criticalMax)`);
  }
  return given.length === 0 && limits.maxMetric === undefined ? undefined : limits;
}

function parseWatch(value: unknown, path: string): PinWatch | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) return bad(`${path} must be an object`);
  for (const key of Object.keys(value)) if (!["changePct", "direction", "minBase"].includes(key)) bad(`${path} has an unknown field "${key}"; allowed: changePct, direction, minBase`);
  const changePct = finiteNumber(value.changePct, `${path}.changePct`);
  if (changePct <= 0 || changePct > WATCH_PCT_MAX) bad(`${path}.changePct must be above 0 and at most ${WATCH_PCT_MAX}`);
  const direction = WATCH_DIRECTIONS.find((item) => item === value.direction) ?? bad(`${path}.direction must be one of: ${WATCH_DIRECTIONS.join(", ")}`);
  const watch: PinWatch = { changePct, direction };
  if (value.minBase !== undefined && value.minBase !== null) watch.minBase = finiteNumber(value.minBase, `${path}.minBase`);
  return watch;
}

function parseGoal(value: unknown, path: string): PinGoal | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) return bad(`${path} must be an object`);
  for (const key of Object.keys(value)) if (!["value", "direction", "by"].includes(key)) bad(`${path} has an unknown field "${key}"; allowed: value, direction, by`);
  const direction = GOAL_DIRECTIONS.find((item) => item === value.direction) ?? bad(`${path}.direction must be one of: ${GOAL_DIRECTIONS.join(", ")}`);
  const goal: PinGoal = { value: finiteNumber(value.value, `${path}.value`), direction };
  if (value.by !== undefined && value.by !== null) goal.by = typeof value.by === "string" && isIsoDate(value.by) ? value.by : bad(`${path}.by must be a date as YYYY-MM-DD`);
  return goal;
}

export const showsOnHome = (ref: KeyMetricRef): boolean => ref.showOnHome !== false;

export const refKey = (ref: KeyMetricRef): string =>
  JSON.stringify([ref.sourceId, ref.metric, Object.entries(ref.dimensions ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), ref.aggregate ?? null, ref.by ?? null]);

export const pinKeyOf = (ref: KeyMetricRef): string => createHash("sha256").update(refKey(ref)).digest("hex").slice(0, 24);

export function parseKeyMetrics(value: unknown, path: string, sourceExists: (id: string) => boolean = () => true, previous: readonly KeyMetricRef[] = []): KeyMetricRef[] {
  if (!Array.isArray(value)) return bad(`${path} must be an array`);
  if (value.length > KEY_METRICS_MAX) return bad(`${path} must have at most ${KEY_METRICS_MAX} items`);
  const kept = new Set(previous.map(refKey));
  const seen = new Set<string>();
  const refs: KeyMetricRef[] = [];
  value.forEach((item, index) => {
    const at = `${path}[${index}]`;
    if (!isObject(item)) return bad(`${at} must be an object`);
    const sourceId = boundedText(item.sourceId, `${at}.sourceId`, KEY_METRIC_TEXT_MAX);
    const ref: KeyMetricRef = { sourceId, metric: boundedText(item.metric, `${at}.metric`, KEY_METRIC_TEXT_MAX) };
    const dimensions = parseDimensions(item.dimensions, `${at}.dimensions`);
    if (dimensions !== undefined) ref.dimensions = dimensions;
    if (item.aggregate !== undefined && item.aggregate !== null) {
      if (item.aggregate !== "sum") return bad(`${at}.aggregate must be "sum"`);
      const by = safeKey(boundedText(item.by, `${at}.by`, KEY_METRIC_TEXT_MAX), `${at}.by`);
      if (MAPPING_DIMENSIONS.includes(by) || (ref.dimensions !== undefined && Object.hasOwn(ref.dimensions, by))) return bad(`${at}.by must name a dimension that is not already fixed by the pin`);
      ref.aggregate = "sum";
      ref.by = by;
    } else if (item.by !== undefined && item.by !== null) return bad(`${at}.by needs aggregate "sum"`);
    if (item.label !== undefined && item.label !== null && item.label !== "") ref.label = boundedText(item.label, `${at}.label`, KEY_METRIC_LABEL_MAX);
    const limits = parseLimits(item.limits, `${at}.limits`);
    if (limits !== undefined) ref.limits = limits;
    const watch = parseWatch(item.watch, `${at}.watch`);
    if (watch !== undefined) ref.watch = watch;
    const goal = parseGoal(item.goal, `${at}.goal`);
    if (goal !== undefined) ref.goal = goal;
    if (item.showOnHome !== undefined && item.showOnHome !== null) {
      if (typeof item.showOnHome !== "boolean") return bad(`${at}.showOnHome must be true or false`);
      if (!item.showOnHome) ref.showOnHome = false;
    }
    const key = refKey(ref);
    if (!kept.has(key) && !sourceExists(sourceId)) return bad(`${at}.sourceId references unknown source "${sourceId}"`);
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  });
  if (refs.filter(showsOnHome).length > KEY_METRICS_HOME_MAX) return bad(`${path} may show at most ${KEY_METRICS_HOME_MAX} pins on Home; set showOnHome false on the others to keep them as watches`);
  return refs;
}

const substantive = (dimensions: Record<string, string>): [string, string][] =>
  Object.entries(dimensions)
    .filter(([key]) => !MAPPING_DIMENSIONS.includes(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const sameEntries = (a: readonly [string, string][], b: readonly [string, string][]): boolean => a.length === b.length && a.every(([key, value], index) => b[index]?.[0] === key && b[index]?.[1] === value);

export function refMatches(ref: KeyMetricRef, series: SnapshotSeries): boolean {
  if (series.metric !== ref.metric) return false;
  const wanted = substantive(ref.dimensions ?? {});
  const have = substantive(series.dimensions);
  if (ref.aggregate !== "sum") return sameEntries(wanted, have);
  const rest = have.filter(([key]) => key !== ref.by);
  return have.length === wanted.length + 1 && have.some(([key]) => key === ref.by) && sameEntries(wanted, rest);
}

const periodShape = (series: SnapshotSeries): string => JSON.stringify(series.points.map((point) => `${point.from}|${point.to}`).sort());

export type CombineMode = "single" | "sum" | "first";

export type Combined = { series: SnapshotSeries; mode: CombineMode; note: string | null } | { series: null; reason: string };

const completenessOf = (points: readonly SnapshotPoint[]): SnapshotPoint["completeness"] => {
  if (points.some((point) => point.completeness === "unknown")) return "unknown";
  return points.every((point) => point.completeness === "complete") ? "complete" : "partial";
};

const commonDimensions = (list: readonly SnapshotSeries[]): Record<string, string> => {
  const [head, ...rest] = list as [SnapshotSeries, ...SnapshotSeries[]];
  return Object.fromEntries(Object.entries(head.dimensions).filter(([key, value]) => rest.every((other) => other.dimensions[key] === value)));
};

function summed(list: readonly SnapshotSeries[]): SnapshotSeries {
  const [head] = list as [SnapshotSeries];
  const points = head.points.map((point) => {
    const same = list.map((series) => series.points.find((other) => other.from === point.from && other.to === point.to) as SnapshotPoint);
    const values = same.map((item) => item.value);
    return { from: point.from, to: point.to, value: values.some((value) => value === null) ? null : values.reduce((total: number, value) => total + (value as number), 0), completeness: completenessOf(same) };
  });
  return { metric: head.metric, unit: head.unit, dimensions: commonDimensions(list), points };
}

export function combineMatches(matches: readonly SnapshotSeries[], ref: KeyMetricRef): Combined | null {
  const [first] = matches;
  if (first === undefined) return null;
  if (matches.length === 1) return { series: first, mode: "single", note: null };
  if (ref.aggregate !== "sum") return { series: first, mode: "first", note: `${matches.length} series carry exactly these dimensions, so only the first one is shown` };
  const comparable = matches.every((series) => series.unit === first.unit && periodShape(series) === periodShape(first));
  if (!comparable) return { series: null, reason: NOT_SUMMABLE };
  return { series: summed(matches), mode: "sum", note: `sum of ${matches.length} series by ${ref.by}` };
}
