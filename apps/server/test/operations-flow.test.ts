import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, ChainConfig } from "../src/operations/types.js";
import type { OpsFlow } from "../src/operations/flow.js";

const box = s1Sandbox("cch-ops-flow-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const chains = await import("../src/operations/chain-store.js");
const collab = await import("../src/operations/collab-store.js");
const deferred = await import("../src/operations/deferred-store.js");
const actions = await import("../src/operations/hub-actions.js");
const memory = await import("../src/operations/agent-memory.js");
const routineStore = await import("../src/routine-store.js");
const chainRunner = await import("../src/operations/chain-runner.js");
const runner = await import("../src/operations/runner.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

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
  schedule: null,
  instructions: "",
  ...extra,
});

const chainConfig = (stages: string[][], extra: Partial<ChainConfig> = {}): ChainConfig => ({ description: null, stages: stages.map((agents) => ({ agents })), schedule: null, onFailure: "continue", ...extra });

const flow = async (): Promise<OpsFlow> => {
  const res = await s1Request(web.base, "GET", "/ops/flow");
  assert.equal(res.status, 200, res.text);
  return res.json as OpsFlow;
};

const request = (from: string, to: string, status: "pending" | "queued" | "running" | "answered" | "failed", now: number) => {
  const investigation = collab.createInvestigation({ rootRunId: "run", agentId: from, question: "q", now });
  return collab.createMessage({ investigationId: investigation.id, runId: null, fromAgent: from, toAgent: to, kind: "request", body: "How is it?", status, now });
};

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
  });
  const app = express();
  app.use(express.json());
  app.use("/ops", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(
    `DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_chains; DELETE FROM ops_chain_runs;
     DELETE FROM ops_messages; DELETE FROM ops_investigations; DELETE FROM ops_deferred_questions; DELETE FROM ops_notifications; DELETE FROM ops_proposals; DELETE FROM ops_decisions; DELETE FROM ops_agent_notes;`,
  );
  for (const routine of routineStore.listRoutines()) routineStore.deleteRoutine(routine.id);
});

describe("GET /flow", () => {
  it("is empty on a fresh hub", async () => {
    assert.deepEqual(await flow(), { agents: [], sources: [], chains: [], conversations: [], attention: { openDecisions: 0, criticalAlerts: 0, pendingProposals: 0, followUpsDue: 0, breaches: { warning: 0, critical: 0 } } });
  });

  it("describes agents, sources and chains and leaves out the archived ones", async () => {
    const source = store.createSource({ name: "Files", kind: "path", projects: [], config: { kind: "path", path: box.root }, mode: "investigation" });
    const old = store.createSource({ name: "Old files", kind: "path", projects: [], config: { kind: "path", path: box.root }, mode: "investigation" });
    store.archiveSource(old.id);
    const gone = store.createAgent("Gone", config(), undefined, "archived");
    const a = store.createAgent("Alpha", config({ area: "Finance", projects: ["p1"], sources: [source.id, old.id], schedule: { kind: "daily", time: "09:00" } }), undefined, "active");
    const b = store.createAgent("Beta", config({ permissions: { level: "hub-actions", consults: [a.id, gone.id] }, memory: { mode: "notes", maxNotes: 20, ttlDays: 30 } }), undefined, "draft");
    runner.syncAgentRoutine(a.id);
    memory.rememberNote(b.id, "run", { text: "Source lags a day", kind: "learning" }, { maxNotes: 20, ttlDays: 30 });
    memory.rememberNote(b.id, "run", { text: "Baseline is steady", kind: "baseline" }, { maxNotes: 20, ttlDays: 30 });
    const kept = chains.createChain("Pipeline", chainConfig([[a.id], [b.id]], { schedule: { kind: "daily", time: "07:00" } }), undefined, "active");
    chains.createChain("Retired", chainConfig([[a.id]]), undefined, "archived");
    chainRunner.syncChainRoutine(kept.id);

    const result = await flow();
    assert.deepEqual(result.agents.map((agent) => agent.id).sort(), [a.id, b.id].sort());
    const alpha = result.agents.find((agent) => agent.id === a.id);
    assert.deepEqual(alpha, {
      id: a.id,
      name: "Alpha",
      area: "Finance",
      state: "active",
      level: "read",
      consults: [],
      sources: [source.id],
      projects: ["p1"],
      schedule: { kind: "daily", time: "09:00" },
      nextRunAt: routineStore.getRoutineByAgent(a.id)?.nextFireAt,
      running: null,
      lastRun: null,
      memoryNotes: 0,
      onBreach: false,
    });
    const beta = result.agents.find((agent) => agent.id === b.id);
    assert.equal(beta?.level, "hub-actions");
    assert.deepEqual(beta?.consults, [a.id]);
    assert.equal(beta?.area, null);
    assert.equal(beta?.nextRunAt, null);
    assert.equal(beta?.memoryNotes, 2);
    assert.deepEqual(result.sources, [{ id: source.id, name: "Files", kind: "path", mode: "investigation", state: "not-configured" }]);
    assert.equal(result.chains.length, 1);
    assert.deepEqual(result.chains[0], {
      id: kept.id,
      name: "Pipeline",
      state: "active",
      stages: [{ agents: [a.id] }, { agents: [b.id] }],
      schedule: { kind: "daily", time: "07:00" },
      nextRunAt: routineStore.getRoutineByChain(kept.id)?.nextFireAt,
      activeRun: null,
    });
  });

  it("counts only unexpired notes", async () => {
    const a = store.createAgent("Alpha", config({ memory: { mode: "notes", maxNotes: 2, ttlDays: 1 } }), undefined, "active");
    const settings = { maxNotes: 2, ttlDays: 1 };
    memory.rememberNote(a.id, "run", { text: "Old note", kind: "learning" }, settings, Date.now() - 3 * 86_400_000);
    memory.rememberNote(a.id, "run", { text: "Fresh note", kind: "caveat" }, settings);
    assert.equal((await flow()).agents[0]?.memoryNotes, 1);
  });

  it("shows the run in progress, the last finished run and the active chain run", async () => {
    const a = store.createAgent("Alpha", config(), undefined, "active");
    const b = store.createAgent("Beta", config(), undefined, "active");
    const done = store.createAgentRun({ agentId: a.id, revision: 1, trigger: "schedule", status: "completed", startedAt: 1000 });
    store.updateAgentRun(done.id, { finishedAt: 2000 });
    const waiting = store.createAgentRun({ agentId: a.id, revision: 1, trigger: "manual", status: "waiting", startedAt: 3000 });
    const chain = chains.createChain("Live", chainConfig([[b.id]]), undefined, "active");
    const attached = store.createAgentRun({ agentId: b.id, revision: 1, trigger: "manual", status: "analyzing", startedAt: Date.now() });
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });

    const result = await flow();
    const alpha = result.agents.find((agent) => agent.id === a.id);
    assert.deepEqual(alpha?.running, { runId: waiting.id, status: "waiting", trigger: "manual", startedAt: 3000 });
    assert.deepEqual(alpha?.lastRun, { status: "completed", finishedAt: 2000, trigger: "schedule" });
    const beta = result.agents.find((agent) => agent.id === b.id);
    assert.equal(beta?.running?.runId, attached.id);
    assert.equal(beta?.running?.status, "analyzing");
    assert.equal(result.chains[0]?.activeRun?.id, run.id);
    assert.equal(result.chains[0]?.activeRun?.steps[0]?.runId, attached.id);
    assert.equal(result.chains[0]?.activeRun?.steps[0]?.status, "running");

    store.updateAgentRun(attached.id, { status: "completed", finishedAt: 9000 });
    chainRunner.evaluateRunningChains();
    const finished = await flow();
    assert.equal(finished.chains[0]?.activeRun, null);
    assert.equal(finished.agents.find((agent) => agent.id === b.id)?.running, null);
    assert.equal(finished.agents.find((agent) => agent.id === b.id)?.lastRun?.status, "completed");
  });

  it("reports live asks, running answers and deferred questions between visible agents", async () => {
    const a = store.createAgent("Alpha", config(), undefined, "active");
    const b = store.createAgent("Beta", config(), undefined, "active");
    const c = store.createAgent("Gamma", config(), undefined, "active");
    const gone = store.createAgent("Gone", config(), undefined, "archived");
    request(a.id, b.id, "pending", 1000);
    request(a.id, c.id, "queued", 2000);
    request(b.id, c.id, "running", 3000);
    request(c.id, a.id, "answered", 4000);
    request(c.id, b.id, "failed", 5000);
    request(a.id, gone.id, "pending", 6000);
    deferred.insertDeferred({ askerAgentId: c.id, targetAgentId: a.id, projectId: null, question: "Later?", askerRunId: null, now: 7000 });
    const handled = deferred.insertDeferred({ askerAgentId: b.id, targetAgentId: a.id, projectId: null, question: "Done?", askerRunId: null, now: 8000 });
    deferred.markDelivered([handled.id], "run-1");
    deferred.answerDelivered("run-1", "report-1", 9000);
    deferred.insertDeferred({ askerAgentId: gone.id, targetAgentId: a.id, projectId: null, question: "Hidden", askerRunId: null, now: 9500 });

    assert.deepEqual((await flow()).conversations, [
      { from: a.id, to: b.id, kind: "asking", since: 1000 },
      { from: a.id, to: c.id, kind: "asking", since: 2000 },
      { from: b.id, to: c.id, kind: "answering", since: 3000 },
      { from: c.id, to: a.id, kind: "deferred", since: 7000 },
    ]);
  });

  it("counts the pins past their limits, the follow-ups that are due and marks agents that run on a breach", async () => {
    const { db: handle } = await import("../src/db.js");
    handle.exec(`INSERT INTO ops_pin_states (project_id, pin_key, state, value, period, partial, since, notified_at) VALUES ('p1', 'a', 'warning', 1, NULL, 0, 1, NULL), ('p1', 'b', 'critical', 1, NULL, 0, 1, NULL), ('p1', 'c', 'critical', 1, NULL, 0, 1, NULL), ('p1', 'd', 'ok', 1, NULL, 0, 1, NULL)`);
    const agent = store.createAgent("Breach", { ...config(), triggers: { onSourceChange: [], debounceHours: 1, onBreach: true } });
    const result = await flow();
    assert.deepEqual(result.attention.breaches, { warning: 1, critical: 2 });
    assert.equal(result.agents.find((entry) => entry.id === agent.id)?.onBreach, true);
    handle.exec(`DELETE FROM ops_pin_states`);
  });

  it("counts what needs attention", async () => {
    const a = store.createAgent("Alpha", config(), undefined, "active");
    const report = store.createReport({ agentId: a.id, title: "R", body: "b" });
    const insert = db.prepare(
      `INSERT INTO ops_decisions (id, report_id, agent_id, projects, question, options, owner, due, status, snoozed_until, resolution, created_at, updated_at) VALUES (?, ?, ?, '[]', ?, '[]', NULL, NULL, ?, ?, NULL, ?, ?)`,
    );
    insert.run("d1", report.id, a.id, "First?", "open", null, 1, 1);
    insert.run("d2", report.id, a.id, "Second?", "open", null, 2, 2);
    insert.run("d3", report.id, a.id, "Snoozed?", "snoozed", Date.now() + 3_600_000, 3, 3);
    insert.run("d4", report.id, a.id, "Woke up?", "snoozed", Date.now() - 1000, 4, 4);
    insert.run("d5", report.id, a.id, "Done?", "resolved", null, 5, 5);
    actions.createNotification({ agentId: a.id, runId: null, title: "Down", body: "b", severity: "critical" });
    const read = actions.createNotification({ agentId: a.id, runId: null, title: "Seen", body: "b", severity: "critical" }).record;
    actions.markNotificationRead(read.id);
    actions.createNotification({ agentId: a.id, runId: null, title: "Meh", body: "b", severity: "warning" });
    const proposal = actions.createProposal({ agentId: a.id, runId: null, workspace: "demo", repo: null, title: "Fix", prompt: "do it" });
    actions.createProposal({ agentId: a.id, runId: null, workspace: "demo", repo: null, title: "Fix 2", prompt: "do it" });
    db.prepare(`UPDATE ops_proposals SET status = 'rejected' WHERE id = ?`).run(proposal.id);
    assert.deepEqual((await flow()).attention, { openDecisions: 3, criticalAlerts: 1, pendingProposals: 1, followUpsDue: 0, breaches: { warning: 0, critical: 0 } });
  });

  it("is hidden when the Operations plugin is off", async () => {
    delegation.updateSettings({ features: { operations: false } });
    try {
      assert.equal((await s1Request(web.base, "GET", "/ops/flow")).status, 404);
    } finally {
      delegation.updateSettings({ features: { operations: true } });
    }
  });
});
