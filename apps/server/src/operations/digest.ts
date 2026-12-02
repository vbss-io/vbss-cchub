import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { budgetAfter, composePage, pageOf, parseCursor } from "./agent-output.js";
import type { SnapshotScope } from "./agent-api.js";
import { latestSnapshot, type SnapshotRecord } from "./collect-store.js";
import { MAPPING_DIMENSIONS } from "./key-metrics.js";
import { compareSeries, byPeriod } from "./metric-compare.js";
import { humanizeMetric } from "./metric-label.js";
import { readingOf, type ReadingPeriod } from "./metric-reading.js";
import { pinnedMetricsOf, seriesProjects } from "./overview.js";
import type { SnapshotSeries } from "./source-contract.js";
import { getSource, listProjects } from "./store.js";
import type { PinState, ProjectRecord, SourceRecord } from "./types.js";

export const DIGEST_SOURCE_CHARS = 6_000;
export const DIGEST_CHANGES_MAX = 12;
export const DIGEST_OUTLIERS_MAX = 8;
export const DIGEST_EXPIRING_MAX = 10;
export const DIGEST_NOTES_MAX = 5;
export const DIGEST_NOTE_CUT = 200;
export const DIGEST_LIMIT_DEFAULT = 5;
export const DIGEST_LIMIT_MAX = 20;
export const OUTLIER_WINDOW = 12;
export const OUTLIER_MIN_POINTS = 6;
export const OUTLIER_LOW_PERCENTILE = 0.1;
export const OUTLIER_HIGH_PERCENTILE = 0.9;
export const EXPIRY_WITHIN_DAYS = 14;
const EXPIRY_SUFFIX = "_days_to_expiry";
const EXPIRY_UNIT_HINT = /expir|remain|until|valid|ttl|renew/i;
const NAME_CUT = 100;

export interface DigestPin {
  project: string;
  label: string;
  value: number | null;
  state: PinState;
  period: ReadingPeriod | null;
}

export interface DigestChange {
  project: string | null;
  metric: string;
  dimensions: Record<string, string>;
  value: number;
  previous: number;
  deltaPct: number | null;
  period: ReadingPeriod;
}

export interface DigestOutlier {
  project: string | null;
  metric: string;
  dimensions: Record<string, string>;
  value: number;
  typicalLow: number;
  typicalHigh: number;
  period: ReadingPeriod;
}

export interface DigestExpiring {
  project: string | null;
  metric: string;
  dimensions: Record<string, string>;
  value: number;
}

export interface DigestSource {
  sourceId: string;
  sourceName: string;
  collectedAt: number | null;
  period: ReadingPeriod | null;
  seriesTotal: number;
  unknownSeries: number;
  pins: DigestPin[];
  changes: DigestChange[];
  outliers: DigestOutlier[];
  expiring: DigestExpiring[];
  notes: string[];
  omitted?: Record<string, number>;
}

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}...` : text);

const hasKnown = (series: SnapshotSeries): boolean => series.points.some((point) => point.value !== null);

const isTotal = (series: SnapshotSeries): boolean => Object.keys(series.dimensions).every((key) => MAPPING_DIMENSIONS.includes(key));

const slugOf = (id: string, projects: readonly ProjectRecord[]): string => projects.find((project) => project.id === id)?.slug ?? id;

function ownerOf(series: SnapshotSeries, source: SourceRecord, projects: readonly ProjectRecord[], projectId: string | null): { in: boolean; label: string | null } {
  const owners = seriesProjects(series, source, projects).filter((id) => projects.some((project) => project.id === id));
  if (projectId !== null) return { in: owners.includes(projectId), label: slugOf(projectId, projects) };
  return { in: true, label: owners[0] === undefined ? null : slugOf(owners[0], projects) };
}

export function percentile(sorted: readonly number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  const low = sorted[below] as number;
  const high = sorted[above] as number;
  return low + (high - low) * (position - below);
}

interface Candidate<T> {
  item: T;
  rank: number;
  total: boolean;
  grade: number;
}

function changeOf(series: SnapshotSeries): { value: number; previous: number; deltaPct: number | null; period: ReadingPeriod; rank: number; grade: number } | null {
  const comparison = compareSeries(series);
  const { delta } = comparison;
  if (delta.kind !== "change" && delta.kind !== "from_zero") return null;
  const grade = delta.kind === "change" ? 0 : 1;
  const rank = Math.abs(delta.kind === "change" ? (delta.pct ?? 0) : (delta.abs ?? 0));
  if (comparison.kind === "daily") {
    const average = comparison.average;
    if (average === null || average.current.average === null || average.previous.average === null) return null;
    return { value: average.current.average, previous: average.previous.average, deltaPct: delta.pct, period: { from: average.current.from, to: average.current.to }, rank, grade };
  }
  const latest = comparison.latestComplete;
  const before = comparison.previousComplete;
  if (latest === null || before === null || latest.value === null || before.value === null) return null;
  return { value: latest.value, previous: before.value, deltaPct: delta.pct, period: { from: latest.from, to: latest.to }, rank, grade };
}

const isStrictlyMonotonic = (values: readonly number[]): boolean => values.every((value, index) => index === 0 || value > (values[index - 1] as number)) || values.every((value, index) => index === 0 || value < (values[index - 1] as number));

function outlierOf(series: SnapshotSeries): { value: number; typicalLow: number; typicalHigh: number; period: ReadingPeriod; rank: number } | null {
  const complete = [...series.points].filter((point) => point.completeness === "complete" && point.value !== null).sort(byPeriod).slice(-OUTLIER_WINDOW);
  const latest = complete[complete.length - 1];
  if (latest === undefined || latest.value === null || complete.length - 1 < OUTLIER_MIN_POINTS) return null;
  if (isStrictlyMonotonic(complete.map((point) => point.value as number))) return null;
  const sorted = complete
    .slice(0, -1)
    .map((point) => point.value as number)
    .sort((a, b) => a - b);
  const typicalLow = percentile(sorted, OUTLIER_LOW_PERCENTILE);
  const typicalHigh = percentile(sorted, OUTLIER_HIGH_PERCENTILE);
  if (latest.value >= typicalLow && latest.value <= typicalHigh) return null;
  const bound = latest.value < typicalLow ? typicalLow : typicalHigh;
  const rank = Math.abs(latest.value - bound) / (Math.abs(bound) || 1);
  return { value: latest.value, typicalLow, typicalHigh, period: { from: latest.from, to: latest.to }, rank };
}

const isExpiry = (series: SnapshotSeries): boolean => series.metric.endsWith(EXPIRY_SUFFIX) || (series.unit === "days" && EXPIRY_UNIT_HINT.test(series.metric));

function expiryOf(series: SnapshotSeries): number | null {
  const known = [...series.points].filter((point) => point.value !== null).sort(byPeriod);
  const complete = known.filter((point) => point.completeness === "complete");
  const chosen = complete[complete.length - 1] ?? known[known.length - 1];
  return chosen === undefined || chosen.value === null || chosen.value > EXPIRY_WITHIN_DAYS ? null : chosen.value;
}

function pinsOf(source: SourceRecord, projects: readonly ProjectRecord[], projectId: string | null, now: number): DigestPin[] {
  const rows: DigestPin[] = [];
  for (const project of projects) {
    if (projectId !== null && project.id !== projectId) continue;
    if (!project.keyMetrics.some((ref) => ref.sourceId === source.id)) continue;
    for (const pin of pinnedMetricsOf(project, now, [source.id])) {
      const reading = readingOf(pin.metric);
      rows.push({ project: project.slug, label: cut(pin.label ?? humanizeMetric(pin.ref.metric), NAME_CUT), value: reading.value, state: pin.state, period: reading.period });
    }
  }
  return rows;
}

function ranked<T>(items: Candidate<T>[], max: number): T[] {
  return items.sort((a, b) => Number(b.total) - Number(a.total) || a.grade - b.grade || b.rank - a.rank).slice(0, max).map((entry) => entry.item);
}

export function digestSource(source: SourceRecord, snapshot: SnapshotRecord | null, projects: readonly ProjectRecord[], projectId: string | null, now: number = Date.now()): DigestSource {
  const series = (snapshot?.series ?? []).filter((item) => ownerOf(item, source, projects, projectId).in);
  const changes: Candidate<DigestChange>[] = [];
  const outliers: Candidate<DigestOutlier>[] = [];
  const expiring: Candidate<DigestExpiring>[] = [];
  for (const item of series) {
    const owner = ownerOf(item, source, projects, projectId);
    const base = { project: owner.label, metric: cut(item.metric, NAME_CUT), dimensions: item.dimensions };
    const change = changeOf(item);
    if (change !== null) changes.push({ item: { ...base, value: change.value, previous: change.previous, deltaPct: change.deltaPct, period: change.period }, rank: change.rank, total: isTotal(item), grade: change.grade });
    const outlier = outlierOf(item);
    if (outlier !== null) outliers.push({ item: { ...base, value: outlier.value, typicalLow: outlier.typicalLow, typicalHigh: outlier.typicalHigh, period: outlier.period }, rank: outlier.rank, total: false, grade: 0 });
    if (isExpiry(item)) {
      const value = expiryOf(item);
      if (value !== null) expiring.push({ item: { ...base, value }, rank: -value, total: false, grade: 0 });
    }
  }
  const digest: DigestSource = {
    sourceId: source.id,
    sourceName: cut(source.name, NAME_CUT),
    collectedAt: snapshot?.collectedAt ?? null,
    period: snapshot === null || snapshot.periodFrom === null || snapshot.periodTo === null ? null : { from: snapshot.periodFrom, to: snapshot.periodTo },
    seriesTotal: series.length,
    unknownSeries: series.filter((item) => !hasKnown(item)).length,
    pins: pinsOf(source, projects, projectId, now),
    changes: ranked(changes, DIGEST_CHANGES_MAX),
    outliers: ranked(outliers, DIGEST_OUTLIERS_MAX),
    expiring: expiring.sort((a, b) => a.item.value - b.item.value).slice(0, DIGEST_EXPIRING_MAX).map((entry) => entry.item),
    notes: (snapshot?.notes ?? []).slice(0, DIGEST_NOTES_MAX).map((note) => cut(note, DIGEST_NOTE_CUT)),
  };
  return fitDigest(snapshot === null ? { ...digest, notes: ["No snapshot has been collected for this source yet."] } : digest);
}

const SHRINK_ORDER = ["notes", "outliers", "expiring", "changes", "pins"] as const;

const sizeOf = (value: unknown): number => JSON.stringify(value).length;

function fitDigest(digest: DigestSource): DigestSource {
  const lists: Record<(typeof SHRINK_ORDER)[number], unknown[]> = { notes: digest.notes, outliers: digest.outliers, expiring: digest.expiring, changes: digest.changes, pins: digest.pins };
  const omitted: Record<string, number> = {};
  const build = (): DigestSource => ({ ...digest, ...(lists as Pick<DigestSource, "notes" | "outliers" | "expiring" | "changes" | "pins">), ...(Object.keys(omitted).length > 0 ? { omitted } : {}) });
  for (const key of SHRINK_ORDER) {
    while (sizeOf(build()) > DIGEST_SOURCE_CHARS && lists[key].length > 0) {
      lists[key] = lists[key].slice(0, -1);
      omitted[key] = (omitted[key] ?? 0) + 1;
    }
    if (sizeOf(build()) <= DIGEST_SOURCE_CHARS) break;
  }
  return build();
}

export interface DigestQuery {
  sourceId: string | null;
  projectId: string | null;
  cursor: unknown;
  limit: unknown;
}

function digestLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return DIGEST_LIMIT_DEFAULT;
  const parsed = typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 1) throw new BadRequestError(`limit must be an integer between 1 and ${DIGEST_LIMIT_MAX}`);
  return Math.min(parsed, DIGEST_LIMIT_MAX);
}

export function digestResponse(query: DigestQuery, scope: SnapshotScope, now: number = Date.now()): unknown {
  scope.ownSource(query.sourceId);
  const projectId = query.projectId === null ? null : scope.project(query.projectId);
  const limit = digestLimit(query.limit);
  const cursor = parseCursor(query.cursor);
  const projects = listProjects();
  const explicit = query.sourceId !== null;
  const ids = explicit ? [query.sourceId as string] : [...scope.sourceIds];
  const entries: DigestSource[] = [];
  for (const id of ids) {
    const source = getSource(id);
    if (!source || source.archivedAt !== null) {
      if (explicit) throw new NotFoundError("source not found");
      continue;
    }
    const snapshot = latestSnapshot(id);
    if (snapshot === null && !explicit) continue;
    const entry = digestSource(source, snapshot, projects, projectId, now);
    if (projectId !== null && !explicit && entry.seriesTotal === 0 && entry.pins.length === 0) continue;
    entries.push(entry);
  }
  const header = { projectId };
  const page = pageOf(entries, { limit, cursor, budget: budgetAfter(header) });
  for (const entry of page.items) scope.served(entry.sourceId);
  return composePage(page, cursor, (items, meta) => ({ ...meta, ...header, sources: items }));
}
