import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import type { ChangeSummary } from "./collect-diff.js";
import type { SnapshotSeries, SourceSnapshot } from "./source-contract.js";
import type { CollectionStatus } from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_snapshots (
    id           TEXT PRIMARY KEY,
    source_id    TEXT NOT NULL,
    collected_at INTEGER NOT NULL,
    period_from  TEXT,
    period_to    TEXT,
    revision     TEXT NOT NULL,
    series       TEXT NOT NULL,
    notes        TEXT,
    raw_ref      TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ops_snapshots_source ON ops_snapshots(source_id, collected_at);
  CREATE TABLE IF NOT EXISTS ops_collection_runs (
    id          TEXT PRIMARY KEY,
    source_id   TEXT NOT NULL,
    started_at  INTEGER NOT NULL,
    finished_at INTEGER,
    status      TEXT NOT NULL,
    snapshot_id TEXT,
    error       TEXT,
    duration_ms INTEGER,
    changes     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ops_collection_runs_source ON ops_collection_runs(source_id, started_at);
`);

export const COLLECTION_RETENTION_MS = 30 * 86_400_000;
const SNAPSHOT_LIMIT_DEFAULT = 20;
const SNAPSHOT_LIMIT_MAX = 200;
const COLLECTION_LIMIT_DEFAULT = 50;
const COLLECTION_LIMIT_MAX = 500;

export interface SnapshotRecord {
  id: string;
  sourceId: string;
  collectedAt: number;
  periodFrom: string | null;
  periodTo: string | null;
  revision: string;
  series: SnapshotSeries[];
  notes: string[];
  rawRef: string | null;
}

export interface CollectionRunRecord {
  id: string;
  sourceId: string;
  startedAt: number;
  finishedAt: number | null;
  status: CollectionStatus;
  snapshotId: string | null;
  error: string | null;
  durationMs: number | null;
  changes: ChangeSummary | null;
}

interface SnapshotRow {
  id: string;
  source_id: string;
  collected_at: number;
  period_from: string | null;
  period_to: string | null;
  revision: string;
  series: string;
  notes: string | null;
  raw_ref: string | null;
}

interface CollectionRunRow {
  id: string;
  source_id: string;
  started_at: number;
  finished_at: number | null;
  status: CollectionStatus;
  snapshot_id: string | null;
  error: string | null;
  duration_ms: number | null;
  changes: string | null;
}

const toSnapshot = (row: SnapshotRow): SnapshotRecord => ({
  id: row.id,
  sourceId: row.source_id,
  collectedAt: row.collected_at,
  periodFrom: row.period_from,
  periodTo: row.period_to,
  revision: row.revision,
  series: JSON.parse(row.series) as SnapshotSeries[],
  notes: row.notes ? (JSON.parse(row.notes) as string[]) : [],
  rawRef: row.raw_ref,
});

const toCollectionRun = (row: CollectionRunRow): CollectionRunRecord => ({
  id: row.id,
  sourceId: row.source_id,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  status: row.status,
  snapshotId: row.snapshot_id,
  error: row.error,
  durationMs: row.duration_ms,
  changes: row.changes ? (JSON.parse(row.changes) as ChangeSummary) : null,
});

const clampLimit = (value: number | undefined, fallback: number, max: number): number => Math.min(Math.max(Math.trunc(value ?? fallback) || fallback, 1), max);

const snapshotColumns = `id, source_id, collected_at, period_from, period_to, revision, series, notes, raw_ref`;
const collectionColumns = `id, source_id, started_at, finished_at, status, snapshot_id, error, duration_ms, changes`;

export function insertSnapshot(sourceId: string, snapshot: SourceSnapshot, collectedAt: number): SnapshotRecord {
  const id = randomUUID();
  db.prepare(`INSERT INTO ops_snapshots (${snapshotColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    sourceId,
    collectedAt,
    snapshot.period.from,
    snapshot.period.to,
    snapshot.revision,
    JSON.stringify(snapshot.series),
    JSON.stringify(snapshot.notes),
    snapshot.rawRef,
  );
  return getSnapshot(id) as SnapshotRecord;
}

export function getSnapshot(id: string): SnapshotRecord | null {
  const row = db.prepare(`SELECT ${snapshotColumns} FROM ops_snapshots WHERE id = ?`).get(id) as SnapshotRow | undefined;
  return row ? toSnapshot(row) : null;
}

export function latestSnapshot(sourceId: string): SnapshotRecord | null {
  const row = db.prepare(`SELECT ${snapshotColumns} FROM ops_snapshots WHERE source_id = ? ORDER BY collected_at DESC, rowid DESC LIMIT 1`).get(sourceId) as SnapshotRow | undefined;
  return row ? toSnapshot(row) : null;
}

export function listSnapshots(options: { sourceId?: string | null; limit?: number } = {}): SnapshotRecord[] {
  const limit = clampLimit(options.limit, SNAPSHOT_LIMIT_DEFAULT, SNAPSHOT_LIMIT_MAX);
  const rows = options.sourceId
    ? db.prepare(`SELECT ${snapshotColumns} FROM ops_snapshots WHERE source_id = ? ORDER BY collected_at DESC, rowid DESC LIMIT ?`).all(options.sourceId, limit)
    : db.prepare(`SELECT ${snapshotColumns} FROM ops_snapshots ORDER BY collected_at DESC, rowid DESC LIMIT ?`).all(limit);
  return (rows as SnapshotRow[]).map(toSnapshot);
}

export interface SnapshotHeaderRow {
  id: string;
  collectedAt: number;
  periodFrom: string | null;
  periodTo: string | null;
  revision: string;
  seriesCount: number;
  notes: string[];
}

export function countSnapshots(sourceId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ops_snapshots WHERE source_id = ?`).get(sourceId) as { total: number }).total;
}

export function listSnapshotHeaders(sourceId: string, limit: number, offset: number): SnapshotHeaderRow[] {
  const rows = db
    .prepare(
      `SELECT id, collected_at, period_from, period_to, revision, notes, json_array_length(series) AS series_count FROM ops_snapshots WHERE source_id = ? ORDER BY collected_at DESC, rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(sourceId, Math.max(Math.trunc(limit), 1), Math.max(Math.trunc(offset), 0)) as { id: string; collected_at: number; period_from: string | null; period_to: string | null; revision: string; notes: string; series_count: number }[];
  return rows.map((row) => ({ id: row.id, collectedAt: row.collected_at, periodFrom: row.period_from, periodTo: row.period_to, revision: row.revision, seriesCount: row.series_count, notes: JSON.parse(row.notes) as string[] }));
}

export interface NewCollectionRun {
  sourceId: string;
  startedAt: number;
  finishedAt: number;
  status: CollectionStatus;
  snapshotId: string | null;
  error: string | null;
  changes: ChangeSummary | null;
}

export function insertCollectionRun(input: NewCollectionRun): CollectionRunRecord {
  const id = randomUUID();
  const insert = db.transaction(() => {
    db.prepare(`DELETE FROM ops_collection_runs WHERE started_at < ?`).run(input.finishedAt - COLLECTION_RETENTION_MS);
    db.prepare(`INSERT INTO ops_collection_runs (${collectionColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      input.sourceId,
      input.startedAt,
      input.finishedAt,
      input.status,
      input.snapshotId,
      input.error,
      input.finishedAt - input.startedAt,
      input.changes ? JSON.stringify(input.changes) : null,
    );
  });
  insert();
  return getCollectionRun(id) as CollectionRunRecord;
}

export function getCollectionRun(id: string): CollectionRunRecord | null {
  const row = db.prepare(`SELECT ${collectionColumns} FROM ops_collection_runs WHERE id = ?`).get(id) as CollectionRunRow | undefined;
  return row ? toCollectionRun(row) : null;
}

export function listCollectionRuns(sourceId: string, limit?: number): CollectionRunRecord[] {
  const rows = db
    .prepare(`SELECT ${collectionColumns} FROM ops_collection_runs WHERE source_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`)
    .all(sourceId, clampLimit(limit, COLLECTION_LIMIT_DEFAULT, COLLECTION_LIMIT_MAX)) as CollectionRunRow[];
  return rows.map(toCollectionRun);
}

export function lastSuccessfulCollectionAt(sourceId: string): number | null {
  const row = db
    .prepare(`SELECT MAX(started_at) AS at FROM ops_collection_runs WHERE source_id = ? AND status IN ('ok', 'unchanged')`)
    .get(sourceId) as { at: number | null };
  return row.at;
}

export function lastTriggerRunAt(agentId: string, trigger: "source-change" | "breach"): number | null {
  const row = db.prepare(`SELECT MAX(started_at) AS at FROM ops_agent_runs WHERE agent_id = ? AND trigger = ? AND task_id IS NOT NULL`).get(agentId, trigger) as { at: number | null };
  return row.at;
}

export const lastSourceChangeRunAt = (agentId: string): number | null => lastTriggerRunAt(agentId, "source-change");

export function countOpenDecisions(projectId: string, now: number): number {
  const table = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ops_decisions'`).get();
  if (!table) return 0;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total FROM ops_decisions d
       WHERE EXISTS (SELECT 1 FROM json_each(d.projects) j WHERE j.value = ?)
         AND (d.status = 'open' OR (d.status = 'snoozed' AND d.snoozed_until IS NOT NULL AND d.snoozed_until <= ?))`,
    )
    .get(projectId, now) as { total: number };
  return row.total;
}
