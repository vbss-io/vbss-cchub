import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import Database from "better-sqlite3";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-migration-");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4399";
mkdirSync(process.env.HUB_DATA_DIR, { recursive: true });

const old = new Database(join(process.env.HUB_DATA_DIR, "hub.db"));
old.exec(`
  CREATE TABLE meetings_meetings (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT NOT NULL, session_ids TEXT NOT NULL, focus TEXT NOT NULL, listen_me INTEGER NOT NULL, listen_others INTEGER NOT NULL, state TEXT NOT NULL, prep TEXT NOT NULL, warning TEXT, error TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, cost_usd REAL NOT NULL);
  CREATE TABLE meetings_segments (meeting_id TEXT NOT NULL, id INTEGER NOT NULL, channel TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, text TEXT NOT NULL, stt_ms INTEGER NOT NULL, queue_ms INTEGER NOT NULL, PRIMARY KEY (meeting_id, id));
  CREATE TABLE meetings_cards (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, origin TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, confidence TEXT NOT NULL, depth TEXT NOT NULL, status TEXT NOT NULL, sources TEXT NOT NULL, segment_id INTEGER, pinned INTEGER NOT NULL, dismissed INTEGER NOT NULL, latency_ms INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE meetings_summaries (meeting_id TEXT PRIMARY KEY, overview TEXT NOT NULL, decisions TEXT NOT NULL, actions TEXT NOT NULL, open_questions TEXT NOT NULL, updated_at INTEGER NOT NULL);
  INSERT INTO meetings_meetings VALUES ('old', 'Old review', 'pilot', '[]', 'focus', 1, 1, 'done', 'ready', NULL, NULL, 1, 2, 0.5);
  INSERT INTO meetings_segments VALUES ('old', 1, 'me', 0, 1, 'hello', 1, 0);
  INSERT INTO meetings_cards VALUES ('card', 'old', 'live', 'q?', 'a', 'known', 'quick', 'ready', '["x.md"]', 1, 1, 0, 10, 1, 1);
  INSERT INTO meetings_summaries VALUES ('old', 'overview', '["d"]', '[]', '[]', 2);
`);
old.close();

const store = await import("../src/meetings/store.js");
const { exportMarkdown } = await import("../src/meetings/markdown.js");
const { db } = await import("../src/db.js");

after(() => {
  db.close();
  tmp.remove();
});

describe("meetings saved by the previous version", () => {
  it("open with the new fields empty and can be written again", () => {
    const meeting = store.getMeeting("old");
    assert.deepEqual([meeting?.title, meeting?.participants], ["Old review", ""]);
    assert.deepEqual(store.listCards("old").map((card) => [card.answer, card.check, card.pinned]), [["a", "none", true]]);
    assert.deepEqual(store.getSummary("old")?.people, []);
    assert.equal(store.listSegments("old")[0]?.text, "hello");
    assert.ok(meeting);
    store.saveMeeting({ ...meeting, costUsd: 1 });
    store.saveCard("old", { ...store.listCards("old")[0]!, check: "confirmed" });
    store.saveSummary("old", { overview: "o", decisions: [], actions: [], openQuestions: [], people: [{ name: "Otto", role: "ops", evidence: "Otto from ops" }], updatedAt: 3 });
    assert.equal(store.getMeeting("old")?.costUsd, 1);
    assert.equal(store.getCard("old", "card")?.check, "confirmed");
    assert.equal(store.getSummary("old")?.people[0]?.role, "ops");
    assert.match(exportMarkdown({ meeting, segments: store.listSegments("old"), cards: store.listCards("old"), summary: store.getSummary("old"), people: store.listPeople("old") }), /Otto \(ops\)/);
    db.prepare(`UPDATE meetings_summaries SET people = 'broken'`).run();
    assert.deepEqual(store.getSummary("old")?.people, []);
    db.prepare(`UPDATE meetings_summaries SET people = '[null, {"name":"Ana"}, {"role":"x"}]'`).run();
    assert.deepEqual(store.getSummary("old")?.people, [{ name: "Ana", role: "", evidence: "" }]);
  });
});
