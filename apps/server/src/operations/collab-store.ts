import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import type { InvestigationRecord, InvestigationStatus, MessageKind, MessageRecord, RequestStatus } from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_investigations (
    id          TEXT PRIMARY KEY,
    root_run_id TEXT,
    agent_id    TEXT,
    question    TEXT,
    status      TEXT,
    depth       INTEGER,
    requests    INTEGER,
    reason      TEXT,
    created_at  INTEGER,
    closed_at   INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ops_investigations_status ON ops_investigations(status, created_at);
  CREATE TABLE IF NOT EXISTS ops_messages (
    id               TEXT PRIMARY KEY,
    investigation_id TEXT NOT NULL,
    run_id           TEXT,
    from_agent       TEXT,
    to_agent         TEXT,
    kind             TEXT,
    body             TEXT NOT NULL,
    refs             TEXT,
    status           TEXT,
    reply_to         TEXT,
    project_id       TEXT,
    error            TEXT,
    created_at       INTEGER,
    updated_at       INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ops_messages_investigation ON ops_messages(investigation_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_ops_messages_run ON ops_messages(run_id);
  CREATE TABLE IF NOT EXISTS ops_queue (
    id                 TEXT PRIMARY KEY,
    investigation_id   TEXT NOT NULL,
    kind               TEXT NOT NULL,
    agent_id           TEXT NOT NULL,
    message_id         TEXT,
    asker_run_id       TEXT,
    answers_message_id TEXT,
    depth              INTEGER NOT NULL,
    status             TEXT NOT NULL,
    run_id             TEXT,
    error              TEXT,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ops_queue_status ON ops_queue(status, created_at);
`);

export const QUEUE_KINDS = ["request", "answers"] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];
export type QueueStatus = "queued" | "started" | "done" | "failed";

export interface QueueItem {
  id: string;
  investigationId: string;
  kind: QueueKind;
  agentId: string;
  messageId: string | null;
  askerRunId: string | null;
  answersMessageId: string | null;
  depth: number;
  status: QueueStatus;
  runId: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

interface InvestigationRow {
  id: string;
  root_run_id: string;
  agent_id: string;
  question: string;
  status: InvestigationStatus;
  depth: number;
  requests: number;
  reason: string | null;
  created_at: number;
  closed_at: number | null;
}

interface MessageRow {
  id: string;
  investigation_id: string;
  run_id: string | null;
  from_agent: string | null;
  to_agent: string | null;
  kind: MessageKind;
  body: string;
  refs: string | null;
  status: RequestStatus | null;
  reply_to: string | null;
  project_id: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

interface QueueRow {
  id: string;
  investigation_id: string;
  kind: QueueKind;
  agent_id: string;
  message_id: string | null;
  asker_run_id: string | null;
  answers_message_id: string | null;
  depth: number;
  status: QueueStatus;
  run_id: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

const toInvestigation = (row: InvestigationRow): InvestigationRecord => ({
  id: row.id,
  rootRunId: row.root_run_id,
  agentId: row.agent_id,
  question: row.question,
  status: row.status,
  depth: row.depth,
  requests: row.requests,
  reason: row.reason,
  createdAt: row.created_at,
  closedAt: row.closed_at,
});

const toMessage = (row: MessageRow): MessageRecord => ({
  id: row.id,
  investigationId: row.investigation_id,
  runId: row.run_id,
  fromAgent: row.from_agent,
  toAgent: row.to_agent,
  kind: row.kind,
  body: row.body,
  refs: row.refs ? (JSON.parse(row.refs) as Record<string, string | null>) : {},
  status: row.status,
  replyTo: row.reply_to,
  projectId: row.project_id,
  error: row.error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toQueueItem = (row: QueueRow): QueueItem => ({
  id: row.id,
  investigationId: row.investigation_id,
  kind: row.kind,
  agentId: row.agent_id,
  messageId: row.message_id,
  askerRunId: row.asker_run_id,
  answersMessageId: row.answers_message_id,
  depth: row.depth,
  status: row.status,
  runId: row.run_id,
  error: row.error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const investigationColumns = `id, root_run_id, agent_id, question, status, depth, requests, reason, created_at, closed_at`;
const messageColumns = `id, investigation_id, run_id, from_agent, to_agent, kind, body, refs, status, reply_to, project_id, error, created_at, updated_at`;
const queueColumns = `id, investigation_id, kind, agent_id, message_id, asker_run_id, answers_message_id, depth, status, run_id, error, created_at, updated_at`;
const clamp = (value: number | undefined, fallback: number, max: number): number => Math.min(Math.max(Math.trunc(value ?? fallback) || fallback, 1), max);

export function createInvestigation(input: { rootRunId: string; agentId: string; question: string; now?: number }): InvestigationRecord {
  const id = randomUUID();
  db.prepare(`INSERT INTO ops_investigations (${investigationColumns}) VALUES (?, ?, ?, ?, 'open', 0, 0, NULL, ?, NULL)`).run(id, input.rootRunId, input.agentId, input.question, input.now ?? Date.now());
  return getInvestigation(id) as InvestigationRecord;
}

export function getInvestigation(id: string): InvestigationRecord | null {
  const row = db.prepare(`SELECT ${investigationColumns} FROM ops_investigations WHERE id = ?`).get(id) as InvestigationRow | undefined;
  return row ? toInvestigation(row) : null;
}

export function listInvestigations(filter: { status?: InvestigationStatus | null; agentId?: string | null; limit?: number } = {}): InvestigationRecord[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.status) {
    where.push(`status = ?`);
    params.push(filter.status);
  }
  if (filter.agentId) {
    where.push(`(agent_id = ? OR EXISTS (SELECT 1 FROM ops_messages m WHERE m.investigation_id = ops_investigations.id AND (m.from_agent = ? OR m.to_agent = ?)))`);
    params.push(filter.agentId, filter.agentId, filter.agentId);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT ${investigationColumns} FROM ops_investigations ${clause} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...params, clamp(filter.limit, 50, 500)) as InvestigationRow[];
  return rows.map(toInvestigation);
}

export const listOpenInvestigations = (): InvestigationRecord[] =>
  (db.prepare(`SELECT ${investigationColumns} FROM ops_investigations WHERE status = 'open' ORDER BY created_at`).all() as InvestigationRow[]).map(toInvestigation);

export function countRequest(id: string, depth: number): void {
  db.prepare(`UPDATE ops_investigations SET requests = requests + 1, depth = MAX(depth, ?) WHERE id = ?`).run(depth, id);
}

export function noteInvestigationReason(id: string, reason: string): void {
  db.prepare(`UPDATE ops_investigations SET reason = COALESCE(reason, ?) WHERE id = ?`).run(reason, id);
}

export function closeInvestigation(id: string, status: InvestigationStatus, reason: string | null, now: number = Date.now()): InvestigationRecord {
  db.prepare(`UPDATE ops_investigations SET status = ?, reason = COALESCE(reason, ?), closed_at = ? WHERE id = ? AND status = 'open'`).run(status, reason, now, id);
  return getInvestigation(id) as InvestigationRecord;
}

export interface NewMessage {
  investigationId: string;
  runId: string | null;
  fromAgent: string | null;
  toAgent: string | null;
  kind: MessageKind;
  body: string;
  refs?: Record<string, string | null>;
  status?: RequestStatus | null;
  replyTo?: string | null;
  projectId?: string | null;
  now?: number;
}

export function createMessage(input: NewMessage): MessageRecord {
  const id = randomUUID();
  const now = input.now ?? Date.now();
  db.prepare(`INSERT INTO ops_messages (${messageColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`).run(
    id,
    input.investigationId,
    input.runId,
    input.fromAgent,
    input.toAgent,
    input.kind,
    input.body,
    JSON.stringify(input.refs ?? {}),
    input.status ?? null,
    input.replyTo ?? null,
    input.projectId ?? null,
    now,
    now,
  );
  return getMessage(id) as MessageRecord;
}

export function getMessage(id: string): MessageRecord | null {
  const row = db.prepare(`SELECT ${messageColumns} FROM ops_messages WHERE id = ?`).get(id) as MessageRow | undefined;
  return row ? toMessage(row) : null;
}

export function setMessageStatus(id: string, status: RequestStatus, error: string | null = null, now: number = Date.now()): void {
  db.prepare(`UPDATE ops_messages SET status = ?, error = ?, updated_at = ? WHERE id = ?`).run(status, error, now, id);
}

export const listMessages = (investigationId: string): MessageRecord[] =>
  (db.prepare(`SELECT ${messageColumns} FROM ops_messages WHERE investigation_id = ? ORDER BY created_at, rowid`).all(investigationId) as MessageRow[]).map(toMessage);

export const requestsOfRun = (runId: string): MessageRecord[] =>
  (db.prepare(`SELECT ${messageColumns} FROM ops_messages WHERE run_id = ? AND kind = 'request' ORDER BY created_at, rowid`).all(runId) as MessageRow[]).map(toMessage);

export function answerOf(requestId: string): MessageRecord | null {
  const row = db.prepare(`SELECT ${messageColumns} FROM ops_messages WHERE reply_to = ? AND kind = 'answer' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(requestId) as MessageRow | undefined;
  return row ? toMessage(row) : null;
}

export function countRunMessages(runId: string, kind: MessageKind): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ops_messages WHERE run_id = ? AND kind = ?`).get(runId, kind) as { total: number }).total;
}

export interface NewQueueItem {
  investigationId: string;
  kind: QueueKind;
  agentId: string;
  messageId?: string | null;
  askerRunId?: string | null;
  answersMessageId: string | null;
  depth: number;
  now?: number;
}

export function enqueue(input: NewQueueItem): QueueItem {
  const id = randomUUID();
  const now = input.now ?? Date.now();
  db.prepare(`INSERT INTO ops_queue (${queueColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, NULL, ?, ?)`).run(
    id,
    input.investigationId,
    input.kind,
    input.agentId,
    input.messageId ?? null,
    input.askerRunId ?? null,
    input.answersMessageId,
    input.depth,
    now,
    now,
  );
  return getQueueItem(id) as QueueItem;
}

export function getQueueItem(id: string): QueueItem | null {
  const row = db.prepare(`SELECT ${queueColumns} FROM ops_queue WHERE id = ?`).get(id) as QueueRow | undefined;
  return row ? toQueueItem(row) : null;
}

export function nextQueued(): QueueItem | null {
  const row = db.prepare(`SELECT ${queueColumns} FROM ops_queue WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1`).get() as QueueRow | undefined;
  return row ? toQueueItem(row) : null;
}

export function queueItemOfRun(runId: string): QueueItem | null {
  const row = db.prepare(`SELECT ${queueColumns} FROM ops_queue WHERE run_id = ?`).get(runId) as QueueRow | undefined;
  return row ? toQueueItem(row) : null;
}

export function continuationOf(askerRunId: string): QueueItem | null {
  const row = db.prepare(`SELECT ${queueColumns} FROM ops_queue WHERE kind = 'answers' AND asker_run_id = ?`).get(askerRunId) as QueueRow | undefined;
  return row ? toQueueItem(row) : null;
}

export const listQueue = (statuses: readonly QueueStatus[]): QueueItem[] =>
  (db.prepare(`SELECT ${queueColumns} FROM ops_queue WHERE status IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`).all(JSON.stringify(statuses)) as QueueRow[]).map(toQueueItem);

export function updateQueueItem(id: string, patch: { status: QueueStatus; runId?: string | null; error?: string | null }, now: number = Date.now()): void {
  const current = getQueueItem(id);
  if (!current) return;
  db.prepare(`UPDATE ops_queue SET status = ?, run_id = ?, error = ?, updated_at = ? WHERE id = ?`).run(
    patch.status,
    patch.runId === undefined ? current.runId : patch.runId,
    patch.error === undefined ? current.error : patch.error,
    now,
    id,
  );
}

export interface PairCount {
  agentId: string;
  asked: number;
  answered: number;
}

export function talkedWith(agentId: string, since: number): PairCount[] {
  const asked = db
    .prepare(`SELECT to_agent AS other, COUNT(*) AS total FROM ops_messages WHERE kind = 'request' AND from_agent = ? AND to_agent IS NOT NULL AND created_at >= ? GROUP BY to_agent`)
    .all(agentId, since) as { other: string; total: number }[];
  const answered = db
    .prepare(`SELECT to_agent AS other, COUNT(*) AS total FROM ops_messages WHERE kind = 'answer' AND from_agent = ? AND to_agent IS NOT NULL AND created_at >= ? GROUP BY to_agent`)
    .all(agentId, since) as { other: string; total: number }[];
  const pairs = new Map<string, PairCount>();
  const slot = (other: string): PairCount => pairs.get(other) ?? pairs.set(other, { agentId: other, asked: 0, answered: 0 }).get(other) as PairCount;
  for (const row of asked) slot(row.other).asked = row.total;
  for (const row of answered) slot(row.other).answered = row.total;
  return [...pairs.values()].sort((a, b) => b.asked + b.answered - (a.asked + a.answered) || a.agentId.localeCompare(b.agentId));
}
