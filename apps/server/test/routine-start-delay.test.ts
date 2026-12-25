import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { makeSandbox, sandboxEnv, waitFor } from "./helpers.js";

const box = makeSandbox("cch-routine-delay-");
const env = sandboxEnv(box, { HUB_DELEGATION: "1", HUB_PORT: "1", FAKE_CLAUDE_DELAY_MS: "50", USERPROFILE: box.home, HOME: box.home });
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env);

type Store = typeof import("../src/routine-store.js");
type Routines = typeof import("../src/routines.js");
type Delegation = typeof import("../src/delegation-store.js");
type Db = typeof import("../src/db.js");
type RoutineInput = import("../src/routine-store.js").RoutineInput;
let store: Store;
let routines: Routines;
let delegation: Delegation;
let dbModule: Db;

before(async () => {
  delegation = await import("../src/delegation-store.js");
  store = await import("../src/routine-store.js");
  routines = await import("../src/routines.js");
  dbModule = await import("../src/db.js");
  routines.ensureRoutineListener();
  delegation.updateSettings({ workspacesRoot: box.root, features: { delegated: true } });
});

after(async () => {
  dbModule.db.close();
  try {
    rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  } catch {
    void 0;
  }
});

const settleAll = () =>
  waitFor(async () => (delegation.listTasks({ limit: 500, includeArchived: true }).every((task) => task.status !== "running" && task.status !== "pending") ? true : null), 15000);

beforeEach(async () => {
  await settleAll();
  for (const routine of store.listRoutines()) store.deleteRoutine(routine.id);
  store.setRoutineSettings({ catchUpHours: 12, startDelayMinutes: 10 });
});

afterEach(() => {
  store.setRoutineSettings({ startDelayMinutes: 0 });
  routines.restartStartDelay(null);
});

const MINUTE = 60_000;
const HOUR = 3_600_000;

function makeRoutine(over: Partial<RoutineInput> = {}) {
  return store.createRoutine({
    name: "routine",
    prompt: "check the repo",
    workspace: "pilot",
    repo: null,
    cwd: null,
    runner: "claude",
    model: null,
    schedule: { kind: "daily", time: "09:00" },
    enabled: true,
    ...over,
  });
}

const clockOf = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

const dailyAt = (at: number): RoutineInput["schedule"] => ({ kind: "daily", time: clockOf(at) });

const actionsOf = (outcomes: import("../src/routines.js").TickOutcome[], id: string) => outcomes.filter((item) => item.routineId === id).map((item) => item.action);

describe("start delay setting", () => {
  it("defaults to 0 and keeps values from 0 to 120", () => {
    store.setRoutineSettings({ startDelayMinutes: 0 });
    assert.equal(store.getRoutineSettings().startDelayMinutes, 0);
    assert.equal(store.setRoutineSettings({ startDelayMinutes: 120 }).startDelayMinutes, 120);
    assert.equal(store.getRoutineSettings().catchUpHours, 12);
    dbModule.db.prepare(`UPDATE hub_settings SET value = '500' WHERE key = ?`).run(store.START_DELAY_MINUTES_KEY);
    assert.equal(store.getRoutineSettings().startDelayMinutes, 0);
  });
});

describe("start delay", () => {
  it("holds scheduled, catch-up and missed slots during the delay and fires them on the first tick after it", async () => {
    const t0 = Date.now();
    routines.restartStartDelay(t0);
    const onTime = makeRoutine({ name: "on time", schedule: dailyAt(t0 - 6 * HOUR) });
    store.advanceRoutine(onTime.id, t0 + MINUTE, null);
    const late = makeRoutine({ name: "late", schedule: { kind: "interval", everyHours: 1 } });
    const anchor = t0 - 3 * HOUR - 20 * MINUTE;
    dbModule.db.prepare(`UPDATE hub_routines SET anchor_at = ? WHERE id = ?`).run(anchor, late.id);
    store.advanceRoutine(late.id, anchor + HOUR, null);
    const stale = makeRoutine({ name: "stale", schedule: dailyAt(t0 - 14 * HOUR) });
    store.advanceRoutine(stale.id, t0 - 15 * HOUR, null);

    assert.equal(routines.startDelayUntil(t0 + 5 * MINUTE), t0 + 10 * MINUTE);
    const held = routines.runSchedulerTick(t0 + 5 * MINUTE);
    for (const routine of [onTime, late, stale]) {
      assert.deepEqual(actionsOf(held, routine.id), ["delayed"]);
      assert.equal(store.listRoutineRuns(routine.id).length, 0);
    }
    assert.equal(store.getRoutine(onTime.id)?.nextFireAt, t0 + MINUTE);
    assert.equal(store.getRoutine(late.id)?.nextFireAt, anchor + HOUR);

    const after = routines.runSchedulerTick(t0 + 11 * MINUTE);
    assert.equal(routines.startDelayUntil(t0 + 11 * MINUTE), null);
    const onTimeRun = after.find((item) => item.routineId === onTime.id)?.run;
    const lateRun = after.find((item) => item.routineId === late.id)?.run;
    assert.equal(onTimeRun?.status, "running");
    assert.match(onTimeRun?.note ?? "", /after the 10-min start delay/);
    assert.deepEqual(actionsOf(after, late.id), ["catch-up"]);
    assert.equal(lateRun?.dueAt, anchor + 3 * HOUR);
    assert.match(lateRun?.note ?? "", /^catch-up run: the slot was missed while the hub was off; after the 10-min start delay$/);
    assert.deepEqual(actionsOf(after, stale.id), ["missed"]);
    await settleAll();

    const later = makeRoutine({ name: "later", schedule: dailyAt(t0 - 6 * HOUR) });
    store.advanceRoutine(later.id, t0 + 30 * MINUTE, null);
    const normal = routines.runSchedulerTick(t0 + 30 * MINUTE + 1000);
    const laterRun = normal.find((item) => item.routineId === later.id)?.run;
    assert.equal(laterRun?.status, "running");
    assert.equal(laterRun?.note, null);
    await settleAll();
  });

  it("holds waiting runs during the delay", async () => {
    const dependency = makeRoutine({ name: "dep" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    const t0 = Date.now();
    const waiting = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: t0, now: t0 });
    assert.equal(waiting.status, "waiting");
    store.insertRoutineRun({ routineId: dependency.id, taskId: null, trigger: "schedule", status: "failed", dueAt: t0, startedAt: t0 });
    routines.restartStartDelay(t0);
    assert.deepEqual(routines.resumeWaitingRuns(t0 + MINUTE), []);
    assert.equal(store.getRoutineRun(waiting.id)?.status, "waiting");
    const [resumed] = routines.resumeWaitingRuns(t0 + 10 * MINUTE);
    assert.equal(resumed?.id, waiting.id);
    assert.equal(resumed?.status, "running");
    await settleAll();
  });

  it("restarts the delay from the moment the computer resumes from sleep", async () => {
    const t0 = Date.now();
    routines.restartStartDelay(t0 - 2 * HOUR);
    const routine = makeRoutine({ name: "sleeper", schedule: dailyAt(t0 - 6 * HOUR) });
    store.advanceRoutine(routine.id, t0 - 30 * 1000, null);
    const held = routines.runSchedulerTick(t0, true);
    assert.deepEqual(actionsOf(held, routine.id), ["delayed"]);
    assert.equal(routines.startDelayUntil(t0), t0 + 10 * MINUTE);
    assert.deepEqual(actionsOf(routines.runSchedulerTick(t0 + 9 * MINUTE), routine.id), ["delayed"]);
    const fired = routines.runSchedulerTick(t0 + 10 * MINUTE);
    const run = fired.find((item) => item.routineId === routine.id)?.run;
    assert.equal(run?.status, "running");
    assert.equal(run?.trigger, "catch-up");
    assert.match(run?.note ?? "", /^catch-up run: the slot was missed while the computer was asleep; after the 10-min start delay$/);
    await settleAll();
  });

  it("never delays a manual Run now", async () => {
    const t0 = Date.now();
    routines.restartStartDelay(t0);
    assert.notEqual(routines.startDelayUntil(t0), null);
    const run = routines.fireRoutine(makeRoutine({ name: "by hand" }), { trigger: "manual", dueAt: null, now: t0 });
    assert.equal(run.status, "running");
    assert.equal(run.note, null);
    await settleAll();
  });

  it("does nothing with a zero delay or before the scheduler started", async () => {
    const t0 = Date.now();
    routines.restartStartDelay(null);
    assert.equal(routines.startDelayUntil(t0), null);
    store.setRoutineSettings({ startDelayMinutes: 0 });
    routines.restartStartDelay(t0);
    assert.equal(routines.startDelayUntil(t0), null);
    const routine = makeRoutine({ name: "now", schedule: dailyAt(t0 - 6 * HOUR) });
    store.advanceRoutine(routine.id, t0 - 30 * 1000, null);
    const fired = routines.runSchedulerTick(t0);
    assert.deepEqual(actionsOf(fired, routine.id), ["run"]);
    assert.equal(fired[0]?.run?.note ?? null, null);
    await settleAll();
  });
});
