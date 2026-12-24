import { db } from "../db.js";
import { spokenLabel } from "./names.js";
import { getSummary, listPeople } from "./store.js";
import type { MeetingEvent, MeetingPersonLabel, MeetingSegment, SegmentPerson } from "./types.js";

export type SpokenSegment = MeetingSegment & { speaker?: string };

export interface LabelOutcome {
  segments: SegmentPerson[];
  renamed: boolean;
}

export interface PeopleChange {
  people: MeetingPersonLabel[];
  segments: SegmentPerson[];
}

interface LineRow {
  channel: MeetingSegment["channel"];
  person_id: number | null;
  person_manual: number;
}

export function findPerson(meetingId: string, personId: number): { name: string } | null {
  const row = db.prepare(`SELECT name FROM meetings_people WHERE meeting_id = ? AND id = ? AND merged_into IS NULL`).get(meetingId, personId);
  return (row as { name: string } | undefined) ?? null;
}

export function findLine(meetingId: string, segmentId: number): LineRow | null {
  const row = db.prepare(`SELECT channel, person_id, person_manual FROM meetings_segments WHERE meeting_id = ? AND id = ?`).get(meetingId, segmentId);
  return (row as LineRow | undefined) ?? null;
}

const linesOf = (meetingId: string, personId: number): number[] =>
  (db.prepare(`SELECT id FROM meetings_segments WHERE meeting_id = ? AND person_id = ? ORDER BY id`).all(meetingId, personId) as { id: number }[]).map((row) => row.id);

function personOfVoice(meetingId: string, voice: number): number {
  db.prepare(`INSERT OR IGNORE INTO meetings_people (meeting_id, id, name) VALUES (?, ?, '')`).run(meetingId, voice);
  const row = db.prepare(`SELECT merged_into FROM meetings_people WHERE meeting_id = ? AND id = ?`).get(meetingId, voice) as { merged_into: number | null };
  if (row.merged_into !== null) return row.merged_into;
  db.prepare(`UPDATE meetings_people SET mentions_to = NULL WHERE meeting_id = ? AND id = ?`).run(meetingId, voice);
  return voice;
}

const rename = (meetingId: string, personId: number, name: string): void => {
  db.prepare(`UPDATE meetings_people SET name = ? WHERE meeting_id = ? AND id = ?`).run(name, meetingId, personId);
};

function handOver(meetingId: string, from: number, into: number, name: string): void {
  if (name !== "") rename(meetingId, into, name);
  rename(meetingId, from, "");
  db.prepare(`UPDATE meetings_people SET merged_into = ? WHERE meeting_id = ? AND merged_into = ?`).run(into, meetingId, from);
  db.prepare(`UPDATE meetings_people SET mentions_to = @into WHERE meeting_id = @meetingId AND (id = @from OR mentions_to = @from)`).run({ meetingId, from, into });
}

// The engine folds two voices into one by relabelling every line: the name the user gave has to follow them.
function followFold(meetingId: string, from: number, destinations: ReadonlySet<number | null>): boolean {
  const [into] = destinations;
  if (destinations.size !== 1 || into === null || into === undefined || linesOf(meetingId, from).length > 0) return false;
  const source = findPerson(meetingId, from);
  const target = findPerson(meetingId, into);
  if (!source || !target || (source.name !== "" && target.name !== "")) return false;
  handOver(meetingId, from, into, target.name === "" ? source.name : "");
  return true;
}

export const labelLines = db.transaction((meetingId: string, labels: readonly (readonly [segmentId: number, voice: number | null])[]): LabelOutcome => {
  const changed = new Map<number, number | null>();
  const left = new Map<number, Set<number | null>>();
  for (const [segmentId, voice] of labels) {
    const line = findLine(meetingId, segmentId);
    if (!line || line.channel !== "others" || line.person_manual === 1) continue;
    const personId = voice === null ? null : personOfVoice(meetingId, voice);
    if (personId === line.person_id) continue;
    db.prepare(`UPDATE meetings_segments SET person_id = ? WHERE meeting_id = ? AND id = ?`).run(personId, meetingId, segmentId);
    changed.set(segmentId, personId);
    if (line.person_id !== null) left.set(line.person_id, (left.get(line.person_id) ?? new Set()).add(personId));
  }
  let renamed = false;
  for (const [from, destinations] of left) renamed = followFold(meetingId, from, destinations) || renamed;
  return { segments: [...changed].map(([id, personId]) => ({ id, personId })), renamed };
});

export function renamePerson(meetingId: string, personId: number, name: string): void {
  rename(meetingId, personId, name);
}

export const joinPeople = db.transaction((meetingId: string, from: number, into: number): SegmentPerson[] => {
  const source = findPerson(meetingId, from);
  const target = findPerson(meetingId, into);
  if (!source || !target) return [];
  const moved = linesOf(meetingId, from);
  db.prepare(`UPDATE meetings_segments SET person_id = ? WHERE meeting_id = ? AND person_id = ?`).run(into, meetingId, from);
  db.prepare(`UPDATE meetings_people SET merged_into = ? WHERE meeting_id = ? AND id = ?`).run(into, meetingId, from);
  handOver(meetingId, from, into, target.name === "" ? source.name : "");
  return moved.map((id) => ({ id, personId: into }));
});

export function assignLine(meetingId: string, segmentId: number, personId: number | null): void {
  db.prepare(`UPDATE meetings_segments SET person_id = ?, person_manual = 1 WHERE meeting_id = ? AND id = ?`).run(personId, meetingId, segmentId);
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

export function announcePeople(meetingId: string, outcome: LabelOutcome, publish: (event: MeetingEvent) => void): PeopleChange {
  const change: PeopleChange = { people: listPeople(meetingId), segments: outcome.segments };
  publish({ kind: "people", meetingId, ...change });
  const summary = outcome.renamed ? getSummary(meetingId) : null;
  if (summary) publish({ kind: "summary", meetingId, summary });
  return change;
}
