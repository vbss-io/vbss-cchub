import { BadRequestError } from "../delegation-launch.js";
import { byPeriod, compareSeries, type MetricDelta, type OverviewPoint } from "./metric-compare.js";
import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";

export const CLI_TOOL_OUTPUT_TOKENS = 25_000;
export const JSON_CHARS_PER_TOKEN = 3;
export const BUDGET_SHARE = 0.6;
export const TOOL_OUTPUT_BUDGET_CHARS = Math.floor(CLI_TOOL_OUTPUT_TOKENS * JSON_CHARS_PER_TOKEN * BUDGET_SHARE);

export const ENVELOPE_RESERVE_CHARS = 1_000;
export const PAGE_BUDGET_CHARS = TOOL_OUTPUT_BUDGET_CHARS - ENVELOPE_RESERVE_CHARS;

export const SERIES_LIMIT_DEFAULT = 50;
export const SERIES_LIMIT_MAX = 200;
export const FULL_SERIES_MAX = 20;
export const FULL_POINTS_MAX = 120;
export const MIN_PAGE_BUDGET_CHARS = 8_000;
export const RECENT_POINTS = 3;
const NOTES_MAX = 3;
const NOTE_CHARS = 200;

export interface Page<T> {
  items: T[];
  total: number;
  nextCursor: string | null;
  note: string | null;
}

export interface PageMeta {
  total: number;
  returned: number;
  nextCursor: string | null;
  note: string | null;
}

export function parseCursor(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = typeof value === "string" && /^[0-9]{1,9}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed)) throw new BadRequestError("cursor must be the nextCursor value of a previous call");
  return parsed;
}

const weigh = (item: unknown): number => JSON.stringify(item).length + 1;

export const budgetAfter = (header: unknown): number => Math.max(PAGE_BUDGET_CHARS - weigh(header), MIN_PAGE_BUDGET_CHARS);

export function pageOf<T>(all: readonly T[], options: { limit: number; cursor: number; budget?: number }): Page<T> {
  const budget = options.budget ?? PAGE_BUDGET_CHARS;
  const items: T[] = [];
  let used = 0;
  let index = options.cursor;
  while (index < all.length && items.length < options.limit) {
    const item = all[index] as T;
    const size = weigh(item);
    if (items.length > 0 && used + size > budget) break;
    items.push(item);
    used += size;
    index += 1;
  }
  const nextCursor = index < all.length ? String(index) : null;
  const cut = nextCursor !== null && items.length < options.limit;
  const note =
    nextCursor === null
      ? null
      : `${cut ? "Output cut to stay within the tool output limit: " : ""}${items.length} of ${all.length - options.cursor} remaining shown (${all.length} in total). Call again with cursor "${nextCursor}" and the same filters for the next page, or narrow with projectId, sourceId or metric.`;
  return { items, total: all.length, nextCursor, note };
}

export const metaOf = (page: Page<unknown>): PageMeta => ({ total: page.total, returned: page.items.length, nextCursor: page.nextCursor, note: page.note });

export interface CompactSeries {
  sourceId: string;
  projectId: string | null;
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  pointCount: number;
  recent: OverviewPoint[];
  delta: MetricDelta;
}

export interface FullSeries extends Omit<CompactSeries, "recent"> {
  points: SnapshotPoint[];
  pointsOmitted: number;
}

function baseOf(sourceId: string, projectId: string | null, series: SnapshotSeries): Omit<CompactSeries, "recent"> {
  return {
    sourceId,
    projectId,
    metric: series.metric,
    unit: series.unit,
    dimensions: series.dimensions,
    pointCount: series.points.length,
    delta: compareSeries(series).delta,
  };
}

export function compactSeries(sourceId: string, projectId: string | null, series: SnapshotSeries): CompactSeries {
  const known = series.points.filter((point) => point.value !== null).sort(byPeriod);
  return { ...baseOf(sourceId, projectId, series), recent: known.slice(-RECENT_POINTS).map((point) => ({ from: point.from, to: point.to, value: point.value, completeness: point.completeness })) };
}

export function fullSeries(sourceId: string, projectId: string | null, series: SnapshotSeries): FullSeries {
  const sorted = [...series.points].sort(byPeriod);
  const kept = sorted.slice(-FULL_POINTS_MAX);
  return { ...baseOf(sourceId, projectId, series), points: kept, pointsOmitted: sorted.length - kept.length };
}

export function clipNotes(notes: readonly string[]): string[] {
  return notes.slice(0, NOTES_MAX).map((note) => (note.length > NOTE_CHARS ? `${note.slice(0, NOTE_CHARS)}...` : note));
}
