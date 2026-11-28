import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";
import type { KeyMetricRef } from "./types.js";
import { bad, isObject } from "./validation.js";

export const KEY_METRICS_MAX = 6;
export const KEY_METRIC_LABEL_MAX = 40;
export const KEY_METRIC_DIMENSIONS_MAX = 10;
const KEY_METRIC_TEXT_MAX = 200;

export const NO_PIN_MATCH = "no series matches this pin";

const boundedText = (value: unknown, path: string, max: number): string => {
  if (typeof value !== "string" || value.trim().length === 0) return bad(`${path} must be a non-empty string`);
  return value.length > max ? bad(`${path} must be at most ${max} characters`) : value;
};

function parseDimensions(value: unknown, path: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) return bad(`${path} must be an object of strings`);
  const entries = Object.entries(value);
  if (entries.length > KEY_METRIC_DIMENSIONS_MAX) return bad(`${path} must have at most ${KEY_METRIC_DIMENSIONS_MAX} entries`);
  const parsed: Record<string, string> = {};
  for (const [key, entry] of entries) {
    boundedText(key, `${path} key`, KEY_METRIC_TEXT_MAX);
    parsed[key] = typeof entry === "string" && entry.length <= KEY_METRIC_TEXT_MAX ? entry : bad(`${path}.${key} must be a string of at most ${KEY_METRIC_TEXT_MAX} characters`);
  }
  return entries.length === 0 ? undefined : parsed;
}

export const refKey = (ref: KeyMetricRef): string =>
  JSON.stringify([ref.sourceId, ref.metric, Object.entries(ref.dimensions ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);

export function parseKeyMetrics(value: unknown, path: string, sourceExists: (id: string) => boolean = () => true): KeyMetricRef[] {
  if (!Array.isArray(value)) return bad(`${path} must be an array`);
  if (value.length > KEY_METRICS_MAX) return bad(`${path} must have at most ${KEY_METRICS_MAX} items`);
  const seen = new Set<string>();
  const refs: KeyMetricRef[] = [];
  value.forEach((item, index) => {
    const at = `${path}[${index}]`;
    if (!isObject(item)) return bad(`${at} must be an object`);
    const sourceId = boundedText(item.sourceId, `${at}.sourceId`, KEY_METRIC_TEXT_MAX);
    if (!sourceExists(sourceId)) return bad(`${at}.sourceId references unknown source "${sourceId}"`);
    const ref: KeyMetricRef = { sourceId, metric: boundedText(item.metric, `${at}.metric`, KEY_METRIC_TEXT_MAX) };
    const dimensions = parseDimensions(item.dimensions, `${at}.dimensions`);
    if (dimensions !== undefined) ref.dimensions = dimensions;
    if (item.label !== undefined && item.label !== null && item.label !== "") {
      const label = boundedText(item.label, `${at}.label`, KEY_METRIC_LABEL_MAX).trim();
      ref.label = label;
    }
    const key = refKey(ref);
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  });
  return refs;
}

export const refMatches = (ref: KeyMetricRef, series: SnapshotSeries): boolean =>
  series.metric === ref.metric && Object.entries(ref.dimensions ?? {}).every(([key, value]) => series.dimensions[key] === value);

const periodShape = (series: SnapshotSeries): string => JSON.stringify(series.points.map((point) => `${point.from}|${point.to}`).sort());

export type CombineMode = "single" | "sum" | "first";

export interface Combined {
  series: SnapshotSeries;
  mode: CombineMode;
  note: string | null;
}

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

export function combineMatches(matches: readonly SnapshotSeries[]): Combined | null {
  const [first] = matches;
  if (first === undefined) return null;
  if (matches.length === 1) return { series: first, mode: "single", note: null };
  const comparable = matches.every((series) => series.unit === first.unit && periodShape(series) === periodShape(first));
  if (comparable) return { series: summed(matches), mode: "sum", note: `${matches.length} series match this pin; their values are added together` };
  return { series: first, mode: "first", note: `${matches.length} series match this pin but their units or periods differ, so only the first one is shown` };
}
