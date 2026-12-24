import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, describe, it, mock } from "node:test";
import type { AnswerJob } from "../src/meetings/answer.js";
import type { ClaudeLane, LaneReply } from "../src/meetings/lane.js";
import type { LaneFactory } from "../src/meetings/lane-config.js";
import type { Meeting, MeetingCard, MeetingEvent } from "../src/meetings/types.js";
import { fakeStarter, pause, tempFolder, until } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-live-");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4400";
const workspace = join(tmp.path, "ws");
mkdirSync(workspace, { recursive: true });

const { MeetingSession } = await import("../src/meetings/session.js");
const { AnswerDesk } = await import("../src/meetings/answer.js");
const { MEETING_LIMITS } = await import("../src/meetings/limits.js");
const { db } = await import("../src/db.js");

after(() => {
  db.close();
  tmp.remove();
});
afterEach(() => mock.timers.reset());

const ok = (text: string): LaneReply => ({ ok: true, text, error: null, costUsd: 0.001 });
const bad = (error: string): LaneReply => ({ ok: false, text: "", error, costUsd: 0 });

interface FakeLane {
  lane: ClaudeLane;
  asked: string[];
  killed: () => boolean;
}

function fakeLane(reply: (message: string, onText: ((text: string) => void) | null) => LaneReply | Promise<LaneReply>): FakeLane {
  let alive = true;
  let pending = false;
  let turns = 0;
  const asked: string[] = [];
  const kill = (): void => {
    alive = false;
  };
  const lane = {
    get alive() {
      return alive;
    },
    get busy() {
      return pending;
    },
    get turns() {
      return turns;
    },
    ask: async (message: string, _timeout: number, onText: ((text: string) => void) | null = null) => {
      asked.push(message);
      turns += 1;
      pending = true;
      const result = await reply(message, onText);
      pending = false;
      return result;
    },
    retire: kill,
    kill,
  } as unknown as ClaudeLane;
  return { lane, asked, killed: () => !alive };
}

const flush = async (ready: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 20_000 && !ready(); turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(ready(), "not ready");
};

describe("time to a card", () => {
  it("shows a question from the microphone within the echo hold, with no other delay", async () => {
    const lanes: { kind: string; fake: FakeLane }[] = [];
    const make = (kind: string, text: string): ClaudeLane => {
      const fake = fakeLane(() => ok(text));
      lanes.push({ kind, fake });
      return fake.lane;
    };
    const factory: LaneFactory = {
      quick: () => make("gate", "NONE"),
      answer: () => make("answer", "READY"),
      deep: async () => make("deep", '{"brief":"b","cards":[]}'),
    };
    const events: MeetingEvent[] = [];
    const starter = fakeStarter();
    mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
    const meeting: Meeting = { id: "latency", title: "t", workspace: "ws", sessionIds: [], focus: "", participants: "", listenMe: true, listenOthers: true, voices: false, state: "starting", prep: "running", warning: null, error: null, startedAt: Date.now(), endedAt: null, costUsd: 0 };
    const session = new MeetingSession(meeting, { cwd: workspace, repos: [] }, { engineDir: "e", model: "m", vad: "v" }, {
      now: Date.now,
      limits: MEETING_LIMITS,
      lanes: factory,
      engine: starter.start,
      publish: (event) => events.push(event),
      ended: () => undefined,
    });
    session.start();
    const engine = starter.engines[0];
    assert.ok(engine);
    engine.ready();
    const answers = () => lanes.filter((item) => item.kind === "answer");
    const warm = () => answers().filter((item) => !item.fake.killed() && item.fake.asked.length >= 1 && !item.fake.lane.busy);
    await flush(() => meeting.prep === "ready" && warm().length >= 2);

    const cards = (): MeetingCard[] => events.flatMap((event) => (event.kind === "card" ? [event.card] : []));
    const spokeAt = Date.now();
    engine.say("me", "Claudio, can we ship on Monday?");
    mock.timers.tick(MEETING_LIMITS.echoHoldMs - 1);
    assert.equal(cards().length, 0);
    mock.timers.tick(1);
    assert.ok(MEETING_LIMITS.echoHoldMs <= 700);
    assert.deepEqual(cards().map((card) => [card.question, card.status]), [["Claudio, can we ship on Monday?", "pending"]]);
    assert.equal(Date.now() - spokeAt, MEETING_LIMITS.echoHoldMs);
    await flush(() => answers().some((item) => item.fake.asked.some((message) => message.includes("can we ship on Monday?"))));

    const gate = () => lanes.filter((item) => item.kind === "gate").flatMap((item) => item.fake.asked).filter((message) => message.includes("thinking about the launch"));
    engine.say("me", "I was thinking about the launch");
    mock.timers.tick(MEETING_LIMITS.echoHoldMs);
    mock.timers.tick(60_000);
    assert.equal(gate().length, 0);
    engine.say("others", "We keep thinking about the launch");
    mock.timers.tick(MEETING_LIMITS.coalesceMs);
    await flush(() => gate().length === 1);
    assert.match(gate()[0] ?? "", /\[me\] \(handled\) I was thinking about the launch\n\[others\] We keep thinking/);
    session.shutdown("test over");
    assert.ok(lanes.every((item) => item.fake.killed()), "every lane killed");
  });
});

describe("answer desk", () => {
  const harness = (options: { context?: () => Promise<readonly string[]>; warm?: (index: number) => LaneReply | Promise<LaneReply>; turn?: (message: string, index: number) => LaneReply | Promise<LaneReply>; turnsPerLane?: number } = {}) => {
    const opened: FakeLane[] = [];
    const troubles: (string | null)[] = [];
    let cost = 0;
    const desk = new AnswerDesk({
      open: () => {
        const index = opened.length;
        const fake = fakeLane((message) => (message.startsWith("context") ? (options.warm?.(index) ?? ok("READY")) : (options.turn?.(message, index) ?? ok(`re: ${message}`))));
        opened.push(fake);
        return fake.lane;
      },
      context: options.context ?? (async () => ["context"]),
      cost: (usd) => (cost += usd),
      trouble: (error) => troubles.push(error),
      timeoutMs: 1000,
      warmTimeoutMs: 1000,
      turnsPerLane: options.turnsPerLane ?? 10,
    });
    const done: string[] = [];
    const job = (name: string): AnswerJob => ({ key: name, message: () => name, partial: () => undefined, done: (reply) => done.push(`${name}:${reply.ok}`) });
    return { desk, opened, troubles, done, job, cost: () => cost };
  };

  it("answers two at once, the newest first when both are taken", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { desk, opened, done, job, cost } = harness({ turn: async (message) => (await gate, ok(message)) });
    desk.start();
    await until(() => opened.length === 2 && opened[1]?.asked.length === 1, "two warm lanes");
    for (const name of ["a", "b", "c", "d", "e"]) desk.submit(job(name));
    desk.cancel("c");
    release();
    await until(() => done.length === 4, "answers");
    assert.deepEqual(opened.flatMap((fake) => fake.asked.filter((message) => message !== "context")).sort(), ["a", "b", "d", "e"]);
    assert.deepEqual(done.slice(2), ["e:true", "d:true"]);
    assert.ok(cost() > 0);
    desk.close();
    assert.ok(opened.every((fake) => fake.killed()));
    desk.submit(job("late"));
    assert.equal(done.length, 4);
  });

  it("retries an answer once on another lane, then gives up with a warning", async () => {
    const { desk, done, job, troubles } = harness({ turn: (message) => (message === "doomed" ? bad("boom") : ok(message)) });
    desk.start();
    desk.submit(job("doomed"));
    desk.submit(job("fine"));
    await until(() => done.length === 2, "answers");
    assert.deepEqual([...done].sort(), ["doomed:false", "fine:true"]);
    assert.ok(troubles.includes("Claude could not answer. The next question tries again."));
    desk.close();
  });

  it("replaces a worn lane and takes the newest context when asked to refresh", async () => {
    let version = 0;
    const { desk, opened, done, job } = harness({ turnsPerLane: 1, context: async () => ((version += 1), ["context"]) });
    desk.start();
    await until(() => opened.length === 2, "two lanes");
    desk.submit(job("one"));
    await until(() => done.length === 1 && opened.length === 3, "a replacement");
    await desk.refresh();
    await until(() => opened.length >= 5, "fresh lanes");
    assert.ok(version >= 5);
    assert.ok(opened.slice(0, 3).every((fake) => fake.killed()));
    desk.close();
  });

  it("warms once more a slot whose lane wore out while its replacement was still warming", async () => {
    let version = 0;
    let release: () => void = () => undefined;
    let held: Promise<void> | null = null;
    const { desk, opened, done, job } = harness({ turnsPerLane: 1, context: async () => [`context ${++version}`], warm: async () => (await held, ok("READY")) });
    desk.start();
    await until(() => opened.length === 2 && opened[1]?.asked.length === 1, "two warm lanes");
    held = new Promise<void>((resolve) => (release = resolve));
    const refreshed = desk.refresh();
    await until(() => opened.length === 3, "a replacement warming");
    desk.submit(job("late line"));
    await until(() => done.length === 1, "the answer on the old lane");
    assert.ok(opened[0]?.asked.includes("late line"));
    release();
    await refreshed;
    await until(() => opened.length === 5 && opened.slice(3).every((fake) => fake.asked.length === 1), "one more warm for that slot");
    assert.ok(opened[2]?.killed() && !opened[3]?.killed());
    desk.close();
    assert.ok(opened.every((fake) => fake.killed()));
  });

  it("fails what is waiting when no lane can be opened, and tries again later", async () => {
    let healthy = false;
    const { desk, done, job, troubles } = harness({ warm: () => (healthy ? ok("READY") : bad("not logged in")) });
    desk.start();
    desk.submit(job("waiting"));
    await until(() => done.length === 1, "the failure");
    assert.deepEqual(done, ["waiting:false"]);
    assert.ok(troubles.includes("Claude is signed out; run claude login. The next question tries again."));
    healthy = true;
    await pause(30);
    desk.submit(job("after"));
    await until(() => done.includes("after:true"), "recovery");
    desk.close();
  });

  it("survives a context that cannot be built and a close during warm up", async () => {
    const failing = harness({ context: () => Promise.reject("no disk") });
    failing.desk.start();
    failing.desk.submit(failing.job("x"));
    await until(() => failing.done.length === 1, "the failure");
    assert.deepEqual(failing.done, ["x:false"]);
    failing.desk.close();

    let release: (reply: LaneReply) => void = () => undefined;
    const slow = harness({ warm: () => new Promise<LaneReply>((resolve) => (release = resolve)) });
    slow.desk.start();
    await until(() => slow.opened.length === 1, "warming");
    slow.desk.close();
    release(ok("READY"));
    await pause(20);
    assert.ok(slow.opened[0]?.killed());
    assert.equal(slow.cost(), 0);
  });
});
