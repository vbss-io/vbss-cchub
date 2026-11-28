import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { NOTE_KINDS, type AgentMemoryConfig, type AgentNote, type NoteKind } from "./types.js";
import { bad, requiredText, valueReason } from "./validation.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_agent_notes (
    id           TEXT PRIMARY KEY,
    agent_id     TEXT NOT NULL,
    kind         TEXT NOT NULL,
    text         TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    confirmed_at INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    run_id       TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ops_agent_notes_agent ON ops_agent_notes(agent_id, confirmed_at);
  CREATE TABLE IF NOT EXISTS ops_note_writes (
    run_id TEXT PRIMARY KEY,
    writes INTEGER NOT NULL
  );
`);

export const NOTE_TEXT_MAX = 600;
export const MAX_NOTES_PER_RUN = 5;
const DAY_MS = 86_400_000;

type MemorySettings = Pick<AgentMemoryConfig, "maxNotes" | "ttlDays">;

interface NoteRow {
  id: string;
  agent_id: string;
  kind: NoteKind;
  text: string;
  created_at: number;
  confirmed_at: number;
  expires_at: number;
  run_id: string | null;
}

const columns = `id, agent_id, kind, text, created_at, confirmed_at, expires_at, run_id`;

const toNote = (row: NoteRow, settings: MemorySettings): AgentNote => ({
  id: row.id,
  agentId: row.agent_id,
  kind: row.kind,
  text: row.text,
  createdAt: row.created_at,
  confirmedAt: row.confirmed_at,
  expiresAt: row.confirmed_at + settings.ttlDays * DAY_MS,
});

function expire(agentId: string, settings: MemorySettings, now: number): void {
  db.prepare(`DELETE FROM ops_agent_notes WHERE agent_id = ? AND confirmed_at + ? <= ?`).run(agentId, settings.ttlDays * DAY_MS, now);
}

function trim(agentId: string, settings: MemorySettings, keepRun: string | null): void {
  const rows = db.prepare(`SELECT id, run_id FROM ops_agent_notes WHERE agent_id = ? ORDER BY confirmed_at ASC, created_at ASC, rowid ASC`).all(agentId) as { id: string; run_id: string | null }[];
  let excess = rows.length - settings.maxNotes;
  const evict = db.prepare(`DELETE FROM ops_agent_notes WHERE id = ?`);
  for (const row of rows) {
    if (excess <= 0) break;
    if (keepRun !== null && row.run_id === keepRun) continue;
    evict.run(row.id);
    excess -= 1;
  }
  if (excess > 0) throw new BadRequestError(`this agent keeps at most ${settings.maxNotes} notes and this run already wrote that many; confirm or forget notes instead of adding more`);
}

export function listActiveNotes(agentId: string, settings: MemorySettings, now: number = Date.now()): AgentNote[] {
  db.transaction(() => {
    expire(agentId, settings, now);
    trim(agentId, settings, null);
  })();
  const rows = db.prepare(`SELECT ${columns} FROM ops_agent_notes WHERE agent_id = ? ORDER BY confirmed_at DESC, created_at DESC, rowid DESC`).all(agentId) as NoteRow[];
  return rows.map((row) => toNote(row, settings));
}

export function countActiveNotes(agentId: string, settings: MemorySettings, now: number = Date.now()): number {
  const row = db.prepare(`SELECT COUNT(*) AS total FROM ops_agent_notes WHERE agent_id = ? AND confirmed_at + ? > ?`).get(agentId, settings.ttlDays * DAY_MS, now) as { total: number };
  return Math.min(row.total, settings.maxNotes);
}

function ownRow(agentId: string, noteId: string): NoteRow {
  const row = db.prepare(`SELECT ${columns} FROM ops_agent_notes WHERE id = ? AND agent_id = ?`).get(noteId, agentId) as NoteRow | undefined;
  if (!row) throw new NotFoundError("note not found");
  return row;
}

export function countRunNoteWrites(runId: string): number {
  const row = db.prepare(`SELECT writes FROM ops_note_writes WHERE run_id = ?`).get(runId) as { writes: number } | undefined;
  return row?.writes ?? 0;
}

function countWrite(runId: string): void {
  db.prepare(`INSERT INTO ops_note_writes (run_id, writes) VALUES (?, 1) ON CONFLICT(run_id) DO UPDATE SET writes = writes + 1`).run(runId);
}

export interface NewNote {
  text: unknown;
  kind: unknown;
  replaces?: string | null;
}

export function parseNoteKind(value: unknown): NoteKind {
  return NOTE_KINDS.find((kind) => kind === value) ?? bad(`kind must be one of: ${NOTE_KINDS.join(", ")}`);
}

const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function rememberNote(agentId: string, runId: string, input: NewNote, settings: MemorySettings, now: number = Date.now()): AgentNote {
  const text = requiredText(input.text, "text", NOTE_TEXT_MAX).trim();
  const kind = parseNoteKind(input.kind);
  const secret = valueReason(text);
  if (secret !== null) throw new BadRequestError(`a note ${secret}; notes must never hold secrets`);
  const saved = db.transaction((): string => {
    expire(agentId, settings, now);
    if (input.replaces) {
      const target = ownRow(agentId, input.replaces);
      countWrite(runId);
      db.prepare(`UPDATE ops_agent_notes SET kind = ?, text = ?, confirmed_at = ?, expires_at = ?, run_id = ? WHERE id = ?`).run(kind, text, now, now + settings.ttlDays * DAY_MS, runId, target.id);
      return target.id;
    }
    const existing = (db.prepare(`SELECT ${columns} FROM ops_agent_notes WHERE agent_id = ?`).all(agentId) as NoteRow[]).find((row) => sameText(row.text, text));
    if (existing) {
      countWrite(runId);
      db.prepare(`UPDATE ops_agent_notes SET kind = ?, confirmed_at = ?, expires_at = ?, run_id = ? WHERE id = ?`).run(kind, now, now + settings.ttlDays * DAY_MS, runId, existing.id);
      return existing.id;
    }
    const id = randomUUID();
    countWrite(runId);
    db.prepare(`INSERT INTO ops_agent_notes (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, agentId, kind, text, now, now, now + settings.ttlDays * DAY_MS, runId);
    trim(agentId, settings, runId);
    return id;
  })();
  return toNote(ownRow(agentId, saved), settings);
}

export function confirmNote(agentId: string, noteId: string, settings: MemorySettings, now: number = Date.now()): AgentNote {
  expire(agentId, settings, now);
  const note = ownRow(agentId, noteId);
  db.prepare(`UPDATE ops_agent_notes SET confirmed_at = ?, expires_at = ? WHERE id = ?`).run(now, now + settings.ttlDays * DAY_MS, note.id);
  return toNote(ownRow(agentId, noteId), settings);
}

export function forgetNote(agentId: string, noteId: string): void {
  ownRow(agentId, noteId);
  db.prepare(`DELETE FROM ops_agent_notes WHERE id = ?`).run(noteId);
}

export function clearNotes(agentId: string): number {
  return db.prepare(`DELETE FROM ops_agent_notes WHERE agent_id = ?`).run(agentId).changes;
}
