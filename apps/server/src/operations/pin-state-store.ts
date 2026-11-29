import { db } from "../db.js";
import type { PinState } from "./types.js";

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

export interface PinStateRow {
  projectId: string;
  pinKey: string;
  state: PinState;
  value: number | null;
  period: string | null;
  partial: boolean;
  since: number;
  notifiedAt: number | null;
}

interface Row {
  project_id: string;
  pin_key: string;
  state: PinState;
  value: number | null;
  period: string | null;
  partial: number;
  since: number;
  notified_at: number | null;
}

const toRow = (row: Row): PinStateRow => ({
  projectId: row.project_id,
  pinKey: row.pin_key,
  state: row.state,
  value: row.value,
  period: row.period,
  partial: row.partial === 1,
  since: row.since,
  notifiedAt: row.notified_at,
});

export function getPinState(projectId: string, pinKey: string): PinStateRow | null {
  const row = db.prepare(`SELECT project_id, pin_key, state, value, period, partial, since, notified_at FROM ops_pin_states WHERE project_id = ? AND pin_key = ?`).get(projectId, pinKey) as Row | undefined;
  return row ? toRow(row) : null;
}

export function listPinStates(projectId: string): PinStateRow[] {
  return (db.prepare(`SELECT project_id, pin_key, state, value, period, partial, since, notified_at FROM ops_pin_states WHERE project_id = ?`).all(projectId) as Row[]).map(toRow);
}

export function savePinState(row: PinStateRow): void {
  db.prepare(
    `INSERT INTO ops_pin_states (project_id, pin_key, state, value, period, partial, since, notified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, pin_key) DO UPDATE SET state = excluded.state, value = excluded.value, period = excluded.period, partial = excluded.partial, since = excluded.since, notified_at = excluded.notified_at`,
  ).run(row.projectId, row.pinKey, row.state, row.value, row.period, row.partial ? 1 : 0, row.since, row.notifiedAt);
}

export function deletePinStatesExcept(projectId: string, keep: readonly string[]): void {
  db.prepare(`DELETE FROM ops_pin_states WHERE project_id = ? AND pin_key NOT IN (SELECT value FROM json_each(?))`).run(projectId, JSON.stringify(keep));
}

export function deletePinState(projectId: string, pinKey: string): void {
  db.prepare(`DELETE FROM ops_pin_states WHERE project_id = ? AND pin_key = ?`).run(projectId, pinKey);
}

export const deleteProjectPinStates = (projectId: string): void => void db.prepare(`DELETE FROM ops_pin_states WHERE project_id = ?`).run(projectId);
