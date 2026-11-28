import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, DecisionRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-broadcasts-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const actions = await import("../src/operations/hub-actions.js");
const memory = await import("../src/operations/agent-memory.js");
const decisions = await import("../src/operations/decision-store.js");
const chains = await import("../src/operations/chain-store.js");
const sse = await import("../src/sse.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;
const events: string[] = [];

const config = (): AgentConfig => ({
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
  memory: { mode: "notes", maxNotes: 20, ttlDays: 30 },
});

const call = async (method: string, path: string, body?: unknown) => {
  events.length = 0;
  const res = await s1Request(web.base, method, `/ops${path}`, body);
  return { res, operationsEvents: events.filter((event) => event === "operations").length };
};

before(async () => {
  sse.onBroadcast((event) => events.push(event));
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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_notifications; DELETE FROM ops_decisions; DELETE FROM ops_agent_notes; DELETE FROM ops_chains; DELETE FROM ops_chain_runs;`);
});

describe("operations events", () => {
  it("broadcasts when a notification is marked read", async () => {
    const notification = actions.createNotification({ agentId: "agent-1", runId: null, title: "Down", body: "b", severity: "critical" }).record;
    const { res, operationsEvents } = await call("POST", `/notifications/${notification.id}/read`);
    assert.equal(res.status, 200);
    assert.ok(operationsEvents >= 1);
    const missing = await call("POST", "/notifications/nope/read");
    assert.equal(missing.res.status, 404);
    assert.equal(missing.operationsEvents, 0);
  });

  it("broadcasts when a decision is patched or merged", async () => {
    const agent = store.createAgent("Alpha", config(), undefined, "active");
    const report = store.createReport({ agentId: agent.id, title: "R", body: "b" });
    const [first, second] = decisions.recordDecisions({
      reportId: report.id,
      agentId: agent.id,
      projects: [],
      payload: {
        title: "R",
        period: { from: null, to: null },
        summary: "s",
        facts: [],
        gaps: [],
        hypotheses: [],
        recommendations: [],
        decisions: [
          { question: "Renew the hosting plan?", options: ["yes", "no"], owner: null, due: null },
          { question: "Rotate the signing keys?", options: ["now", "later"], owner: null, due: null },
        ],
        sourcesUsed: [],
      },
    }) as [DecisionRecord, DecisionRecord];
    const patched = await call("PATCH", `/decisions/${first.id}`, { status: "acknowledged" });
    assert.equal(patched.res.status, 200, patched.res.text);
    assert.ok(patched.operationsEvents >= 1);
    const merged = await call("POST", `/decisions/${first.id}/merge`, { into: second.id });
    assert.equal(merged.res.status, 200, merged.res.text);
    assert.ok(merged.operationsEvents >= 1);
    const refused = await call("POST", `/decisions/${first.id}/merge`, { into: first.id });
    assert.equal(refused.res.status >= 400, true);
    assert.equal(refused.operationsEvents, 0);
  });

  it("broadcasts when notes are forgotten or cleared", async () => {
    const agent = store.createAgent("Alpha", config(), undefined, "active");
    const settings = { maxNotes: 20, ttlDays: 30 };
    const note = memory.rememberNote(agent.id, "run", { text: "Source lags a day", kind: "learning" }, settings);
    const forgotten = await call("DELETE", `/agents/${agent.id}/memory/${note.id}`);
    assert.equal(forgotten.res.status, 200);
    assert.ok(forgotten.operationsEvents >= 1);
    memory.rememberNote(agent.id, "run", { text: "Baseline is steady", kind: "baseline" }, settings);
    const cleared = await call("DELETE", `/agents/${agent.id}/memory`);
    assert.equal(cleared.res.status, 200);
    assert.ok(cleared.operationsEvents >= 1);
  });

  it("broadcasts when a chain is created, changed or cancelled", async () => {
    const agent = store.createAgent("Alpha", config(), undefined, "paused");
    const created = await call("POST", "/chains", { name: "Pipeline", config: { stages: [{ agents: [agent.id] }] } });
    assert.equal(created.res.status, 201, created.res.text);
    assert.ok(created.operationsEvents >= 1);
    const id = (created.res.json as { id: string }).id;
    assert.ok((await call("PUT", `/chains/${id}`, { name: "Pipeline 2" })).operationsEvents >= 1);
    assert.ok((await call("POST", `/chains/${id}/state`, { state: "active" })).operationsEvents >= 1);
    assert.ok((await call("POST", `/chains/${id}/run`)).operationsEvents >= 1);
    const run = chains.listChainRuns(id)[0];
    assert.equal(run?.status, "partial");
    const again = chains.createChainRun({ chainId: id, trigger: "manual", steps: [{ stage: 0, agentId: agent.id, runId: null, status: "pending", note: null }] });
    assert.ok((await call("POST", `/chain-runs/${again.id}/cancel`)).operationsEvents >= 1);
  });
});
