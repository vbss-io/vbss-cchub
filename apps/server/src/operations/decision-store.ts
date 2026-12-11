import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { APPROVALS_KEPT, type ApprovalInput } from "./approved-actions.js";
import { cleanOptions, parseDecisionActions, stripHiddenText } from "./decision-action-parse.js";
import { resolveProjectRef } from "./project-slug.js";
import { getAgent, listProjects } from "./store.js";
import { bad } from "./validation.js";
import { DECISION_STATUSES, type DecisionAction, type DecisionActionRun, type DecisionApproval, type DecisionAttempt, type DecisionRecord, type DecisionStatus, type OpsReportPayload, type RunTrigger } from "./types.js";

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

const decisionTableColumns = new Set((db.prepare(`PRAGMA table_info(ops_decisions)`).all() as { name: string }[]).map((column) => column.name));
if (!decisionTableColumns.has("topic")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN topic TEXT`);
if (!decisionTableColumns.has("duplicate_of")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN duplicate_of TEXT`);
if (!decisionTableColumns.has("chosen_option")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN chosen_option TEXT`);
if (!decisionTableColumns.has("similar_to")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN similar_to TEXT`);
if (!decisionTableColumns.has("contributed")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN contributed INTEGER NOT NULL DEFAULT 0`);
if (!decisionTableColumns.has("raised_count")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN raised_count INTEGER NOT NULL DEFAULT 1`);
if (!decisionTableColumns.has("follow_up_at")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN follow_up_at INTEGER`);
if (!decisionTableColumns.has("outcome")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN outcome TEXT`);
if (!decisionTableColumns.has("outcome_at")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN outcome_at INTEGER`);
if (!decisionTableColumns.has("resolved_at")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN resolved_at INTEGER`);
if (!decisionTableColumns.has("actions")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN actions TEXT NOT NULL DEFAULT '[]'`);
if (!decisionTableColumns.has("action_run")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN action_run TEXT`);
if (!decisionTableColumns.has("done")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN done INTEGER NOT NULL DEFAULT 0`);
if (!decisionTableColumns.has("attempts")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN attempts TEXT NOT NULL DEFAULT '[]'`);
if (!decisionTableColumns.has("action_history")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN action_history TEXT NOT NULL DEFAULT '[]'`);
if (!decisionTableColumns.has("approvals")) db.exec(`ALTER TABLE ops_decisions ADD COLUMN approvals TEXT NOT NULL DEFAULT '[]'`);

export const MAX_RESOLUTION = 2000;
export const MAX_OUTCOME = 2000;
export const FOLLOW_UP_DAYS_MAX = 365;
export const TOPIC_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const DECISION_OPTIONS_MAX = 10;
export const OPTION_SIMILARITY = 0.6;
const OPTION_TOKEN_MIN = 4;
export const SIMILARITY_THRESHOLD = 0.5;
export const RESOLVED_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
export const DECISION_LIMIT_DEFAULT = 200;
export const ACTION_HISTORY_MAX = 5;
export const ATTEMPTS_MAX = 5;
export const WORKED_DEFAULT_OUTCOME = "Worked.";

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
  topic: string | null;
  duplicate_of: string | null;
  chosen_option: string | null;
  raised_count: number;
  similar_to: string | null;
  follow_up_at: number | null;
  outcome: string | null;
  outcome_at: number | null;
  resolved_at: number | null;
  actions: string;
  action_run: string | null;
  action_history: string;
  done: number;
  attempts: string;
  approvals: string;
  created_at: number;
  updated_at: number;
}

const columns = `id, report_id, agent_id, projects, question, options, owner, due, status, snoozed_until, resolution, topic, duplicate_of, chosen_option, raised_count,
  CASE WHEN similar_to IS NOT NULL AND EXISTS (SELECT 1 FROM ops_decisions target WHERE target.id = ops_decisions.similar_to) THEN similar_to END AS similar_to, follow_up_at, outcome, outcome_at, resolved_at, actions, action_run, action_history, done, attempts, approvals, created_at, updated_at`;

const parseJson = <T>(text: string | null, fallback: T): T => {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

const readRun = (run: DecisionActionRun | null): DecisionActionRun | null => (run === null ? null : { ...run, origin: run.origin === "owner" ? "owner" : "option", agentId: run.agentId ?? null, summary: run.summary ?? null });

const runKey = (run: DecisionActionRun): string => `${run.startedAt}:${run.agentRunId ?? ""}:${run.taskId ?? ""}`;

const readHistory = (text: string, latest: DecisionActionRun | null): DecisionActionRun[] => {
  const stored = parseJson<DecisionActionRun[]>(text, []).map((run) => readRun(run) as DecisionActionRun);
  return stored.filter((run) => latest === null || runKey(run) !== runKey(latest)).slice(0, ACTION_HISTORY_MAX);
};

const toDecision = (row: DecisionRow): DecisionRecord => {
  const actionRun = readRun(parseJson<DecisionActionRun | null>(row.action_run, null));
  return toRecord(row, actionRun);
};

const toRecord = (row: DecisionRow, actionRun: DecisionActionRun | null): DecisionRecord => ({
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
  topic: row.topic,
  duplicateOf: row.duplicate_of,
  chosenOption: row.chosen_option,
  raisedCount: row.raised_count,
  similarTo: row.similar_to,
  followUpAt: row.follow_up_at,
  outcome: row.outcome,
  outcomeAt: row.outcome_at,
  resolvedAt: row.resolved_at,
  actions: parseJson<DecisionAction[]>(row.actions, []),
  actionRun,
  actionHistory: readHistory(row.action_history, actionRun),
  done: row.done === 1,
  attempts: parseJson<DecisionAttempt[]>(row.attempts, []).slice(0, ATTEMPTS_MAX),
  approvals: parseJson<DecisionApproval[]>(row.approvals, []).slice(0, APPROVALS_KEPT),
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
    .prepare(`UPDATE ops_decisions SET status = 'open', snoozed_until = NULL, updated_at = MAX(?, updated_at + 1) WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?`)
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
  followUpDue?: boolean;
  limit?: number;
  now?: number;
}

const DUE_CLAUSE = `status = 'resolved' AND follow_up_at IS NOT NULL AND follow_up_at <= ? AND outcome IS NULL`;

export const isFollowUpDue = (decision: DecisionRecord, now: number): boolean =>
  decision.status === "resolved" && decision.followUpAt !== null && decision.followUpAt <= now && decision.outcome === null;

export function countFollowUpsDue(now: number = Date.now()): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ops_decisions WHERE ${DUE_CLAUSE}`).get(now) as { total: number }).total;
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
  if (filter.followUpDue) {
    where.push(DUE_CLAUSE);
    params.push(filter.now ?? Date.now());
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT ${columns} FROM ops_decisions ${clause} ORDER BY ${filter.followUpDue ? "follow_up_at ASC, " : ""}created_at DESC, rowid DESC LIMIT ?`).all(...params, limit) as DecisionRow[];
  return rows.map(toDecision);
}

export interface DecisionSource {
  reportId: string;
  agentId: string;
  projects: string[];
  payload: OpsReportPayload;
  trigger?: RunTrigger;
  dropped?: string[];
  now?: number;
}

export type RaiseOutcome = "created" | "updated" | "already-resolved" | "similar";

export interface RaisedDecision {
  reportId: string;
  agentId: string;
  projects: string[];
  question: string;
  options: string[];
  owner: string | null;
  due: string | null;
  topic?: string | null;
  decisionId?: string | null;
  actions?: DecisionAction[];
  distinct?: boolean;
  source?: "tool" | "report";
  now?: number;
}

export interface RaiseResult {
  outcome: RaiseOutcome;
  decision: DecisionRecord;
  candidates: DecisionRecord[];
}

export const SIMILAR_CANDIDATES_MAX = 3;

export const parseTopic = (value: unknown, path = "topic"): string | null => {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && TOPIC_RE.test(value) ? value : bad(`${path} must be a slug of lowercase letters, digits and hyphens, at most 60 characters`);
};

const questionTokens = (question: string): string[] => normalizeQuestion(question).split(" ");

export function normalizeNumber(raw: string): string {
  if (/^\d{1,3}([.,]\d{3})+$/.test(raw)) return raw.replace(/[.,]/g, "");
  const parts = raw.replace(/,/g, ".").split(".");
  const whole = (parts[0] as string).replace(/^0+(?=\d)/, "");
  if (parts.length !== 2) return parts.join("").replace(/^0+(?=\d)/, "");
  const fraction = (parts[1] as string).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

export function digitTokens(question: string): Set<string> {
  const text = question
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
  const found = new Set<string>();
  for (const word of text.split(/[^\p{L}\p{N}.,]+/u)) {
    const clean = word.replace(/^[.,]+|[.,]+$/g, "");
    if (!/\d/.test(clean)) continue;
    if (/^\d+(?:[.,]\d+)*$/.test(clean)) found.add(normalizeNumber(clean));
    else for (const piece of clean.split(/[.,]+/)) if (/\d/.test(piece)) found.add(piece);
  }
  return found;
}

export function significantTokens(question: string): Set<string> {
  return new Set([...questionTokens(question).filter((token) => token.length >= 4 && !/\d/.test(token)), ...digitTokens(question)]);
}

export function similarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

const sameSet = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean => left.size === right.size && [...left].every((item) => right.has(item));

const projectsOverlap = (left: readonly string[], right: readonly string[]): boolean => left.length === 0 || right.length === 0 || left.some((project) => right.includes(project));

const union = (current: readonly string[], extra: readonly string[]): string[] => [...new Set([...current, ...extra])];

const optionTokens = (option: string): Set<string> => new Set(questionTokens(option).filter((token) => token.length >= OPTION_TOKEN_MIN));

export const nearDuplicateOption = (left: string, right: string): boolean =>
  normalizeQuestion(left) === normalizeQuestion(right) || similarity(optionTokens(left), optionTokens(right)) >= OPTION_SIMILARITY;

function mergeOptions(current: readonly string[], extra: readonly string[]): string[] {
  const merged = [...current];
  for (const option of extra) if (merged.length < DECISION_OPTIONS_MAX && !merged.some((known) => nearDuplicateOption(known, option))) merged.push(option);
  return merged;
}

interface PoolEntry {
  record: DecisionRecord;
  text: string;
  projects: readonly string[];
}

function similarTo(pool: readonly PoolEntry[], input: RaisedDecision): DecisionRecord[] {
  const wanted = significantTokens(input.question);
  const digits = digitTokens(input.question);
  const best = new Map<string, { record: DecisionRecord; score: number }>();
  for (const entry of pool) {
    if (!projectsOverlap(entry.projects, input.projects) || !sameSet(digits, digitTokens(entry.text))) continue;
    const score = similarity(wanted, significantTokens(entry.text));
    if (score >= SIMILARITY_THRESHOLD && score > (best.get(entry.record.id)?.score ?? 0)) best.set(entry.record.id, { record: entry.record, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt).map((item) => item.record);
}

function finalTarget(start: DecisionRecord): DecisionRecord | null {
  const seen = new Set<string>([start.id]);
  let current: DecisionRecord = start;
  while (current.duplicateOf !== null) {
    if (seen.has(current.duplicateOf)) return null;
    seen.add(current.duplicateOf);
    const row = db.prepare(`SELECT ${columns} FROM ops_decisions WHERE id = ?`).get(current.duplicateOf) as DecisionRow | undefined;
    if (!row) return null;
    current = toDecision(row);
  }
  return current;
}

function rows(where: string, ...params: (string | number)[]): DecisionRecord[] {
  return (db.prepare(`SELECT ${columns} FROM ops_decisions WHERE ${where} ORDER BY created_at, rowid`).all(...params) as DecisionRow[]).map(toDecision);
}

const hasDuplicates = (id: string): boolean => db.prepare(`SELECT 1 FROM ops_decisions WHERE duplicate_of = ? LIMIT 1`).get(id) !== undefined;

function reraise(existing: DecisionRecord, input: RaisedDecision, topic: string | null, now: number, landing: boolean): void {
  const same = existing.agentId === input.agentId && !landing && !hasDuplicates(existing.id);
  const replaces = same && input.options.length > 0;
  const actions = replaces ? (input.actions ?? []) : existing.actions;
  db.prepare(`UPDATE ops_decisions SET report_id = ?, projects = ?, question = ?, options = ?, actions = ?, owner = ?, due = ?, topic = ?, raised_count = raised_count + 1, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(
    input.reportId,
    JSON.stringify(same ? (input.projects.length > 0 ? input.projects : existing.projects) : union(existing.projects, input.projects)),
    same ? input.question : existing.question,
    JSON.stringify(same ? (replaces ? input.options : existing.options) : mergeOptions(existing.options, input.options)),
    JSON.stringify(actions),
    same ? (input.owner ?? existing.owner) : (existing.owner ?? input.owner),
    same ? (input.due ?? existing.due) : (existing.due ?? input.due),
    same ? (topic ?? existing.topic) : (existing.topic ?? topic),
    now,
    existing.id,
  );
}

function insertDecision(input: RaisedDecision, topic: string | null, similar: string | null, now: number): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO ops_decisions (id, report_id, agent_id, projects, question, options, actions, owner, due, status, snoozed_until, resolution, topic, duplicate_of, chosen_option, raised_count, similar_to, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, NULL, NULL, 1, ?, ?, ?)`,
  ).run(id, input.reportId, input.agentId, JSON.stringify(input.projects), input.question, JSON.stringify(input.options), JSON.stringify(input.actions ?? []), input.owner, input.due, topic, similar, now, now);
  return id;
}

export function raiseDecision(given: RaisedDecision): RaiseResult | null {
  const kept = given.options.slice(0, DECISION_OPTIONS_MAX);
  const input = given.options.length > DECISION_OPTIONS_MAX ? { ...given, options: kept, actions: given.actions?.filter((action) => kept.includes(action.option)) } : given;
  const key = normalizeQuestion(input.question);
  if (key === "") return null;
  const now = input.now ?? Date.now();
  const topic = parseTopic(input.topic);
  const report = input.source === "report";
  const overridden = !report && input.distinct === true;
  const updated = (record: DecisionRecord, landing: boolean): RaiseResult => {
    reraise(record, input, topic, now, landing);
    return { outcome: "updated", decision: getDecision(record.id, now) as DecisionRecord, candidates: [] };
  };
  return db.transaction((): RaiseResult => {
    revertSnoozed(now);
    const since = now - RESOLVED_WINDOW_DAYS * DAY_MS;
    const active = rows(`status != 'resolved'`);
    const given = input.decisionId ? (db.prepare(`SELECT ${columns} FROM ops_decisions WHERE id = ?`).get(input.decisionId) as DecisionRow | undefined) : undefined;
    const named = given ? toDecision(given) : null;
    let idUsable = false;
    if (named && named.status !== "resolved") return updated(named, false);
    if (named && named.duplicateOf !== null) {
      const final = finalTarget(named);
      if (final && final.status !== "resolved") return updated(final, true);
      if (final) {
        idUsable = true;
        if (final.updatedAt >= since && projectsOverlap(final.projects, input.projects) && !overridden) return { outcome: "already-resolved", decision: final, candidates: [] };
      }
    }
    const merged = rows(`status = 'resolved' AND duplicate_of IS NOT NULL`);
    if (!idUsable) {
      const direct = (topic ? active.find((item) => item.topic === topic) : undefined) ?? active.find((item) => normalizeQuestion(item.question) === key);
      if (direct) return updated(direct, false);
      const viaMerged = (topic ? merged.find((item) => item.topic === topic) : undefined) ?? merged.find((item) => normalizeQuestion(item.question) === key);
      const target = viaMerged ? finalTarget(viaMerged) : null;
      if (target && target.status !== "resolved") return updated(target, true);
      if (target && target.updatedAt >= since && projectsOverlap(target.projects, input.projects) && !overridden) return { outcome: "already-resolved", decision: target, candidates: [] };
      const settled = rows(`status = 'resolved' AND duplicate_of IS NULL AND updated_at >= ?`, since).filter((item) => projectsOverlap(item.projects, input.projects));
      const closed = (topic ? settled.find((item) => item.topic === topic) : undefined) ?? settled.find((item) => normalizeQuestion(item.question) === key);
      if (closed && !overridden) return { outcome: "already-resolved", decision: closed, candidates: [] };
    }
    const pool: PoolEntry[] = [...active, ...rows(`status = 'resolved' AND duplicate_of IS NULL AND updated_at >= ?`, since)].map((record) => ({ record, text: record.question, projects: record.projects }));
    for (const item of merged) {
      const final = finalTarget(item);
      if (final && (final.status !== "resolved" || final.updatedAt >= since)) pool.push({ record: final, text: item.question, projects: item.projects });
    }
    const similar = similarTo(pool, input);
    if (!report && similar.length > 0 && !overridden) {
      return { outcome: "similar", decision: similar[0] as DecisionRecord, candidates: similar.slice(0, SIMILAR_CANDIDATES_MAX) };
    }
    const id = insertDecision(input, topic, report ? (similar[0]?.id ?? null) : null, now);
    return { outcome: "created", decision: getDecision(id, now) as DecisionRecord, candidates: [] };
  })();
}

export function resolveDecisionProjects(references: readonly string[], allowed: readonly string[] | null): string[] {
  const projects = listProjects();
  const found: string[] = [];
  for (const reference of references) {
    const id = resolveProjectRef(reference.trim(), projects);
    if (!projects.some((project) => project.id === id)) continue;
    if (allowed !== null && !allowed.includes(id)) continue;
    if (!found.includes(id)) found.push(id);
  }
  return found;
}

export function updateDecisionProjects(id: string, projects: readonly string[], now: number = Date.now()): DecisionRecord {
  if (!getDecision(id, now)) throw new NotFoundError("decision not found");
  db.prepare(`UPDATE ops_decisions SET projects = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(JSON.stringify(projects), now, id);
  return getDecision(id, now) as DecisionRecord;
}

export function recordDecisions(source: DecisionSource): DecisionRecord[] {
  const now = source.now ?? Date.now();
  const stored: DecisionRecord[] = [];
  const author = getAgent(source.agentId);
  for (const item of source.payload.decisions) {
    const question = stripHiddenText(item.question);
    if (question !== item.question) source.dropped?.push(`${item.question.slice(0, 60)}: the question held invisible or control characters, which were removed`);
    const cleaned = cleanOptions(item.options);
    for (const problem of cleaned.problems) source.dropped?.push(`${item.question.slice(0, 60)}: ${problem}`);
    const parsed = author ? parseDecisionActions(item.actions, cleaned.options, { id: author.id, config: author.config, trigger: source.trigger }) : { actions: [], problems: item.actions === undefined ? [] : ["the agent no longer exists"] };
    for (const problem of parsed.problems) source.dropped?.push(`${item.question.slice(0, 60)}: ${problem}`);
    const result = raiseDecision({
      reportId: source.reportId,
      agentId: source.agentId,
      projects: resolveDecisionProjects(item.projects ?? [], source.projects),
      question,
      options: cleaned.options,
      owner: item.owner,
      due: item.due,
      topic: item.topic !== undefined && item.topic !== null && TOPIC_RE.test(item.topic) ? item.topic : null,
      decisionId: item.decisionId ?? null,
      actions: parsed.actions,
      source: "report",
      now,
    });
    if (result === null || result.outcome === "already-resolved") continue;
    if (!stored.some((decision) => decision.id === result.decision.id)) stored.push(result.decision);
  }
  return stored.map((decision) => getDecision(decision.id, now) as DecisionRecord);
}

export interface DecisionPatch {
  status: DecisionStatus;
  snoozedUntil?: number | null;
  resolution?: string | null;
  chosenOption?: string | null;
  followUpInDays?: number | null;
  followUpAt?: number | null;
}

export interface FollowUpPatch {
  followUpInDays?: number | null;
  followUpAt?: number | null;
  outcome?: string | null;
}

export function followUpTime(patch: Pick<FollowUpPatch, "followUpInDays" | "followUpAt">, now: number): number | null {
  const days = patch.followUpInDays ?? null;
  const at = patch.followUpAt ?? null;
  if (days !== null && at !== null) throw new BadRequestError("send followUpInDays or followUpAt, not both");
  if (days !== null) {
    if (!Number.isInteger(days) || days < 1 || days > FOLLOW_UP_DAYS_MAX) throw new BadRequestError(`followUpInDays must be an integer between 1 and ${FOLLOW_UP_DAYS_MAX}`);
    return now + days * DAY_MS;
  }
  if (at !== null && (!Number.isInteger(at) || at <= 0)) throw new BadRequestError("followUpAt must be a timestamp in milliseconds");
  return at;
}

export function parseDecisionStatus(value: unknown, path = "status"): DecisionStatus {
  return DECISION_STATUSES.find((status) => status === value) ?? bad(`${path} must be one of: ${DECISION_STATUSES.join(", ")}`);
}

export interface DecisionUpdatePlan {
  current: DecisionRecord;
  apply: (actionRun?: DecisionActionRun) => DecisionRecord;
}

export function planDecisionUpdate(id: string, patch: DecisionPatch, now: number = Date.now()): DecisionUpdatePlan {
  const current = getDecision(id, now);
  if (!current) throw new NotFoundError("decision not found");
  if (!TRANSITIONS[current.status].includes(patch.status)) throw new DecisionConflictError(`a ${current.status} decision cannot become ${patch.status}`);
  const snoozedUntil = patch.status === "snoozed" ? (patch.snoozedUntil ?? null) : null;
  if (patch.status === "snoozed" && (snoozedUntil === null || snoozedUntil <= now)) throw new BadRequestError("snoozedUntil must be a future timestamp in milliseconds");
  if (patch.status !== "snoozed" && patch.snoozedUntil !== undefined && patch.snoozedUntil !== null) throw new BadRequestError("snoozedUntil only applies to snoozed decisions");
  const resolution = patch.status === "resolved" ? (patch.resolution ?? current.resolution) : null;
  if (patch.status !== "resolved" && patch.resolution !== undefined && patch.resolution !== null) throw new BadRequestError("resolution only applies to resolved decisions");
  if (resolution !== null && resolution.length > MAX_RESOLUTION) throw new BadRequestError(`resolution must be at most ${MAX_RESOLUTION} characters`);
  if (patch.status !== "resolved" && patch.chosenOption !== undefined && patch.chosenOption !== null) throw new BadRequestError("chosenOption only applies to resolved decisions");
  const wantsFollowUp = (patch.followUpInDays ?? null) !== null || (patch.followUpAt ?? null) !== null;
  if (patch.status !== "resolved" && wantsFollowUp) throw new BadRequestError("a follow-up only applies to resolved decisions");
  const followUpAt = patch.status === "resolved" ? followUpTime(patch, now) : null;
  const chosenOption = patch.status === "resolved" ? (patch.chosenOption ?? null) : null;
  if (chosenOption !== null && !current.options.includes(chosenOption)) throw new BadRequestError("chosenOption must be one of the options of the decision");
  return {
    current,
    apply: (actionRun) => {
      db.transaction((): void => {
        if (current.duplicateOf !== null && patch.status !== "resolved") giveBack(current, now);
        db.prepare(
          `UPDATE ops_decisions SET status = ?, snoozed_until = ?, resolution = ?, chosen_option = ?, duplicate_of = CASE WHEN ? = 'resolved' THEN duplicate_of ELSE NULL END,
             follow_up_at = ?, outcome = NULL, outcome_at = NULL, done = 0, resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE NULL END, updated_at = MAX(?, updated_at + 1) WHERE id = ?`,
        ).run(patch.status, snoozedUntil, resolution, chosenOption, patch.status, followUpAt, patch.status, now, now, id);
        if (actionRun) db.prepare(`UPDATE ops_decisions SET action_run = ?, action_history = ? WHERE id = ?`).run(JSON.stringify(actionRun), JSON.stringify(historyWith(current, actionRun)), id);
      })();
      return getDecision(id, now) as DecisionRecord;
    },
  };
}

export const updateDecision = (id: string, patch: DecisionPatch, now: number = Date.now()): DecisionRecord => planDecisionUpdate(id, patch, now).apply();

export const historyWith = (current: Pick<DecisionRecord, "actionHistory" | "actionRun">, run: DecisionActionRun): DecisionActionRun[] => {
  const previous = current.actionRun !== null && runKey(current.actionRun) !== runKey(run) ? [current.actionRun] : [];
  return [...previous, ...current.actionHistory].filter((item) => runKey(item) !== runKey(run)).slice(0, ACTION_HISTORY_MAX);
};

export function findDecisionByAgentRun(agentRunId: string): DecisionRecord | null {
  const row = db.prepare(`SELECT ${columns} FROM ops_decisions WHERE action_run IS NOT NULL AND json_extract(action_run, '$.agentRunId') = ? LIMIT 1`).get(agentRunId) as DecisionRow | undefined;
  return row ? toDecision(row) : null;
}

export function storeActionRun(id: string, actionRun: DecisionActionRun, now: number, options: { followUp: boolean } = { followUp: false }): DecisionRecord | null {
  const current = getDecision(id, now);
  if (!current) return null;
  const due = options.followUp && current.status === "resolved" && current.outcome === null && current.followUpAt === null;
  db.prepare(`UPDATE ops_decisions SET action_run = ?, action_history = ?, follow_up_at = CASE WHEN ? THEN ? ELSE follow_up_at END, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(JSON.stringify(actionRun), JSON.stringify(historyWith(current, actionRun)), due ? 1 : 0, now, now, id);
  return getDecision(id, now);
}

export interface Verdict {
  worked: boolean;
  outcome?: string | null;
}

export function recordVerdict(id: string, verdict: Verdict, now: number = Date.now()): DecisionRecord {
  const current = getDecision(id, now);
  if (!current) throw new NotFoundError("decision not found");
  if (current.status !== "resolved") throw new DecisionConflictError("a verdict only applies to a decided decision");
  if (current.duplicateOf !== null) throw new DecisionConflictError("a duplicate has no verdict; use the decision it was merged into");
  if (current.outcome !== null) throw new DecisionConflictError("the outcome is already recorded; there is nothing left to judge");
  const text = (verdict.outcome ?? "").trim();
  if (text.length > MAX_OUTCOME) throw new BadRequestError(`outcome must be at most ${MAX_OUTCOME} characters`);
  if (verdict.worked) {
    db.prepare(`UPDATE ops_decisions SET outcome = ?, outcome_at = ?, follow_up_at = NULL, done = 1, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(text === "" ? WORKED_DEFAULT_OUTCOME : text, now, now, id);
    return getDecision(id, now) as DecisionRecord;
  }
  const attempt: DecisionAttempt = { at: now, chosenOption: current.chosenOption, resolution: current.resolution, outcome: text === "" ? null : text, actionKind: current.actionRun?.kind ?? null, actionStatus: current.actionRun?.status ?? null };
  const attempts = [attempt, ...current.attempts].slice(0, ATTEMPTS_MAX);
  db.prepare(
    `UPDATE ops_decisions SET status = 'open', snoozed_until = NULL, chosen_option = NULL, resolution = NULL, outcome = NULL, outcome_at = NULL, follow_up_at = NULL, resolved_at = NULL, done = 0, attempts = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ?`,
  ).run(JSON.stringify(attempts), now, id);
  return getDecision(id, now) as DecisionRecord;
}

export function recordDecisionApproval(id: string, approval: ApprovalInput, now: number = Date.now()): DecisionRecord {
  const current = getDecision(id, now);
  if (!current) throw new NotFoundError("decision not found");
  const entry: DecisionApproval = { at: now, tool: approval.tool, text: approval.text, status: current.status, chosenOption: current.chosenOption, outcome: current.outcome, done: current.done };
  db.prepare(`UPDATE ops_decisions SET approvals = ? WHERE id = ?`).run(JSON.stringify([entry, ...current.approvals].slice(0, APPROVALS_KEPT)), id);
  return getDecision(id, now) as DecisionRecord;
}

export function listRunningActions(): DecisionRecord[] {
  return (db.prepare(`SELECT ${columns} FROM ops_decisions WHERE action_run IS NOT NULL AND json_extract(action_run, '$.status') = 'running'`).all() as DecisionRow[]).map(toDecision);
}

export function updateFollowUp(id: string, patch: FollowUpPatch, now: number = Date.now()): DecisionRecord {
  const current = getDecision(id, now);
  if (!current) throw new NotFoundError("decision not found");
  if (current.status !== "resolved") throw new DecisionConflictError("a follow-up or an outcome only applies to a resolved decision");
  if (current.duplicateOf !== null) throw new DecisionConflictError("a duplicate has no follow-up; use the decision it was merged into");
  const outcome = patch.outcome ?? null;
  if (outcome !== null) {
    const text = outcome.trim();
    if (text === "" || text.length > MAX_OUTCOME) throw new BadRequestError(`outcome must be a non-empty text of at most ${MAX_OUTCOME} characters`);
    if (((patch.followUpInDays ?? null) !== null) || ((patch.followUpAt ?? null) !== null)) throw new BadRequestError("record an outcome or move the follow-up, not both");
    db.prepare(`UPDATE ops_decisions SET outcome = ?, outcome_at = ?, follow_up_at = NULL, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(text, now, now, id);
    return getDecision(id, now) as DecisionRecord;
  }
  const next = followUpTime(patch, now);
  if (next === null) throw new BadRequestError("send an outcome, followUpInDays or followUpAt");
  if (current.outcome !== null) throw new DecisionConflictError("the outcome is already recorded; there is nothing left to follow up");
  db.prepare(`UPDATE ops_decisions SET follow_up_at = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(next, now, id);
  return getDecision(id, now) as DecisionRecord;
}

function giveBack(duplicate: DecisionRecord, now: number): void {
  const stored = (db.prepare(`SELECT contributed FROM ops_decisions WHERE id = ?`).get(duplicate.id) as { contributed: number }).contributed;
  const amount = stored > 0 ? stored : duplicate.raisedCount;
  const seen = new Set<string>([duplicate.id]);
  let next: string | null = duplicate.duplicateOf;
  while (next !== null && !seen.has(next)) {
    seen.add(next);
    const row = db.prepare(`SELECT duplicate_of FROM ops_decisions WHERE id = ?`).get(next) as { duplicate_of: string | null } | undefined;
    if (!row) break;
    db.prepare(`UPDATE ops_decisions SET raised_count = MAX(1, raised_count - ?), contributed = MAX(0, contributed - ?), updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(amount, row.duplicate_of === null ? 0 : amount, now, next);
    next = row.duplicate_of;
  }
  db.prepare(`UPDATE ops_decisions SET contributed = 0 WHERE id = ?`).run(duplicate.id);
}

export function mergeDecision(id: string, intoId: string, now: number = Date.now()): DecisionRecord {
  if (id === intoId) throw new BadRequestError("a decision cannot be merged into itself");
  const apply = db.transaction((): void => {
    const source = getDecision(id, now);
    if (!source) throw new NotFoundError("decision not found");
    const target = getDecision(intoId, now);
    if (!target) throw new NotFoundError("target decision not found");
    if (source.status === "resolved") throw new DecisionConflictError("a resolved decision cannot be merged");
    if (target.status === "resolved") throw new DecisionConflictError("a decision cannot be merged into a resolved decision");
    db.prepare(`UPDATE ops_decisions SET raised_count = raised_count + ?, options = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(source.raisedCount, JSON.stringify(mergeOptions(target.options, source.options)), now, target.id);
    db.prepare(`UPDATE ops_decisions SET status = 'resolved', snoozed_until = NULL, resolution = ?, duplicate_of = ?, chosen_option = NULL, similar_to = NULL, contributed = ?, follow_up_at = NULL, outcome = NULL, outcome_at = NULL, resolved_at = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ?`).run(`Duplicate of ${target.id}`, target.id, source.raisedCount, now, now, source.id);
  });
  apply();
  return getDecision(id, now) as DecisionRecord;
}
