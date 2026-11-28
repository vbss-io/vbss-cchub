import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { s2Sandbox, s2StartHub, s2Until, type S2Hub } from "./helpers/s2-env.js";
import type { AgentConfig, AgentRunRecord } from "../src/operations/types.js";
import type { RoutineRecord, RoutineRunRecord } from "../src/routine-store.js";

const box = s2Sandbox("cch-ops-schedule-", { HUB_DELEGATION: "1", FAKE_CLAUDE_DELAY_MS: "30" });

const { db } = await import("../src/db.js");
const launch = await import("../src/delegation-launch.js");
const routines = await import("../src/routines.js");
const routineStore = await import("../src/routine-store.js");
const delegationStore = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const runner = await import("../src/operations/runner.js");
const chainStore = await import("../src/operations/chain-store.js");
const chainRunner = await import("../src/operations/chain-runner.js");

let hub: S2Hub;
const DAILY = { kind: "daily" as const, time: "09:00" };

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the demo product",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: DAILY,
  instructions: "",
  ...extra,
});

const errorOf = (json: unknown): string => (json as { error: string }).error;

const routineOf = (agentId: string): RoutineRecord => {
  const routine = routineStore.getRoutineByAgent(agentId);
  assert.ok(routine, "routine missing");
  return routine;
};

const finishedRoutineRun = (id: string): Promise<RoutineRunRecord> =>
  s2Until(() => {
    const run = routineStore.getRoutineRun(id);
    return run && run.status !== "running" ? run : null;
  }, 15_000);

const opsRunOf = (routineRunId: string): AgentRunRecord | undefined =>
  store.listAgents({ includeArchived: true }).flatMap((agent) => store.listAgentRuns(agent.id)).find((run) => run.routineRunId === routineRunId);

before(async () => {
  routines.ensureRoutineListener();
  hub = await s2StartHub(box);
  const settings = await hub.http("PUT", "/delegation/settings", { workspacesRoot: box.root, autonomy: "full", features: { delegated: true, operations: true } });
  assert.equal(settings.status, 200, settings.text);
});

after(async () => {
  launch.abortActiveRuns("test over");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await hub.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  launch.abortActiveRuns("next test");
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
  for (const routine of routineStore.listRoutines()) routineStore.deleteRoutine(routine.id);
});

describe("scheduler startup", () => {
  it("recovers operations runs when the routine scheduler starts", () => {
    const agent = store.createAgent("Orphan", config());
    const orphan = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "schedule", status: "waiting" });
    routines.startRoutineScheduler();
    routines.stopRoutineScheduler();
    assert.equal(store.getAgentRun(orphan.id)?.status, "failed");
  });
});

describe("agent routines follow the agent", () => {
  it("creates, updates, disables and re-enables one linked routine", () => {
    const agent = store.createAgent("Product health", config(), undefined, "active");
    const id = runner.syncAgentRoutine(agent.id);
    const routine = routineOf(agent.id);
    assert.equal(routine.id, id);
    assert.equal(routine.agentId, agent.id);
    assert.equal(routine.enabled, true);
    assert.equal(routine.runner, "claude");
    assert.equal(routine.name, "Product health");
    assert.equal(routine.prompt, runner.AGENT_ROUTINE_PROMPT);
    assert.equal(store.getAgent(agent.id)?.routineId, routine.id);
    assert.deepEqual(runner.listNextAgentRuns().map((item) => [item.agentId, item.routineId]), [[agent.id, routine.id]]);
    assert.equal(runner.syncAgentRoutine(agent.id), routine.id);
    assert.equal(routineStore.listRoutines().length, 1);

    store.updateAgent(agent.id, { name: "Product health v2", config: config({ schedule: { kind: "interval", everyHours: 6 } }) });
    let synced = (runner.syncAgentRoutine(agent.id), routineOf(agent.id));
    assert.equal(synced.name, "Product health v2");
    assert.deepEqual(synced.schedule, { kind: "interval", everyHours: 6 });

    for (const state of ["paused", "draft", "archived"] as const) {
      store.setAgentState(agent.id, state);
      runner.syncAgentRoutine(agent.id);
      synced = routineOf(agent.id);
      assert.equal(synced.enabled, false, state);
      assert.equal(synced.nextFireAt, null, state);
      assert.deepEqual(runner.listNextAgentRuns(), [], state);
    }
    store.setAgentState(agent.id, "active");
    runner.syncAgentRoutine(agent.id);
    assert.equal(routineOf(agent.id).enabled, true);

    store.updateAgent(agent.id, { config: config({ schedule: null }) });
    runner.syncAgentRoutine(agent.id);
    assert.equal(routineOf(agent.id).enabled, false);
    assert.deepEqual(routineOf(agent.id).schedule, { kind: "interval", everyHours: 6 });

    store.updateAgent(agent.id, { config: config() });
    delegationStore.updateSettings({ features: { operations: false } });
    try {
      runner.syncAgentRoutines();
      assert.equal(routineOf(agent.id).enabled, false);
    } finally {
      delegationStore.updateSettings({ features: { operations: true } });
    }
    runner.syncAgentRoutines();
    assert.equal(routineOf(agent.id).enabled, true);
    assert.equal(routineStore.listRoutines().length, 1);
  });

  it("creates nothing for agents that should not be scheduled", () => {
    const draft = store.createAgent("Draft", config());
    const unscheduled = store.createAgent("Unscheduled", config({ schedule: null }), undefined, "active");
    assert.equal(runner.syncAgentRoutine(draft.id), null);
    assert.equal(runner.syncAgentRoutine(unscheduled.id), null);
    assert.equal(runner.syncAgentRoutine("ghost"), null);
    assert.deepEqual(routineStore.listRoutines(), []);
  });

  it("syncs agent routines on every scheduler tick", () => {
    const agent = store.createAgent("Ticked", config(), undefined, "active");
    routines.runSchedulerTick(Date.now());
    assert.equal(routineOf(agent.id).enabled, true);
  });
});

describe("agent routines fire through the runner", () => {
  it("runs on schedule, links the routine run and keeps only a pointer as summary", async () => {
    const agent = store.createAgent("Content insights", config(), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const now = Date.now();
    routineStore.advanceRoutine(routineOf(agent.id).id, now - 30_000, null);
    const [outcome] = routines.runSchedulerTick(now);
    assert.equal(outcome?.action, "run");
    const routineRun = outcome?.run;
    assert.ok(routineRun?.taskId);
    assert.match(delegationStore.getTask(routineRun.taskId)?.createdBy ?? "", /^ops:/);
    const opsRun = opsRunOf(routineRun.id);
    assert.equal(opsRun?.trigger, "schedule");
    assert.equal(opsRun?.taskId, routineRun.taskId);
    const done = await finishedRoutineRun(routineRun.id);
    assert.equal(done.status, "completed");
    assert.equal(done.summary, "Operations report: Unstructured report");
    assert.equal(store.getAgentRun(opsRun?.id ?? "")?.status, "partial");
    assert.equal(done.cost.runs, 1);
  });

  it("maps catch-up and manual routine fires to the run trigger", async () => {
    const agent = store.createAgent("Catch up", config(), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const catchUp = routines.fireRoutine(routineOf(agent.id), { trigger: "catch-up", dueAt: Date.now() - 60_000 });
    assert.equal(opsRunOf(catchUp.id)?.trigger, "catch-up");
    await finishedRoutineRun(catchUp.id);
    const manual = await hub.http("POST", `/delegation/routines/${routineOf(agent.id).id}/run`, {});
    assert.equal(manual.status, 201, manual.text);
    const manualRun = manual.json as RoutineRunRecord;
    assert.equal(opsRunOf(manualRun.id)?.trigger, "manual");
    await finishedRoutineRun(manualRun.id);
  });

  it("skips scheduled fires with a readable note while paused or capped, refusing manual fires", async () => {
    const agent = store.createAgent("Paused hub", config({ limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } }), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    runner.pauseAll(false);
    try {
      const skipped = routines.fireRoutine(routineOf(agent.id), { trigger: "schedule", dueAt: Date.now() });
      assert.equal(skipped.status, "skipped");
      assert.equal(skipped.taskId, null);
      assert.equal(skipped.note, "Operations skipped this run: Operations are paused");
      assert.throws(() => routines.fireRoutine(routineOf(agent.id), { trigger: "manual", dueAt: null }), (err: unknown) => err instanceof routines.RoutineGateError && /paused/.test(err.message));
      const manual = await hub.http("POST", `/delegation/routines/${routineOf(agent.id).id}/run`, {});
      assert.equal(manual.status, 409);
      assert.match(errorOf(manual.json), /Operations are paused/);
    } finally {
      runner.resumeAll();
    }
    const first = routines.fireRoutine(routineOf(agent.id), { trigger: "schedule", dueAt: Date.now() });
    await finishedRoutineRun(first.id);
    const capped = routines.fireRoutine(routineOf(agent.id), { trigger: "schedule", dueAt: Date.now() });
    assert.equal(capped.status, "skipped");
    assert.match(capped.note ?? "", /Operations skipped this run: the agent reached its limit of 1 runs per day/);
    assert.equal(opsRunOf(capped.id)?.stopReason, "run-limit");
  });

  it("records a failed routine run when the agent cannot be prepared", () => {
    const one = store.createSource({ name: "One", kind: "mcp", projects: [], config: { kind: "mcp", serverName: "dup", command: "node", args: [], env: {}, envFile: null }, mode: "investigation" });
    const two = store.createSource({ name: "Two", kind: "mcp", projects: [], config: { kind: "mcp", serverName: "dup", command: "node", args: [], env: {}, envFile: null }, mode: "investigation" });
    const agent = store.createAgent("Clash", config({ sources: [one.id, two.id] }), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const failed = routines.fireRoutine(routineOf(agent.id), { trigger: "schedule", dueAt: Date.now() });
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /two sources expose the MCP server "dup"/);
    assert.equal(opsRunOf(failed.id)?.status, "failed");
  });

  it("leaves a manual operations run outside the routine inbox", async () => {
    const agent = store.createAgent("Manual only", config({ schedule: null }));
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    await s2Until(() => {
      const current = store.getAgentRun(run.id);
      return current && current.status !== "analyzing" && !launch.isTaskActive(task.id) ? current : null;
    });
    assert.equal(routines.handleRunFinished({ task, runId: "r", kind: "launch", status: "completed", result: "x", error: null, costUsd: null }), null);
    assert.equal(routineStore.listInbox().filter((item) => item.taskId === task.id).length, 0);
  });
});

describe("routine routes", () => {
  it("refuses edits and deletes of agent routines with 409 and leaves normal routines alone", async () => {
    const agent = store.createAgent("Managed", config(), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const managed = routineOf(agent.id);
    const patch = await hub.http("PATCH", `/delegation/routines/${managed.id}`, { name: "Renamed" });
    assert.equal(patch.status, 409);
    assert.match(errorOf(patch.json), /managed by Operations/);
    const removed = await hub.http("DELETE", `/delegation/routines/${managed.id}`);
    assert.equal(removed.status, 409);
    assert.match(errorOf(removed.json), /managed by Operations/);
    const listed = await hub.http("GET", "/delegation/routines");
    assert.equal((listed.json as { routines: { id: string; agentId: string | null }[] }).routines.find((item) => item.id === managed.id)?.agentId, agent.id);

    const created = await hub.http("POST", "/delegation/routines", { name: "Nightly", prompt: "tidy up", schedule: { kind: "daily", time: "03:30" }, workspace: "pilot" });
    assert.equal(created.status, 201, created.text);
    const normal = created.json as RoutineRecord;
    assert.equal(normal.agentId, null);
    const renamed = await hub.http("PATCH", `/delegation/routines/${normal.id}`, { name: "Nightly 2" });
    assert.equal(renamed.status, 200, renamed.text);
    const fired = routines.fireRoutine(routineStore.getRoutine(normal.id) as RoutineRecord, { trigger: "schedule", dueAt: Date.now() });
    assert.equal(delegationStore.getTask(fired.taskId ?? "")?.createdBy, `routine:${normal.id}`);
    const done = await finishedRoutineRun(fired.id);
    assert.equal(done.status, "completed");
    assert.match(done.summary ?? "", /^handled: tidy up/);
    const deleted = await hub.http("DELETE", `/delegation/routines/${normal.id}`);
    assert.equal(deleted.status, 200, deleted.text);
  });
});

describe("chain routines", () => {
  it("refuses edits and deletes of a routine mirrored from a chain", async () => {
    const agent = store.createAgent("Chain member", config(), undefined, "active");
    const chain = chainStore.createChain("Nightly chain", { description: null, stages: [{ agents: [agent.id] }], schedule: DAILY, onFailure: "continue" }, undefined, "active");
    chainRunner.syncChainRoutine(chain.id);
    const mirrored = routineStore.getRoutineByChain(chain.id);
    assert.ok(mirrored);
    const patch = await hub.http("PATCH", `/delegation/routines/${mirrored.id}`, { name: "Renamed" });
    assert.equal(patch.status, 409);
    assert.match(errorOf(patch.json), /managed by Operations; change the agent or chain instead/);
    const removed = await hub.http("DELETE", `/delegation/routines/${mirrored.id}`);
    assert.equal(removed.status, 409);
    assert.match(errorOf(removed.json), /managed by Operations/);
    assert.ok(routineStore.getRoutine(mirrored.id));
  });
});
