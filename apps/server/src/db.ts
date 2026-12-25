import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.js";
import { refuseRealDataInTests } from "./test-guard.js";
import type { AgentRecord, ClaimRecord, GroupRecord, HookKind, HookPayload, SessionRecord, SessionStatus } from "./types.js";

refuseRealDataInTests(config.dataDir);
mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath);
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    session_id     TEXT PRIMARY KEY,
    status         TEXT NOT NULL,
    cwd            TEXT,
    title          TEXT,
    custom_title   TEXT,
    last_message   TEXT,
    model          TEXT,
    tokens_in      INTEGER,
    tokens_out     INTEGER,
    context_tokens INTEGER,
    source         TEXT,
    host_pid       INTEGER,
    archived_at    INTEGER,
    started_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  TEXT NOT NULL,
    kind        TEXT NOT NULL,
    message     TEXT,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, created_at);
  CREATE TABLE IF NOT EXISTS groups (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    match_pattern TEXT NOT NULL,
    position      INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS claims (
    id          TEXT PRIMARY KEY,
    session_id  TEXT,
    repo_path   TEXT NOT NULL,
    paths       TEXT NOT NULL,
    note        TEXT,
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_claims_repo ON claims(repo_path, expires_at);
`);

const existingColumns = new Set(
  (db.prepare(`PRAGMA table_info(sessions)`).all() as { name: string }[]).map((column) => column.name),
);
for (const [name, type] of [
  ["custom_title", "TEXT"],
  ["model", "TEXT"],
  ["tokens_in", "INTEGER"],
  ["tokens_out", "INTEGER"],
  ["context_tokens", "INTEGER"],
  ["source", "TEXT"],
  ["host_pid", "INTEGER"],
  ["shell_pid", "INTEGER"],
  ["archived_at", "INTEGER"],
  ["favorite_at", "INTEGER"],
  ["seen_at", "INTEGER"],
  ["turn_ended_at", "INTEGER"],
] as const) {
  if (!existingColumns.has(name)) db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${type}`);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS agents (
    agent_id        TEXT PRIMARY KEY,
    session_id      TEXT NOT NULL,
    agent_type      TEXT,
    status          TEXT NOT NULL,
    transcript_path TEXT,
    last_message    TEXT,
    started_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_agents_session ON agents(session_id, status);
`);

function ensureColumns(table: string, columns: [string, string][]): void {
  const existing = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name),
  );
  for (const [name, type] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

ensureColumns("sessions", [
  ["client", "TEXT"],
  ["claude_pid", "INTEGER"],
  ["transcript_path", "TEXT"],
  ["share_label", "TEXT"],
]);
ensureColumns("agents", [
  ["transcript_path", "TEXT"],
  ["last_message", "TEXT"],
]);

db.exec(`
  CREATE TABLE IF NOT EXISTS trail_state (
    session_id    TEXT PRIMARY KEY,
    last_turns    INTEGER NOT NULL,
    first_started INTEGER NOT NULL,
    last_update   INTEGER NOT NULL,
    bullets_today INTEGER NOT NULL,
    day           TEXT NOT NULL
  );
`);

export interface TrailStateRecord {
  sessionId: string;
  lastTurns: number;
  firstStarted: number;
  lastUpdate: number;
  bulletsToday: number;
  day: string;
}

interface TrailStateRow {
  session_id: string;
  last_turns: number;
  first_started: number;
  last_update: number;
  bullets_today: number;
  day: string;
}

const getTrailStateStmt = db.prepare(`SELECT * FROM trail_state WHERE session_id = ?`);
const saveTrailStateStmt = db.prepare(`
  INSERT INTO trail_state (session_id, last_turns, first_started, last_update, bullets_today, day)
  VALUES (@sessionId, @lastTurns, @firstStarted, @lastUpdate, @bulletsToday, @day)
  ON CONFLICT(session_id) DO UPDATE SET
    last_turns = excluded.last_turns,
    first_started = excluded.first_started,
    last_update = excluded.last_update,
    bullets_today = excluded.bullets_today,
    day = excluded.day
`);

export function getTrailState(sessionId: string): TrailStateRecord | null {
  const row = getTrailStateStmt.get(sessionId) as TrailStateRow | undefined;
  if (!row) return null;
  return {
    sessionId: row.session_id,
    lastTurns: row.last_turns,
    firstStarted: row.first_started,
    lastUpdate: row.last_update,
    bulletsToday: row.bullets_today,
    day: row.day,
  };
}

export function saveTrailState(state: TrailStateRecord): void {
  saveTrailStateStmt.run(state);
}

const STALE_HOURS = Number(process.env.HUB_STALE_HOURS ?? 4);
const STALE_MS = Number.isFinite(STALE_HOURS) && STALE_HOURS > 0 ? STALE_HOURS * 3_600_000 : 4 * 3_600_000;

export function isProcessAlive(pid: number | null): boolean {
  if (!Number.isInteger(pid) || (pid ?? 0) <= 0) return false;
  try {
    process.kill(pid as number, 0);
    return true;
  } catch {
    return false;
  }
}

const statusByKind: Record<Exclude<HookKind, "meta" | "notification" | "subagent_start" | "subagent_stop">, SessionStatus> = {
  session_start: "active",
  user_prompt: "active",
  stop: "idle",
  stop_failure: "idle",
  permission_request: "waiting",
  tool_done: "active",
  session_end: "ended",
};

const WAITING_NOTIFICATIONS: ReadonlySet<string> = new Set(["permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input"]);
const RESUMED_NOTIFICATIONS: ReadonlySet<string> = new Set(["quota_auto_resume_fired"]);

function notificationStatus(notificationType: string | null, message: string | null): SessionStatus | null {
  if (notificationType === null) return /waiting for your input/i.test(message ?? "") ? "idle" : "waiting";
  if (notificationType === "idle_prompt") return "idle";
  if (WAITING_NOTIFICATIONS.has(notificationType)) return "waiting";
  if (RESUMED_NOTIFICATIONS.has(notificationType)) return "active";
  return null;
}

function hookStatus(payload: HookPayload): SessionStatus | null {
  if (payload.kind === "meta") return "active";
  if (payload.kind === "notification") return notificationStatus(payload.notificationType, payload.message);
  if (payload.kind === "subagent_start" || payload.kind === "subagent_stop") return null;
  return statusByKind[payload.kind];
}

db.exec(`
  CREATE TABLE IF NOT EXISTS hub_share_requests (
    id TEXT PRIMARY KEY,
    share_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL,
    answer TEXT,
    error TEXT,
    task_id TEXT,
    session_id TEXT,
    remote TEXT,
    agent TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS hub_share_forks (
    share_id TEXT NOT NULL,
    asker TEXT NOT NULL,
    session_id TEXT NOT NULL,
    parent_session_id TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    questions INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (share_id, asker)
  );
`);
ensureColumns("hub_share_requests", [
  ["asker", "TEXT"],
  ["fork_session_id", "TEXT"],
  ["parent_session_id", "TEXT"],
]);

db.exec(`
  CREATE TABLE IF NOT EXISTS hub_tasks (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    prompt            TEXT NOT NULL,
    workspace         TEXT NOT NULL,
    repo              TEXT,
    cwd               TEXT NOT NULL,
    add_dirs          TEXT NOT NULL,
    runner            TEXT NOT NULL,
    requested_model   TEXT,
    permission_mode   TEXT,
    sandbox           TEXT,
    status            TEXT NOT NULL,
    session_id        TEXT,
    created_by        TEXT,
    origin_session_id TEXT,
    origin_client     TEXT,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
  );
`);
ensureColumns("hub_tasks", [
  ["origin_session_id", "TEXT"],
  ["origin_client", "TEXT"],
]);

const isHelper = (alias: string): string =>
  `${alias}.client = 'claude-desktop' AND ${alias}.cwd IS NOT NULL AND (LOWER(${alias}.cwd) LIKE '%\\scratch-workspaces\\%' OR LOWER(${alias}.cwd) LIKE '%/scratch-workspaces/%')`;

const parentOf = (alias: string): string => `(
    SELECT p.session_id FROM sessions p
    WHERE p.host_pid = ${alias}.host_pid
      AND p.client = 'claude-desktop'
      AND p.session_id != ${alias}.session_id
      AND NOT (${isHelper("p")})
    ORDER BY p.started_at DESC LIMIT 1
  )`;

const SESSION_SELECT = `
  SELECT s.*,
    (SELECT COUNT(*) FROM agents a WHERE a.session_id = s.session_id AND a.status = 'running') AS agents_running,
    (SELECT COUNT(*) FROM agents a WHERE a.session_id = s.session_id AND a.status = 'running' AND a.updated_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000 - ${STALE_MS}) AS agents_working,
    (SELECT COUNT(*) FROM agents a WHERE a.session_id = s.session_id) AS agents_total,
    (SELECT COUNT(*) FROM hub_share_forks f WHERE f.parent_session_id = s.session_id) AS forks,
    (SELECT COUNT(*) FROM hub_share_forks f JOIN sessions fs ON fs.session_id = f.session_id WHERE f.parent_session_id = s.session_id AND fs.status != 'ended') AS forks_live,
    (SELECT COUNT(*) FROM hub_share_requests r WHERE r.parent_session_id = s.session_id) AS remote_asks,
    (SELECT COUNT(*) FROM hub_tasks dt WHERE dt.origin_session_id = s.session_id) AS delegated,
    (SELECT COUNT(*) FROM hub_tasks dt WHERE dt.origin_session_id = s.session_id AND dt.status IN ('running', 'pending')) AS delegated_running,
    (SELECT parent_session_id FROM hub_share_forks f WHERE f.session_id = s.session_id LIMIT 1) AS fork_of,
    (CASE WHEN ${isHelper("s")} THEN ${parentOf("s")} ELSE NULL END) AS helper_of,
    (SELECT COUNT(*) FROM sessions h WHERE ${isHelper("h")} AND h.status != 'ended' AND ${parentOf("h")} = s.session_id) AS helpers,
    (SELECT COUNT(*) FROM sessions h WHERE ${isHelper("h")} AND ${parentOf("h")} = s.session_id) AS helpers_total
  FROM sessions s
`;

interface SessionRow {
  session_id: string;
  status: string;
  cwd: string | null;
  title: string | null;
  custom_title: string | null;
  last_message: string | null;
  model: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  context_tokens: number | null;
  source: string | null;
  host_pid: number | null;
  shell_pid: number | null;
  claude_pid: number | null;
  client: string | null;
  transcript_path: string | null;
  share_label: string | null;
  forks: number;
  forks_live: number;
  remote_asks: number;
  delegated: number;
  delegated_running: number;
  fork_of: string | null;
  helper_of: string | null;
  helpers: number;
  helpers_total: number;
  archived_at: number | null;
  favorite_at: number | null;
  seen_at: number | null;
  turn_ended_at: number | null;
  agents_running: number;
  agents_working: number;
  agents_total: number;
  started_at: number;
  updated_at: number;
}

const isUnread = (row: SessionRow): boolean =>
  row.status === "idle" &&
  row.archived_at == null &&
  row.turn_ended_at != null &&
  (row.seen_at == null || row.turn_ended_at > row.seen_at) &&
  !(row.model == null && row.context_tokens == null);

const workingInBackground = (row: SessionRow): boolean => row.status === "idle" && (row.agents_working ?? 0) > 0;

const toRecord = (row: SessionRow): SessionRecord => ({
  sessionId: row.session_id,
  status: (workingInBackground(row) ? "active" : row.status) as SessionStatus,
  cwd: row.cwd,
  source: row.source,
  hostPid: row.host_pid,
  shellPid: row.shell_pid,
  claudePid: row.claude_pid,
  client: row.client,
  transcriptPath: row.transcript_path,
  shareLabel: row.share_label,
  forkOf: row.fork_of ?? null,
  forks: row.forks ?? 0,
  forksLive: row.forks_live ?? 0,
  remoteAsks: row.remote_asks ?? 0,
  delegatedTasks: row.delegated ?? 0,
  delegatedRunning: row.delegated_running ?? 0,
  helperOf: row.helper_of ?? null,
  helpers: row.helpers ?? 0,
  helpersTotal: row.helpers_total ?? 0,
  stale: row.status !== "ended" && Date.now() - row.updated_at > STALE_MS,
  title: row.title,
  customTitle: row.custom_title,
  lastMessage: row.last_message,
  model: row.model,
  tokensIn: row.tokens_in,
  tokensOut: row.tokens_out,
  contextTokens: row.context_tokens,
  archivedAt: row.archived_at,
  favoriteAt: row.favorite_at,
  seenAt: row.seen_at ?? null,
  unread: !workingInBackground(row) && isUnread(row),
  agentsRunning: row.agents_running ?? 0,
  agentsTotal: row.agents_total ?? 0,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
});

const upsertStmt = db.prepare(`
  INSERT INTO sessions
    (session_id, status, cwd, source, host_pid, shell_pid, claude_pid, client, transcript_path, share_label, title, last_message, model, tokens_in, tokens_out, context_tokens, started_at, updated_at, seen_at, turn_ended_at)
  VALUES
    (@sessionId, @status, @cwd, @source, @hostPid, @shellPid, @claudePid, @client, @transcriptPath, @shareLabel, @title, @message, @model, @tokensIn, @tokensOut, @contextTokens, @now, @now, CASE WHEN @markSeen = 1 THEN @now ELSE NULL END, CASE WHEN @status = 'idle' THEN @now ELSE NULL END)
  ON CONFLICT(session_id) DO UPDATE SET
    turn_ended_at = CASE WHEN @keepStatus = 0 AND @status = 'idle' AND status != 'idle' THEN @now ELSE turn_ended_at END,
    seen_at = CASE WHEN @markSeen = 1 THEN @now ELSE seen_at END,
    status = CASE WHEN @keepStatus = 1 THEN status ELSE @status END,
    cwd = CASE WHEN @pinCwd = 1 THEN COALESCE(@cwd, cwd) ELSE COALESCE(cwd, @cwd) END,
    source = COALESCE(@source, source),
    host_pid = COALESCE(@hostPid, host_pid),
    shell_pid = CASE WHEN @hostPid IS NOT NULL THEN @shellPid ELSE shell_pid END,
    claude_pid = COALESCE(@claudePid, claude_pid),
    client = COALESCE(@client, client),
    transcript_path = COALESCE(@transcriptPath, transcript_path),
    share_label = COALESCE(@shareLabel, share_label),
    title = COALESCE(@title, title),
    last_message = COALESCE(@message, last_message),
    model = COALESCE(@model, model),
    tokens_in = COALESCE(@tokensIn, tokens_in),
    tokens_out = COALESCE(@tokensOut, tokens_out),
    context_tokens = COALESCE(@contextTokens, context_tokens),
    archived_at = NULL,
    updated_at = @now
`);

const insertEventStmt = db.prepare(`
  INSERT INTO events (session_id, kind, message, created_at)
  VALUES (@sessionId, @kind, @message, @now)
`);

const getStmt = db.prepare(`${SESSION_SELECT} WHERE s.session_id = ?`);
const listStmt = db.prepare(`${SESSION_SELECT} ORDER BY s.updated_at DESC`);
const upsertAgentStmt = db.prepare(`
  INSERT INTO agents (agent_id, session_id, agent_type, status, transcript_path, last_message, started_at, updated_at)
  VALUES (@agentId, @sessionId, @agentType, @status, @transcriptPath, @lastMessage, @now, @now)
  ON CONFLICT(agent_id) DO UPDATE SET
    status = @status,
    agent_type = COALESCE(@agentType, agent_type),
    transcript_path = COALESCE(@transcriptPath, transcript_path),
    last_message = COALESCE(@lastMessage, last_message),
    updated_at = @now
`);
const endAgentsStmt = db.prepare(`UPDATE agents SET status = 'ended', updated_at = ? WHERE session_id = ? AND status = 'running'`);
const listAgentsStmt = db.prepare(`SELECT * FROM agents WHERE session_id = ? ORDER BY started_at`);

interface AgentRow {
  agent_id: string;
  session_id: string;
  agent_type: string | null;
  status: string;
  transcript_path: string | null;
  last_message: string | null;
  started_at: number;
  updated_at: number;
}

const toAgent = (row: AgentRow): AgentRecord => ({
  agentId: row.agent_id,
  sessionId: row.session_id,
  agentType: row.agent_type,
  status: row.status as AgentRecord["status"],
  transcriptPath: row.transcript_path,
  lastMessage: row.last_message,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
});

export function listAgents(sessionId: string): AgentRecord[] {
  return (listAgentsStmt.all(sessionId) as AgentRow[]).map(toAgent);
}

const metaStmt = db.prepare(`
  UPDATE sessions SET
    host_pid = COALESCE(@hostPid, host_pid),
    shell_pid = CASE WHEN @hostPid IS NOT NULL THEN @shellPid ELSE shell_pid END,
    claude_pid = COALESCE(@claudePid, claude_pid),
    client = COALESCE(@client, client),
    transcript_path = COALESCE(@transcriptPath, transcript_path),
    title = COALESCE(@title, title),
    model = COALESCE(@model, model),
    tokens_in = COALESCE(@tokensIn, tokens_in),
    tokens_out = COALESCE(@tokensOut, tokens_out),
    context_tokens = COALESCE(@contextTokens, context_tokens)
  WHERE session_id = @sessionId
`);

export function applyMeta(payload: HookPayload): SessionRecord | null {
  metaStmt.run({
    sessionId: payload.sessionId,
    hostPid: payload.hostPid,
    shellPid: payload.shellPid,
    claudePid: payload.claudePid,
    client: payload.client,
    transcriptPath: payload.transcriptPath,
    title: payload.title,
    model: payload.model,
    tokensIn: payload.tokensIn,
    tokensOut: payload.tokensOut,
    contextTokens: payload.contextTokens,
  });
  const row = getStmt.get(payload.sessionId) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

const apply = db.transaction((payload: HookPayload, now: number): SessionRecord => {
  if (payload.kind === "meta") {
    const record = applyMeta(payload);
    if (record) return record;
  }
  const nextStatus = hookStatus(payload);
  const keepStatus = nextStatus === null ? 1 : 0;
  upsertStmt.run({
    sessionId: payload.sessionId,
    status: nextStatus ?? "active",
    keepStatus,
    markSeen: payload.kind === "user_prompt" || payload.kind === "session_start" ? 1 : 0,
    cwd: payload.cwd,
    pinCwd: payload.kind === "session_start" ? 1 : 0,
    source: payload.source,
    hostPid: payload.hostPid,
    shellPid: payload.shellPid,
    title: payload.title,
    message: payload.message,
    model: payload.model,
    tokensIn: payload.tokensIn,
    tokensOut: payload.tokensOut,
    contextTokens: payload.contextTokens,
    claudePid: payload.claudePid,
    client: payload.client,
    transcriptPath: payload.transcriptPath,
    shareLabel: payload.shareLabel,
    now,
  });
  insertEventStmt.run({
    sessionId: payload.sessionId,
    kind: payload.kind,
    message: payload.message,
    now,
  });
  if ((payload.kind === "subagent_start" || payload.kind === "subagent_stop") && payload.agentId) {
    upsertAgentStmt.run({
      agentId: payload.agentId,
      sessionId: payload.sessionId,
      agentType: payload.agentType,
      status: payload.kind === "subagent_start" ? "running" : "ended",
      transcriptPath: null,
      lastMessage: payload.agentMessage,
      now,
    });
  }
  if (payload.kind === "session_end") endAgentsStmt.run(now, payload.sessionId);
  return toRecord(getStmt.get(payload.sessionId) as SessionRow);
});

export function applyHook(payload: HookPayload, at?: number): SessionRecord {
  return apply(payload, at ?? Date.now());
}

export function listSessions(): SessionRecord[] {
  return (listStmt.all() as SessionRow[]).map(toRecord);
}

const liveWithPidStmt = db.prepare(
  `SELECT session_id, COALESCE(claude_pid, shell_pid, host_pid) AS pid FROM sessions WHERE status != 'ended' AND COALESCE(claude_pid, shell_pid, host_pid) IS NOT NULL`,
);
const endSessionStmt = db.prepare(
  `UPDATE sessions SET status = 'ended', last_message = COALESCE(last_message, 'process exited'), updated_at = ? WHERE session_id = ?`,
);

const endWithMessageStmt = db.prepare(
  `UPDATE sessions SET status = 'ended', last_message = ?, updated_at = ? WHERE session_id = ? AND status != 'ended'`,
);

export function endSession(sessionId: string, message: string): SessionRecord | null {
  const now = Date.now();
  const changed = endWithMessageStmt.run(message, now, sessionId).changes;
  if (changed === 0) return null;
  endAgentsStmt.run(now, sessionId);
  insertEventStmt.run({ sessionId, kind: "session_end", message, now });
  releaseClaimsOfSession(sessionId);
  const row = getStmt.get(sessionId) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

export function endDeadSessions(): SessionRecord[] {
  const now = Date.now();
  const ended: SessionRecord[] = [];
  const sweep = db.transaction(() => {
    for (const row of liveWithPidStmt.all() as { session_id: string; pid: number }[]) {
      if (isProcessAlive(row.pid)) continue;
      endSessionStmt.run(now, row.session_id);
      endAgentsStmt.run(now, row.session_id);
      insertEventStmt.run({ sessionId: row.session_id, kind: "session_end", message: "process exited", now });
      ended.push(toRecord(getStmt.get(row.session_id) as SessionRow));
    }
  });
  sweep();
  return ended;
}

export function getSession(sessionId: string): SessionRecord | null {
  const row = getStmt.get(sessionId) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

const sessionByPidStmt = db.prepare(
  `${SESSION_SELECT}
   WHERE s.claude_pid = @pid OR s.host_pid = @pid OR s.shell_pid = @pid
   ORDER BY CASE WHEN s.claude_pid = @pid THEN 0 WHEN s.host_pid = @pid THEN 1 ELSE 2 END, s.updated_at DESC
   LIMIT 1`,
);

export function sessionByPid(pid: number | null): SessionRecord | null {
  if (!Number.isInteger(pid) || (pid ?? 0) <= 0) return null;
  const row = sessionByPidStmt.get({ pid }) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

const renameStmt = db.prepare(`UPDATE sessions SET custom_title = ? WHERE session_id = ?`);

export function renameSession(sessionId: string, title: string | null): SessionRecord | null {
  renameStmt.run(title && title.trim().length > 0 ? title.trim() : null, sessionId);
  const row = getStmt.get(sessionId) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

const archiveStmt = db.prepare(`UPDATE sessions SET archived_at = ? WHERE session_id = ?`);

export function archiveSession(sessionId: string): SessionRecord | null {
  archiveStmt.run(Date.now(), sessionId);
  const row = getStmt.get(sessionId) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

const favoriteStmt = db.prepare(`UPDATE sessions SET favorite_at = ? WHERE session_id = ?`);

export function setSessionFavorite(sessionId: string, favorite: boolean): SessionRecord | null {
  favoriteStmt.run(favorite ? Date.now() : null, sessionId);
  const row = getStmt.get(sessionId) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

const seenStmt = db.prepare(`UPDATE sessions SET seen_at = ? WHERE session_id = ?`);

export function markSessionSeen(sessionId: string): SessionRecord | null {
  seenStmt.run(Date.now(), sessionId);
  const row = getStmt.get(sessionId) as SessionRow | undefined;
  return row ? toRecord(row) : null;
}

const removeTx = db.transaction((sessionId: string): number => {
  db.prepare(`DELETE FROM events WHERE session_id = ?`).run(sessionId);
  return db.prepare(`DELETE FROM sessions WHERE session_id = ?`).run(sessionId).changes;
});

export function deleteSession(sessionId: string): boolean {
  return removeTx(sessionId) > 0;
}

const emptySessionsStmt = db.prepare(`
  SELECT session_id FROM sessions
  WHERE model IS NULL AND context_tokens IS NULL AND updated_at < ?
`);

const purgeEmptyTx = db.transaction((cutoff: number): string[] => {
  const ids = (emptySessionsStmt.all(cutoff) as { session_id: string }[]).map(
    (row) => row.session_id,
  );
  const dropEvents = db.prepare(`DELETE FROM events WHERE session_id = ?`);
  const dropSession = db.prepare(`DELETE FROM sessions WHERE session_id = ?`);
  for (const id of ids) {
    dropEvents.run(id);
    dropSession.run(id);
  }
  return ids;
});

export function purgeEmptySessions(ttlMs: number): string[] {
  if (ttlMs <= 0) return [];
  return purgeEmptyTx(Date.now() - ttlMs);
}

const groupSelect = `SELECT id, name, match_pattern AS "match", position FROM groups ORDER BY position`;

export function listGroups(): GroupRecord[] {
  return db.prepare(groupSelect).all() as GroupRecord[];
}

export function createGroup(name: string, match: string): GroupRecord {
  const id = randomUUID();
  const { pos } = db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM groups`).get() as {
    pos: number;
  };
  db.prepare(`INSERT INTO groups (id, name, match_pattern, position) VALUES (?, ?, ?, ?)`).run(
    id,
    name,
    match,
    pos,
  );
  return { id, name, match, position: pos };
}

export function updateGroup(
  id: string,
  fields: { name?: string; match?: string },
): GroupRecord | null {
  if (fields.name !== undefined) {
    db.prepare(`UPDATE groups SET name = ? WHERE id = ?`).run(fields.name, id);
  }
  if (fields.match !== undefined) {
    db.prepare(`UPDATE groups SET match_pattern = ? WHERE id = ?`).run(fields.match, id);
  }
  const row = db
    .prepare(`SELECT id, name, match_pattern AS "match", position FROM groups WHERE id = ?`)
    .get(id) as GroupRecord | undefined;
  return row ?? null;
}

export function deleteGroup(id: string): boolean {
  return db.prepare(`DELETE FROM groups WHERE id = ?`).run(id).changes > 0;
}

const reorderTx = db.transaction((ids: string[]) => {
  const stmt = db.prepare(`UPDATE groups SET position = ? WHERE id = ?`);
  ids.forEach((id, index) => stmt.run(index, id));
});

export function reorderGroups(ids: string[]): GroupRecord[] {
  reorderTx(ids);
  return listGroups();
}

const CLAIM_DEFAULT_TTL_MS = 4 * 3_600_000;
const CLAIM_MAX_TTL_MS = 24 * 3_600_000;
const CLAIM_MAX_PATHS = 50;

interface ClaimRow {
  id: string;
  session_id: string | null;
  repo_path: string;
  paths: string;
  note: string | null;
  created_at: number;
  expires_at: number;
}

function normalizeClaimPaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= CLAIM_MAX_PATHS) break;
  }
  return result;
}

const claimSessionTitleStmt = db.prepare(`SELECT title, custom_title AS "customTitle" FROM sessions WHERE session_id = ?`);

function toClaim(row: ClaimRow): ClaimRecord {
  const session = row.session_id
    ? (claimSessionTitleStmt.get(row.session_id) as { title: string | null; customTitle: string | null } | undefined)
    : undefined;
  return {
    id: row.id,
    sessionId: row.session_id,
    sessionTitle: session ? (session.customTitle ?? session.title) : null,
    repoPath: row.repo_path,
    paths: JSON.parse(row.paths) as string[],
    note: row.note,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

const insertClaimStmt = db.prepare(`
  INSERT INTO claims (id, session_id, repo_path, paths, note, created_at, expires_at)
  VALUES (@id, @sessionId, @repoPath, @paths, @note, @now, @expiresAt)
`);

export interface CreateClaimInput {
  sessionId: string | null;
  repoPath: string;
  paths: string[];
  note?: string | null;
  ttlMs?: number | null;
}

export function createClaim(input: CreateClaimInput): ClaimRecord {
  const id = randomUUID();
  const now = Date.now();
  const requestedTtl = input.ttlMs != null && input.ttlMs > 0 ? input.ttlMs : CLAIM_DEFAULT_TTL_MS;
  const ttl = Math.min(requestedTtl, CLAIM_MAX_TTL_MS);
  const paths = normalizeClaimPaths(input.paths);
  const note = input.note && input.note.trim().length > 0 ? input.note.trim() : null;
  insertClaimStmt.run({
    id,
    sessionId: input.sessionId,
    repoPath: input.repoPath,
    paths: JSON.stringify(paths),
    note,
    now,
    expiresAt: now + ttl,
  });
  return getClaim(id) as ClaimRecord;
}

const getClaimStmt = db.prepare(`SELECT * FROM claims WHERE id = ?`);

export function getClaim(id: string): ClaimRecord | null {
  const row = getClaimStmt.get(id) as ClaimRow | undefined;
  return row ? toClaim(row) : null;
}

export function releaseClaim(id: string): boolean {
  return db.prepare(`DELETE FROM claims WHERE id = ?`).run(id).changes > 0;
}

export function releaseClaimsOfSession(sessionId: string): number {
  return db.prepare(`DELETE FROM claims WHERE session_id = ?`).run(sessionId).changes;
}

const listClaimsByRepoStmt = db.prepare(`SELECT * FROM claims WHERE repo_path = ? AND expires_at > ? ORDER BY created_at DESC`);
const listClaimsAllStmt = db.prepare(`SELECT * FROM claims WHERE expires_at > ? ORDER BY created_at DESC`);

export function listClaims(options: { repoPath?: string; now?: number } = {}): ClaimRecord[] {
  const now = options.now ?? Date.now();
  const rows = options.repoPath
    ? (listClaimsByRepoStmt.all(options.repoPath, now) as ClaimRow[])
    : (listClaimsAllStmt.all(now) as ClaimRow[]);
  return rows.map(toClaim);
}

export function purgeExpiredClaims(now?: number): number {
  return db.prepare(`DELETE FROM claims WHERE expires_at <= ?`).run(now ?? Date.now()).changes;
}
