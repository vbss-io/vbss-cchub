import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { makeSandbox, sandboxEnv, waitFor } from "./helpers.js";

const box = makeSandbox("cch-routine-folder-");
const env = sandboxEnv(box, { HUB_DELEGATION: "1", HUB_PORT: "1", FAKE_CLAUDE_DELAY_MS: "50", USERPROFILE: box.home, HOME: box.home });
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env);

type Store = typeof import("../src/routine-store.js");
type Routines = typeof import("../src/routines.js");
type Folder = typeof import("../src/routine-folder.js");
type Delegation = typeof import("../src/delegation-store.js");
type Db = typeof import("../src/db.js");
type RoutineInput = import("../src/routine-store.js").RoutineInput;
let store: Store;
let routines: Routines;
let folders: Folder;
let delegation: Delegation;
let dbModule: Db;

before(async () => {
  delegation = await import("../src/delegation-store.js");
  store = await import("../src/routine-store.js");
  routines = await import("../src/routines.js");
  folders = await import("../src/routine-folder.js");
  dbModule = await import("../src/db.js");
  routines.ensureRoutineListener();
});

after(async () => {
  dbModule.db.close();
  try {
    rmSync(box.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    void 0;
  }
});

const settleAll = () =>
  waitFor(async () => (delegation.listTasks({ limit: 500, includeArchived: true }).every((task) => task.status !== "running" && task.status !== "pending") ? true : null), 15000);

let counter = 0;
const freshFolder = (label: string): string => {
  counter += 1;
  return join(box.tmp, `${label}-${counter}`);
};

beforeEach(async () => {
  await settleAll();
  for (const routine of store.listRoutines()) store.deleteRoutine(routine.id);
  dbModule.db.exec(`UPDATE hub_tasks SET status = 'failed' WHERE created_by = 'daily'`);
  delegation.updateSettings({ workspacesRoot: box.root, secondBrainRoot: box.brain, features: { delegated: true, daily: true }, daily: { prompt: "write the daily" } });
});

const MINUTE = 60_000;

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

const waitStateOf = (id: string) => store.listWaitingRuns().find((item) => item.run.id === id)?.wait ?? null;

describe("folder resolution", () => {
  it("resolves the cwd, the workspace folder and the daily root, and skips agent and chain routines", () => {
    const missing = freshFolder("gone");
    const base = { action: "default" as const, agentId: null, chainId: null, workspace: null, repo: null, cwd: missing };
    assert.equal(folders.routineFolder(base), missing);
    assert.equal(folders.unreachableFolder(base), missing);
    assert.equal(folders.unreachableFolder({ ...base, cwd: box.repoA }), null);
    assert.equal(folders.routineFolder({ ...base, agentId: "agent-1" }), null);
    assert.equal(folders.routineFolder({ ...base, chainId: "chain-1" }), null);
    assert.equal(folders.unreachableFolder({ ...base, chainId: "chain-1" }), null);
    assert.equal(folders.routineFolder({ ...base, cwd: null, workspace: "pilot" }), box.contextDir);
    assert.equal(folders.routineFolder({ ...base, cwd: null, workspace: "nowhere" }), null);
    assert.equal(folders.routineFolder({ ...base, action: "daily", cwd: null }), box.brain);
    delegation.updateSettings({ features: { daily: false } });
    assert.equal(folders.routineFolder({ ...base, action: "daily", cwd: null }), null);
    const offline = freshFolder("offline-root");
    delegation.updateSettings({ workspacesRoot: offline });
    assert.equal(folders.unreachableFolder({ ...base, cwd: null, workspace: "pilot" }), offline);
  });

  it("treats a file or a missing path as unreachable", () => {
    const file = join(box.tmp, "plain-file.txt");
    writeFileSync(file, "x");
    assert.equal(folders.folderReachable(file), false);
    assert.equal(folders.folderReachable(freshFolder("nothing")), false);
    assert.equal(folders.folderReachable(box.repoA), true);
  });
});

describe("waiting for the working folder", () => {
  it("parks a scheduled run as waiting and launches the same run once the folder appears", async () => {
    const folder = freshFolder("late-drive");
    const routine = makeRoutine({ workspace: null, cwd: folder });
    const t0 = Date.now() - 10 * MINUTE;
    const waiting = routines.fireRoutine(routine, { trigger: "catch-up", dueAt: t0, note: "catch-up run", now: t0 });
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.taskId, null);
    assert.equal(waiting.note, `catch-up run; waiting for ${folder} to be available`);
    assert.equal(waitStateOf(waiting.id)?.folder, folder);
    assert.equal(store.markRoutineRunsInterrupted(), 0);
    assert.deepEqual(routines.resumeWaitingRuns(t0 + 3 * MINUTE), []);
    assert.equal(store.getRoutineRun(waiting.id)?.status, "waiting");
    mkdirSync(folder, { recursive: true });
    const [resumed] = routines.resumeWaitingRuns(t0 + 7 * MINUTE);
    assert.equal(resumed?.id, waiting.id);
    assert.equal(resumed?.status, "running");
    assert.equal(resumed?.note, `catch-up run; waited 7 min for ${folder}`);
    assert.equal(delegation.getTask(resumed?.taskId ?? "")?.cwd, folder);
    assert.equal((await settled(waiting.id)).status, "completed");
    assert.equal(store.listRoutineRuns(routine.id).length, 1);
  });

  it("rechecks the folder on every scheduler tick", async () => {
    const folder = freshFolder("tick-drive");
    const routine = makeRoutine({ workspace: null, cwd: folder });
    const now = Date.now();
    const waiting = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.deepEqual(routines.runSchedulerTick(now + MINUTE), []);
    mkdirSync(folder, { recursive: true });
    const outcomes = routines.runSchedulerTick(now + 2 * MINUTE);
    assert.deepEqual(outcomes.map((item) => [item.routineId, item.action]), [[routine.id, "resume"]]);
    assert.equal((await settled(waiting.id)).status, "completed");
  });

  it("fails the run with the folder message once the wait limit passes", () => {
    const folder = freshFolder("never");
    const routine = makeRoutine({ workspace: null, cwd: folder, waitLimitMinutes: 30 });
    const startedAt = Date.now() - 31 * MINUTE;
    const waiting = routines.fireRoutine(routine, { trigger: "schedule", dueAt: startedAt, now: startedAt });
    assert.equal(waiting.status, "waiting");
    assert.deepEqual(routines.resumeWaitingRuns(startedAt + 29 * MINUTE), []);
    const [failed] = routines.resumeWaitingRuns(startedAt + 31 * MINUTE);
    assert.equal(failed?.id, waiting.id);
    assert.equal(failed?.status, "failed");
    assert.equal(failed?.error, `${folder} was not available for 31 min`);
    assert.equal(failed?.taskId, null);
  });

  it("keeps dependents waiting while the dependency waits for its folder", async () => {
    const folder = freshFolder("brain-drive");
    const dependency = makeRoutine({ name: "dep", workspace: null, cwd: folder });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    const now = Date.now();
    const depRun = routines.fireRoutine(dependency, { trigger: "schedule", dueAt: now, now });
    const chiefRun = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    assert.equal(depRun.status, "waiting");
    assert.equal(chiefRun.status, "waiting");
    assert.match(chiefRun.note ?? "", /waiting for "dep"/);
    assert.deepEqual(routines.resumeWaitingRuns(now + MINUTE), []);
    assert.equal(store.getRoutineRun(chiefRun.id)?.status, "waiting");
    mkdirSync(folder, { recursive: true });
    const resumed = routines.resumeWaitingRuns(now + 2 * MINUTE);
    assert.deepEqual(resumed.map((run) => run.id), [depRun.id]);
    assert.equal(store.getRoutineRun(chiefRun.id)?.status, "waiting");
    assert.equal((await settled(depRun.id)).status, "completed");
    const done = await settled(chiefRun.id);
    assert.equal(done.status, "completed");
    assert.match(done.note ?? "", /waited for "dep"/);
  });

  it("lets dependents go once the dependency failed on its folder", async () => {
    const folder = freshFolder("dead-drive");
    const dependency = makeRoutine({ name: "dep", workspace: null, cwd: folder, waitLimitMinutes: 5 });
    const dependent = makeRoutine({ name: "dependent", waitFor: [dependency.id] });
    const now = Date.now() - 6 * MINUTE;
    const depRun = routines.fireRoutine(dependency, { trigger: "schedule", dueAt: now, now });
    const chiefRun = routines.fireRoutine(dependent, { trigger: "schedule", dueAt: now, now });
    const resumed = routines.resumeWaitingRuns(now + 6 * MINUTE);
    assert.deepEqual(resumed.map((run) => [run.id, run.status]), [
      [depRun.id, "failed"],
      [chiefRun.id, "running"],
    ]);
    await settled(chiefRun.id);
  });

  it("combines a dependency wait with a folder wait and launches only when both are met", async () => {
    const folder = freshFolder("both");
    const dependency = makeRoutine({ name: "dep" });
    const routine = makeRoutine({ name: "both", workspace: null, cwd: folder, waitFor: [dependency.id] });
    const now = Date.now();
    const waiting = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.equal(waiting.note, `waiting for "dep"; waiting for ${folder} to be available`);
    store.insertRoutineRun({ routineId: dependency.id, taskId: null, trigger: "schedule", status: "completed", dueAt: now, startedAt: now });
    assert.deepEqual(routines.resumeWaitingRuns(now + MINUTE), []);
    assert.equal(store.getRoutineRun(waiting.id)?.note, `waiting for ${folder} to be available`);
    mkdirSync(folder, { recursive: true });
    const [resumed] = routines.resumeWaitingRuns(now + 4 * MINUTE);
    assert.equal(resumed?.status, "running");
    assert.equal(resumed?.note, `waited for "dep"; waited 4 min for ${folder}`);
    await settled(waiting.id);
  });

  it("starts waiting for a folder that vanished while a dependency was pending", async () => {
    const folder = freshFolder("flaky");
    mkdirSync(folder, { recursive: true });
    const dependency = makeRoutine({ name: "dep" });
    const routine = makeRoutine({ name: "flaky", workspace: null, cwd: folder, waitFor: [dependency.id] });
    const now = Date.now();
    const waiting = routines.fireRoutine(routine, { trigger: "schedule", dueAt: now, now });
    assert.equal(waiting.note, `waiting for "dep"`);
    rmSync(folder, { recursive: true, force: true });
    assert.deepEqual(routines.resumeWaitingRuns(now + MINUTE), []);
    assert.equal(store.getRoutineRun(waiting.id)?.note, `waiting for "dep"; waiting for ${folder} to be available`);
    assert.equal(waitStateOf(waiting.id)?.folderSince, now + MINUTE);
    store.insertRoutineRun({ routineId: dependency.id, taskId: null, trigger: "schedule", status: "completed", dueAt: now, startedAt: now });
    mkdirSync(folder, { recursive: true });
    const [resumed] = routines.resumeWaitingRuns(now + 3 * MINUTE);
    assert.equal(resumed?.note, `waited for "dep"; waited 2 min for ${folder}`);
    await settled(waiting.id);
  });

  it("waits for the second brain root before generating the daily note", async () => {
    const brain = freshFolder("brain-late");
    delegation.updateSettings({ secondBrainRoot: brain });
    const routine = makeRoutine({ name: "Daily note", action: "daily", prompt: "", workspace: null });
    const now = Date.now();
    const waiting = routines.fireRoutine(routine, { trigger: "catch-up", dueAt: now, now });
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.note, `waiting for ${brain} to be available`);
    for (const dir of [join(brain, "diario"), join(brain, "fontes", "sessions")]) mkdirSync(dir, { recursive: true });
    const [resumed] = routines.resumeWaitingRuns(now + 5 * MINUTE);
    assert.equal(resumed?.status, "running");
    assert.equal(resumed?.note, `waited 5 min for ${brain}`);
    assert.equal(delegation.getTask(resumed?.taskId ?? "")?.cwd, brain);
    assert.equal((await settled(waiting.id)).status, "completed");
  });

  it("does not check the folder of a chain routine", () => {
    const routine = makeRoutine({ name: "chain", workspace: null, cwd: freshFolder("chain-cwd"), chainId: "missing-chain" });
    const run = routines.fireRoutine(routine, { trigger: "schedule", dueAt: Date.now() });
    assert.notEqual(run.status, "waiting");
  });

  it("refuses a manual Run now on a missing folder and records no run", () => {
    const folder = freshFolder("manual");
    const routine = makeRoutine({ workspace: null, cwd: folder });
    assert.throws(
      () => routines.fireRoutine(routine, { trigger: "manual", dueAt: null }),
      (err: unknown) => err instanceof routines.RoutineGateError && err.status === 409 && err.message === `${folder} is not available`,
    );
    assert.equal(store.listRoutineRuns(routine.id).length, 0);
  });
});
