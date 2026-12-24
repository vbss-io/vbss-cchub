import { db } from "../db.js";
import { openSummary } from "./names.js";
import type { Meeting, MeetingCard, MeetingPerson, MeetingPersonLabel, MeetingSegment, MeetingSummary } from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS meetings_meetings (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    workspace     TEXT NOT NULL,
    session_ids   TEXT NOT NULL,
    focus         TEXT NOT NULL,
    listen_me     INTEGER NOT NULL,
    listen_others INTEGER NOT NULL,
    state         TEXT NOT NULL,
    prep          TEXT NOT NULL,
    warning       TEXT,
    error         TEXT,
    started_at    INTEGER NOT NULL,
    ended_at      INTEGER,
    cost_usd      REAL NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meetings_segments (
    meeting_id TEXT NOT NULL,
    id         INTEGER NOT NULL,
    channel    TEXT NOT NULL,
    start_ms   INTEGER NOT NULL,
    end_ms     INTEGER NOT NULL,
    text       TEXT NOT NULL,
    stt_ms     INTEGER NOT NULL,
    queue_ms   INTEGER NOT NULL,
    PRIMARY KEY (meeting_id, id)
  );
  CREATE TABLE IF NOT EXISTS meetings_cards (
    id         TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL,
    origin     TEXT NOT NULL,
    question   TEXT NOT NULL,
    answer     TEXT NOT NULL,
    confidence TEXT NOT NULL,
    depth      TEXT NOT NULL,
    status     TEXT NOT NULL,
    sources    TEXT NOT NULL,
    segment_id INTEGER,
    pinned     INTEGER NOT NULL,
    dismissed  INTEGER NOT NULL,
    latency_ms INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_meetings_cards_meeting ON meetings_cards(meeting_id);
  CREATE TABLE IF NOT EXISTS meetings_summaries (
    meeting_id     TEXT PRIMARY KEY,
    overview       TEXT NOT NULL,
    decisions      TEXT NOT NULL,
    actions        TEXT NOT NULL,
    open_questions TEXT NOT NULL,
    updated_at     INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meetings_people (
    meeting_id  TEXT NOT NULL,
    id          INTEGER NOT NULL,
    name        TEXT NOT NULL,
    merged_into INTEGER,
    number      INTEGER,
    voice       INTEGER,
    PRIMARY KEY (meeting_id, id)
  );
`);

function addColumn(table: string, column: string, type: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

addColumn("meetings_meetings", "participants", "TEXT NOT NULL DEFAULT ''");
addColumn("meetings_cards", "check_state", "TEXT NOT NULL DEFAULT 'none'");
addColumn("meetings_summaries", "people", "TEXT NOT NULL DEFAULT '[]'");
addColumn("meetings_meetings", "voices", "INTEGER NOT NULL DEFAULT 0");
addColumn("meetings_segments", "person_id", "INTEGER");
addColumn("meetings_segments", "person_manual", "INTEGER NOT NULL DEFAULT 0");
addColumn("meetings_people", "number", "INTEGER");
addColumn("meetings_people", "voice", "INTEGER");

interface MeetingRow {
  id: string;
  title: string;
  workspace: string;
  session_ids: string;
  focus: string;
  participants: string;
  listen_me: number;
  listen_others: number;
  voices: number;
  state: Meeting["state"];
  prep: Meeting["prep"];
  warning: string | null;
  error: string | null;
  started_at: number;
  ended_at: number | null;
  cost_usd: number;
}

interface SegmentRow {
  id: number;
  channel: MeetingSegment["channel"];
  start_ms: number;
  end_ms: number;
  text: string;
  stt_ms: number;
  queue_ms: number;
  person_id: number | null;
}

interface CardRow {
  id: string;
  origin: MeetingCard["origin"];
  question: string;
  answer: string;
  confidence: MeetingCard["confidence"];
  depth: MeetingCard["depth"];
  status: MeetingCard["status"];
  check_state: MeetingCard["check"];
  sources: string;
  segment_id: number | null;
  pinned: number;
  dismissed: number;
  latency_ms: number | null;
  created_at: number;
  updated_at: number;
}

interface SummaryRow {
  overview: string;
  decisions: string;
  actions: string;
  open_questions: string;
  people: string;
  updated_at: number;
}

function stringsOf(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function peopleOf(raw: string): MeetingPerson[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item: unknown) => {
      const person = (item ?? {}) as Record<string, unknown>;
      if (typeof person.name !== "string") return [];
      return [{ name: person.name, role: typeof person.role === "string" ? person.role : "", evidence: typeof person.evidence === "string" ? person.evidence : "" }];
    });
  } catch {
    return [];
  }
}

const meetingOf = (row: MeetingRow): Meeting => ({
  id: row.id,
  title: row.title,
  workspace: row.workspace,
  sessionIds: stringsOf(row.session_ids),
  focus: row.focus,
  participants: row.participants,
  listenMe: row.listen_me === 1,
  listenOthers: row.listen_others === 1,
  voices: row.voices === 1,
  state: row.state,
  prep: row.prep,
  warning: row.warning,
  error: row.error,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  costUsd: row.cost_usd,
});

const cardOf = (row: CardRow): MeetingCard => ({
  id: row.id,
  origin: row.origin,
  question: row.question,
  answer: row.answer,
  confidence: row.confidence,
  depth: row.depth,
  status: row.status,
  check: row.check_state,
  sources: stringsOf(row.sources),
  segmentId: row.segment_id,
  pinned: row.pinned === 1,
  dismissed: row.dismissed === 1,
  latencyMs: row.latency_ms,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function saveMeeting(meeting: Meeting): void {
  db.prepare(
    `INSERT INTO meetings_meetings (id, title, workspace, session_ids, focus, participants, listen_me, listen_others, voices, state, prep, warning, error, started_at, ended_at, cost_usd)
     VALUES (@id, @title, @workspace, @sessionIds, @focus, @participants, @listenMe, @listenOthers, @voices, @state, @prep, @warning, @error, @startedAt, @endedAt, @costUsd)
     ON CONFLICT(id) DO UPDATE SET voices = @voices, state = @state, prep = @prep, warning = @warning, error = @error, ended_at = @endedAt, cost_usd = @costUsd`,
  ).run({ ...meeting, sessionIds: JSON.stringify(meeting.sessionIds), listenMe: meeting.listenMe ? 1 : 0, listenOthers: meeting.listenOthers ? 1 : 0, voices: meeting.voices ? 1 : 0 });
}

export function getMeeting(id: string): Meeting | null {
  const row = db.prepare(`SELECT * FROM meetings_meetings WHERE id = ?`).get(id) as MeetingRow | undefined;
  return row ? meetingOf(row) : null;
}

export function listMeetings(): Meeting[] {
  return (db.prepare(`SELECT * FROM meetings_meetings ORDER BY started_at DESC, rowid DESC`).all() as MeetingRow[]).map(meetingOf);
}

export function addSegment(meetingId: string, segment: Omit<MeetingSegment, "personId">): void {
  db.prepare(
    `INSERT INTO meetings_segments (meeting_id, id, channel, start_ms, end_ms, text, stt_ms, queue_ms)
     VALUES (@meetingId, @id, @channel, @startMs, @endMs, @text, @sttMs, @queueMs)`,
  ).run({ ...segment, meetingId });
}

export function listSegments(meetingId: string): MeetingSegment[] {
  const rows = db.prepare(`SELECT * FROM meetings_segments WHERE meeting_id = ? ORDER BY id`).all(meetingId) as SegmentRow[];
  return rows.map((row) => ({ id: row.id, channel: row.channel, startMs: row.start_ms, endMs: row.end_ms, text: row.text, sttMs: row.stt_ms, queueMs: row.queue_ms, personId: row.person_id }));
}

export function listPeople(meetingId: string): MeetingPersonLabel[] {
  const rows = db
    .prepare(
      `SELECT p.id AS id, p.name AS name, p.number AS number FROM meetings_people p
       LEFT JOIN (SELECT person_id, MIN(id) AS first FROM meetings_segments WHERE meeting_id = @meetingId GROUP BY person_id) s ON s.person_id = p.id
       WHERE p.meeting_id = @meetingId AND p.merged_into IS NULL AND (s.first IS NOT NULL OR p.name <> '')
       ORDER BY s.first IS NULL, s.first, p.id`,
    )
    .all({ meetingId }) as { id: number; name: string; number: number | null }[];
  return rows.map((row) => ({ id: row.id, name: row.name || null, ...(row.number === null || row.number === row.id ? {} : { number: row.number }) }));
}

export function saveCard(meetingId: string, card: MeetingCard): void {
  db.prepare(
    `INSERT INTO meetings_cards (id, meeting_id, origin, question, answer, confidence, depth, status, check_state, sources, segment_id, pinned, dismissed, latency_ms, created_at, updated_at)
     VALUES (@id, @meetingId, @origin, @question, @answer, @confidence, @depth, @status, @check, @sources, @segmentId, @pinned, @dismissed, @latencyMs, @createdAt, @updatedAt)
     ON CONFLICT(id) DO UPDATE SET question = @question, answer = @answer, confidence = @confidence, depth = @depth, status = @status, check_state = @check, sources = @sources,
       segment_id = @segmentId, pinned = @pinned, dismissed = @dismissed, latency_ms = @latencyMs, updated_at = @updatedAt`,
  ).run({ ...card, meetingId, sources: JSON.stringify(card.sources), pinned: card.pinned ? 1 : 0, dismissed: card.dismissed ? 1 : 0 });
}

export function getCard(meetingId: string, cardId: string): MeetingCard | null {
  const row = db.prepare(`SELECT * FROM meetings_cards WHERE meeting_id = ? AND id = ?`).get(meetingId, cardId) as CardRow | undefined;
  return row ? cardOf(row) : null;
}

export function listCards(meetingId: string): MeetingCard[] {
  return (db.prepare(`SELECT * FROM meetings_cards WHERE meeting_id = ? ORDER BY created_at, rowid`).all(meetingId) as CardRow[]).map(cardOf);
}

export function saveSummary(meetingId: string, summary: MeetingSummary): void {
  db.prepare(
    `INSERT INTO meetings_summaries (meeting_id, overview, decisions, actions, open_questions, people, updated_at)
     VALUES (@meetingId, @overview, @decisions, @actions, @openQuestions, @people, @updatedAt)
     ON CONFLICT(meeting_id) DO UPDATE SET overview = @overview, decisions = @decisions, actions = @actions, open_questions = @openQuestions, people = @people, updated_at = @updatedAt`,
  ).run({
    meetingId,
    overview: summary.overview,
    decisions: JSON.stringify(summary.decisions),
    actions: JSON.stringify(summary.actions),
    openQuestions: JSON.stringify(summary.openQuestions),
    people: JSON.stringify(summary.people),
    updatedAt: summary.updatedAt,
  });
}

export function getSummary(meetingId: string): MeetingSummary | null {
  const row = db.prepare(`SELECT * FROM meetings_summaries WHERE meeting_id = ?`).get(meetingId) as SummaryRow | undefined;
  if (!row) return null;
  const stored: MeetingSummary = {
    overview: row.overview,
    decisions: stringsOf(row.decisions),
    actions: stringsOf(row.actions),
    openQuestions: stringsOf(row.open_questions),
    people: peopleOf(row.people),
    updatedAt: row.updated_at,
  };
  return openSummary(stored, mentionNames(meetingId));
}

function mentionNames(meetingId: string): MeetingPersonLabel[] {
  const rows = db
    .prepare(
      `SELECT p.id AS id, t.name AS name, COALESCE(t.number, t.id) AS number FROM meetings_people p
       JOIN meetings_people t ON t.meeting_id = p.meeting_id AND t.id = COALESCE(p.merged_into, p.id)
       WHERE p.meeting_id = ?`,
    )
    .all(meetingId) as { id: number; name: string; number: number }[];
  return rows.map((row) => ({ id: row.id, name: row.name || `Person ${row.number}` }));
}

export const deleteMeeting = db.transaction((id: string): void => {
  db.prepare(`DELETE FROM meetings_segments WHERE meeting_id = ?`).run(id);
  db.prepare(`DELETE FROM meetings_cards WHERE meeting_id = ?`).run(id);
  db.prepare(`DELETE FROM meetings_summaries WHERE meeting_id = ?`).run(id);
  db.prepare(`DELETE FROM meetings_people WHERE meeting_id = ?`).run(id);
  db.prepare(`DELETE FROM meetings_meetings WHERE id = ?`).run(id);
});

export const recoverInterrupted = db.transaction((now: number): number => {
  const active = `('starting', 'listening', 'paused', 'finishing')`;
  db.prepare(`UPDATE meetings_cards SET status = CASE WHEN answer = '' THEN 'failed' ELSE 'ready' END WHERE status = 'pending' AND meeting_id IN (SELECT id FROM meetings_meetings WHERE state IN ${active})`).run();
  db.prepare(`UPDATE meetings_cards SET check_state = 'none' WHERE check_state = 'running' AND meeting_id IN (SELECT id FROM meetings_meetings WHERE state IN ${active})`).run();
  return db
    .prepare(`UPDATE meetings_meetings SET state = 'failed', error = 'interrupted', ended_at = ?, prep = CASE WHEN prep = 'running' THEN 'failed' ELSE prep END WHERE state IN ${active}`)
    .run(now).changes;
});
