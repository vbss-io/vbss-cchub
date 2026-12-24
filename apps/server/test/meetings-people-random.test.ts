import assert from "node:assert/strict";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { VoiceLabel } from "../src/meetings/engine.js";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("meetings-people-random");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");

const { db } = await import("../src/db.js");
const store = await import("../src/meetings/store.js");
const people = await import("../src/meetings/people.js");

interface Line {
  id: number;
  channel: string;
  person: number | null;
}

const MEETINGS = 100;
const STEPS = 40;
const HUB_IDS = 10_000;

let seed = 20261224;
const random = (bound: number): number => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >> 8) % bound;
};
const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;

const linesOf = (meetingId: string): Line[] => db.prepare("SELECT id, channel, person_id AS person FROM meetings_segments WHERE meeting_id = ? ORDER BY id").all(meetingId) as Line[];
const mergedInto = (meetingId: string): Map<number, number> =>
  new Map((db.prepare("SELECT id, merged_into AS into_id FROM meetings_people WHERE meeting_id = ? AND merged_into IS NOT NULL").all(meetingId) as { id: number; into_id: number }[]).map((row) => [row.id, row.into_id]));
const namesOf = (meetingId: string): string[] => store.listPeople(meetingId).flatMap((person) => (person.name === null ? [] : [person.name])).sort();

after(() => {
  db.close();
  tmp.remove();
});

describe("the people model against an engine that breaks its own rules", () => {
  it("never loses a name, never moves a corrected line and never empties a named person", () => {
    db.pragma("synchronous = OFF");
    const seen = { folds: 0, splits: 0, late: 0, repeats: 0, held: 0, adopted: 0 };
    for (let run = 0; run < MEETINGS; run += 1) {
      const meetingId = `random-${run}`;
      const size = 3 + random(8);
      const corrected = new Map<number, number | null>();
      const history: VoiceLabel[][] = [];
      let nextVoice = 4;
      let named = 0;
      for (let id = 1; id <= size; id += 1) store.addSegment(meetingId, { id, channel: id % 5 === 0 ? "me" : "others", startMs: id, endMs: id + 1, text: "t", sttMs: 0, queueMs: 0 });

      const batch = (): VoiceLabel[] => {
        const lines = linesOf(meetingId).filter((line) => line.person !== null && line.person < HUB_IDS);
        const kind = random(6);
        if (kind === 0 && lines.length > 0) {
          seen.folds += 1;
          const from = pick(lines).person;
          const to = pick([...lines.map((line) => line.person!), 1 + random(nextVoice)]);
          return lines.filter((line) => line.person === from).map((line) => [line.id, to]);
        }
        if (kind === 1 && lines.length > 0) {
          seen.splits += 1;
          const from = pick(lines).person;
          nextVoice += 1;
          return lines.filter((line) => line.person === from && random(3) > 0).map((line) => [line.id, nextVoice]);
        }
        if (kind === 2 && history.length > 0) {
          seen.late += 1;
          return pick(history);
        }
        const labels: VoiceLabel[] = Array.from({ length: 1 + random(size) }, () => [1 + random(size + 1), random(7) === 0 ? null : 1 + random(nextVoice)]);
        if (kind === 3) {
          seen.repeats += 1;
          return [...labels, ...labels.map(([id]): VoiceLabel => [id, 1 + random(nextVoice)])];
        }
        return labels;
      };

      for (let step = 0; step < STEPS; step += 1) {
        const at = `meeting ${run} step ${step}`;
        const listed = store.listPeople(meetingId);
        const ids = listed.map((person) => person.id);
        const before = linesOf(meetingId);
        const kept = namesOf(meetingId);
        const action = random(14);
        if (action < 7) {
          const labels = batch();
          history.push(labels);
          const redirect = mergedInto(meetingId);
          const raw = new Map(before.map((line) => [line.id, line.person]));
          for (const [id, voice] of labels) {
            const line = before.find((item) => item.id === id);
            if (line && line.channel === "others" && !corrected.has(id)) raw.set(id, voice === null ? null : (redirect.get(voice) ?? voice));
          }
          const moved = people.labelLines(meetingId, labels);
          const after = linesOf(meetingId);
          assert.deepEqual(namesOf(meetingId), kept, `${at}: names changed by the engine`);
          for (const person of listed.filter((item) => item.name !== null)) {
            const mine = before.filter((line) => line.person === person.id);
            if (mine.length === 0) continue;
            assert.ok(after.some((line) => line.person === person.id), `${at}: ${person.name} left without lines`);
            if ([...raw.values()].includes(person.id)) continue;
            seen.held += 1;
            assert.ok(mine.every((line) => after.find((item) => item.id === line.id)?.person === person.id), `${at}: lines of ${person.name} moved while the batch would empty it`);
          }
          const changed = after.filter((line, index) => line.person !== before[index]!.person).map((line) => ({ id: line.id, personId: line.person }));
          assert.deepEqual([...moved].sort((a, b) => a.id - b.id), changed, `${at}: the reported moves`);
        } else if (action < 9 && ids.length > 0) {
          named += 1;
          for (const command of people.renamePerson(meetingId, pick(ids), `Name ${named}`)) assert.ok(command.type === "keep" && command.voice < HUB_IDS, at);
        } else if (action === 9 && ids.length > 1) {
          const from = pick(ids);
          const into = pick(ids.filter((id) => id !== from));
          const nameOf = (id: number): string | null => listed.find((person) => person.id === id)?.name ?? null;
          const expected = nameOf(into) ?? nameOf(from);
          const { teach } = people.joinPeople(meetingId, from, into);
          assert.equal(store.listPeople(meetingId).find((person) => person.id === into)?.name ?? null, expected, `${at}: the name after a merge`);
          assert.ok(!store.listPeople(meetingId).some((person) => person.id === from), `${at}: the merged person is gone`);
          for (const command of teach) assert.ok(command.type !== "split" && !Object.entries(command).some(([key, value]) => (key === "voice" || key === "from" || key === "into") && (value as number) >= HUB_IDS), `${at}: a Hub id sent to the engine`);
          for (const [id, person] of corrected) if (person === from) corrected.set(id, into);
        } else if (action < 13) {
          const id = 1 + random(size);
          if (id % 5 === 0) continue;
          const target = action === 12 ? people.newPerson(meetingId) : ids.length > 0 && random(4) > 0 ? pick(ids) : null;
          people.assignLine(meetingId, id, target);
          corrected.set(id, target);
        } else if (ids.some((id) => id >= HUB_IDS)) {
          seen.adopted += 1;
          nextVoice += 1;
          people.adoptVoice(meetingId, nextVoice, pick(ids.filter((id) => id >= HUB_IDS)));
          assert.deepEqual(namesOf(meetingId), kept, `${at}: names changed by a late voice`);
        }

        const now = linesOf(meetingId);
        const alive = new Set((db.prepare("SELECT id FROM meetings_people WHERE meeting_id = ? AND merged_into IS NULL").all(meetingId) as { id: number }[]).map((row) => row.id));
        for (const line of now) {
          if (line.channel === "me") assert.equal(line.person, null, `${at}: my line has a person`);
          else if (line.person !== null) assert.ok(alive.has(line.person), `${at}: line ${line.id} points at a merged person`);
          if (corrected.has(line.id)) assert.equal(line.person, corrected.get(line.id), `${at}: corrected line ${line.id} moved`);
        }
        const shown = store.listPeople(meetingId).map((person) => person.number ?? person.id);
        assert.equal(new Set(shown).size, shown.length, `${at}: two people under one number`);
        assert.ok(shown.every((number) => number >= 1 && number < 200), `${at}: a large number on screen`);
      }
    }
    assert.ok(Object.values(seen).every((count) => count > 50), JSON.stringify(seen));
  });
});
