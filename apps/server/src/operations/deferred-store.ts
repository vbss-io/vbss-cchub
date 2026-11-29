import { randomUUID } from "node:crypto";
import { db } from "../db.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_deferred_questions (
    id               TEXT PRIMARY KEY,
    asker_agent_id   TEXT NOT NULL,
    target_agent_id  TEXT NOT NULL,
    project_id       TEXT,
    question         TEXT NOT NULL,
    asker_run_id     TEXT,
    status           TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    delivered_run_id TEXT,
    report_id        TEXT,
    answered_at      INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ops_deferred_target ON ops_deferred_questions(target_agent_id, status, created_at);
`);

export const DEFERRED_PER_PAIR = 3;
export const DEFERRED_TTL_DAYS = 30;
export const DEFERRED_PER_PROMPT = 10;
const DAY_MS = 86_400_000;

export type DeferredStatus = "pending" | "answered";

export interface DeferredQuestion {
  id: string;
  askerAgentId: string;
  targetAgentId: string;
  projectId: string | null;
  question: string;
  askerRunId: string | null;
  status: DeferredStatus;
  createdAt: number;
  deliveredRunId: string | null;
  reportId: string | null;
  answeredAt: number | null;
}

interface DeferredRow {
  id: string;
  asker_agent_id: string;
  target_agent_id: string;
  project_id: string | null;
  question: string;
  asker_run_id: string | null;
  status: DeferredStatus;
  created_at: number;
  delivered_run_id: string | null;
  report_id: string | null;
  answered_at: number | null;
}

const columns = `id, asker_agent_id, target_agent_id, project_id, question, asker_run_id, status, created_at, delivered_run_id, report_id, answered_at`;

const toDeferred = (row: DeferredRow): DeferredQuestion => ({
  id: row.id,
  askerAgentId: row.asker_agent_id,
  targetAgentId: row.target_agent_id,
  projectId: row.project_id,
  question: row.question,
  askerRunId: row.asker_run_id,
  status: row.status,
  createdAt: row.created_at,
  deliveredRunId: row.delivered_run_id,
  reportId: row.report_id,
  answeredAt: row.answered_at,
});

export function dropStaleDeferred(now: number): number {
  return db.prepare(`DELETE FROM ops_deferred_questions WHERE created_at <= ?`).run(now - DEFERRED_TTL_DAYS * DAY_MS).changes;
}

export function countPendingPair(askerAgentId: string, targetAgentId: string): number {
  return (
    db.prepare(`SELECT COUNT(*) AS total FROM ops_deferred_questions WHERE asker_agent_id = ? AND target_agent_id = ? AND status = 'pending'`).get(askerAgentId, targetAgentId) as { total: number }
  ).total;
}

export interface NewDeferred {
  askerAgentId: string;
  targetAgentId: string;
  projectId: string | null;
  question: string;
  askerRunId: string | null;
  now: number;
}

export function insertDeferred(input: NewDeferred): DeferredQuestion {
  const id = randomUUID();
  db.prepare(`INSERT INTO ops_deferred_questions (${columns}) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL, NULL)`).run(
    id,
    input.askerAgentId,
    input.targetAgentId,
    input.projectId,
    input.question,
    input.askerRunId,
    input.now,
  );
  return getDeferred(id) as DeferredQuestion;
}

export function getDeferred(id: string): DeferredQuestion | null {
  const row = db.prepare(`SELECT ${columns} FROM ops_deferred_questions WHERE id = ?`).get(id) as DeferredRow | undefined;
  return row ? toDeferred(row) : null;
}

export function pendingDeferredFor(targetAgentId: string, now: number, limit: number = DEFERRED_PER_PROMPT): DeferredQuestion[] {
  dropStaleDeferred(now);
  const rows = db.prepare(`SELECT ${columns} FROM ops_deferred_questions WHERE target_agent_id = ? AND status = 'pending' ORDER BY created_at, rowid LIMIT ?`).all(targetAgentId, limit) as DeferredRow[];
  return rows.map(toDeferred);
}

export function markDelivered(ids: readonly string[], runId: string): void {
  const mark = db.prepare(`UPDATE ops_deferred_questions SET delivered_run_id = ? WHERE id = ? AND status = 'pending'`);
  for (const id of ids) mark.run(runId, id);
}

export function answerDelivered(runId: string, reportId: string, now: number): number {
  return db.prepare(`UPDATE ops_deferred_questions SET status = 'answered', report_id = ?, answered_at = ? WHERE delivered_run_id = ? AND status = 'pending'`).run(reportId, now, runId).changes;
}

export const DEFERRED_LIST_MAX = 50;

export function listPendingDeferred(filter: { from?: string | null; to?: string | null } = {}): DeferredQuestion[] {
  const where = [`status = 'pending'`];
  const params: string[] = [];
  if (filter.from) {
    where.push(`asker_agent_id = ?`);
    params.push(filter.from);
  }
  if (filter.to) {
    where.push(`target_agent_id = ?`);
    params.push(filter.to);
  }
  const rows = db.prepare(`SELECT ${columns} FROM ops_deferred_questions WHERE ${where.join(" AND ")} ORDER BY created_at, rowid`).all(...params) as DeferredRow[];
  return rows.map(toDeferred);
}

export function dismissDeferred(id: string): boolean {
  return db.prepare(`DELETE FROM ops_deferred_questions WHERE id = ? AND status = 'pending'`).run(id).changes > 0;
}
