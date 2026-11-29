import { db } from "../db.js";
import type { NotifySeverity, PinState } from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_pin_states (
    project_id  TEXT NOT NULL,
    pin_key     TEXT NOT NULL,
    state       TEXT NOT NULL,
    value       REAL,
    period      TEXT,
    partial     INTEGER NOT NULL DEFAULT 0,
    since       INTEGER NOT NULL,
    notified_at INTEGER,
    PRIMARY KEY (project_id, pin_key)
  );
`);

const pinStateColumns = new Set((db.prepare(`PRAGMA table_info(ops_pin_states)`).all() as { name: string }[]).map((column) => column.name));
if (!pinStateColumns.has("period_end")) db.exec(`ALTER TABLE ops_pin_states ADD COLUMN period_end TEXT`);
if (!pinStateColumns.has("ok_streak")) db.exec(`ALTER TABLE ops_pin_states ADD COLUMN ok_streak INTEGER NOT NULL DEFAULT 0`);
if (!pinStateColumns.has("announced")) db.exec(`ALTER TABLE ops_pin_states ADD COLUMN announced INTEGER NOT NULL DEFAULT 1`);
if (!pinStateColumns.has("sent_log")) db.exec(`ALTER TABLE ops_pin_states ADD COLUMN sent_log TEXT`);
if (!pinStateColumns.has("pending")) db.exec(`ALTER TABLE ops_pin_states ADD COLUMN pending TEXT`);

export type SentLog = Partial<Record<NotifySeverity, number>>;

export interface PendingAlert {
  title: string;
  body: string;
}

export interface PinStateRow {
  projectId: string;
  pinKey: string;
  state: PinState;
  value: number | null;
  period: string | null;
  partial: boolean;
  since: number;
  notifiedAt: number | null;
  periodEnd?: string | null;
  okStreak?: number;
  announced?: boolean;
  sentLog?: SentLog;
  pending?: PendingAlert | null;
}

export type StoredPinState = Required<PinStateRow>;

interface Row {
  project_id: string;
  pin_key: string;
  state: PinState;
  value: number | null;
  period: string | null;
  partial: number;
  since: number;
  notified_at: number | null;
  period_end: string | null;
  ok_streak: number;
  announced: number;
  sent_log: string | null;
  pending: string | null;
}

const columns = `project_id, pin_key, state, value, period, partial, since, notified_at, period_end, ok_streak, announced, sent_log, pending`;

const toRow = (row: Row): StoredPinState => ({
  projectId: row.project_id,
  pinKey: row.pin_key,
  state: row.state,
  value: row.value,
  period: row.period,
  partial: row.partial === 1,
  since: row.since,
  notifiedAt: row.notified_at,
  periodEnd: row.period_end,
  okStreak: row.ok_streak,
  announced: row.announced === 1,
  sentLog: row.sent_log === null ? {} : (JSON.parse(row.sent_log) as SentLog),
  pending: row.pending === null ? null : (JSON.parse(row.pending) as PendingAlert),
});

export function getPinState(projectId: string, pinKey: string): StoredPinState | null {
  const row = db.prepare(`SELECT ${columns} FROM ops_pin_states WHERE project_id = ? AND pin_key = ?`).get(projectId, pinKey) as Row | undefined;
  return row ? toRow(row) : null;
}

export function listPinStates(projectId: string): StoredPinState[] {
  return (db.prepare(`SELECT ${columns} FROM ops_pin_states WHERE project_id = ?`).all(projectId) as Row[]).map(toRow);
}

export function listUnannouncedPinStates(): StoredPinState[] {
  const rows = db.prepare(`SELECT ${columns} FROM ops_pin_states WHERE announced = 0 AND pending IS NOT NULL AND state IN ('warning', 'critical')`).all() as Row[];
  return rows
    .map(toRow)
    .sort((a, b) => Number(b.state === "critical") - Number(a.state === "critical") || a.since - b.since || a.pinKey.localeCompare(b.pinKey));
}

export function savePinState(row: PinStateRow): void {
  db.prepare(
    `INSERT INTO ops_pin_states (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, pin_key) DO UPDATE SET state = excluded.state, value = excluded.value, period = excluded.period, partial = excluded.partial, since = excluded.since, notified_at = excluded.notified_at,
       period_end = excluded.period_end, ok_streak = excluded.ok_streak, announced = excluded.announced, sent_log = excluded.sent_log, pending = excluded.pending`,
  ).run(
    row.projectId,
    row.pinKey,
    row.state,
    row.value,
    row.period,
    row.partial ? 1 : 0,
    row.since,
    row.notifiedAt,
    row.periodEnd ?? null,
    row.okStreak ?? 0,
    row.announced === false ? 0 : 1,
    row.sentLog === undefined || Object.keys(row.sentLog).length === 0 ? null : JSON.stringify(row.sentLog),
    row.pending === undefined || row.pending === null ? null : JSON.stringify(row.pending),
  );
}

export function deletePinStatesExcept(projectId: string, keep: readonly string[]): void {
  db.prepare(`DELETE FROM ops_pin_states WHERE project_id = ? AND pin_key NOT IN (SELECT value FROM json_each(?))`).run(projectId, JSON.stringify(keep));
}

export function deletePinState(projectId: string, pinKey: string): void {
  db.prepare(`DELETE FROM ops_pin_states WHERE project_id = ? AND pin_key = ?`).run(projectId, pinKey);
}

export const deleteProjectPinStates = (projectId: string): void => void db.prepare(`DELETE FROM ops_pin_states WHERE project_id = ?`).run(projectId);
