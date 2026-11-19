import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures, freePort } from "./helpers.js";
import { s1Request, s1Sandbox } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { Server } from "node:http";
import type { AgentConfig, AgentRunRecord, InvestigationRecord, ProposalRecord } from "../src/operations/types.js";

const port = await freePort();
const box = s1Sandbox("cch-ops-brain-", {
  HUB_DELEGATION: "1",
  HUB_PORT: String(port),
  HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([join(fixtures, "operations", "fake-collab-claude.mjs")]),
});

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const collab = await import("../src/operations/collab-store.js");
const runner = await import("../src/operations/runner.js");
const actions = await import("../src/operations/hub-actions.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { reportsRouter } = await import("../src/reports-routes.js");
const { localDate } = await import("../src/second-brain.js");
const { db } = await import("../src/db.js");

const base = `http://127.0.0.1:${port}`;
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

function brainFiles(dir: string = box.brain): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) Object.assign(out, brainFiles(full));
    else out[relative(box.brain, full)] = readFileSync(full, "utf8");
  }
  return out;
}

const hubSource = (): string => join(box.brain, "fontes", "hub", `${localDate()}.md`);

const idle = (): Promise<boolean> =>
  s2Until(() => {
    const busy = delegation.listTasks({ limit: 500, includeArchived: true }).some((task) => task.status === "running" || task.status === "pending");
    return !busy && store.listActiveAgentRuns().length === 0 && collab.listQueue(["queued", "started"]).length === 0 ? true : null;
  }, 30_000);

const finalRun = (id: string): Promise<AgentRunRecord> =>
  s2Until(() => {
    const run = store.getAgentRun(id);
    return run && !["waiting", "analyzing"].includes(run.status) && run.taskId && !launch.isTaskActive(run.taskId) ? run : null;
  }, 30_000);

const taskDone = (id: string): Promise<boolean> => s2Until(() => (!launch.isTaskActive(id) && delegation.getTask(id)?.status !== "pending" ? true : null), 30_000);

before(async () => {
  actions.useOpsNotifier({ status: async () => ({ supported: false, appId: "test", toastsEnabled: null, appEnabled: null, registered: null, error: null }), show: async () => ({ ok: true, via: null, reason: null }) });
  delegation.updateSettings({ workspacesRoot: box.root, secondBrainRoot: box.brain, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use("/delegation/operations", operationsRouter());
  app.use("/delegation", reportsRouter());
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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_investigations; DELETE FROM ops_messages; DELETE FROM ops_queue; DELETE FROM ops_proposals;`);
  rmSync(join(box.brain, "fontes", "hub"), { recursive: true, force: true });
  store.upsertProject("alpha", "Alpha");
});

describe("second brain isolation of Operations", () => {
  it("a plain operations run writes nothing under the second brain", async () => {
    const before = brainFiles();
    const agent = store.createAgent("Watcher", config());
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.status, "completed", done.error ?? "");
    const report = await s1Request(base, "POST", "/delegation/reports", { taskId: task.id, text: "ops report attempt", kind: "note" });
    assert.equal(report.status, 201);
    await idle();
    assert.deepEqual(brainFiles(), before);
    assert.equal(existsSync(hubSource()), false);
  });

  it("a request and answers chain writes nothing under the second brain", async () => {
    const before = brainFiles();
    const helper = store.createAgent("Helper", config());
    const chief = store.createAgent("Chief", config({ permissions: { level: "read", consults: [helper.id] }, instructions: `FAKE_ASK=${helper.id}` }));
    const { run } = runner.runAgent(chief.id, { trigger: "manual" });
    const first = await finalRun(run.id);
    const investigation = await s2Until<InvestigationRecord>(() => {
      const current = collab.getInvestigation(first.investigationId as string);
      return current && current.status !== "open" && store.listActiveAgentRuns().length === 0 ? current : null;
    }, 30_000);
    assert.equal(investigation.status, "answered");
    assert.deepEqual(store.listAgentRuns(chief.id).map((item) => item.trigger).reverse(), ["manual", "answers"]);
    assert.deepEqual(store.listAgentRuns(helper.id).map((item) => item.trigger), ["request"]);
    await idle();
    assert.deepEqual(brainFiles(), before);
  });

  it("an approved proposal task and its reports write nothing under the second brain", async () => {
    const before = brainFiles();
    const pending = actions.createProposal({ agentId: "chief", runId: null, workspace: "pilot", repo: null, title: "Tidy the notes", prompt: "Tidy the notes folder" });
    const approved = await s1Request(base, "POST", `/delegation/operations/proposals/${pending.id}/approve`, {});
    assert.equal(approved.status, 200);
    const taskId = (approved.json as ProposalRecord).taskId as string;
    assert.equal(delegation.getTask(taskId)?.createdBy, `ops-proposal:${pending.id}`);
    await taskDone(taskId);
    const report = await s1Request(base, "POST", "/delegation/reports", { taskId, text: "proposal task result", kind: "result" });
    assert.equal(report.status, 201);
    await idle();
    assert.deepEqual(brainFiles(), before);
  });

  it("reserves the proposal marker so public inputs cannot use it", () => {
    assert.equal(launch.isReservedCreatedBy("ops-proposal:abc"), true);
    assert.equal(launch.isReservedCreatedBy("OPS-PROPOSAL:abc"), true);
    assert.ok(launch.reservedCreatedByPrefixes().includes("ops-proposal:"));
    assert.equal(launch.isOperationsOwned("ops:a:1:x"), true);
    assert.equal(launch.isOperationsOwned("ops-proposal:abc"), true);
    assert.equal(launch.isOperationsOwned("mcp"), false);
    assert.equal(launch.isOperationsOwned(null), false);
  });

  it("a normal delegated task still writes to the hub source of the day", async () => {
    const detail = launch.delegateTask({ prompt: "Plain delegated work", workspace: "pilot", repo: null, runner: null, model: null, permissionMode: null, sandbox: null, title: "Plain work", source: "test" });
    await taskDone(detail.task.id);
    const report = await s1Request(base, "POST", "/delegation/reports", { taskId: detail.task.id, text: "plain report", kind: "note" });
    assert.equal(report.status, 201);
    const text = await s2Until(() => {
      const content = existsSync(hubSource()) ? readFileSync(hubSource(), "utf8") : "";
      return /task completed/.test(content) && /report note/.test(content) ? content : null;
    }, 10_000);
    assert.match(text, /task delegated · pilot · Plain work \(claude, via test\)/);
    assert.match(text, /report note — plain report/);
  });
});
