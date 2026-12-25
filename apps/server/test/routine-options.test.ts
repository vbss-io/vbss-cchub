import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import type { HookPayload } from "../src/types.js";
import { makeSandbox, sandboxEnv, waitFor } from "./helpers.js";

const box = makeSandbox("cch-routine-options-");
const env = sandboxEnv(box, { HUB_DELEGATION: "1", HUB_PORT: "1", FAKE_CLAUDE_DELAY_MS: "50", USERPROFILE: box.home, HOME: box.home });
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env);

type Store = typeof import("../src/routine-store.js");
type Routines = typeof import("../src/routines.js");
type Delegation = typeof import("../src/delegation-store.js");
type Schedule = typeof import("../src/routine-schedule.js");
type Db = typeof import("../src/db.js");
type RoutineInput = import("../src/routine-store.js").RoutineInput;
type RoutineRunRecord = import("../src/routine-store.js").RoutineRunRecord;
let store: Store;
let routines: Routines;
let delegation: Delegation;
let schedule: Schedule;
let dbModule: Db;

before(async () => {
  delegation = await import("../src/delegation-store.js");
  store = await import("../src/routine-store.js");
  routines = await import("../src/routines.js");
  schedule = await import("../src/routine-schedule.js");
  dbModule = await import("../src/db.js");
  routines.ensureRoutineListener();
  delegation.updateSettings({ workspacesRoot: box.root, secondBrainRoot: box.brain, features: { delegated: true, daily: true } });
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
  dbModule.db.exec(`DELETE FROM sessions`);
  dbModule.db.exec(`UPDATE hub_tasks SET status = 'cancelled' WHERE status IN ('running', 'pending')`);
  dbModule.db.exec(`UPDATE hub_tasks SET status = 'failed' WHERE created_by = 'daily'`);
  delegation.updateSettings({ secondBrainRoot: box.brain, features: { delegated: true, daily: true }, daily: { prompt: "write the daily" } });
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

const settled = (id: string) =>
  waitFor(async () => {
    const run = store.getRoutineRun(id);
    return run && run.status !== "running" && run.status !== "waiting" ? run : null;
  }, 15000);

const launched = (id: string) =>
  waitFor(async () => {
    const run = store.getRoutineRun(id);
    return run && run.status !== "waiting" ? run : null;
  }, 15000);

const otherWeekday = (at: number): number => (new Date(at).getDay() + 3) % 7;

const sessionPayload = (sessionId: string): HookPayload => ({
  kind: "session_start",
  sessionId,
  cwd: box.repoA,
  source: "host",
  hostPid: null,
  shellPid: null,
  title: "user work",
  message: null,
  notificationType: null,
  model: null,
  tokensIn: null,
  tokensOut: null,
  contextTokens: null,
  agentId: null,
  agentType: null,
  client: "claude-code",
  claudePid: null,
  transcriptPath: null,
  agentMessage: null,
  shareLabel: null,
});

describe("routine dependencies", () => {
  it("waits for a dependency and launches from the same run as soon as it settles", async () => {
    const dependency = makeRoutine({ name: "dep", prompt: "sleep:600" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    const now = Date.now();
    const waiting = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.taskId, null);
    assert.equal(waiting.finishedAt, null);
    assert.match(waiting.note ?? "", /waiting for "dep"/);
    assert.equal(store.listInbox().some((item) => item.id === waiting.id && item.status === "waiting"), true);
    const depRun = routines.fireRoutine(dependency, { trigger: "schedule", dueAt: now, now });
    assert.equal(depRun.status, "running");
    assert.deepEqual(routines.resumeWaitingRuns(), []);
    assert.equal(store.getRoutineRun(waiting.id)?.status, "waiting");
    const depDone = await settled(depRun.id);
    assert.equal(depDone.status, "completed");
    const resumed = await launched(waiting.id);
    assert.ok(resumed.taskId);
    assert.match(resumed.note ?? "", /waited for "dep"/);
    assert.ok((delegation.getTask(resumed.taskId)?.createdAt ?? 0) >= (depDone.finishedAt ?? Infinity));
    assert.equal((await settled(waiting.id)).status, "completed");
    assert.equal(store.listRoutineRuns(dependent.id).length, 1);
  });

  it("launches anyway once the wait limit passes", async () => {
    const dependency = makeRoutine({ name: "never runs" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id], waitLimitMinutes: 5 });
    const now = Date.now();
    const waiting = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    assert.equal(waiting.status, "waiting");
    assert.deepEqual(routines.resumeWaitingRuns(now + 4 * MINUTE), []);
    const [started] = routines.resumeWaitingRuns(now + 5 * MINUTE);
    assert.equal(started?.id, waiting.id);
    assert.equal(started?.status, "running");
    assert.match(started?.note ?? "", /waited 5 min for "never runs", started without them/);
    assert.equal((await settled(waiting.id)).status, "completed");
  });

  it("does not count a disabled dependency or one with no slot that weekday", async () => {
    const now = Date.now();
    const paused = makeRoutine({ name: "paused", enabled: false });
    const offDay = makeRoutine({ name: "off day", schedule: { kind: "weekdays", days: [otherWeekday(now)], time: "09:00" } });
    const dependent = makeRoutine({ name: "dependent", waitFor: [paused.id, offDay.id] });
    const run = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    assert.equal(run.status, "running");
    assert.equal(run.note, null);
    await settled(run.id);
  });

  it("counts a dependency as settled by any final run due that day, including skipped and missed", async () => {
    const now = Date.now();
    const dependency = makeRoutine({ name: "dep" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    store.insertRoutineRun({ routineId: dependency.id, taskId: null, trigger: "schedule", status: "missed", dueAt: now - 1000, startedAt: now });
    const run = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    assert.equal(run.status, "running");
    await settled(run.id);
    const yesterday = schedule.localDayBounds(now).start - HOUR;
    const old = routines.fireRoutine(store.getRoutine(dependent.id) ?? dependent, { trigger: "catch-up", dueAt: yesterday, now });
    assert.equal(old.status, "waiting");
    store.insertRoutineRun({ routineId: dependency.id, taskId: null, trigger: "schedule", status: "skipped", dueAt: yesterday, startedAt: now });
    const [resumed] = routines.resumeWaitingRuns(now);
    assert.equal(resumed?.id, old.id);
    assert.match(resumed?.note ?? "", /waited for "dep"/);
    await settled(old.id);
  });

  it("ignores dependencies on a manual run and treats a waiting run as in progress", async () => {
    const dependency = makeRoutine({ name: "dep" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    const now = Date.now();
    const waiting = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    assert.equal(waiting.status, "waiting");
    assert.throws(() => routines.fireRoutine(dependent, { trigger: "manual", dueAt: null }), /waiting for other routines/);
    const again = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now + 1000, now: now + 1000 });
    assert.equal(again.status, "skipped");
    assert.equal(again.note, "the previous run was still in progress");
    const other = makeRoutine({ name: "manual", waitFor: [dependency.id] });
    const manual = routines.fireRoutine(other, { trigger: "manual", dueAt: null });
    assert.equal(manual.status, "running");
    await settled(manual.id);
    store.deleteRoutine(dependent.id);
  });

  it("keeps a waiting run across a restart and resumes the wait from when it started", async () => {
    const dependency = makeRoutine({ name: "dep" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id], waitLimitMinutes: 30 });
    const startedAt = Date.now() - 31 * MINUTE;
    const waiting = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: startedAt, now: startedAt });
    assert.equal(waiting.status, "waiting");
    const running = store.insertRoutineRun({ routineId: dependency.id, taskId: null, trigger: "schedule", status: "running", dueAt: null });
    store.markRoutineRunsInterrupted();
    assert.equal(store.getRoutineRun(running.id)?.status, "interrupted");
    assert.equal(store.getRoutineRun(waiting.id)?.status, "waiting");
    const [resumed] = routines.resumeWaitingRuns();
    assert.equal(resumed?.id, waiting.id);
    assert.match(resumed?.note ?? "", /waited 31 min for "dep", started without them/);
    await settled(waiting.id);
  });

  it("skips a waiting run whose routine was paused while it waited", () => {
    const dependency = makeRoutine({ name: "dep" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    const now = Date.now();
    const waiting = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    store.updateRoutine(dependent.id, { enabled: false });
    const [skipped] = routines.resumeWaitingRuns(now);
    assert.equal(skipped?.id, waiting.id);
    assert.equal(skipped?.status, "skipped");
    assert.match(skipped?.note ?? "", /paused while it waited/);
  });

  it("at boot catch-up launches the dependency first and the dependent only after it settled", async () => {
    const now = Date.now();
    const daily = { kind: "daily" as const, time: (() => {
      const at = new Date(now - 2 * HOUR);
      return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    })() };
    const dependent = makeRoutine({ name: "dependent", schedule: daily });
    const dependency = makeRoutine({ name: "dep", prompt: "sleep:600", schedule: daily });
    store.updateRoutine(dependent.id, { waitFor: [dependency.id] });
    const slot = schedule.lastDueAtOrBefore(daily, now, now - 3 * HOUR) ?? now;
    store.advanceRoutine(dependent.id, slot, null);
    store.advanceRoutine(dependency.id, slot, null);
    const outcomes = routines.runSchedulerTick(now);
    const dependentOutcome = outcomes.find((item) => item.routineId === dependent.id);
    const dependencyOutcome = outcomes.find((item) => item.routineId === dependency.id);
    assert.equal(dependentOutcome?.action, "catch-up");
    assert.equal(dependentOutcome?.run?.status, "waiting");
    assert.equal(dependencyOutcome?.action, "catch-up");
    assert.equal(dependencyOutcome?.run?.status, "running");
    const depDone = await settled(dependencyOutcome?.run?.id ?? "");
    const done = await settled(dependentOutcome?.run?.id ?? "");
    assert.equal(done.status, "completed");
    assert.match(done.note ?? "", /catch-up run: the slot was missed while the hub was off; waited for "dep"/);
    assert.ok((delegation.getTask(done.taskId ?? "")?.createdAt ?? 0) >= (depDone.finishedAt ?? Infinity));
  });

  it("resumes a waiting run on the next scheduler tick", async () => {
    const dependency = makeRoutine({ name: "dep" });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    const now = Date.now();
    const waiting = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    store.insertRoutineRun({ routineId: dependency.id, taskId: null, trigger: "schedule", status: "failed", dueAt: now, startedAt: now });
    const outcomes = routines.runSchedulerTick(now);
    assert.deepEqual(outcomes.map((item) => [item.routineId, item.action]), [[dependent.id, "resume"]]);
    assert.equal((await settled(waiting.id)).status, "completed");
  });
});

describe("only if there was activity today", () => {
  it("skips a due run with no activity, ignores hub-launched sessions and runs once the user was active", async () => {
    const routine = makeRoutine({ name: "weekend", onlyIfActivity: true });
    const now = Date.now();
    const skipped = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.note, "no activity today");
    const manual = routines.fireRoutine(routine, { trigger: "manual", dueAt: null });
    assert.equal(manual.status, "running");
    await settled(manual.id);
    const hubSession = (dbModule.db.prepare(`SELECT session_id FROM hub_runs WHERE task_id = ?`).get(manual.taskId) as { session_id: string | null } | undefined)?.session_id;
    assert.ok(hubSession);
    dbModule.applyHook(sessionPayload(hubSession));
    const stillSkipped = routines.fireRoutine(routine, { trigger: "catch-up", dueAt: now, now });
    assert.equal(stillSkipped.status, "skipped");
    assert.equal(stillSkipped.note, "no activity today");
    dbModule.applyHook(sessionPayload("user-session-1"));
    const ran = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.equal(ran.status, "running");
    await settled(ran.id);
  });

  it("leaves routines without the option untouched when nobody was active", async () => {
    const routine = makeRoutine({ name: "plain" });
    const now = Date.now();
    const run = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.equal(run.status, "running");
    await settled(run.id);
  });
});

describe("daily note action", () => {
  const dailyRoutine = () => makeRoutine({ name: "Daily note", action: "daily", prompt: "", workspace: null });

  it("generates the daily note through the daily generator and settles with its task", async () => {
    const routine = dailyRoutine();
    const now = Date.now();
    const run = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.equal(run.status, "running");
    const task = delegation.getTask(run.taskId ?? "");
    assert.equal(task?.createdBy, "daily");
    assert.equal(task?.dailyDate, (await import("../src/second-brain.js")).localDate(new Date(now)));
    assert.equal(task?.cwd, box.brain);
    const done = await settled(run.id);
    assert.equal(done.status, "completed");
    assert.equal(done.taskId, run.taskId);
    const again = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now + 1000, now: now + 1000 });
    assert.equal(again.status, "skipped");
    assert.match(again.note ?? "", /already generated today/);
    const manual = routines.fireRoutine(routine, { trigger: "manual", dueAt: null });
    assert.equal(manual.status, "running");
    assert.equal((await settled(manual.id)).status, "completed");
  });

  it("skips while a daily generation for the date is running and refuses a manual run", async () => {
    delegation.updateSettings({ daily: { prompt: "sleep:800" } });
    const routine = dailyRoutine();
    const first = routines.fireRoutine(routine, { trigger: "manual", dueAt: null });
    assert.equal(first.status, "running");
    const other = makeRoutine({ name: "Second daily", action: "daily", prompt: "", workspace: null });
    const now = Date.now();
    const skipped = routines.fireRoutine(other, { trigger: "schedule", dueAt: now, now });
    assert.equal(skipped.status, "skipped");
    assert.match(skipped.note ?? "", /already running/);
    assert.throws(() => routines.fireRoutine(other, { trigger: "manual", dueAt: null }), /already running/);
    assert.equal((await settled(first.id)).status, "completed");
  });

  it("skips with the reason when the daily feature is off or the second brain root is not set", () => {
    const routine = dailyRoutine();
    const now = Date.now();
    delegation.updateSettings({ features: { daily: false } });
    const off = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.equal(off.status, "skipped");
    assert.match(off.note ?? "", /daily feature is off/);
    assert.throws(() => routines.fireRoutine(routine, { trigger: "manual", dueAt: null }), /daily feature is off/);
    delegation.updateSettings({ features: { daily: true }, secondBrainRoot: null });
    const noRoot = routines.fireRoutine(routine, { trigger: "catch-up", dueAt: now, now });
    assert.equal(noRoot.status, "skipped");
    assert.match(noRoot.note ?? "", /second brain root is not set/);
  });

  it("settles a daily routine run as failed when the daily task fails", async () => {
    const routine = dailyRoutine();
    process.env.FAKE_CLAUDE_MODE = "error";
    let run: RoutineRunRecord;
    try {
      run = routines.fireRoutine(routine, { trigger: "manual", dueAt: null });
    } finally {
      delete process.env.FAKE_CLAUDE_MODE;
    }
    const done = await settled(run.id);
    assert.equal(done.status, "failed");
    assert.ok(done.error);
  });
});
