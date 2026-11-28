import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { s2Sandbox, s2StartHub, s2Until, type S2Hub } from "./helpers/s2-env.js";
import type { AgentConfig, AgentState, ChainConfig, ChainRecord, ChainRunRecord, ChainState, RunStatus } from "../src/operations/types.js";
import type { RoutineRecord } from "../src/routine-store.js";

const box = s2Sandbox("cch-ops-chains-", { HUB_DELEGATION: "1", FAKE_CLAUDE_DELAY_MS: "60" });

const { db } = await import("../src/db.js");
const launch = await import("../src/delegation-launch.js");
const delegationStore = await import("../src/delegation-store.js");
const routines = await import("../src/routines.js");
const routineStore = await import("../src/routine-store.js");
const sse = await import("../src/sse.js");
const store = await import("../src/operations/store.js");
const runner = await import("../src/operations/runner.js");
const chainStore = await import("../src/operations/chain-store.js");
const chainRunner = await import("../src/operations/chain-runner.js");
const collab = await import("../src/operations/collab-store.js");
const coordinator = await import("../src/operations/coordinator.js");
const { lastDueAtOrBefore } = await import("../src/routine-schedule.js");

const API = "/delegation/operations";
let hub: S2Hub;

const DAILY = { kind: "daily" as const, time: "09:00" };

const agentConfig = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the demo product",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  ...extra,
});

const chainConfig = (stages: string[][], extra: Partial<ChainConfig> = {}): ChainConfig => ({ description: null, stages: stages.map((agents) => ({ agents })), schedule: null, onFailure: "continue", ...extra });

const mkAgent = (name: string, state: AgentState = "draft", extra: Partial<AgentConfig> = {}) => store.createAgent(name, agentConfig(extra), undefined, state);

const mkChain = (name: string, stages: string[][], extra: Partial<ChainConfig> = {}, state: ChainState = "active"): ChainRecord => chainStore.createChain(name, chainConfig(stages, extra), undefined, state);

const failingAgent = (name: string) => {
  const mcp = (id: string) => store.createSource({ name: id, kind: "mcp", projects: [], config: { kind: "mcp", serverName: "dup", command: "node", args: [], env: {}, envFile: null }, mode: "investigation" });
  return mkAgent(name, "active", { sources: [mcp("One").id, mcp("Two").id] });
};

const manualRun = (agentId: string, status: RunStatus) => store.createAgentRun({ agentId, revision: 1, trigger: "manual", status });

const settle = (runId: string, status: RunStatus): void => {
  store.updateAgentRun(runId, { status, finishedAt: Date.now() });
  chainRunner.evaluateRunningChains();
};

const waitFinal = (id: string): Promise<ChainRunRecord> =>
  s2Until(() => {
    const run = chainStore.getChainRun(id);
    return run && run.status !== "running" ? run : null;
  }, 20_000);

const post = (path: string, body: unknown = {}) => hub.http("POST", `${API}${path}`, body);
const get = (path: string) => hub.http("GET", `${API}${path}`);
const errorOf = (json: unknown): string => (json as { error: string }).error;
const routineOfChain = (chainId: string): RoutineRecord => {
  const routine = routineStore.getRoutineByChain(chainId);
  assert.ok(routine, "chain routine missing");
  return routine;
};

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
  db.exec(
    `DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_chains; DELETE FROM ops_chain_runs;
     DELETE FROM ops_messages; DELETE FROM ops_investigations; DELETE FROM ops_deferred_questions; DELETE FROM ops_notifications; DELETE FROM ops_proposals; DELETE FROM ops_decisions; DELETE FROM ops_agent_notes;`,
  );
  for (const routine of routineStore.listRoutines()) routineStore.deleteRoutine(routine.id);
  delegationStore.updateSettings({ features: { operations: true, delegated: true } });
});

describe("chain routes and validation", () => {
  it("creates a paused chain, lists it, updates it and changes its state", async () => {
    const a = mkAgent("Collector");
    const b = mkAgent("Summary");
    const created = await post("/chains", { name: "  Weekly  ", config: { stages: [{ agents: [a.id] }, { agents: [b.id] }] } });
    assert.equal(created.status, 201, created.text);
    const chain = created.json as ChainRecord;
    assert.equal(chain.name, "Weekly");
    assert.equal(chain.state, "paused");
    assert.deepEqual(chain.config, { description: null, stages: [{ agents: [a.id] }, { agents: [b.id] }], schedule: null, onFailure: "continue" });
    assert.deepEqual(((await get("/chains")).json as ChainRecord[]).map((item) => item.id), [chain.id]);
    assert.equal(((await get(`/chains/${chain.id}`)).json as ChainRecord).id, chain.id);

    const updated = await hub.http("PUT", `${API}/chains/${chain.id}`, { name: "Weekly 2", config: { description: "  Both agents  ", stages: [{ agents: [a.id, b.id] }], schedule: DAILY, onFailure: "stop" } });
    assert.equal(updated.status, 200, updated.text);
    assert.deepEqual((updated.json as ChainRecord).config, { description: "Both agents", stages: [{ agents: [a.id, b.id] }], schedule: DAILY, onFailure: "stop" });
    const renamed = await hub.http("PUT", `${API}/chains/${chain.id}`, { name: "Weekly 3" });
    assert.equal((renamed.json as ChainRecord).config.onFailure, "stop");

    for (const state of ["active", "paused", "archived"] as const) {
      const changed = await post(`/chains/${chain.id}/state`, { state });
      assert.equal(changed.status, 200, changed.text);
      assert.equal((changed.json as ChainRecord).state, state);
    }
    assert.deepEqual((await get("/chains")).json, []);
    assert.equal(((await get("/chains?archived=1")).json as ChainRecord[]).length, 1);
    assert.equal((await post(`/chains/${chain.id}/state`, { state: "gone" })).status, 400);
  });

  it("reports 404 for unknown chains and chain runs", async () => {
    assert.equal((await get("/chains/nope")).status, 404);
    assert.equal((await hub.http("PUT", `${API}/chains/nope`, { name: "x" })).status, 404);
    assert.equal((await post("/chains/nope/state", { state: "active" })).status, 404);
    assert.equal((await post("/chains/nope/run")).status, 404);
    assert.equal((await get("/chains/nope/runs")).status, 404);
    assert.equal((await post("/chain-runs/nope/cancel")).status, 404);
  });

  it("rejects invalid chains with a readable reason", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const archived = mkAgent("Old", "archived");
    const many = Array.from({ length: 11 }, (_unused, index) => mkAgent(`Many ${index}`).id);
    const cases: [unknown, RegExp][] = [
      [{ name: "", config: chainConfig([[a.id]]) }, /name is required/],
      [{ name: "x".repeat(81), config: chainConfig([[a.id]]) }, /name must be at most 80/],
      [{ name: "Ok" }, /config must be an object/],
      [{ name: "Ok", config: { stages: [] } }, /stages must be a non-empty array/],
      [{ name: "Ok", config: { stages: Array.from({ length: 11 }, () => ({ agents: [a.id] })) } }, /at most 10 stages/],
      [{ name: "Ok", config: { stages: [{ agents: [] }] } }, /stages\[0\]\.agents must be a non-empty array/],
      [{ name: "Ok", config: { stages: [{ agents: many }] } }, /at most 10 agents/],
      [{ name: "Ok", config: { stages: [{ agents: [a.id] }, { agents: [b.id, a.id] }] } }, /appears more than once/],
      [{ name: "Ok", config: { stages: [{ agents: [a.id, ""] }] } }, /non-empty string/],
      [{ name: "Ok", config: { stages: [{ agents: ["ghost"] }] } }, /unknown or archived agent "ghost"/],
      [{ name: "Ok", config: { stages: [{ agents: [archived.id] }] } }, /unknown or archived agent/],
      [{ name: "Ok", config: { ...chainConfig([[a.id]]), onFailure: "sometimes" } }, /onFailure must be one of: continue, stop/],
      [{ name: "Ok", config: { ...chainConfig([[a.id]]), schedule: { kind: "hourly" } } }, /schedule.kind must be one of/],
      [{ name: "Ok", config: { ...chainConfig([[a.id]]), description: 5 } }, /description must be a string/],
      [{ name: "Ok", config: { ...chainConfig([[a.id]]), description: "d".repeat(2001) } }, /description must be at most 2000/],
    ];
    for (const [body, pattern] of cases) {
      const res = await post("/chains", body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
      assert.match(errorOf(res.json), pattern);
    }
    assert.equal(chainStore.listChains().length, 0);
    const chain = mkChain("Existing", [[a.id]]);
    const bad = await hub.http("PUT", `${API}/chains/${chain.id}`, { config: chainConfig([[archived.id]]) });
    assert.equal(bad.status, 400);
  });

  it("serves the runs of a chain newest first with a bounded limit", async () => {
    const a = mkAgent("Paused", "paused");
    const chain = mkChain("History", [[a.id]]);
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) ids.push(chainRunner.startChainRun(chain.id, { trigger: "manual", now: 1_000 + index }).id);
    const listed = (await get(`/chains/${chain.id}/runs`)).json as ChainRunRecord[];
    assert.deepEqual(listed.map((run) => run.id), [...ids].reverse());
    assert.deepEqual(((await get(`/chains/${chain.id}/runs?limit=2`)).json as ChainRunRecord[]).map((run) => run.id), [ids[2], ids[1]]);
    assert.equal((await get(`/chains/${chain.id}/runs?limit=500`)).status, 200);
    for (const limit of ["0", "-1", "abc", "1.5"]) {
      const res = await get(`/chains/${chain.id}/runs?limit=${limit}`);
      assert.equal(res.status, 400, limit);
      assert.match(errorOf(res.json), /between 1 and 50/);
    }
    for (let index = 0; index < 55; index += 1) chainRunner.startChainRun(chain.id, { trigger: "manual", now: 5_000 + index });
    assert.equal(((await get(`/chains/${chain.id}/runs`)).json as ChainRunRecord[]).length, 20);
    assert.equal(((await get(`/chains/${chain.id}/runs?limit=500`)).json as ChainRunRecord[]).length, 50);
  });
});

describe("running a chain", () => {
  it("runs the stages in order, passes earlier outcomes to later stages and tags the agent runs", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const c = mkAgent("Gamma");
    const chain = mkChain("Ordered", [[a.id, b.id], [c.id]]);
    const started = await post(`/chains/${chain.id}/run`);
    assert.equal(started.status, 202, started.text);
    const final = await waitFinal((started.json as ChainRunRecord).id);
    assert.equal(final.trigger, "manual");
    assert.equal(final.status, "partial");
    assert.deepEqual(final.steps.map((item) => [item.stage, item.agentId, item.status]), [[0, a.id, "partial"], [0, b.id, "partial"], [1, c.id, "partial"]]);
    const runOf = (agentId: string) => {
      const run = store.listAgentRuns(agentId)[0];
      assert.ok(run);
      return run;
    };
    for (const agent of [a, b, c]) {
      assert.equal(runOf(agent.id).trigger, "chain");
      assert.equal(runOf(agent.id).chainRunId, final.id);
      assert.equal(final.steps.find((item) => item.agentId === agent.id)?.runId, runOf(agent.id).id);
    }
    const earliestLast = Math.max(runOf(a.id).finishedAt ?? Infinity, runOf(b.id).finishedAt ?? Infinity);
    assert.ok(runOf(c.id).startedAt >= earliestLast, "the last agent started before the earlier stage finished");
    assert.ok(final.finishedAt !== null);

    const promptOf = (agentId: string): string => delegationStore.getTask(runOf(agentId).taskId ?? "")?.prompt ?? "";
    assert.doesNotMatch(promptOf(a.id), /## Chain/);
    const block = promptOf(c.id);
    assert.match(block, /## Chain/);
    assert.match(block, /Operations chain "Ordered", stage 2 of 2/);
    assert.match(block, new RegExp(`"Alpha" \\(${a.id}\\): partial, report ${runOf(a.id).reportId}`));
    assert.match(block, new RegExp(`"Beta" \\(${b.id}\\): partial, report ${runOf(b.id).reportId}`));
    assert.match(block, /ops_latest_report/);
  });

  it("tells a later stage which earlier steps have no report", async () => {
    const paused = mkAgent("Sleeper", "paused");
    const b = mkAgent("Reader");
    const chain = mkChain("Gaps", [[paused.id], [b.id]]);
    const final = await waitFinal(chainRunner.startChainRun(chain.id, { trigger: "manual" }).id);
    assert.deepEqual(final.steps.map((item) => item.status), ["skipped", "partial"]);
    const prompt = delegationStore.getTask(store.listAgentRuns(b.id)[0]?.taskId ?? "")?.prompt ?? "";
    assert.match(prompt, new RegExp(`"Sleeper" \\(${paused.id}\\): skipped, no report`));
  });

  it("attaches to a run already in progress and starts the next stage only after it ends", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const chain = mkChain("Attach", [[a.id], [b.id]]);
    const existing = manualRun(a.id, "analyzing");
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    assert.equal(run.steps[0]?.runId, existing.id);
    assert.equal(run.steps[0]?.status, "running");
    assert.match(run.steps[0]?.note ?? "", /attached to the run already in progress \(manual\)/);
    assert.equal(run.steps[1]?.status, "pending");
    assert.equal(run.stage, 0);
    assert.equal(store.listAgentRuns(a.id).length, 1);
    assert.equal(store.listAgentRuns(b.id).length, 0);

    chainRunner.evaluateRunningChains();
    assert.equal(store.listAgentRuns(b.id).length, 0, "an evaluation without news must not start the next stage");

    settle(existing.id, "completed");
    const after = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(after.steps[0]?.status, "completed");
    assert.equal(store.listAgentRuns(a.id).length, 1, "the attached agent must not be started again");
    const next = store.listAgentRuns(b.id);
    assert.equal(next.length, 1);
    assert.equal(next[0]?.trigger, "chain");
    chainRunner.evaluateRunningChains();
    chainRunner.evaluateRunningChains();
    assert.equal(store.listAgentRuns(b.id).length, 1, "the next stage must start exactly once");
    const final = await waitFinal(run.id);
    assert.equal(final.status, "partial");
  });

  it("attaches to a queued run and follows it from waiting to its end", () => {
    const a = mkAgent("Alpha");
    const queued = manualRun(a.id, "waiting");
    const run = chainRunner.startChainRun(mkChain("Queued", [[a.id]]).id, { trigger: "manual" });
    assert.equal(run.steps[0]?.status, "waiting");
    assert.equal(chainRunner.chainRunView(run).steps[0]?.status, "waiting");
    store.updateAgentRun(queued.id, { status: "analyzing" });
    assert.equal(chainRunner.chainRunView(chainStore.getChainRun(run.id) as ChainRunRecord).steps[0]?.status, "running");
    settle(queued.id, "completed");
    const final = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(final.status, "completed");
    assert.deepEqual(final.steps.map((item) => item.status), ["completed"]);
  });

  it("does not lose a run that finishes while its step is being started", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const chain = mkChain("Reentrant", [[a.id], [b.id]]);
    let fired = 0;
    const off = sse.onBroadcast((event) => {
      if (event !== "operations" || fired > 0) return;
      const active = store.listActiveAgentRuns(a.id).find((item) => item.chainRunId !== null && item.status === "analyzing");
      if (!active) return;
      fired += 1;
      store.updateAgentRun(active.id, { status: "completed", finishedAt: Date.now() });
      chainRunner.evaluateChainRun(active.chainRunId as string);
    });
    let run: ChainRunRecord;
    try {
      run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    } finally {
      off();
    }
    assert.equal(fired, 1);
    assert.equal(run.steps[0]?.status, "completed");
    assert.equal(run.stage, 1);
    assert.ok(run.steps[1]?.runId, "the next stage never started");
    assert.equal(store.listAgentRuns(a.id).length, 1);
    assert.equal(store.listAgentRuns(b.id).length, 1);
    await waitFinal(run.id);
  });

  it("onFailure stop ends the chain failed and skips the rest", () => {
    const bad = failingAgent("Broken");
    const next = mkAgent("Next");
    const chain = mkChain("Stop", [[bad.id], [next.id]], { onFailure: "stop" });
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    assert.equal(run.status, "failed");
    assert.deepEqual(run.steps.map((item) => item.status), ["failed", "skipped"]);
    assert.match(run.steps[0]?.note ?? "", /two sources expose the MCP server "dup"/);
    assert.ok(run.steps[0]?.runId);
    assert.equal(store.getAgentRun(run.steps[0]?.runId ?? "")?.status, "failed");
    assert.equal(store.listAgentRuns(next.id).length, 0);
  });

  it("onFailure continue goes on after a failed step and ends partial", async () => {
    const bad = failingAgent("Broken");
    const next = mkAgent("Next");
    const chain = mkChain("Continue", [[bad.id], [next.id]], { onFailure: "continue" });
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    assert.equal(run.status, "running");
    assert.equal(run.steps[0]?.status, "failed");
    assert.equal(run.stage, 1);
    const final = await waitFinal(run.id);
    assert.equal(final.status, "partial");
    assert.deepEqual(final.steps.map((item) => item.status), ["failed", "partial"]);
    const prompt = delegationStore.getTask(store.listAgentRuns(next.id)[0]?.taskId ?? "")?.prompt ?? "";
    assert.match(prompt, new RegExp(`"Broken" \\(${bad.id}\\): failed, report null|"Broken" \\(${bad.id}\\): failed, no report`));
  });

  it("treats a step refused by a run limit as failed, honouring onFailure", () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    store.setGlobalLimits({ maxRunsPerDay: 0, maxTokensPerDay: null });
    try {
      const stop = chainRunner.startChainRun(mkChain("Limited stop", [[a.id], [b.id]], { onFailure: "stop" }).id, { trigger: "manual" });
      assert.equal(stop.status, "failed");
      assert.deepEqual(stop.steps.map((item) => item.status), ["failed", "skipped"]);
      assert.match(stop.steps[0]?.note ?? "", /limit of 0 runs per day/);
      assert.equal(store.getAgentRun(stop.steps[0]?.runId ?? "")?.stopReason, "run-limit");
      const keep = chainRunner.startChainRun(mkChain("Limited continue", [[a.id], [b.id]], { onFailure: "continue" }).id, { trigger: "manual" });
      assert.equal(keep.status, "partial");
      assert.deepEqual(keep.steps.map((item) => item.status), ["failed", "failed"]);
    } finally {
      store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: null });
    }
  });

  it("skips a paused agent with a note and fails on an archived one", () => {
    const paused = mkAgent("Sleeper", "paused");
    const gone = mkAgent("Gone");
    const chain = mkChain("Mixed", [[paused.id, gone.id]], { onFailure: "continue" });
    store.setAgentState(gone.id, "archived");
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    assert.equal(run.status, "partial");
    assert.deepEqual(run.steps.map((item) => [item.status, item.note]), [["skipped", "the agent is paused"], ["failed", "the agent is archived"]]);
  });

  it("refuses a second run of the same chain as busy", async () => {
    const a = mkAgent("Alpha");
    const chain = mkChain("Busy", [[a.id]]);
    manualRun(a.id, "analyzing");
    const first = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    assert.equal(first.status, "running");
    const second = await post(`/chains/${chain.id}/run`);
    assert.equal(second.status, 409);
    assert.equal((second.json as { code: string }).code, "busy");
    assert.throws(() => chainRunner.startChainRun(chain.id, { trigger: "manual" }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "busy");
  });

  it("allows a manual run of a paused chain but refuses scheduled runs of it and any run of an archived one", async () => {
    const a = mkAgent("Sleeper", "paused");
    const chain = mkChain("States", [[a.id]], {}, "paused");
    assert.equal(chainRunner.startChainRun(chain.id, { trigger: "manual" }).status, "partial");
    assert.throws(() => chainRunner.startChainRun(chain.id, { trigger: "schedule" }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "not-active");
    chainStore.updateChain(chain.id, { state: "archived" });
    const refused = await post(`/chains/${chain.id}/run`);
    assert.equal(refused.status, 409);
    assert.equal((refused.json as { code: string }).code, "archived");
  });

  it("refuses to start while Operations are paused and closes a running chain when they are", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const chain = mkChain("Pausable", [[a.id], [b.id]]);
    const attached = manualRun(a.id, "analyzing");
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    runner.pauseAll(false);
    try {
      const closed = chainStore.getChainRun(run.id) as ChainRunRecord;
      assert.equal(closed.status, "cancelled");
      assert.deepEqual(closed.steps.map((item) => item.status), ["cancelled", "skipped"]);
      assert.equal(closed.steps[1]?.note, "Operations are paused");
      assert.equal(store.getAgentRun(attached.id)?.status, "analyzing");
      assert.equal(store.listAgentRuns(b.id).length, 0);
      const refused = await post(`/chains/${chain.id}/run`);
      assert.equal(refused.status, 409);
      assert.equal((refused.json as { code: string }).code, "paused");
    } finally {
      runner.resumeAll();
    }
  });

  it("cancels pending steps without stopping the agent run in progress", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const chain = mkChain("Cancelable", [[a.id], [b.id]]);
    const attached = manualRun(a.id, "analyzing");
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    const cancelled = await post(`/chain-runs/${run.id}/cancel`);
    assert.equal(cancelled.status, 200, cancelled.text);
    const body = cancelled.json as ChainRunRecord;
    assert.equal(body.status, "cancelled");
    assert.ok(body.finishedAt !== null);
    assert.deepEqual(body.steps.map((item) => item.status), ["cancelled", "skipped"]);
    assert.equal(store.getAgentRun(attached.id)?.status, "analyzing");
    settle(attached.id, "completed");
    assert.equal(store.listAgentRuns(b.id).length, 0, "a cancelled chain must not start later stages");
    const again = await post(`/chain-runs/${run.id}/cancel`);
    assert.equal(again.status, 409);
    assert.equal((again.json as { code: string }).code, "conflict");
    assert.equal(chainRunner.startChainRun(chain.id, { trigger: "manual" }).status, "running");
  });

  it("marks running chain runs failed on restart and never starts a step twice", () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const chain = mkChain("Restarted", [[a.id], [b.id]]);
    const attached = manualRun(a.id, "analyzing");
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    const recovered = runner.recoverOperationsRuns();
    assert.equal(recovered, 1);
    const after = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(after.status, "failed");
    assert.deepEqual(after.steps.map((item) => item.status), ["failed", "skipped"]);
    assert.match(after.steps[0]?.note ?? "", /hub restarted/);
    assert.equal(store.getAgentRun(attached.id)?.status, "failed");
    assert.equal(store.listAgentRuns(b.id).length, 0);
    chainRunner.evaluateRunningChains();
    chainRunner.evaluateChainRun(run.id);
    assert.equal(store.listAgentRuns(b.id).length, 0);
    assert.equal(store.listAgentRuns(a.id).length, 1);
  });

  it("fails a running chain whose definition disappeared", () => {
    const a = mkAgent("Alpha");
    const chain = mkChain("Vanishing", [[a.id]]);
    manualRun(a.id, "analyzing");
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    db.exec(`DELETE FROM ops_chains`);
    chainRunner.evaluateChainRun(run.id);
    assert.equal(chainStore.getChainRun(run.id)?.status, "failed");
  });
});

describe("chain schedules", () => {
  it("mirrors an active chain with a schedule into one routine and follows its changes", () => {
    const a = mkAgent("Alpha");
    const chain = mkChain("Scheduled", [[a.id]], { schedule: DAILY });
    const id = chainRunner.syncChainRoutine(chain.id);
    const routine = routineOfChain(chain.id);
    assert.equal(routine.id, id);
    assert.equal(routine.chainId, chain.id);
    assert.equal(routine.agentId, null);
    assert.equal(routine.enabled, true);
    assert.equal(routine.name, "Scheduled");
    assert.equal(routine.prompt, chainRunner.CHAIN_ROUTINE_PROMPT);
    assert.equal(chainRunner.syncChainRoutine(chain.id), routine.id);
    assert.equal(routineStore.listRoutines().length, 1);

    chainStore.updateChain(chain.id, { name: "Scheduled 2", config: chainConfig([[a.id]], { schedule: { kind: "interval", everyHours: 6 } }) });
    chainRunner.syncChainRoutine(chain.id);
    assert.deepEqual(routineOfChain(chain.id).schedule, { kind: "interval", everyHours: 6 });
    assert.equal(routineOfChain(chain.id).name, "Scheduled 2");

    for (const state of ["paused", "archived"] as const) {
      chainStore.updateChain(chain.id, { state });
      chainRunner.syncChainRoutine(chain.id);
      assert.equal(routineOfChain(chain.id).enabled, false, state);
      assert.equal(routineOfChain(chain.id).nextFireAt, null, state);
      assert.deepEqual(chainRunner.listNextChainRuns(), [], state);
    }
    chainStore.updateChain(chain.id, { state: "active" });
    chainRunner.syncChainRoutine(chain.id);
    assert.equal(routineOfChain(chain.id).enabled, true);

    chainStore.updateChain(chain.id, { config: chainConfig([[a.id]]) });
    chainRunner.syncChainRoutine(chain.id);
    assert.equal(routineOfChain(chain.id).enabled, false);

    chainStore.updateChain(chain.id, { config: chainConfig([[a.id]], { schedule: DAILY }) });
    delegationStore.updateSettings({ features: { operations: false } });
    try {
      chainRunner.syncChainRoutines();
      assert.equal(routineOfChain(chain.id).enabled, false);
    } finally {
      delegationStore.updateSettings({ features: { operations: true } });
    }
    chainRunner.syncChainRoutines();
    assert.equal(routineOfChain(chain.id).enabled, true);
    assert.equal(routineStore.listRoutines().length, 1);
  });

  it("creates nothing for chains that should not be scheduled", () => {
    const a = mkAgent("Alpha");
    const paused = mkChain("Paused", [[a.id]], { schedule: DAILY }, "paused");
    const plain = mkChain("Plain", [[a.id]]);
    assert.equal(chainRunner.syncChainRoutine(paused.id), null);
    assert.equal(chainRunner.syncChainRoutine(plain.id), null);
    assert.equal(chainRunner.syncChainRoutine("ghost"), null);
    assert.deepEqual(routineStore.listRoutines(), []);
  });

  it("syncs on the scheduler tick and lists chains next to agents in the overview", async () => {
    const a = mkAgent("Alpha", "active", { schedule: { kind: "interval", everyHours: 3 } });
    const chain = mkChain("Nightly", [[a.id]], { schedule: DAILY });
    routines.runSchedulerTick(Date.now());
    const agentRoutine = routineStore.getRoutineByAgent(a.id);
    assert.ok(agentRoutine);
    const chainRoutine = routineOfChain(chain.id);
    const next = chainRunner.listNextRuns();
    assert.deepEqual(next.map((item) => item.kind).sort(), ["agent", "chain"]);
    assert.deepEqual(next.map((item) => item.nextFireAt), [...next.map((item) => item.nextFireAt)].sort((x, y) => x - y));
    const overview = ((await get("/overview")).json as { nextRuns: Record<string, unknown>[] }).nextRuns;
    const chainEntry = overview.find((item) => item.kind === "chain");
    assert.deepEqual(chainEntry, { kind: "chain", chainId: chain.id, chainName: "Nightly", routineId: chainRoutine.id, nextFireAt: chainRoutine.nextFireAt });
    const agentEntry = overview.find((item) => item.kind === "agent");
    assert.deepEqual(agentEntry, { kind: "agent", agentId: a.id, agentName: "Alpha", routineId: agentRoutine.id, nextFireAt: agentRoutine.nextFireAt });
  });

  it("runs on time, catches up inside the window and records a missed slot outside it", () => {
    const sleeper = mkAgent("Sleeper", "paused");
    const chain = mkChain("Timed", [[sleeper.id]], { schedule: { kind: "interval", everyHours: 24 } });
    chainRunner.syncChainRoutine(chain.id);
    const routine = routineOfChain(chain.id);
    const now = Date.now();

    routineStore.advanceRoutine(routine.id, now - 30_000, null);
    const [onTime] = routines.runSchedulerTick(now);
    assert.equal(onTime?.action, "run");
    assert.equal(chainStore.listChainRuns(chain.id)[0]?.trigger, "schedule");

    const lateAt = (hoursAgo: number): void => {
      const slot = new Date(now - hoursAgo * 3_600_000);
      const schedule = { kind: "daily" as const, time: `${String(slot.getHours()).padStart(2, "0")}:${String(slot.getMinutes()).padStart(2, "0")}` };
      chainStore.updateChain(chain.id, { config: chainConfig([[sleeper.id]], { schedule }) });
      chainRunner.syncChainRoutine(chain.id, now);
      const current = routineOfChain(chain.id);
      routineStore.advanceRoutine(current.id, lastDueAtOrBefore(schedule, now, current.anchorAt), null);
    };
    lateAt(3);
    const [late] = routines.runSchedulerTick(now);
    assert.equal(late?.action, "catch-up");
    assert.equal(chainStore.listChainRuns(chain.id)[0]?.trigger, "catch-up");
    assert.match(late?.run?.note ?? "", /catch-up run/);

    const before = chainStore.listChainRuns(chain.id).length;
    lateAt(20);
    const [missed] = routines.runSchedulerTick(now);
    assert.equal(missed?.action, "missed");
    assert.equal(missed?.run?.status, "missed");
    assert.equal(chainStore.listChainRuns(chain.id).length, before);
  });

  it("settles the routine run of a chain that ends before its routine run is recorded", () => {
    const sleeper = mkAgent("Sleeper", "paused");
    const chain = mkChain("Instant", [[sleeper.id]], { schedule: DAILY });
    chainRunner.syncChainRoutine(chain.id);
    const run = routines.fireRoutine(routineOfChain(chain.id), { trigger: "schedule", dueAt: Date.now() });
    assert.equal(run.status, "attention");
    assert.equal(run.taskId, null);
    assert.match(run.summary ?? "", /Operations chain "Instant" partial: 1 skipped/);
    assert.equal(routineStore.runningRoutineRun(routineOfChain(chain.id).id), null);
  });

  it("finishes the routine run when the chain finishes later", async () => {
    const a = mkAgent("Alpha");
    const chain = mkChain("Later", [[a.id]], { schedule: DAILY });
    chainRunner.syncChainRoutine(chain.id);
    const routine = routineOfChain(chain.id);
    const fired = routines.fireRoutine(routine, { trigger: "schedule", dueAt: Date.now() });
    assert.equal(fired.status, "running");
    assert.equal(fired.taskId, null);
    const finished = await s2Until(() => {
      const current = routineStore.getRoutineRun(fired.id);
      return current && current.status !== "running" ? current : null;
    }, 20_000);
    assert.equal(finished.status, "attention");
    assert.match(finished.summary ?? "", /Operations chain "Later" partial: 1 partial/);
    assert.equal(finished.error, null);
  });

  it("records a failed routine run when the chain failed and skips fires of a busy chain", async () => {
    const bad = failingAgent("Broken");
    const chain = mkChain("Broken chain", [[bad.id]], { schedule: DAILY, onFailure: "stop" });
    chainRunner.syncChainRoutine(chain.id);
    const routine = routineOfChain(chain.id);
    const failed = routines.fireRoutine(routine, { trigger: "schedule", dueAt: Date.now() });
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /two sources expose the MCP server "dup"/);

    const a = mkAgent("Alpha");
    const busy = mkChain("Busy chain", [[a.id]], { schedule: DAILY });
    chainRunner.syncChainRoutine(busy.id);
    manualRun(a.id, "analyzing");
    chainRunner.startChainRun(busy.id, { trigger: "manual" });
    const skipped = routines.fireRoutine(routineOfChain(busy.id), { trigger: "schedule", dueAt: Date.now() });
    assert.equal(skipped.status, "skipped");
    assert.match(skipped.note ?? "", /Operations skipped this run: this chain is already running/);
    const manual = await hub.http("POST", `/delegation/routines/${routineOfChain(busy.id).id}/run`, {});
    assert.equal(manual.status, 409);
    assert.match(errorOf(manual.json), /already running/);
  });

  it("skips scheduled fires while Operations are paused", () => {
    const sleeper = mkAgent("Sleeper", "paused");
    const chain = mkChain("Held", [[sleeper.id]], { schedule: DAILY });
    chainRunner.syncChainRoutine(chain.id);
    runner.pauseAll(false);
    try {
      const skipped = routines.fireRoutine(routineOfChain(chain.id), { trigger: "schedule", dueAt: Date.now() });
      assert.equal(skipped.status, "skipped");
      assert.equal(skipped.note, "Operations skipped this run: Operations are paused");
      assert.throws(() => routines.fireRoutine(routineOfChain(chain.id), { trigger: "manual", dueAt: null }), (err: unknown) => err instanceof routines.RoutineGateError && /paused/.test(err.message));
    } finally {
      runner.resumeAll();
    }
  });
});

describe("chain activity", () => {
  it("lists the start and the end of a chain run in the timeline and filters it by agent", async () => {
    const sleeper = mkAgent("Sleeper", "paused");
    const other = mkAgent("Other");
    const chain = mkChain("Visible", [[sleeper.id]]);
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    const items = (await get("/activity")).json as { kind: string; id: string; status: string | null; title: string; refs: Record<string, string> }[];
    const chainItems = items.filter((item) => item.kind === "chain");
    assert.deepEqual(chainItems.map((item) => [item.id, item.status]).sort(), [[`${run.id}:finished`, "partial"], [run.id, "started"]].sort());
    assert.match(chainItems[0]?.title ?? "", /Chain Visible/);
    assert.equal(chainItems[0]?.refs.chainId, chain.id);
    const scoped = (await get(`/activity?agentId=${sleeper.id}`)).json as { kind: string }[];
    assert.equal(scoped.filter((item) => item.kind === "chain").length, 2);
    const unrelated = (await get(`/activity?agentId=${other.id}`)).json as { kind: string }[];
    assert.equal(unrelated.filter((item) => item.kind === "chain").length, 0);
  });
});

describe("collaboration, busy agents and stuck runs", () => {
  const MIN = 60_000;

  const askerRun = (agentId: string) => {
    const run = manualRun(agentId, "analyzing");
    const investigation = collab.createInvestigation({ rootRunId: run.id, agentId, question: "What changed?" });
    store.setRunInvestigation(run.id, investigation.id);
    return { run, investigation };
  };

  const runOf = (id: string) => store.getAgentRun(id) as NonNullable<ReturnType<typeof store.getAgentRun>>;

  it("holds the next stage until the investigation of an asker is finished and uses the complement report", async () => {
    const a = mkAgent("Asker");
    const b = mkAgent("Next");
    const { run: asker, investigation } = askerRun(a.id);
    const first = store.createReport({ agentId: a.id, runId: asker.id, title: "First report", body: "first" });
    const chain = mkChain("Collab", [[a.id], [b.id]]);
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    assert.equal(run.steps[0]?.runId, asker.id);

    store.updateAgentRun(asker.id, { status: "completed", finishedAt: Date.now(), reportId: first.id });
    chainRunner.evaluateRunningChains();
    let current = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(current.status, "running");
    assert.equal(current.steps[0]?.status, "running");
    assert.equal(current.stage, 0);
    assert.equal(store.listAgentRuns(b.id).length, 0, "the next stage started before the collaboration finished");
    assert.equal(chainRunner.chainRunView(current).steps[0]?.status, "running");

    const answers = store.createAgentRun({ agentId: a.id, revision: 1, trigger: "answers", status: "analyzing", investigationId: investigation.id });
    const item = collab.enqueue({ investigationId: investigation.id, kind: "answers", agentId: a.id, askerRunId: asker.id, answersMessageId: null, depth: 0 });
    collab.updateQueueItem(item.id, { status: "started", runId: answers.id });
    const complement = store.createReport({ agentId: a.id, runId: answers.id, title: "Final report", body: "final" });
    store.updateAgentRun(answers.id, { status: "completed", finishedAt: Date.now(), reportId: complement.id });
    chainRunner.evaluateRunningChains();
    assert.equal(store.listAgentRuns(b.id).length, 0, "an unfinished investigation must still hold the stage");

    coordinator.handleCoordinatorRun(runOf(answers.id));
    assert.notEqual(collab.getInvestigation(investigation.id)?.status, "open");
    current = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(current.steps[0]?.status, "completed");
    assert.equal(current.stage, 1);
    const next = store.listAgentRuns(b.id);
    assert.equal(next.length, 1, "the coordinator must wake the chain once the investigation closes");
    assert.equal(chainRunner.finalReportId(runOf(asker.id)), complement.id);
    const prompt = delegationStore.getTask(next[0]?.taskId ?? "")?.prompt ?? "";
    assert.match(prompt, new RegExp(`"Asker" \\(${a.id}\\): completed, report ${complement.id}`));
    await waitFinal(run.id);
  });

  it("keeps the chain run open while the last stage still has collaboration work", () => {
    const a = mkAgent("Asker");
    const { run: asker, investigation } = askerRun(a.id);
    const run = chainRunner.startChainRun(mkChain("Last", [[a.id]]).id, { trigger: "manual" });
    settle(asker.id, "completed");
    assert.equal(chainStore.getChainRun(run.id)?.status, "running");
    coordinator.stopInvestigations("stopped for the test");
    assert.equal(collab.getInvestigation(investigation.id)?.status, "partial");
    const done = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(done.status, "completed");
    assert.deepEqual(done.steps.map((item) => item.status), ["completed"]);
  });

  it("takes the status of the answers run when the continuation failed", () => {
    const a = mkAgent("Asker");
    const { run: asker, investigation } = askerRun(a.id);
    const run = chainRunner.startChainRun(mkChain("Failing tail", [[a.id]]).id, { trigger: "manual" });
    store.updateAgentRun(asker.id, { status: "completed", finishedAt: Date.now() });
    const answers = store.createAgentRun({ agentId: a.id, revision: 1, trigger: "answers", status: "failed", investigationId: investigation.id, error: "answers run failed" });
    const item = collab.enqueue({ investigationId: investigation.id, kind: "answers", agentId: a.id, askerRunId: asker.id, answersMessageId: null, depth: 0 });
    collab.updateQueueItem(item.id, { status: "done", runId: answers.id });
    collab.closeInvestigation(investigation.id, "partial", "answers run failed");
    chainRunner.evaluateRunningChains();
    const done = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(done.status, "partial");
    assert.equal(done.steps[0]?.status, "failed");
    assert.match(done.steps[0]?.note ?? "", /answers run failed/);
  });

  it("fails a step whose collaboration never finishes", () => {
    const a = mkAgent("Asker");
    const b = mkAgent("Next");
    const { run: asker } = askerRun(a.id);
    const run = chainRunner.startChainRun(mkChain("Stuck collab", [[a.id], [b.id]], { onFailure: "stop" }).id, { trigger: "manual" });
    store.updateAgentRun(asker.id, { status: "completed", finishedAt: Date.now() });
    chainRunner.evaluateChainRun(run.id, Date.now() + 10 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running");
    chainRunner.evaluateChainRun(run.id, Date.now() + 16 * MIN);
    const done = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(done.status, "failed");
    assert.match(done.steps[0]?.note ?? "", /the collaboration of the run had nothing running or queued for 15 minutes/);
    assert.equal(done.steps[1]?.status, "skipped");
  });

  for (const trigger of ["manual", "schedule", "catch-up", "source-change"] as const) {
    it(`attaches to a regular ${trigger} run`, () => {
      const a = mkAgent("Alpha");
      const existing = store.createAgentRun({ agentId: a.id, revision: 1, trigger, status: "analyzing" });
      const run = chainRunner.startChainRun(mkChain("Regular", [[a.id]]).id, { trigger: "manual" });
      assert.equal(run.steps[0]?.runId, existing.id);
      assert.match(run.steps[0]?.note ?? "", new RegExp(`attached to the run already in progress \\(${trigger}\\)`));
    });
  }

  for (const trigger of ["request", "answers", "ask", "follow-up"] as const) {
    it(`waits for a ${trigger} run and then starts its own chain run`, async () => {
      const a = mkAgent("Alpha");
      const busy = store.createAgentRun({ agentId: a.id, revision: 1, trigger, status: "analyzing" });
      const run = chainRunner.startChainRun(mkChain("Waiting", [[a.id]]).id, { trigger: "manual" });
      assert.equal(run.steps[0]?.status, "pending");
      assert.equal(run.steps[0]?.runId, null);
      assert.equal(run.steps[0]?.note, `waiting for the ${trigger} run of the agent to end`);
      chainRunner.evaluateRunningChains();
      chainRunner.evaluateRunningChains();
      assert.equal(store.listAgentRuns(a.id).length, 1, "a waiting step must not start a run");
      settle(busy.id, "completed");
      const own = store.listAgentRuns(a.id).filter((item) => item.trigger === "chain");
      assert.equal(own.length, 1);
      assert.equal(chainStore.getChainRun(run.id)?.steps[0]?.runId, own[0]?.id);
      assert.equal(chainStore.getChainRun(run.id)?.steps[0]?.note, null);
      await waitFinal(run.id);
    });
  }

  it("skips a step whose agent was paused while its chain run was queued and lets the chain continue", async () => {
    const blocker = mkAgent("Blocker");
    const p = mkAgent("Pausable");
    const q = mkAgent("Follower");
    const active = manualRun(blocker.id, "analyzing");
    const run = chainRunner.startChainRun(mkChain("Queued pause", [[p.id], [q.id]], { onFailure: "stop" }).id, { trigger: "manual" });
    assert.equal(run.steps[0]?.status, "waiting");
    store.setAgentState(p.id, "paused");
    store.updateAgentRun(active.id, { status: "completed", finishedAt: Date.now() });
    runner.startNextWaiting();
    const final = await waitFinal(run.id);
    assert.deepEqual(final.steps.map((item) => item.status), ["skipped", "partial"]);
    assert.match(final.steps[0]?.note ?? "", /paused/);
    assert.equal(final.status, "partial");
  });

  it("fails a step whose agent run stays in progress past its duration limit plus 15 minutes and goes on per onFailure", async () => {
    const a = mkAgent("Slow");
    const b = mkAgent("After");
    const stuck = manualRun(a.id, "analyzing");
    db.prepare(`UPDATE ops_agent_runs SET started_at = ? WHERE id = ?`).run(Date.now() - 16 * MIN, stuck.id);
    const fresh = chainRunner.startChainRun(mkChain("Within limit", [[a.id]]).id, { trigger: "manual" });
    assert.equal(fresh.steps[0]?.status, "running", "2 + 15 minutes have not passed yet");
    chainStore.updateChainRun(fresh.id, { status: "cancelled", finishedAt: Date.now() });
    db.prepare(`UPDATE ops_agent_runs SET started_at = ? WHERE id = ?`).run(Date.now() - 18 * MIN, stuck.id);
    const run = chainRunner.startChainRun(mkChain("Past limit", [[a.id], [b.id]], { onFailure: "continue" }).id, { trigger: "manual" });
    assert.equal(run.steps[0]?.status, "failed");
    assert.match(run.steps[0]?.note ?? "", /the agent run did not finish within 17 minutes/);
    assert.equal(run.stage, 1);
    assert.equal(store.getAgentRun(stuck.id)?.status, "analyzing");
    store.updateAgentRun(stuck.id, { status: "failed", finishedAt: Date.now() });
    runner.startNextWaiting();
    const final = await waitFinal(run.id);
    assert.equal(final.status, "partial");
  });

  it("detects stuck steps on the scheduler tick", () => {
    const a = mkAgent("Slow");
    const attached = manualRun(a.id, "analyzing");
    const run = chainRunner.startChainRun(mkChain("Ticked", [[a.id]], { onFailure: "stop" }).id, { trigger: "manual" });
    assert.equal(run.steps[0]?.status, "running");
    db.prepare(`UPDATE ops_agent_runs SET started_at = ? WHERE id = ?`).run(Date.now() - 30 * MIN, attached.id);
    routines.runSchedulerTick(Date.now());
    const done = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(done.status, "failed");
    assert.match(done.steps[0]?.note ?? "", /did not finish within 17 minutes/);
  });
});

describe("chain lifecycle", () => {
  it("returns nextRunAt with every chain record", async () => {
    const a = mkAgent("Alpha");
    const created = await post("/chains", { name: "Nightly", config: { stages: [{ agents: [a.id] }], schedule: DAILY } });
    assert.equal(created.status, 201, created.text);
    const chain = created.json as ChainRecord & { nextRunAt: number | null };
    assert.equal(chain.nextRunAt, null, "a paused chain has no next run");
    const listed = async () => ((await get("/chains")).json as (ChainRecord & { nextRunAt: number | null })[]).find((item) => item.id === chain.id);
    assert.equal((await listed())?.nextRunAt, null);

    const active = await post(`/chains/${chain.id}/state`, { state: "active" });
    const expected = routineOfChain(chain.id).nextFireAt;
    assert.ok(typeof expected === "number");
    assert.equal((active.json as { nextRunAt: number }).nextRunAt, expected);
    assert.equal((await listed())?.nextRunAt, expected);
    assert.equal(((await get(`/chains/${chain.id}`)).json as { nextRunAt: number }).nextRunAt, expected);

    const unscheduled = await hub.http("PUT", `${API}/chains/${chain.id}`, { config: { schedule: null } });
    assert.equal((unscheduled.json as { nextRunAt: number | null }).nextRunAt, null);
    assert.equal((await listed())?.nextRunAt, null);
  });

  for (const state of ["paused", "archived"] as const) {
    it(`cancels the active chain run when the chain is ${state}`, async () => {
      const a = mkAgent("Alpha");
      const b = mkAgent("Beta");
      const attached = manualRun(a.id, "analyzing");
      const chain = mkChain("Switched", [[a.id], [b.id]]);
      const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
      const keep = await post(`/chains/${chain.id}/state`, { state: "active" });
      assert.equal(keep.status, 200);
      assert.equal(chainStore.getChainRun(run.id)?.status, "running");
      const changed = await post(`/chains/${chain.id}/state`, { state });
      assert.equal(changed.status, 200, changed.text);
      const closed = chainStore.getChainRun(run.id) as ChainRunRecord;
      assert.equal(closed.status, "cancelled");
      assert.deepEqual(closed.steps.map((item) => item.status), ["cancelled", "skipped"]);
      assert.equal(closed.steps[1]?.note, `the chain was ${state}`);
      assert.equal(store.getAgentRun(attached.id)?.status, "analyzing");
      settle(attached.id, "completed");
      assert.equal(store.listAgentRuns(b.id).length, 0);
    });
  }

  it("refuses to archive an agent that belongs to a live chain and allows it once the agent is removed", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    mkChain("Weekly", [[a.id], [b.id]]);
    mkChain("Monthly", [[a.id]], {}, "paused");
    mkChain("Retired", [[b.id]], {}, "archived");
    const refused = await post(`/agents/${a.id}/state`, { state: "archived" });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json, { error: "this agent is part of chain Monthly, Weekly; remove it from the chain first", code: "in-chain" });
    assert.equal(store.getAgent(a.id)?.state, "draft");
    assert.equal((await post(`/agents/${a.id}/state`, { state: "paused" })).status, 200);

    assert.equal((await post(`/agents/${b.id}/state`, { state: "archived" })).status, 409);
    const chains = chainStore.listChains();
    for (const chain of chains) chainStore.updateChain(chain.id, { state: "archived" });
    assert.equal((await post(`/agents/${a.id}/state`, { state: "archived" })).status, 200);
    assert.equal((await post(`/agents/${b.id}/state`, { state: "archived" })).status, 200);
  });

  it("merges a partial config over the stored one and refuses unknown keys", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const created = await post("/chains", { name: "Merged", config: { description: "Keep me", stages: [{ agents: [a.id] }], schedule: DAILY, onFailure: "stop" } });
    const id = (created.json as ChainRecord).id;
    const put = (config: unknown) => hub.http("PUT", `${API}/chains/${id}`, { config });
    const configOf = async (): Promise<ChainConfig> => ((await get(`/chains/${id}`)).json as ChainRecord).config;

    assert.equal((await put({ description: "New text" })).status, 200);
    assert.deepEqual(await configOf(), { description: "New text", stages: [{ agents: [a.id] }], schedule: DAILY, onFailure: "stop" });
    assert.equal((await put({ stages: [{ agents: [a.id] }, { agents: [b.id] }] })).status, 200);
    assert.deepEqual(await configOf(), { description: "New text", stages: [{ agents: [a.id] }, { agents: [b.id] }], schedule: DAILY, onFailure: "stop" });
    assert.equal((await put({ onFailure: "continue" })).status, 200);
    assert.equal((await configOf()).onFailure, "continue");
    assert.equal((await put({ schedule: null, description: null })).status, 200);
    assert.deepEqual(await configOf(), { description: null, stages: [{ agents: [a.id] }, { agents: [b.id] }], schedule: null, onFailure: "continue" });
    assert.equal((await put({})).status, 200);
    assert.equal((await configOf()).onFailure, "continue");

    const unknown = await put({ onfailure: "stop" });
    assert.equal(unknown.status, 400);
    assert.match(errorOf(unknown.json), /config\.onfailure is not a known field/);
    assert.equal((await configOf()).onFailure, "continue");
    const invalid = await put({ stages: [{ agents: ["ghost"] }] });
    assert.equal(invalid.status, 400);
    const create = await post("/chains", { name: "Extra", config: { stages: [{ agents: [a.id] }], color: "red" } });
    assert.equal(create.status, 400);
    assert.match(errorOf(create.json), /config\.color is not a known field/);
  });
});

describe("stuck detection without false positives", () => {
  const MIN = 60_000;
  const limitsOf = (maxDurationMin: number): Partial<AgentConfig> => ({ limits: { maxTurns: 5, maxDurationMin, maxTokensPerRun: null, maxRunsPerDay: null } });
  const timing = (runId: string, startedAt: number, executedAt: number | null): void => {
    db.prepare(`UPDATE ops_agent_runs SET started_at = ?, executed_at = ? WHERE id = ?`).run(startedAt, executedAt, runId);
  };

  it("never fails a queued run and starts the clock when its analysis begins, with the limit of its own agent", () => {
    const long = mkAgent("Long", "draft", limitsOf(240));
    const short = mkAgent("Short", "draft", limitsOf(2));
    const base = Date.now();
    const running = manualRun(long.id, "analyzing");
    timing(running.id, base - 5 * MIN, base - 5 * MIN);
    const queued = manualRun(short.id, "waiting");
    timing(queued.id, base - 30 * MIN, null);
    const run = chainRunner.startChainRun(mkChain("Mixed limits", [[long.id, short.id]], { onFailure: "continue" }).id, { trigger: "manual" });
    assert.deepEqual(run.steps.map((item) => item.status), ["running", "waiting"]);

    chainRunner.evaluateChainRun(run.id, base + 18 * MIN);
    assert.deepEqual(chainStore.getChainRun(run.id)?.steps.map((item) => item.status), ["running", "waiting"], "a queued run must never count as stuck");
    chainRunner.evaluateChainRun(run.id, base + 120 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.steps[1]?.status, "waiting", "waiting stays waiting however long it queues");

    db.prepare(`UPDATE ops_agent_runs SET status = 'analyzing', executed_at = ? WHERE id = ?`).run(base + 120 * MIN, queued.id);
    chainRunner.evaluateChainRun(run.id, base + 132 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.steps[1]?.status, "running", "12 minutes into a 2 minute agent is inside the 15 minute grace");
    chainRunner.evaluateChainRun(run.id, base + 138 * MIN);
    const failed = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(failed.steps[1]?.status, "failed");
    assert.match(failed.steps[1]?.note ?? "", /did not finish within 17 minutes/);
    assert.equal(failed.steps[0]?.status, "running", "the 240 minute agent is not affected by the limit of the short one");
    assert.equal(failed.status, "running");
  });

  it("does not fail a collaboration while a run of the investigation is queued or analyzing within its own limit", () => {
    const asker = mkAgent("Asker", "draft", limitsOf(2));
    const target = mkAgent("Target", "draft", limitsOf(60));
    const base = Date.now();
    const root = manualRun(asker.id, "analyzing");
    timing(root.id, base - 3 * MIN, base - 3 * MIN);
    const investigation = collab.createInvestigation({ rootRunId: root.id, agentId: asker.id, question: "Why?" });
    store.setRunInvestigation(root.id, investigation.id);
    const run = chainRunner.startChainRun(mkChain("Long collaboration", [[asker.id]], { onFailure: "stop" }).id, { trigger: "manual" });
    store.updateAgentRun(root.id, { status: "completed", finishedAt: base });

    const request = store.createAgentRun({ agentId: target.id, revision: 1, trigger: "request", status: "analyzing", investigationId: investigation.id });
    timing(request.id, base + MIN, base + MIN);
    chainRunner.evaluateChainRun(run.id, base + 22 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running", "the asked agent may use its own 60 minutes");
    chainRunner.evaluateChainRun(run.id, base + 70 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running");

    chainRunner.evaluateChainRun(run.id, base + 80 * MIN);
    const failed = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(failed.status, "failed");
    assert.match(failed.steps[0]?.note ?? "", new RegExp(`a run of the collaboration \\(agent ${target.id}\\) did not finish within 75 minutes`));
  });

  it("treats waiting runs and queued items of the investigation as activity", () => {
    const asker = mkAgent("Asker");
    const target = mkAgent("Target");
    const base = Date.now();
    const root = manualRun(asker.id, "analyzing");
    const investigation = collab.createInvestigation({ rootRunId: root.id, agentId: asker.id, question: "Why?" });
    store.setRunInvestigation(root.id, investigation.id);
    const run = chainRunner.startChainRun(mkChain("Queued collaboration", [[asker.id]]).id, { trigger: "manual" });
    store.updateAgentRun(root.id, { status: "completed", finishedAt: base });

    const item = collab.enqueue({ investigationId: investigation.id, kind: "request", agentId: target.id, messageId: null, answersMessageId: null, depth: 1, now: base });
    chainRunner.evaluateChainRun(run.id, base + 600 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running", "a queued item keeps the collaboration alive");
    collab.updateQueueItem(item.id, { status: "failed" }, base);
    chainRunner.evaluateChainRun(run.id, base + 14 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running");

    const waiting = store.createAgentRun({ agentId: target.id, revision: 1, trigger: "request", status: "waiting", investigationId: investigation.id });
    timing(waiting.id, base - 100 * MIN, null);
    chainRunner.evaluateChainRun(run.id, base + 600 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running", "a waiting run of the investigation is not stuck");

    store.updateAgentRun(waiting.id, { status: "completed", finishedAt: base + 20 * MIN });
    chainRunner.evaluateChainRun(run.id, base + 30 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running", "15 minutes have not passed since the last activity");
    chainRunner.evaluateChainRun(run.id, base + 36 * MIN);
    const failed = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(failed.status, "partial");
    assert.equal(failed.steps[0]?.status, "failed");
    assert.match(failed.steps[0]?.note ?? "", /nothing running or queued for 15 minutes/);
  });
});

describe("chain state edge cases", () => {
  it("does not cancel an active run when an update leaves the state unchanged", async () => {
    const a = mkAgent("Alpha");
    const b = mkAgent("Beta");
    const attached = manualRun(a.id, "analyzing");
    const chain = mkChain("Edited", [[a.id], [b.id]], {}, "paused");
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    const edited = await hub.http("PUT", `${API}/chains/${chain.id}`, { config: { description: "A new description" } });
    assert.equal(edited.status, 200, edited.text);
    const renamed = await hub.http("PUT", `${API}/chains/${chain.id}`, { name: "Edited twice" });
    assert.equal(renamed.status, 200);
    assert.equal((await post(`/chains/${chain.id}/state`, { state: "paused" })).status, 200);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running");
    assert.equal(chainStore.getChain(chain.id)?.config.description, "A new description");

    chainStore.updateChain(chain.id, { state: "active" });
    assert.equal((await post(`/chains/${chain.id}/state`, { state: "active" })).status, 200);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running");
    assert.equal((await post(`/chains/${chain.id}/state`, { state: "paused" })).status, 200);
    assert.equal(chainStore.getChainRun(run.id)?.status, "cancelled");
    assert.equal(store.getAgentRun(attached.id)?.status, "analyzing");
  });

  it("refuses to re-activate an archived chain that contains archived or missing agents", async () => {
    const a = mkAgent("Retired agent");
    const b = mkAgent("Vanished agent");
    const c = mkAgent("Fine agent");
    const chain = mkChain("Old", [[a.id], [b.id, c.id]], {}, "archived");
    store.setAgentState(a.id, "archived");
    db.prepare(`DELETE FROM ops_agents WHERE id = ?`).run(b.id);
    db.prepare(`DELETE FROM ops_agent_revisions WHERE agent_id = ?`).run(b.id);
    for (const state of ["active", "paused"] as const) {
      const refused = await post(`/chains/${chain.id}/state`, { state });
      assert.equal(refused.status, 409, state);
      assert.deepEqual(refused.json, { error: `chain has archived or missing agents: Retired agent, ${b.id}`, code: "invalid-agents" });
    }
    assert.equal(chainStore.getChain(chain.id)?.state, "archived");
    assert.equal((await post(`/chains/${chain.id}/state`, { state: "archived" })).status, 200);

    store.setAgentState(a.id, "draft");
    store.createAgent("Vanished agent", agentConfig(), b.id);
    const restored = await post(`/chains/${chain.id}/state`, { state: "paused" });
    assert.equal(restored.status, 200, restored.text);
    assert.equal((restored.json as ChainRecord).state, "paused");
    store.setAgentState(c.id, "archived");
    assert.equal((await post(`/chains/${chain.id}/state`, { state: "active" })).status, 200, "only a restore from archived is checked");
  });

  it("ends a step skipped when it attached to a queued run whose agent was paused", async () => {
    const blocker = mkAgent("Blocker");
    const p = mkAgent("Pausable");
    const q = mkAgent("Follower");
    const active = manualRun(blocker.id, "analyzing");
    const queued = runner.runAgent(p.id, { trigger: "manual" }).run;
    assert.equal(queued.status, "waiting");
    const run = chainRunner.startChainRun(mkChain("Attached then paused", [[p.id], [q.id]], { onFailure: "stop" }).id, { trigger: "manual" });
    assert.equal(run.steps[0]?.runId, queued.id);
    assert.equal(run.steps[0]?.status, "waiting");
    store.setAgentState(p.id, "paused");
    store.updateAgentRun(active.id, { status: "completed", finishedAt: Date.now() });
    runner.startNextWaiting();
    assert.equal(store.getAgentRun(queued.id)?.status, "cancelled");
    const final = await waitFinal(run.id);
    assert.deepEqual(final.steps.map((item) => item.status), ["skipped", "partial"]);
    assert.match(final.steps[0]?.note ?? "", /paused/);
    assert.equal(final.status, "partial");
  });
});

describe("blocking runs and idle clock", () => {
  const MIN = 60_000;
  const timing = (runId: string, startedAt: number, executedAt: number | null): void => {
    db.prepare(`UPDATE ops_agent_runs SET started_at = ?, executed_at = ? WHERE id = ?`).run(startedAt, executedAt, runId);
  };

  for (const trigger of ["request", "answers", "ask", "follow-up"] as const) {
    it(`stops waiting for a dead ${trigger} run and lets the chain go on per onFailure`, async () => {
      const a = mkAgent("Blocked");
      const b = mkAgent("After");
      const base = Date.now();
      const dead = store.createAgentRun({ agentId: a.id, revision: 1, trigger, status: "analyzing" });
      timing(dead.id, base - 3 * MIN, base - 3 * MIN);
      const run = chainRunner.startChainRun(mkChain("Blocked chain", [[a.id], [b.id]], { onFailure: "continue" }).id, { trigger: "manual" });
      assert.equal(run.steps[0]?.status, "pending");
      chainRunner.evaluateChainRun(run.id, base + 10 * MIN);
      assert.equal(chainStore.getChainRun(run.id)?.steps[0]?.status, "pending", "inside the limit the step keeps waiting");
      chainRunner.evaluateChainRun(run.id, base + 100_000 * MIN);
      const after = chainStore.getChainRun(run.id) as ChainRunRecord;
      assert.equal(after.steps[0]?.status, "failed");
      assert.equal(after.steps[0]?.runId, null);
      assert.match(after.steps[0]?.note ?? "", new RegExp(`the ${trigger} run of the agent that blocked this step did not finish within 17 minutes`));
      assert.equal(after.stage, 1);
      assert.equal(store.getAgentRun(dead.id)?.status, "analyzing", "the dead run is left as it was");
      store.updateAgentRun(dead.id, { status: "failed", finishedAt: Date.now() });
      runner.startNextWaiting();
      const final = await waitFinal(run.id);
      assert.equal(final.status, "partial");
      assert.equal(chainStore.activeChainRun(after.chainId), null, "the chain is free to run again");
    });
  }

  it("fails the chain with onFailure stop when the blocking run is dead, and never counts a waiting blocker as stuck", () => {
    const a = mkAgent("Blocked");
    const b = mkAgent("After");
    const base = Date.now();
    const queued = store.createAgentRun({ agentId: a.id, revision: 1, trigger: "request", status: "waiting" });
    timing(queued.id, base - 500 * MIN, null);
    const run = chainRunner.startChainRun(mkChain("Stop on dead", [[a.id], [b.id]], { onFailure: "stop" }).id, { trigger: "manual" });
    chainRunner.evaluateChainRun(run.id, base + 100_000 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.steps[0]?.status, "pending", "a waiting blocker is never stuck");
    db.prepare(`UPDATE ops_agent_runs SET status = 'analyzing', executed_at = ? WHERE id = ?`).run(base, queued.id);
    chainRunner.evaluateChainRun(run.id, base + 10 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.steps[0]?.status, "pending");
    chainRunner.evaluateChainRun(run.id, base + 18 * MIN);
    const done = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(done.status, "failed");
    assert.deepEqual(done.steps.map((item) => item.status), ["failed", "skipped"]);
    assert.equal(store.listAgentRuns(b.id).length, 0);
  });

  it("counts a queue item leaving the queue and any message of the investigation as activity", () => {
    const asker = mkAgent("Asker");
    const target = mkAgent("Target");
    const base = Date.now();
    const root = manualRun(asker.id, "analyzing");
    const investigation = collab.createInvestigation({ rootRunId: root.id, agentId: asker.id, question: "Why?", now: base });
    store.setRunInvestigation(root.id, investigation.id);
    const run = chainRunner.startChainRun(mkChain("Idle clock", [[asker.id]]).id, { trigger: "manual" });
    store.updateAgentRun(root.id, { status: "completed", finishedAt: base });

    const item = collab.enqueue({ investigationId: investigation.id, kind: "request", agentId: target.id, messageId: null, answersMessageId: null, depth: 1, now: base });
    chainRunner.evaluateChainRun(run.id, base + 100 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running", "queued for 100 minutes is still activity");
    collab.updateQueueItem(item.id, { status: "failed" }, base + 100 * MIN);
    chainRunner.evaluateChainRun(run.id, base + 101 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running", "the item left the queue one minute ago");
    chainRunner.evaluateChainRun(run.id, base + 114 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running");

    const message = collab.createMessage({ investigationId: investigation.id, runId: root.id, fromAgent: asker.id, toAgent: target.id, kind: "request", body: "Hello", status: "pending", now: base + 110 * MIN });
    assert.ok(message.id);
    chainRunner.evaluateChainRun(run.id, base + 124 * MIN);
    assert.equal(chainStore.getChainRun(run.id)?.status, "running", "a message created 14 minutes ago is activity");
    chainRunner.evaluateChainRun(run.id, base + 126 * MIN);
    const done = chainStore.getChainRun(run.id) as ChainRunRecord;
    assert.equal(done.status, "partial");
    assert.match(done.steps[0]?.note ?? "", /nothing running or queued for 15 minutes/);
  });
});
