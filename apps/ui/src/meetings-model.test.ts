import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { assetOf, cardOf, detailOf, meetingOf, segmentOf, statusOf } from "./meetings-fixtures";
import {
  answerBlocks,
  applyEvent,
  askedBy,
  assetsProgress,
  CHECK_LABELS,
  createLevelStore,
  downloadPercent,
  elapsedMs,
  EMPTY_DATA,
  EMPTY_FORM,
  exportFileName,
  failureText,
  formatBytes,
  formatClock,
  groupCards,
  isActive,
  isAtBottom,
  isOutOfView,
  levelPercent,
  meetingsReducer,
  originHost,
  shortHash,
  speakerName,
  speakerTone,
  toStartInput,
  transcriptionDelayMs,
  upsertCard,
  upsertMeeting,
  upsertSegment,
  validateStart,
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
  const cards = [
    cardOf({ id: "old", createdAt: 1 }),
    cardOf({ id: "asked", createdAt: 3, origin: "manual" }),
    cardOf({ id: "pin", createdAt: 2, pinned: true }),
    cardOf({ id: "gone", createdAt: 4, dismissed: true }),
    cardOf({ id: "prep", createdAt: 9, origin: "prep" }),
    cardOf({ id: "prep-pin", createdAt: 0, origin: "prep", pinned: true }),
  ];
  const ids = (list: { id: string }[]) => list.map((item) => item.id);

  it("keeps live cards newest first with pinned on top and prepared ones apart", () => {
    const groups = groupCards(cards, "all");
    assert.deepEqual(ids(groups.live), ["pin", "prep-pin", "asked", "old"]);
    assert.deepEqual(ids(groups.prepared), ["prep"]);
  });

  it("shows only pinned cards under the pinned filter", () => {
    const groups = groupCards(cards, "pinned");
    assert.deepEqual(ids(groups.live), ["pin", "prep-pin"]);
    assert.deepEqual(groups.prepared, []);
  });

  it("turns dash lines into lists and keeps the rest as text", () => {
    assert.deepEqual(answerBlocks("Yes, on Friday.\nAfter the check.\n\n- Ana runs it\n- Bruno reviews\nThen done.\n-"), [
      { kind: "text", lines: ["Yes, on Friday.", "After the check."] },
      { kind: "list", lines: ["Ana runs it", "Bruno reviews"] },
      { kind: "text", lines: ["Then done."] },
    ]);
    assert.deepEqual(answerBlocks("A -5 degree value"), [{ kind: "text", lines: ["A -5 degree value"] }]);
    assert.deepEqual(answerBlocks(""), []);
  });

  it("names every check state in plain words", () => {
    assert.deepEqual(CHECK_LABELS, { none: null, running: "Checking files...", confirmed: "Checked in files", updated: "Updated after checking" });
  });

  it("knows when a card is outside the visible area", () => {
    assert.equal(isOutOfView({ top: 200 }, 100, 700), false);
    assert.equal(isOutOfView({ top: 40 }, 100, 700), true);
    assert.equal(isOutOfView({ top: 690 }, 100, 700), true);
  });
});

describe("streaming answers", () => {
  it("never blanks streamed text with a late empty copy of the same pending card", () => {
    const data: MeetingsData = { status: null, meetings: [], deletedId: null, detail: detailOf({ cards: [cardOf({ status: "pending", answer: "Ask Ana.", updatedAt: 10 })] }) };
    const apply = (card: ReturnType<typeof cardOf>) => applyEvent(data, { kind: "card", meetingId: "m1", card }).detail?.cards[0]?.answer;
    assert.equal(apply(cardOf({ status: "pending", answer: "", updatedAt: 10 })), "Ask Ana.");
    assert.equal(apply(cardOf({ status: "pending", answer: "Ask Ana. She approves.", updatedAt: 10 })), "Ask Ana. She approves.");
    assert.equal(apply(cardOf({ status: "pending", answer: "", updatedAt: 11 })), "");
    assert.equal(apply(cardOf({ status: "failed", answer: "", updatedAt: 10 })), "");
  });
});

describe("failure text", () => {
  const http = (status: number, message: string) => Object.assign(new Error(message), { status });

  it("says what failed, why and what to do", () => {
    assert.equal(failureText("Could not go deeper.", http(409, "the meeting is finishing")), "Could not go deeper. The meeting is finishing. Check the meeting state at the top.");
    assert.equal(failureText("Could not pin the card.", http(404, "card not found")), "Could not pin the card. Card not found. Reload the page and try again.");
    assert.equal(failureText("Could not ask the question.", http(400, "question is required.")), "Could not ask the question. Question is required. Check what you typed and try again.");
    assert.equal(failureText("Could not start the meeting.", http(412, "assets are not ready")), "Could not start the meeting. Assets are not ready. Download and verify the files again.");
    assert.equal(failureText("Could not stop the meeting.", http(500, "")), "Could not stop the meeting. Try again in a moment.");
  });

  it("explains a Hub that does not answer", () => {
    const text = "Could not go deeper. The Hub did not answer. Check that it is running, then try again.";
    assert.equal(failureText("Could not go deeper.", new TypeError("Failed to fetch")), text);
    assert.equal(failureText("Could not go deeper.", null), text);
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
    assert.deepEqual(toStartInput({ ...EMPTY_FORM, workspace: "api", title: " Sync ", focus: " billing ", participants: " Ana (security) ", sessionIds: ["s1"] }), {
      workspace: "api",
      listenMe: true,
      listenOthers: true,
      title: "Sync",
      focus: "billing",
      participants: "Ana (security)",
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

describe("who is speaking", () => {
  const people = [{ id: 1, name: "Marina" }, { id: 7, name: null }];

  it("names a person or numbers it, with a steady tone", () => {
    assert.deepEqual([speakerName(people, 1), speakerName(people, 7), speakerName(people, 9), speakerName(people, null)], ["Marina", "Person 7", null, null]);
    assert.deepEqual([1, 2, 5, 6].map(speakerTone), [0, 1, 4, 0]);
  });

  it("applies late, repeated and unknown labels to the meeting on screen only", () => {
    const data = loaded({ detail: detailOf({ segments: [segmentOf({ id: 1 }), segmentOf({ id: 2, personId: 1 })] }) });
    const event = { kind: "people" as const, meetingId: "m1", people, segments: [{ id: 1, personId: 7 }, { id: 2, personId: null }, { id: 99, personId: 1 }] };
    const once = applyEvent(data, event);
    assert.deepEqual(once.detail?.segments.map((segment) => segment.personId), [7, null]);
    assert.deepEqual(applyEvent(once, event).detail, once.detail);
    assert.deepEqual(once.detail?.people, people);
    assert.equal(applyEvent(data, { ...event, meetingId: "other" }), data);
    const replayed = meetingsReducer(data, { type: "detail", detail: detailOf(), replay: [{ kind: "segment", meetingId: "m1", segment: segmentOf({ id: 1 }) }, event] });
    assert.equal(replayed.detail?.segments[0]?.personId, 7);
  });

  it("finds who asked from the line of the card", () => {
    const asked = askedBy({
      people,
      segments: [segmentOf({ id: 1, personId: 7 }), segmentOf({ id: 2 })],
      cards: [cardOf({ id: "a", segmentId: 1 }), cardOf({ id: "b", segmentId: 2 }), cardOf({ id: "c", segmentId: 9 }), cardOf({ id: "d", segmentId: null })],
    });
    assert.deepEqual([...asked], [["a", "Person 7"]]);
  });
});
