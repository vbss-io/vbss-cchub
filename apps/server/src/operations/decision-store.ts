import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { bad } from "./validation.js";
import { DECISION_STATUSES, type DecisionRecord, type DecisionStatus, type OpsReportPayload } from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_decisions (
    id            TEXT PRIMARY KEY,
    report_id     TEXT NOT NULL,
    agent_id      TEXT NOT NULL,
    projects      TEXT NOT NULL,
    question      TEXT NOT NULL,
    options       TEXT NOT NULL,
    owner         TEXT,
    due           TEXT,
    status        TEXT NOT NULL,
    snoozed_until INTEGER,
    resolution    TEXT,
    created_at    INTEGER,
    updated_at    INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ops_decisions_agent ON ops_decisions(agent_id, status);
  CREATE INDEX IF NOT EXISTS idx_ops_decisions_status ON ops_decisions(status, created_at);
`);

export const MAX_RESOLUTION = 2000;
export const DECISION_LIMIT_DEFAULT = 200;

export class DecisionConflictError extends Error {
  readonly status = 409;
}

const TRANSITIONS: Record<DecisionStatus, readonly DecisionStatus[]> = {
  open: ["acknowledged", "snoozed", "resolved"],
  acknowledged: ["open", "snoozed", "resolved"],
  snoozed: ["open", "acknowledged", "snoozed", "resolved"],
  resolved: ["open"],
};

interface DecisionRow {
  id: string;
  report_id: string;
  agent_id: string;
  projects: string;
  question: string;
  options: string;
  owner: string | null;
  due: string | null;
  status: DecisionStatus;
  snoozed_until: number | null;
  resolution: string | null;
  created_at: number;
  updated_at: number;
}

const columns = `id, report_id, agent_id, projects, question, options, owner, due, status, snoozed_until, resolution, created_at, updated_at`;

const toDecision = (row: DecisionRow): DecisionRecord => ({
  id: row.id,
  reportId: row.report_id,
  agentId: row.agent_id,
  projects: JSON.parse(row.projects) as string[],
  question: row.question,
  options: JSON.parse(row.options) as string[],
  owner: row.owner,
  due: row.due,
  status: row.status,
  snoozedUntil: row.snoozed_until,
  resolution: row.resolution,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function normalizeQuestion(question: string): string {
  return question
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function revertSnoozed(now: number): number {
  return db
    .prepare(`UPDATE ops_decisions SET status = 'open', snoozed_until = NULL, updated_at = ? WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?`)
    .run(now, now).changes;
}

export function getDecision(id: string, now: number = Date.now()): DecisionRecord | null {
  revertSnoozed(now);
  const row = db.prepare(`SELECT ${columns} FROM ops_decisions WHERE id = ?`).get(id) as DecisionRow | undefined;
  return row ? toDecision(row) : null;
}

export interface DecisionFilter {
  status?: DecisionStatus | null;
  projectId?: string | null;
  limit?: number;
  now?: number;
}

export function listDecisions(filter: DecisionFilter = {}): DecisionRecord[] {
  revertSnoozed(filter.now ?? Date.now());
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? DECISION_LIMIT_DEFAULT) || DECISION_LIMIT_DEFAULT, 1), 1000);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.status) {
    where.push(`status = ?`);
    params.push(filter.status);
  }
  if (filter.projectId) {
    where.push(`EXISTS (SELECT 1 FROM json_each(projects) j WHERE j.value = ?)`);
    params.push(filter.projectId);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT ${columns} FROM ops_decisions ${clause} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...params, limit) as DecisionRow[];
  return rows.map(toDecision);
}

export interface DecisionSource {
  reportId: string;
  agentId: string;
  projects: string[];
  payload: OpsReportPayload;
  now?: number;
}

export function recordDecisions(source: DecisionSource): DecisionRecord[] {
  const now = source.now ?? Date.now();
  const stored: string[] = [];
  const apply = db.transaction(() => {
    revertSnoozed(now);
    const active = db.prepare(`SELECT id, question FROM ops_decisions WHERE agent_id = ? AND status != 'resolved' ORDER BY created_at, rowid`).all(source.agentId) as { id: string; question: string }[];
    const byQuestion = new Map(active.map((row) => [normalizeQuestion(row.question), row.id]));
    for (const decision of source.payload.decisions) {
      const key = normalizeQuestion(decision.question);
      if (key === "") continue;
      const existing = byQuestion.get(key);
      if (existing) {
        db.prepare(`UPDATE ops_decisions SET report_id = ?, projects = ?, question = ?, options = ?, owner = ?, due = ?, updated_at = ? WHERE id = ?`).run(
          source.reportId,
          JSON.stringify(source.projects),
          decision.question,
          JSON.stringify(decision.options),
          decision.owner,
          decision.due,
          now,
          existing,
        );
        if (!stored.includes(existing)) stored.push(existing);
        continue;
      }
      const id = randomUUID();
      db.prepare(
        `INSERT INTO ops_decisions (id, report_id, agent_id, projects, question, options, owner, due, status, snoozed_until, resolution, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, ?)`,
      ).run(id, source.reportId, source.agentId, JSON.stringify(source.projects), decision.question, JSON.stringify(decision.options), decision.owner, decision.due, now, now);
      byQuestion.set(key, id);
      stored.push(id);
    }
  });
  apply();
  return stored.map((id) => getDecision(id, now) as DecisionRecord);
}

export interface DecisionPatch {
  status: DecisionStatus;
  snoozedUntil?: number | null;
  resolution?: string | null;
}

export function parseDecisionStatus(value: unknown, path = "status"): DecisionStatus {
  return DECISION_STATUSES.find((status) => status === value) ?? bad(`${path} must be one of: ${DECISION_STATUSES.join(", ")}`);
}

export function updateDecision(id: string, patch: DecisionPatch, now: number = Date.now()): DecisionRecord {
  const current = getDecision(id, now);
  if (!current) throw new NotFoundError("decision not found");
  if (!TRANSITIONS[current.status].includes(patch.status)) throw new DecisionConflictError(`a ${current.status} decision cannot become ${patch.status}`);
  const snoozedUntil = patch.status === "snoozed" ? (patch.snoozedUntil ?? null) : null;
  if (patch.status === "snoozed" && (snoozedUntil === null || snoozedUntil <= now)) throw new BadRequestError("snoozedUntil must be a future timestamp in milliseconds");
  if (patch.status !== "snoozed" && patch.snoozedUntil !== undefined && patch.snoozedUntil !== null) throw new BadRequestError("snoozedUntil only applies to snoozed decisions");
  const resolution = patch.status === "resolved" ? (patch.resolution ?? current.resolution) : null;
  if (patch.status !== "resolved" && patch.resolution !== undefined && patch.resolution !== null) throw new BadRequestError("resolution only applies to resolved decisions");
  if (resolution !== null && resolution.length > MAX_RESOLUTION) throw new BadRequestError(`resolution must be at most ${MAX_RESOLUTION} characters`);
  db.prepare(`UPDATE ops_decisions SET status = ?, snoozed_until = ?, resolution = ?, updated_at = ? WHERE id = ?`).run(patch.status, snoozedUntil, resolution, now, id);
  return getDecision(id, now) as DecisionRecord;
}
