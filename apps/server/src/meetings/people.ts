import { db } from "../db.js";
import { MAX_VOICE, type VoiceCommand } from "./engine.js";
import { spokenLabel } from "./names.js";
import { getSummary, listPeople } from "./store.js";
import type { MeetingEvent, MeetingPersonLabel, MeetingSegment, SegmentPerson } from "./types.js";

export type SpokenSegment = MeetingSegment & { speaker?: string };

export interface PeopleChange {
  people: MeetingPersonLabel[];
  segments: SegmentPerson[];
}

export interface Joined {
  segments: SegmentPerson[];
  teach: VoiceCommand[];
}

interface LineRow {
  channel: MeetingSegment["channel"];
  person_id: number | null;
  person_manual: number;
}

interface PersonRow {
  name: string;
  merged_into: number | null;
  voice: number | null;
}

interface Move {
  from: number | null;
  to: number | null;
}

const personRow = (meetingId: string, personId: number): PersonRow | undefined =>
  db.prepare(`SELECT name, merged_into, voice FROM meetings_people WHERE meeting_id = ? AND id = ?`).get(meetingId, personId) as PersonRow | undefined;

export function findPerson(meetingId: string, personId: number): { name: string } | null {
  const row = personRow(meetingId, personId);
  return row && row.merged_into === null ? row : null;
}

export function findLine(meetingId: string, segmentId: number): LineRow | null {
  const row = db.prepare(`SELECT channel, person_id, person_manual FROM meetings_segments WHERE meeting_id = ? AND id = ?`).get(meetingId, segmentId);
  return (row as LineRow | undefined) ?? null;
}

export const voiceOf = (meetingId: string, personId: number): number | null => (personId <= MAX_VOICE ? personId : (personRow(meetingId, personId)?.voice ?? null));

export const knownVoice = (meetingId: string, voice: number): boolean => personRow(meetingId, voice) !== undefined;

const linesOf = (meetingId: string, personId: number): number[] =>
  (db.prepare(`SELECT id FROM meetings_segments WHERE meeting_id = ? AND person_id = ? ORDER BY id`).all(meetingId, personId) as { id: number }[]).map((row) => row.id);

const nextNumber = (meetingId: string): number =>
  (db.prepare(`SELECT COALESCE(MAX(COALESCE(number, id)), 0) + 1 AS next FROM meetings_people WHERE meeting_id = ?`).get(meetingId) as { next: number }).next;

function addPerson(meetingId: string, personId: number, number: number): void {
  db.prepare(`INSERT INTO meetings_people (meeting_id, id, name, number) VALUES (?, ?, '', ?)`).run(meetingId, personId, number);
}

function addVoice(meetingId: string, voice: number): void {
  const taken = db.prepare(`SELECT 1 FROM meetings_people WHERE meeting_id = ? AND COALESCE(number, id) = ?`).get(meetingId, voice);
  addPerson(meetingId, voice, taken ? nextNumber(meetingId) : voice);
}

export const newPerson = db.transaction((meetingId: string): number => {
  const { last } = db.prepare(`SELECT COALESCE(MAX(id), 0) AS last FROM meetings_people WHERE meeting_id = ?`).get(meetingId) as { last: number };
  const personId = Math.max(last, MAX_VOICE) + 1;
  addPerson(meetingId, personId, nextNumber(meetingId));
  return personId;
});

function personOfVoice(meetingId: string, voice: number): number {
  const row = personRow(meetingId, voice);
  if (row) return row.merged_into ?? voice;
  addVoice(meetingId, voice);
  return voice;
}

const rename = (meetingId: string, personId: number, name: string): void => {
  db.prepare(`UPDATE meetings_people SET name = ? WHERE meeting_id = ? AND id = ?`).run(name, meetingId, personId);
};

function bindVoice(meetingId: string, voice: number, personId: number): VoiceCommand[] {
  const current = voiceOf(meetingId, personId);
  if (current !== null) return [{ type: "join", from: voice, into: current }];
  db.prepare(`UPDATE meetings_people SET voice = ? WHERE meeting_id = ? AND id = ?`).run(voice, meetingId, personId);
  return findPerson(meetingId, personId)?.name ? [{ type: "keep", voice }] : [];
}

export const adoptVoice = db.transaction((meetingId: string, voice: number, personId: number): VoiceCommand[] => {
  const into = personRow(meetingId, personId)?.merged_into ?? personId;
  addPerson(meetingId, voice, 0);
  db.prepare(`UPDATE meetings_people SET merged_into = ? WHERE meeting_id = ? AND id = ?`).run(into, meetingId, voice);
  return bindVoice(meetingId, voice, into);
});

function keepNamedPeople(meetingId: string, moves: Map<number, Move>): void {
  const named = db
    .prepare(
      `SELECT p.id AS id, COUNT(s.id) AS lines FROM meetings_people p
       JOIN meetings_segments s ON s.meeting_id = p.meeting_id AND s.person_id = p.id
       WHERE p.meeting_id = ? AND p.merged_into IS NULL AND p.name <> ''
       GROUP BY p.id`,
    )
    .all(meetingId) as { id: number; lines: number }[];
  let blocked = true;
  while (blocked) {
    blocked = false;
    for (const person of named) {
      const change = [...moves.values()].reduce((sum, move) => sum + Number(move.to === person.id) - Number(move.from === person.id), 0);
      if (person.lines + change > 0) continue;
      for (const [segmentId, move] of moves) if (move.from === person.id) moves.delete(segmentId);
      blocked = true;
    }
  }
}

export const labelLines = db.transaction((meetingId: string, labels: readonly (readonly [segmentId: number, voice: number | null])[]): SegmentPerson[] => {
  const moves = new Map<number, Move>();
  for (const [segmentId, voice] of labels) {
    const line = findLine(meetingId, segmentId);
    if (!line || line.channel !== "others" || line.person_manual === 1) continue;
    const to = voice === null ? null : personOfVoice(meetingId, voice);
    if (to === line.person_id) moves.delete(segmentId);
    else moves.set(segmentId, { from: line.person_id, to });
  }
  keepNamedPeople(meetingId, moves);
  const update = db.prepare(`UPDATE meetings_segments SET person_id = ? WHERE meeting_id = ? AND id = ?`);
  for (const [segmentId, move] of moves) update.run(move.to, meetingId, segmentId);
  return [...moves].map(([id, move]) => ({ id, personId: move.to }));
});

export function renamePerson(meetingId: string, personId: number, name: string): VoiceCommand[] {
  rename(meetingId, personId, name);
  const voice = voiceOf(meetingId, personId);
  return name !== "" && voice !== null ? [{ type: "keep", voice }] : [];
}

export const joinPeople = db.transaction((meetingId: string, from: number, into: number): Joined => {
  const source = findPerson(meetingId, from);
  const target = findPerson(meetingId, into);
  if (!source || !target) return { segments: [], teach: [] };
  const moved = linesOf(meetingId, from);
  const spare = voiceOf(meetingId, from);
  const kept = voiceOf(meetingId, into);
  const taken = target.name === "" ? source.name : "";
  db.prepare(`UPDATE meetings_segments SET person_id = ? WHERE meeting_id = ? AND person_id = ?`).run(into, meetingId, from);
  db.prepare(`UPDATE meetings_people SET merged_into = ? WHERE meeting_id = ? AND (id = ? OR merged_into = ?)`).run(into, meetingId, from, from);
  if (taken !== "") rename(meetingId, into, taken);
  rename(meetingId, from, "");
  let teach: VoiceCommand[] = [];
  if (spare !== null) teach = bindVoice(meetingId, spare, into);
  else if (kept !== null) teach = moved.map((segmentId) => ({ type: "line", segmentId, voice: kept }));
  if (kept !== null && taken !== "") teach.push({ type: "keep", voice: kept });
  return { segments: moved.map((id) => ({ id, personId: into })), teach };
});

export function assignLine(meetingId: string, segmentId: number, personId: number | null): VoiceCommand[] {
  db.prepare(`UPDATE meetings_segments SET person_id = ?, person_manual = 1 WHERE meeting_id = ? AND id = ?`).run(personId, meetingId, segmentId);
  const voice = personId === null ? null : voiceOf(meetingId, personId);
  return voice === null ? [] : [{ type: "line", segmentId, voice }];
}

export function splitLine(meetingId: string, segmentId: number, voice: number): number {
  const personId = personOfVoice(meetingId, voice);
  assignLine(meetingId, segmentId, personId);
  return personId;
}

export function spoken(meetingId: string, segments: readonly MeetingSegment[]): SpokenSegment[] {
  const names = new Map(listPeople(meetingId).map((person) => [person.id, spokenLabel(person)]));
  if (names.size === 0) return [...segments];
  const rows = db.prepare(`SELECT id, person_id FROM meetings_segments WHERE meeting_id = ? AND person_id IS NOT NULL`).all(meetingId) as { id: number; person_id: number }[];
  const people = new Map(rows.map((row) => [row.id, row.person_id]));
  return segments.map((segment) => {
    const speaker = names.get(people.get(segment.id) ?? 0);
    return speaker === undefined ? segment : { ...segment, speaker };
  });
}

export function announcePeople(meetingId: string, segments: SegmentPerson[], renamed: boolean, publish: (event: MeetingEvent) => void): PeopleChange {
  const change: PeopleChange = { people: listPeople(meetingId), segments };
  publish({ kind: "people", meetingId, ...change });
  const summary = renamed ? getSummary(meetingId) : null;
  if (summary) publish({ kind: "summary", meetingId, summary });
  return change;
}
