import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import Database from "better-sqlite3";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-migration-voices-");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4392";
mkdirSync(process.env.HUB_DATA_DIR, { recursive: true });

const old = new Database(join(process.env.HUB_DATA_DIR, "hub.db"));
old.exec(`
  CREATE TABLE meetings_meetings (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT NOT NULL, session_ids TEXT NOT NULL, focus TEXT NOT NULL, listen_me INTEGER NOT NULL, listen_others INTEGER NOT NULL, state TEXT NOT NULL, prep TEXT NOT NULL, warning TEXT, error TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, cost_usd REAL NOT NULL, participants TEXT NOT NULL DEFAULT '');
  CREATE TABLE meetings_segments (meeting_id TEXT NOT NULL, id INTEGER NOT NULL, channel TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, text TEXT NOT NULL, stt_ms INTEGER NOT NULL, queue_ms INTEGER NOT NULL, PRIMARY KEY (meeting_id, id));
  CREATE TABLE meetings_cards (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, origin TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, confidence TEXT NOT NULL, depth TEXT NOT NULL, status TEXT NOT NULL, sources TEXT NOT NULL, segment_id INTEGER, pinned INTEGER NOT NULL, dismissed INTEGER NOT NULL, latency_ms INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, check_state TEXT NOT NULL DEFAULT 'none');
  CREATE TABLE meetings_summaries (meeting_id TEXT PRIMARY KEY, overview TEXT NOT NULL, decisions TEXT NOT NULL, actions TEXT NOT NULL, open_questions TEXT NOT NULL, updated_at INTEGER NOT NULL, people TEXT NOT NULL DEFAULT '[]');
  INSERT INTO meetings_meetings VALUES ('v12', 'Weekly', 'pilot', '[]', '', 1, 1, 'done', 'ready', NULL, NULL, 1, 2, 0.5, 'Ana');
  INSERT INTO meetings_segments VALUES ('v12', 1, 'others', 0, 1, 'from the call', 1, 0);
  INSERT INTO meetings_summaries VALUES ('v12', 'Person 1 is just text here', '["d"]', '[]', '[]', 2, '[{"name":"Ana","role":"","evidence":""}]');
`);
old.close();

const store = await import("../src/meetings/store.js");
const people = await import("../src/meetings/people.js");
const { exportMarkdown } = await import("../src/meetings/markdown.js");
const { db } = await import("../src/db.js");

after(() => {
  db.close();
  tmp.remove();
});

describe("a finished meeting from before voices", () => {
  it("opens, exports, takes no label and deletes", () => {
    const meeting = store.getMeeting("v12");
    assert.ok(meeting);
    assert.equal(meeting.voices, false);
    assert.deepEqual(store.listSegments("v12").map((segment) => segment.personId), [null]);
    assert.deepEqual(store.listPeople("v12"), []);
    assert.equal(store.getSummary("v12")?.overview, "Person 1 is just text here");
    const detail = { meeting, segments: store.listSegments("v12"), cards: store.listCards("v12"), summary: store.getSummary("v12"), people: store.listPeople("v12") };
    assert.match(exportMarkdown(detail), /Others: from the call/);
    assert.equal(people.findPerson("v12", 1), null);
    assert.equal(people.spoken("v12", detail.segments)[0]?.speaker, undefined);
    store.saveMeeting(meeting);
    store.deleteMeeting("v12");
    assert.equal(store.getMeeting("v12"), null);
    assert.deepEqual(store.listSegments("v12"), []);
  });
});
