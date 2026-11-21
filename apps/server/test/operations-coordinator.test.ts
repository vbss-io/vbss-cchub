import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures, freePort } from "./helpers.js";
import { s1Request, s1Sandbox } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { Server } from "node:http";
import type { AgentConfig, AgentRunRecord, InvestigationRecord } from "../src/operations/types.js";

const port = await freePort();
const box = s1Sandbox("cch-ops-coordinator-", {
  HUB_DELEGATION: "1",
  HUB_PORT: String(port),
  HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([join(fixtures, "operations", "fake-collab-claude.mjs")]),
});

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const collab = await import("../src/operations/collab-store.js");
const coordinator = await import("../src/operations/coordinator.js");
const runner = await import("../src/operations/runner.js");
const activity = await import("../src/operations/activity.js");
const collect = await import("../src/operations/collect-store.js");
const actions = await import("../src/operations/hub-actions.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const base = `http://127.0.0.1:${port}`;
const OPS = "/delegation/operations";
let server: Server;

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Look into alpha",
  expectedOutcomes: [],
  projects: ["alpha"],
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

const agent = (name: string, extra: Partial<AgentConfig> = {}, state: "draft" | "active" = "draft") => store.createAgent(name, config(extra), undefined, state);

const idle = (): Promise<boolean> =>
  s2Until(() => (store.listActiveAgentRuns().length === 0 && collab.listQueue(["queued", "started"]).length === 0 ? true : null), 30_000);

const settled = (id: string): Promise<InvestigationRecord> =>
  s2Until(() => {
    const investigation = collab.getInvestigation(id);
    return investigation && investigation.status !== "open" && store.listActiveAgentRuns().length === 0 ? investigation : null;
  }, 30_000);

const finalRun = (id: string): Promise<AgentRunRecord> =>
  s2Until(() => {
    const run = store.getAgentRun(id);
    return run && !["waiting", "analyzing"].includes(run.status) && run.taskId && !launch.isTaskActive(run.taskId) ? run : null;
  }, 30_000);

const runsOf = (agentId: string): AgentRunRecord[] => store.listAgentRuns(agentId).reverse();
const gatePath = (): string => join(box.tmp, `gate-${randomUUID()}`);
const release = (gate: string): void => writeFileSync(gate, "go");
const taskStart = (run: AgentRunRecord | null | undefined): number => delegation.getTaskDetail(run?.taskId ?? "")?.runs.at(-1)?.startedAt ?? Number.NaN;
const promptOf = (run: AgentRunRecord | undefined): string => delegation.getTask(run?.taskId ?? "")?.prompt ?? "";

before(async () => {
  actions.useOpsNotifier({ status: async () => ({ supported: false, appId: "test", toastsEnabled: null, appEnabled: null, registered: null, error: null }), show: async () => ({ ok: true, via: null, reason: null }) });
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use(OPS, operationsRouter());
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(port, "127.0.0.1", () => resolve(listening));
  });
});

after(async () => {
  await idle().catch(() => true);
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(async () => {
  await idle();
  db.exec(
    `DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_projects; DELETE FROM ops_settings; DELETE FROM ops_investigations; DELETE FROM ops_messages; DELETE FROM ops_queue; DELETE FROM ops_decisions; DELETE FROM ops_sources; DELETE FROM ops_collection_runs;`,
  );
  delegation.updateSettings({ features: { operations: true, delegated: true } });
  store.upsertProject("alpha", "Alpha");
});

describe("collaboration chain", () => {
  it("runs the asked agent after the asker finishes, then continues the asker with the answer", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief", { permissions: { level: "read", consults: [helper.id] } });
    store.updateAgent(chief.id, { config: config({ permissions: { level: "read", consults: [helper.id] }, instructions: `FAKE_ASK=${helper.id}` }) });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const first = await finalRun(run.id);
    assert.equal(first.status, "completed", first.error ?? "");
    assert.notEqual(first.investigationId, null);
    const investigation = await settled(first.investigationId as string);
    assert.equal(investigation.status, "answered");
    assert.equal(investigation.requests, 1);
    assert.equal(investigation.depth, 1);
    assert.equal(investigation.rootRunId, run.id);
    const [helperRun] = runsOf(helper.id);
    assert.equal(helperRun?.trigger, "request");
    assert.equal(helperRun?.status, "completed");
    assert.equal(helperRun?.investigationId, investigation.id);
    assert.equal(helperRun?.question, `Chief asks ${helper.id}`);
    assert.match(promptOf(helperRun), /## Request from another agent/);
    assert.match(promptOf(helperRun), /Investigation question: Chief asks/);
    assert.match(promptOf(helperRun), /Asker report "Chief plain"/);
    const chiefRuns = runsOf(chief.id);
    assert.deepEqual(chiefRuns.map((item) => item.trigger), ["manual", "answers"]);
    const continuation = chiefRuns[1] as AgentRunRecord;
    assert.equal(continuation.status, "completed");
    assert.equal(continuation.parentReportId, first.reportId);
    assert.match(promptOf(continuation), /## Answers to your requests/);
    assert.match(promptOf(continuation), new RegExp(`<answer agent="Helper" agent-id="${helper.id}" status="answered">`));
    assert.match(promptOf(continuation), /Helper request/);
    assert.match(store.getReport(continuation.reportId as string)?.body ?? "", /answers <answer agent="Helper"/);
    const messages = collab.listMessages(investigation.id);
    assert.deepEqual(messages.map((message) => message.kind), ["request", "answer", "resolution"]);
    assert.equal(messages[0]?.status, "answered");
    assert.equal(messages[1]?.fromAgent, helper.id);
    assert.equal(messages[1]?.toAgent, chief.id);
    assert.equal(messages[1]?.replyTo, messages[0]?.id);
    for (const item of [first, helperRun as AgentRunRecord, continuation]) {
      const report = store.getReport(item.reportId as string);
      assert.match(report?.body ?? "", /token seen \[redacted\]/);
      assert.doesNotMatch(JSON.stringify(delegation.listTaskEvents(item.taskId as string)), /token seen [A-Za-z0-9_-]{43}/);
    }
    const hashes = db.prepare(`SELECT token_hash FROM ops_agent_runs WHERE token_hash IS NOT NULL`).all();
    assert.deepEqual(hashes, []);
    const chiefStats = (await s1Request(base, "GET", `${OPS}/agents/${chief.id}/stats`)).json as { talkedWith: unknown };
    assert.deepEqual(chiefStats.talkedWith, [{ agentId: helper.id, asked: 1, answered: 0 }]);
    const helperStats = (await s1Request(base, "GET", `${OPS}/agents/${helper.id}/stats`)).json as { talkedWith: unknown };
    assert.deepEqual(helperStats.talkedWith, [{ agentId: chief.id, asked: 0, answered: 1 }]);
    const timeline = (await s1Request(base, "GET", `${OPS}/activity?agentId=${chief.id}&limit=20`)).json as { kind: string; at: number; investigationId: string | null }[];
    assert.ok(timeline.some((item) => item.kind === "run"));
    assert.ok(timeline.some((item) => item.kind === "message" && item.investigationId === investigation.id));
    for (let index = 1; index < timeline.length; index += 1) assert.ok((timeline[index - 1] as { at: number }).at >= (timeline[index] as { at: number }).at);
    assert.equal((await s1Request(base, "GET", `${OPS}/activity?limit=0`)).status, 400);
  });

  it("goes two levels deep, blocks cycles and refuses a third level", async () => {
    const deepest = agent("Deepest");
    const leaf = agent("Leaf");
    const middle = agent("Middle");
    const chief = agent("Chief");
    store.updateAgent(leaf.id, { config: config({ permissions: { level: "read", consults: [deepest.id] }, instructions: `FAKE_ASK=${deepest.id}` }) });
    store.updateAgent(middle.id, { config: config({ permissions: { level: "read", consults: [chief.id, leaf.id] }, instructions: `FAKE_ASK=${chief.id},${leaf.id}` }) });
    store.updateAgent(chief.id, { config: config({ permissions: { level: "read", consults: [middle.id] }, instructions: `FAKE_ASK=${middle.id}` }) });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const first = await finalRun(run.id);
    const investigation = await settled(first.investigationId as string);
    assert.equal(investigation.status, "answered");
    assert.equal(investigation.depth, 2);
    assert.equal(investigation.requests, 2);
    const middleRuns = runsOf(middle.id);
    assert.deepEqual(middleRuns.map((item) => item.trigger), ["request", "answers"]);
    assert.match(store.getReport(middleRuns[0]?.reportId as string)?.body ?? "", /ops_ask: ERROR the Hub refused the call \(409\): agent .* is already part of this investigation/);
    const leafRuns = runsOf(leaf.id);
    assert.deepEqual(leafRuns.map((item) => item.trigger), ["request"]);
    assert.match(store.getReport(leafRuns[0]?.reportId as string)?.body ?? "", /maximum depth of 2/);
    assert.deepEqual(runsOf(deepest.id), []);
    assert.deepEqual(runsOf(chief.id).map((item) => item.trigger), ["manual", "answers"]);
    assert.match(promptOf(runsOf(chief.id)[1]), /agent="Middle"/);
    const kinds = collab.listMessages(investigation.id).map((message) => `${message.kind}:${message.fromAgent === chief.id ? "chief" : message.fromAgent === middle.id ? "middle" : message.fromAgent === leaf.id ? "leaf" : "?"}`);
    assert.deepEqual(kinds, ["request:chief", "request:middle", "answer:leaf", "answer:middle", "resolution:chief"]);
  });

  it("opens an investigation with two agents and closes it after both answers", async () => {
    const one = agent("One");
    const two = agent("Two");
    const chief = agent("Chief");
    store.updateAgent(chief.id, { config: config({ permissions: { level: "hub-actions", consults: [one.id, two.id] }, instructions: `FAKE_OPEN=${one.id},${two.id}` }) });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const first = await finalRun(run.id);
    const investigation = await settled(first.investigationId as string);
    assert.equal(investigation.status, "answered");
    assert.equal(investigation.question, "Chief investigates");
    assert.equal(runsOf(one.id)[0]?.trigger, "request");
    assert.equal(runsOf(two.id)[0]?.trigger, "request");
    const continuation = runsOf(chief.id)[1];
    assert.match(promptOf(continuation), /agent="One"[\s\S]*agent="Two"/);
  });
});

describe("limits", () => {
  it("stops spending once the children used the investigation token budget", async () => {
    const heavy = agent("Heavy");
    const light = agent("Light");
    const chief = agent("Chief");
    store.updateAgent(heavy.id, { config: config({ instructions: "FAKE_TOKENS=500" }) });
    store.updateAgent(chief.id, {
      config: config({ limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: 100, maxRunsPerDay: null }, permissions: { level: "read", consults: [heavy.id, light.id] }, instructions: `FAKE_ASK=${heavy.id},${light.id}` }),
    });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const first = await finalRun(run.id);
    const investigation = await settled(first.investigationId as string);
    assert.equal(investigation.status, "partial");
    assert.match(investigation.reason ?? "", /used 500 of its 100 tokens/);
    assert.equal(runsOf(heavy.id)[0]?.countedTokens, 500);
    assert.deepEqual(runsOf(light.id), []);
    assert.deepEqual(runsOf(chief.id).map((item) => item.trigger), ["manual"]);
    const requests = collab.listMessages(investigation.id).filter((message) => message.kind === "request");
    assert.deepEqual(requests.map((message) => message.status), ["answered", "limited"]);
  });

  it("marks the investigation partial when the global daily run limit refuses the continuation", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief");
    store.updateAgent(chief.id, { config: config({ permissions: { level: "read", consults: [helper.id] }, instructions: `FAKE_ASK=${helper.id}` }) });
    store.setGlobalLimits({ maxRunsPerDay: 2, maxTokensPerDay: null });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const first = await finalRun(run.id);
    const investigation = await settled(first.investigationId as string);
    assert.equal(investigation.status, "partial");
    assert.match(investigation.reason ?? "", /global limit of 2 runs per day/);
    assert.deepEqual(runsOf(chief.id).map((item) => [item.trigger, item.status]), [
      ["manual", "completed"],
      ["answers", "cancelled"],
    ]);
  });

  it("lets a refused child fail the request and still continues the asker", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief");
    store.updateAgent(chief.id, { config: config({ permissions: { level: "read", consults: [helper.id] }, instructions: `FAKE_ASK=${helper.id}\nFAKE_SLEEP=600` }) });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    await s2Until(() => (store.getAgentRun(run.id)?.investigationId ? true : null), 15_000);
    store.setAgentState(helper.id, "archived");
    const first = await finalRun(run.id);
    const investigation = await settled(first.investigationId as string);
    assert.equal(investigation.status, "partial");
    assert.equal(investigation.reason, coordinator.UNANSWERED_REASON);
    assert.deepEqual(runsOf(helper.id), []);
    const request = collab.listMessages(investigation.id)[0];
    assert.equal(request?.status, "failed");
    assert.match(request?.error ?? "", /archived/);
    assert.match(promptOf(runsOf(chief.id)[1]), /status="failed"[\s\S]*No answer: the agent is archived/);
  });
});

describe("stopping the chain", () => {
  it("pause-all closes open investigations and the asking run dispatches nothing", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief");
    store.updateAgent(chief.id, { config: config({ permissions: { level: "read", consults: [helper.id] }, instructions: `FAKE_ASK=${helper.id}\nFAKE_SLEEP=600` }) });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const investigationId = await s2Until(() => store.getAgentRun(run.id)?.investigationId ?? null, 15_000);
    const paused = await s1Request(base, "POST", `${OPS}/pause-all`, { cancelActive: false });
    assert.equal(paused.status, 200);
    assert.equal(collab.getInvestigation(investigationId)?.status, "partial");
    assert.equal(collab.getInvestigation(investigationId)?.reason, coordinator.PAUSED_REASON);
    const first = await finalRun(run.id);
    assert.equal(first.status, "completed");
    await idle();
    assert.deepEqual(runsOf(helper.id), []);
    assert.equal(collab.listMessages(investigationId)[0]?.status, "failed");
    await s1Request(base, "POST", `${OPS}/resume`, {});
  });

  it("turning the plugin off stops the queued chain", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief");
    store.updateAgent(chief.id, { config: config({ permissions: { level: "read", consults: [helper.id] }, instructions: `FAKE_ASK=${helper.id}\nFAKE_SLEEP=600` }) });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const investigationId = await s2Until(() => store.getAgentRun(run.id)?.investigationId ?? null, 15_000);
    delegation.updateSettings({ features: { operations: false, delegated: true } });
    await finalRun(run.id);
    const investigation = await settled(investigationId);
    assert.equal(investigation.status, "partial");
    assert.match(investigation.reason ?? "", /plugin is off/);
    assert.deepEqual(runsOf(helper.id), []);
    assert.equal(collab.listQueue(["failed"]).length, 1);
  });

  it("waits for the global slot while another operations run is active", async () => {
    const chiefGate = gatePath();
    const busyGate = gatePath();
    const helper = agent("Helper");
    const busy = agent("Busy");
    store.updateAgent(busy.id, { config: config({ instructions: `FAKE_WAIT=${busyGate}` }) });
    const chief = agent("Chief");
    store.updateAgent(chief.id, { config: config({ permissions: { level: "read", consults: [helper.id] }, instructions: `FAKE_ASK=${helper.id}\nFAKE_WAIT=${chiefGate}` }) });
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    await s2Until(() => (store.getAgentRun(run.id)?.investigationId ? true : null), 15_000);
    const other = runner.runAgent(busy.id, { trigger: "manual" }).run;
    assert.equal(other.status, "waiting");
    assert.equal(launch.isTaskActive(other.taskId as string), false);
    assert.equal(delegation.getTask(other.taskId as string)?.status, "pending");
    release(chiefGate);
    await finalRun(run.id);
    await s2Until(() => (store.getAgentRun(other.id)?.status === "analyzing" && collab.listQueue(["queued"]).length === 1 ? true : null), 15_000);
    assert.deepEqual(runsOf(helper.id), []);
    assert.equal(coordinator.pumpQueue(), null);
    assert.deepEqual(runsOf(helper.id), []);
    assert.equal(collab.listQueue(["queued"]).length, 1);
    release(busyGate);
    const otherDone = await finalRun(other.id);
    assert.equal(otherDone.status, "completed");
    const investigation = await settled(store.getAgentRun(run.id)?.investigationId as string);
    assert.equal(investigation.status, "answered");
    const helperRun = runsOf(helper.id)[0] as AgentRunRecord;
    assert.ok(helperRun.startedAt >= (otherDone.finishedAt ?? Number.POSITIVE_INFINITY));
    assert.ok(taskStart(otherDone) >= (store.getAgentRun(run.id)?.finishedAt ?? Number.POSITIVE_INFINITY));
  });
});

describe("global slot", () => {
  it("queues a manual Run now with 202 and status waiting while another run is active", async () => {
    const gate = gatePath();
    const blocker = agent("Blocker", { instructions: `FAKE_WAIT=${gate}` });
    const queued = agent("Queued");
    const first = await s1Request(base, "POST", `${OPS}/agents/${blocker.id}/run`, {});
    assert.equal(first.status, 202);
    assert.equal((first.json as { queued: boolean; run: { status: string } }).queued, false);
    assert.equal((first.json as { run: { status: string } }).run.status, "analyzing");
    const second = await s1Request(base, "POST", `${OPS}/agents/${queued.id}/run`, {});
    assert.equal(second.status, 202);
    const body = second.json as { queued: boolean; run: { id: string; status: string } };
    assert.equal(body.queued, true);
    assert.equal(body.run.status, "waiting");
    assert.equal(store.getAgentRun(body.run.id)?.status, "waiting");
    const again = await s1Request(base, "POST", `${OPS}/agents/${queued.id}/run`, {});
    assert.equal(again.status, 409);
    assert.equal((again.json as { code: string }).code, "busy");
    release(gate);
    const blockerRun = await finalRun((first.json as { run: { id: string } }).run.id);
    const queuedRun = await finalRun(body.run.id);
    assert.equal(queuedRun.status, "completed");
    assert.ok(taskStart(queuedRun) >= (blockerRun.finishedAt ?? Number.POSITIVE_INFINITY));
  });

  it("runs every trigger one at a time in arrival order", async () => {
    const gate = gatePath();
    const blocker = agent("Blocker", { instructions: `FAKE_WAIT=${gate}` }, "active");
    const scheduled = agent("Scheduled", {}, "active");
    const changed = agent("Changed", {}, "active");
    const asked = agent("Asked");
    const followed = agent("Followed");
    const requested = agent("Requested");
    const answered = agent("Answered");
    const report = store.createReport({ agentId: followed.id, title: "Earlier", body: "earlier body" });
    const head = runner.runAgent(blocker.id, { trigger: "manual" }).run;
    assert.equal(head.status, "analyzing");
    const queue = [
      runner.runAgent(scheduled.id, { trigger: "schedule" }).run,
      runner.runAgent(changed.id, { trigger: "source-change", context: ["changed"] }).run,
      runner.askAgent(asked.id, "How is alpha?", "alpha").run,
      runner.followUpReport(report.id, "Go deeper").run,
      runner.runAgent(requested.id, { trigger: "request", request: { kind: "request", question: "Q?", asker: { id: blocker.id, name: "Blocker" }, context: "ctx", project: null } }).run,
      runner.runAgent(answered.id, { trigger: "answers", request: { kind: "answers", question: "Q?", report: null, answers: [] } }).run,
    ];
    assert.deepEqual(queue.map((run) => run.status), ["waiting", "waiting", "waiting", "waiting", "waiting", "waiting"]);
    assert.deepEqual(store.listActiveAgentRuns().filter((run) => run.status === "analyzing").map((run) => run.id), [head.id]);
    let maxAnalyzing = 0;
    const sampler = setInterval(() => {
      maxAnalyzing = Math.max(maxAnalyzing, store.listActiveAgentRuns().filter((run) => run.status === "analyzing").length);
    }, 5);
    release(gate);
    try {
      const done = [await finalRun(head.id)];
      for (const run of queue) done.push(await finalRun(run.id));
      assert.deepEqual(done.map((run) => run.status), ["completed", "completed", "completed", "completed", "completed", "completed", "completed"]);
      for (let index = 1; index < done.length; index += 1) assert.ok(taskStart(done[index]) >= (done[index - 1]?.finishedAt ?? Number.POSITIVE_INFINITY), `run ${index} started before run ${index - 1} finished`);
    } finally {
      clearInterval(sampler);
    }
    assert.equal(maxAnalyzing, 1);
  });

  it("cancels queued runs when Operations are paused", async () => {
    const gate = gatePath();
    const blocker = agent("Blocker", { instructions: `FAKE_WAIT=${gate}` });
    const queued = agent("Queued");
    const head = runner.runAgent(blocker.id, { trigger: "manual" }).run;
    const { run, task } = runner.runAgent(queued.id, { trigger: "manual" });
    assert.equal(run.status, "waiting");
    const paused = await s1Request(base, "POST", `${OPS}/pause-all`, { cancelActive: false });
    assert.equal(paused.status, 200);
    assert.equal((paused.json as { cancelled: number }).cancelled, 1);
    const cancelled = store.getAgentRun(run.id) as AgentRunRecord;
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.stopReason, "paused");
    await s2Until(() => (delegation.getTask(task.id)?.status === "failed" ? true : null), 5000);
    assert.equal(launch.isTaskActive(task.id), false);
    release(gate);
    assert.equal((await finalRun(head.id)).status, "completed");
    assert.equal(store.getAgentRun(run.id)?.status, "cancelled");
    await s1Request(base, "POST", `${OPS}/resume`, {});
  });

  it("fails queued runs and their pending tasks on restart recovery", async () => {
    const owner = agent("Owner");
    const waiting = store.createAgentRun({ agentId: owner.id, revision: 1, trigger: "manual", status: "waiting" });
    const task = launch.createInternalTask({ title: "Operations: Owner", prompt: "p", workspace: "operations", cwd: box.root, addDirs: [], runner: "claude", createdBy: `ops:${owner.id}:1:${waiting.id}` });
    store.updateAgentRun(waiting.id, { taskId: task.id });
    assert.equal(runner.recoverOperationsRuns(), 1);
    assert.equal(store.getAgentRun(waiting.id)?.status, "failed");
    await s2Until(() => (delegation.getTask(task.id)?.status === "failed" ? true : null), 5000);
    assert.match(delegation.getTaskDetail(task.id)?.runs[0]?.error ?? "", /restarted while the run was queued/);
  });
});

describe("restart recovery", () => {
  function seedAsked(chiefId: string, helperId: string): { root: AgentRunRecord; investigation: InvestigationRecord; requestId: string } {
    const root = store.createAgentRun({ agentId: chiefId, revision: store.getAgent(chiefId)?.currentRevision ?? 1, trigger: "manual", status: "analyzing" });
    const result = coordinator.requestHelp(root, store.getAgent(chiefId)?.config as AgentConfig, { agentId: helperId, question: "Recovered question?", projectId: null });
    const report = store.createReport({ agentId: chiefId, runId: root.id, title: "Chief before restart", body: "before" });
    store.updateAgentRun(root.id, { status: "completed", reportId: report.id, finishedAt: Date.now() });
    return { root: store.getAgentRun(root.id) as AgentRunRecord, investigation: collab.getInvestigation(result.investigationId) as InvestigationRecord, requestId: result.requestId };
  }

  it("resumes requests that were recorded but never dispatched", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief", { permissions: { level: "read", consults: [helper.id] } });
    const { investigation } = seedAsked(chief.id, helper.id);
    assert.equal(runner.recoverOperationsRuns(), 0);
    const done = await settled(investigation.id);
    assert.equal(done.status, "answered");
    assert.deepEqual(runsOf(helper.id).map((item) => item.trigger), ["request"]);
    assert.match(promptOf(runsOf(chief.id)[1]), /Recovered question\?/);
  });

  it("fails the request of a child that died with the hub and continues the asker", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief", { permissions: { level: "read", consults: [helper.id] } });
    const { investigation, requestId } = seedAsked(chief.id, helper.id);
    const child = store.createAgentRun({ agentId: helper.id, revision: 1, trigger: "request", status: "analyzing", investigationId: investigation.id });
    const item = collab.enqueue({ investigationId: investigation.id, kind: "request", agentId: helper.id, messageId: requestId, answersMessageId: requestId, depth: 1 });
    collab.updateQueueItem(item.id, { status: "started", runId: child.id });
    collab.setMessageStatus(requestId, "running");
    assert.equal(runner.recoverOperationsRuns(), 1);
    assert.equal(store.getAgentRun(child.id)?.status, "failed");
    const done = await settled(investigation.id);
    assert.equal(done.status, "partial");
    assert.equal(collab.getMessage(requestId)?.status, "failed");
    assert.match(collab.getMessage(requestId)?.error ?? "", /hub restarted/);
    assert.deepEqual(runsOf(chief.id).map((run) => run.trigger), ["manual", "answers"]);
  });

  it("settles started items whose run already ended and drops items whose run is gone", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief", { permissions: { level: "read", consults: [helper.id] } });
    const { investigation, requestId } = seedAsked(chief.id, helper.id);
    collab.setMessageStatus(requestId, "running");
    const lost = collab.enqueue({ investigationId: investigation.id, kind: "request", agentId: helper.id, messageId: null, answersMessageId: null, depth: 1 });
    collab.updateQueueItem(lost.id, { status: "started", runId: null });
    const child = store.createAgentRun({ agentId: helper.id, revision: 1, trigger: "request", status: "failed", investigationId: investigation.id });
    const item = collab.enqueue({ investigationId: investigation.id, kind: "request", agentId: helper.id, messageId: requestId, answersMessageId: requestId, depth: 1 });
    collab.updateQueueItem(item.id, { status: "started", runId: child.id });
    assert.equal(coordinator.recoverCoordinator(), 2);
    assert.equal(collab.getQueueItem(lost.id)?.status, "failed");
    assert.equal(collab.getQueueItem(item.id)?.status, "done");
    const done = await settled(investigation.id);
    assert.equal(done.status, "partial");
  });

  it("closes the investigation when the root run failed before dispatching", async () => {
    const helper = agent("Helper");
    const chief = agent("Chief", { permissions: { level: "read", consults: [helper.id] } });
    const root = store.createAgentRun({ agentId: chief.id, revision: 1, trigger: "manual", status: "analyzing" });
    const { investigationId, requestId } = coordinator.requestHelp(root, store.getAgent(chief.id)?.config as AgentConfig, { agentId: helper.id, question: "Q?", projectId: null });
    const failed = store.updateAgentRun(root.id, { status: "failed", error: "boom", finishedAt: Date.now() });
    coordinator.handleCoordinatorRun(failed);
    assert.equal(collab.getMessage(requestId)?.status, "failed");
    assert.equal(collab.getInvestigation(investigationId)?.status, "partial");
    assert.equal(collab.getInvestigation(investigationId)?.reason, "boom");
    coordinator.handleCoordinatorRun(store.createAgentRun({ agentId: chief.id, revision: 1, trigger: "manual", status: "completed" }));
  });

  it("fails queued items of closed investigations instead of running them", () => {
    const helper = agent("Helper");
    const chief = agent("Chief", { permissions: { level: "read", consults: [helper.id] } });
    const { investigation, requestId } = seedAsked(chief.id, helper.id);
    collab.closeInvestigation(investigation.id, "closed", "closed by test");
    const item = collab.enqueue({ investigationId: investigation.id, kind: "request", agentId: helper.id, messageId: requestId, answersMessageId: requestId, depth: 1 });
    const orphan = collab.enqueue({ investigationId: investigation.id, kind: "answers", agentId: chief.id, askerRunId: null, answersMessageId: null, depth: 0 });
    assert.equal(coordinator.pumpQueue(), null);
    assert.equal(collab.getQueueItem(item.id)?.status, "failed");
    assert.equal(collab.getQueueItem(orphan.id)?.status, "failed");
    assert.equal(collab.getMessage(requestId)?.status, "failed");
    assert.equal(coordinator.stopInvestigations("nothing open"), 0);
  });
});

describe("activity", () => {
  it("filters the timeline by project across collections, decisions, notifications and proposals", async () => {
    const watcher = agent("Watcher");
    const outsider = agent("Outsider", { projects: ["beta"] });
    store.upsertProject("beta", "Beta");
    const source = store.createSource({ name: "Alpha source", kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "alpha-source", command: "node", args: [], env: {}, envFile: null }, mode: "collect" }).id;
    const now = Date.now();
    collect.insertCollectionRun({ sourceId: source, startedAt: now - 5000, finishedAt: now - 4000, status: "failed", snapshotId: null, error: "down", changes: null });
    actions.createAgentDecision({ agentId: watcher.id, runId: "r", question: "Alpha decision?", options: [], projects: ["alpha"], owner: null, due: null, now: now - 3000 });
    actions.createAgentDecision({ agentId: outsider.id, runId: "r", question: "Beta decision?", options: [], projects: ["beta"], owner: null, due: null, now: now - 3000 });
    const note = await actions.createNotification({ agentId: watcher.id, runId: null, title: "Alpha note", body: "b", severity: "info", now: now - 2000 }).delivery;
    assert.equal(note.desktop, "skipped");
    actions.createProposal({ agentId: outsider.id, runId: null, workspace: "pilot", repo: null, title: "Beta proposal", prompt: "p", now: now - 1000 });
    const alpha = activity.listActivity({ projectId: "alpha" });
    assert.deepEqual(alpha.map((item) => item.kind), ["notification", "decision", "collection"]);
    assert.match(alpha[2]?.title ?? "", /Collection of Alpha source - down/);
    assert.equal(alpha[0]?.status, "unread");
    const outsiderOnly = activity.listActivity({ agentId: outsider.id, projectId: "beta", limit: 10 });
    assert.deepEqual(outsiderOnly.map((item) => item.kind), ["proposal", "decision"]);
    assert.equal(activity.listActivity({ limit: 2 }).length, 2);
    assert.deepEqual(activity.listActivity({ agentId: watcher.id }).map((item) => item.kind), ["notification", "decision"]);
  });

  it("matches a source that names its project by slug", () => {
    store.upsertProject("gamma-id", "Gamma", "gamma-site");
    const source = store.createSource({ name: "Gamma source", kind: "mcp", projects: [" Gamma-Site "], config: { kind: "mcp", serverName: "gamma-source", command: "node", args: [], env: {}, envFile: null }, mode: "collect" }).id;
    const now = Date.now();
    collect.insertCollectionRun({ sourceId: source, startedAt: now - 5000, finishedAt: now - 4000, status: "failed", snapshotId: null, error: "down", changes: null });
    assert.deepEqual(activity.listActivity({ projectId: "gamma-id" }).map((item) => item.kind), ["collection"]);
    assert.deepEqual(activity.listActivity({ projectId: "other" }).map((item) => item.kind), []);
  });
});
