import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { assetOf, cardOf, detailOf, meetingOf, segmentOf, statusOf } from "./meetings-fixtures";
import {
  applyEvent,
  assetsProgress,
  createLevelStore,
  downloadPercent,
  elapsedMs,
  EMPTY_DATA,
  EMPTY_FORM,
  exportFileName,
  formatBytes,
  formatClock,
  isActive,
  isAtBottom,
  levelPercent,
  meetingsReducer,
  originHost,
  shortHash,
  toStartInput,
  transcriptionDelayMs,
  upsertCard,
  upsertMeeting,
  upsertSegment,
  validateStart,
  visibleCards,
  type MeetingsData,
} from "./meetings-model";

const loaded = (overrides: Partial<MeetingsData> = {}): MeetingsData => ({
  status: statusOf({ activeMeetingId: "m1" }),
  meetings: [meetingOf()],
  detail: detailOf(),
  deletedId: null,
  ...overrides,
});

describe("upserts", () => {
  it("adds segments in id order and replaces a repeated one", () => {
    const once = upsertSegment([segmentOf({ id: 2 })], segmentOf({ id: 1, text: "first" }));
    const twice = upsertSegment(once, segmentOf({ id: 1, text: "first" }));
    assert.deepEqual(twice.map((item) => item.id), [1, 2]);
    assert.deepEqual(twice, once);
  });

  it("replaces a card by id and ignores an older version of it", () => {
    const list = [cardOf({ updatedAt: 20, answer: "new" })];
    assert.equal(upsertCard(list, cardOf({ updatedAt: 10, answer: "old" }))[0]?.answer, "new");
    assert.equal(upsertCard(list, cardOf({ updatedAt: 20, answer: "same time" }))[0]?.answer, "same time");
    assert.equal(upsertCard(list, cardOf({ id: "c2" })).length, 2);
  });

  it("keeps meetings newest first and never moves a meeting back", () => {
    const list = upsertMeeting([meetingOf({ id: "old", startedAt: 1, state: "done" })], meetingOf({ id: "new", startedAt: 9 }));
    assert.deepEqual(list.map((item) => item.id), ["new", "old"]);
    assert.equal(upsertMeeting(list, meetingOf({ id: "old", state: "listening" }))[1]?.state, "done");
    const finishing = [meetingOf({ state: "finishing" })];
    assert.equal(upsertMeeting(finishing, meetingOf({ state: "paused" }))[0]?.state, "finishing");
    assert.equal(upsertMeeting(finishing, meetingOf({ state: "done" }))[0]?.state, "done");
  });
});

describe("event reducer", () => {
  it("applies the same event twice with the same result", () => {
    const events = [
      { kind: "segment", meetingId: "m1", segment: segmentOf() },
      { kind: "card", meetingId: "m1", card: cardOf() },
      { kind: "meeting", meeting: meetingOf({ state: "paused" }) },
    ] as const;
    const once = events.reduce(applyEvent, loaded());
    const twice = events.reduce(applyEvent, once);
    assert.deepEqual(twice, once);
    assert.equal(once.detail?.segments.length, 1);
    assert.equal(once.detail?.cards.length, 1);
    assert.equal(once.detail?.meeting.state, "paused");
  });

  it("ignores events of another meeting and level events", () => {
    const data = loaded();
    assert.equal(applyEvent(data, { kind: "segment", meetingId: "zz", segment: segmentOf() }), data);
    assert.equal(applyEvent(data, { kind: "level", meetingId: "m1", channel: "me", rms: 0.5 }), data);
  });

  it("tracks the active meeting and keeps a finished one finished", () => {
    const idle = loaded({ status: statusOf(), meetings: [], detail: null });
    const started = applyEvent(idle, { kind: "meeting", meeting: meetingOf() });
    assert.equal(started.status?.activeMeetingId, "m1");
    const done = applyEvent(started, { kind: "meeting", meeting: meetingOf({ state: "done", endedAt: 5 }) });
    assert.equal(done.status?.activeMeetingId, null);
    assert.equal(applyEvent(done, { kind: "meeting", meeting: meetingOf({ state: "listening" }) }), done);
    const other = applyEvent(started, { kind: "meeting", meeting: meetingOf({ id: "m0", state: "failed" }) });
    assert.equal(other.status?.activeMeetingId, "m1");
  });

  it("works before the lists and status have loaded", () => {
    const next = applyEvent(EMPTY_DATA, { kind: "meeting", meeting: meetingOf() });
    assert.equal(next.meetings, null);
    assert.equal(next.status, null);
    assert.equal(applyEvent(EMPTY_DATA, { kind: "deleted", meetingId: "m1" }).meetings, null);
    assert.equal(applyEvent(EMPTY_DATA, { kind: "assets", status: statusOf() }).status?.ready, true);
  });

  it("keeps the newest summary and removes deleted meetings", () => {
    const summary = { overview: "new", decisions: [], actions: [], openQuestions: [], updatedAt: 20 };
    const withSummary = applyEvent(loaded(), { kind: "summary", meetingId: "m1", summary });
    const stale = applyEvent(withSummary, { kind: "summary", meetingId: "m1", summary: { ...summary, overview: "old", updatedAt: 1 } });
    assert.equal(stale.detail?.summary?.overview, "new");
    const removed = applyEvent(withSummary, { kind: "deleted", meetingId: "m1" });
    assert.deepEqual([removed.detail, removed.meetings, removed.status?.activeMeetingId, removed.deletedId], [null, [], null, "m1"]);
    const unrelated = applyEvent(withSummary, { kind: "deleted", meetingId: "zz" });
    assert.equal(unrelated.detail?.meeting.id, "m1");
    assert.equal(unrelated.status?.activeMeetingId, "m1");
  });

  it("replays events received while a snapshot was loading", () => {
    const next = meetingsReducer(loaded(), {
      type: "detail",
      detail: detailOf({ cards: [cardOf({ status: "ready", updatedAt: 30 })] }),
      replay: [
        { kind: "card", meetingId: "m1", card: cardOf({ status: "pending", updatedAt: 20 }) },
        { kind: "segment", meetingId: "m1", segment: segmentOf({ id: 7 }) },
      ],
    });
    assert.equal(next.detail?.cards[0]?.status, "ready");
    assert.deepEqual(next.detail?.segments.map((item) => item.id), [7]);
  });

  it("loads the overview, a started meeting and live events", () => {
    const overview = meetingsReducer(EMPTY_DATA, { type: "overview", status: statusOf(), meetings: [meetingOf({ id: "a", startedAt: 1 }), meetingOf({ id: "b", startedAt: 2 })], replay: [] });
    assert.deepEqual(overview.meetings?.map((item) => item.id), ["b", "a"]);
    const started = meetingsReducer(overview, { type: "started", detail: detailOf() });
    assert.equal(started.status?.activeMeetingId, "m1");
    assert.equal(started.detail?.meeting.id, "m1");
    const live = meetingsReducer(started, { type: "event", event: { kind: "segment", meetingId: "m1", segment: segmentOf() } });
    assert.equal(live.detail?.segments.length, 1);
  });
});

describe("cards", () => {
  it("orders pinned first then newest, hides dismissed ones and filters pinned", () => {
    const cards = [
      cardOf({ id: "old", createdAt: 1 }),
      cardOf({ id: "new", createdAt: 3 }),
      cardOf({ id: "pin", createdAt: 2, pinned: true }),
      cardOf({ id: "gone", createdAt: 4, dismissed: true }),
      cardOf({ id: "tie", createdAt: 1 }),
    ];
    assert.deepEqual(visibleCards(cards, "all").map((item) => item.id), ["pin", "new", "tie", "old"]);
    assert.deepEqual(visibleCards(cards, "pinned").map((item) => item.id), ["pin"]);
  });
});

describe("time, delay and formatting", () => {
  it("measures elapsed time up to the end of the meeting", () => {
    assert.equal(elapsedMs({ startedAt: 1000, endedAt: null }, 66_000), 65_000);
    assert.equal(elapsedMs({ startedAt: 1000, endedAt: 4000 }, 66_000), 3000);
    assert.equal(elapsedMs({ startedAt: 1000, endedAt: null }, 0), 0);
    assert.equal(formatClock(65_000), "1:05");
    assert.equal(formatClock(3_723_000), "1:02:03");
    assert.equal(formatClock(-5), "0:00");
  });

  it("warns only when the latest segment is more than five seconds behind", () => {
    assert.equal(transcriptionDelayMs([]), null);
    assert.equal(transcriptionDelayMs([segmentOf({ queueMs: 4000, sttMs: 1000 })]), null);
    assert.equal(transcriptionDelayMs([segmentOf({ queueMs: 4000, sttMs: 1001 })]), 5001);
    assert.equal(transcriptionDelayMs([segmentOf({ id: 1, queueMs: 9000 }), segmentOf({ id: 2 })]), null);
  });

  it("scales levels, detects the bottom and formats sizes and origins", () => {
    assert.deepEqual([levelPercent(-1), levelPercent(0.25), levelPercent(4)], [0, 50, 100]);
    assert.equal(isAtBottom(384, 500, 100), true);
    assert.equal(isAtBottom(300, 500, 100), false);
    assert.deepEqual([formatBytes(10), formatBytes(2048), formatBytes(9168428)], ["10 B", "2.0 KB", "8.7 MB"]);
    assert.equal(originHost("https://github.com/a/b"), "github.com");
    assert.equal(originHost("not a url"), "not a url");
    assert.equal(shortHash("0123456789abcdef"), "0123456789ab");
    assert.equal(downloadPercent({ receivedBytes: 50, sizeBytes: 200 }), 25);
    assert.equal(downloadPercent({ receivedBytes: 5, sizeBytes: 0 }), 0);
    assert.equal(downloadPercent({ receivedBytes: 500, sizeBytes: 200 }), 100);
    assert.equal(exportFileName("Release planning: Q3!"), "release-planning-q3.md");
    assert.equal(exportFileName("???"), "meeting.md");
    assert.equal(isActive("finishing"), true);
    assert.equal(isActive("failed"), false);
  });

  it("summarises the state of the assets", () => {
    assert.deepEqual(assetsProgress([assetOf({ state: "verifying" })]), { busy: true, pending: true, failed: false });
    assert.deepEqual(assetsProgress([assetOf({ state: "ready" })]), { busy: false, pending: false, failed: false });
    assert.deepEqual(assetsProgress([assetOf({ state: "invalid" })]), { busy: false, pending: true, failed: true });
    assert.deepEqual(assetsProgress([assetOf({ error: "network" })]), { busy: false, pending: true, failed: true });
  });
});

describe("start form", () => {
  it("requires a workspace and at least one audio source", () => {
    assert.deepEqual(validateStart({ ...EMPTY_FORM, listenMe: false, listenOthers: false }), { workspace: "Pick a workspace.", listen: "Turn on at least one audio source." });
    assert.deepEqual(validateStart({ ...EMPTY_FORM, workspace: "api", listenMe: false }), {});
  });

  it("sends only the fields that were filled", () => {
    assert.deepEqual(toStartInput({ ...EMPTY_FORM, workspace: "api", title: "  ", focus: "" }), { workspace: "api", listenMe: true, listenOthers: true });
    assert.deepEqual(toStartInput({ ...EMPTY_FORM, workspace: "api", title: " Sync ", focus: " billing ", sessionIds: ["s1"] }), {
      workspace: "api",
      listenMe: true,
      listenOthers: true,
      title: "Sync",
      focus: "billing",
      sessionIds: ["s1"],
    });
  });
});

describe("level store", () => {
  it("notifies subscribers and keeps one value per meeting and channel", () => {
    const store = createLevelStore();
    let calls = 0;
    const stop = store.subscribe(() => (calls += 1));
    store.set("m1", "me", 0.3);
    assert.equal(store.get("m1", "me"), 0.3);
    assert.equal(store.get("m1", "others"), 0);
    stop();
    store.set("m1", "me", 0.9);
    assert.equal(calls, 1);
  });
});
