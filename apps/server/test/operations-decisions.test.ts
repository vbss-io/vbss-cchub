import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { DecisionRecord, OpsReportPayload } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-decisions-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const decisions = await import("../src/operations/decision-store.js");
const overview = await import("../src/operations/overview.js");
const sse = await import("../src/sse.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-11-10T12:00:00Z");
const BASE = "/ops/decisions";
const broadcasts: string[] = [];
let web: S1Listening;

before(async () => {
  sse.onBroadcast((event) => broadcasts.push(event));
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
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
  db.exec(`DELETE FROM ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
  broadcasts.length = 0;
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
});

const agentConfig = (projects: string[]) => ({
  objective: "Watch",
  expectedOutcomes: [],
  projects,
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
});

const payload = (items: { question: string; options?: string[]; owner?: string | null; due?: string | null }[], projects: string[] = []): OpsReportPayload => ({
  title: "Report",
  period: { from: null, to: null },
  summary: "s",
  facts: [],
  gaps: [],
  hypotheses: [],
  recommendations: [],
  decisions: items.map((item) => ({ question: item.question, options: item.options ?? ["yes", "no"], owner: item.owner ?? null, due: item.due ?? null, projects })),
  sourcesUsed: [],
});

function record(agentId: string, items: Parameters<typeof payload>[0], projects: string[] = ["alpha"], now = NOW): DecisionRecord[] {
  const report = store.createReport({ agentId, title: "Report", body: "b", structured: payload(items) });
  return decisions.recordDecisions({ reportId: report.id, agentId, projects, payload: payload(items, projects), now });
}

const getJson = async <T>(path: string): Promise<{ status: number; json: T }> => {
  const res = await s1Request(web.base, "GET", path);
  return { status: res.status, json: res.json as T };
};

describe("question normalisation", () => {
  it("ignores case, accents, punctuation and spacing", () => {
    assert.equal(decisions.normalizeQuestion("  Renew the  Contract?! "), "renew the contract");
    assert.equal(decisions.normalizeQuestion("Renovação do contrato."), decisions.normalizeQuestion("renovacao   do contrato"));
    assert.equal(decisions.normalizeQuestion("?!"), "");
  });
});

describe("decisions from reports", () => {
  it("creates open decisions with the projects of the agent and skips empty questions", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha", "beta"]));
    const created = record(agent.id, [{ question: "Renew the plan?", options: ["yes", "no"], owner: "ana", due: "2026-12-01" }, { question: "???" }], ["alpha", "beta"]);
    assert.equal(created.length, 1);
    const [decision] = created as [DecisionRecord];
    assert.equal(decision.status, "open");
    assert.deepEqual(decision.projects, ["alpha", "beta"]);
    assert.deepEqual(decision.options, ["yes", "no"]);
    assert.equal(decision.owner, "ana");
    assert.equal(decision.due, "2026-12-01");
    assert.equal(decision.snoozedUntil, null);
    assert.equal(decision.resolution, null);
    assert.equal(decision.createdAt, NOW);
    assert.equal(decisions.listDecisions({ now: NOW }).length, 1);
  });

  it("merges a repeated question of the same agent while one is open, keeping the newest report", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const first = record(agent.id, [{ question: "Renew the plan?", options: ["yes"] }])[0] as DecisionRecord;
    const second = record(agent.id, [{ question: "renew the PLAN", options: ["yes", "no", "later"], owner: "bo" }], ["alpha", "beta"], NOW + HOUR)[0] as DecisionRecord;
    assert.equal(second.id, first.id);
    assert.notEqual(second.reportId, first.reportId);
    assert.deepEqual(second.options, ["yes", "no", "later"]);
    assert.equal(second.owner, "bo");
    assert.deepEqual(second.projects, ["alpha", "beta"]);
    assert.equal(second.createdAt, NOW);
    assert.equal(second.updatedAt, NOW + HOUR);
    assert.equal(decisions.listDecisions({ now: NOW + HOUR }).length, 1);
  });

  it("merges duplicates inside one report and across agents, keeping different questions apart", () => {
    const one = store.createAgent("One", agentConfig(["alpha"]));
    const two = store.createAgent("Two", agentConfig(["alpha"]));
    const inside = record(one.id, [{ question: "Pick a vendor?" }, { question: "pick a vendor" }, { question: "Hire?" }]);
    assert.equal(inside.length, 2);
    const across = record(two.id, [{ question: "Pick a vendor?" }])[0] as DecisionRecord;
    assert.equal(across.id, (inside[0] as DecisionRecord).id);
    assert.equal(across.agentId, one.id);
    assert.equal(decisions.listDecisions({ now: NOW }).length, 2);
  });

  it("keeps an acknowledged decision acknowledged when the question comes back", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const first = record(agent.id, [{ question: "Renew?" }])[0] as DecisionRecord;
    decisions.updateDecision(first.id, { status: "acknowledged" }, NOW);
    const again = record(agent.id, [{ question: "renew" }], ["alpha"], NOW + HOUR)[0] as DecisionRecord;
    assert.equal(again.id, first.id);
    assert.equal(again.status, "acknowledged");
    assert.notEqual(again.reportId, first.reportId);
    assert.equal(again.updatedAt, NOW + HOUR);
    assert.equal(decisions.listDecisions({ now: NOW + HOUR }).length, 1);
  });

  it("keeps a snoozed decision snoozed, with its time, while the snooze lasts", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const first = record(agent.id, [{ question: "Renew?" }])[0] as DecisionRecord;
    decisions.updateDecision(first.id, { status: "snoozed", snoozedUntil: NOW + 5 * HOUR }, NOW);
    const again = record(agent.id, [{ question: "Renew?", options: ["later"] }], ["alpha"], NOW + HOUR)[0] as DecisionRecord;
    assert.equal(again.id, first.id);
    assert.equal(again.status, "snoozed");
    assert.equal(again.snoozedUntil, NOW + 5 * HOUR);
    assert.deepEqual(again.options, ["later"]);
    assert.equal(decisions.listDecisions({ now: NOW + HOUR }).length, 1);
  });

  it("creates a new open decision only when the resolved one is older than 30 days", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const first = record(agent.id, [{ question: "Renew?" }])[0] as DecisionRecord;
    decisions.updateDecision(first.id, { status: "resolved", resolution: "done" }, NOW);
    assert.deepEqual(record(agent.id, [{ question: "Renew?" }], ["alpha"], NOW + HOUR), []);
    assert.equal(decisions.listDecisions({ now: NOW + HOUR }).length, 1);
    const again = record(agent.id, [{ question: "Renew?" }], ["alpha"], NOW + 31 * DAY)[0] as DecisionRecord;
    assert.notEqual(again.id, first.id);
    assert.equal(again.status, "open");
    decisions.updateDecision(again.id, { status: "acknowledged" }, NOW + 31 * DAY);
    const third = record(agent.id, [{ question: "Renew?" }], ["alpha"], NOW + 32 * DAY)[0] as DecisionRecord;
    assert.equal(third.id, again.id);
    assert.equal(third.status, "acknowledged");
    decisions.updateDecision(third.id, { status: "resolved", resolution: "done" }, NOW + 32 * DAY);
    const fourth = record(agent.id, [{ question: "Renew?" }], ["alpha"], NOW + 63 * DAY)[0] as DecisionRecord;
    assert.notEqual(fourth.id, third.id);
    assert.equal(decisions.listDecisions({ now: NOW + 63 * DAY }).length, 3);
  });

  it("merges into the most recent active decision and leaves resolved ones alone", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const first = record(agent.id, [{ question: "Renew?" }])[0] as DecisionRecord;
    decisions.updateDecision(first.id, { status: "resolved", resolution: "done" }, NOW);
    const second = record(agent.id, [{ question: "Renew?" }], ["alpha"], NOW + 31 * DAY)[0] as DecisionRecord;
    decisions.updateDecision(second.id, { status: "snoozed", snoozedUntil: NOW + 32 * DAY }, NOW + 31 * DAY);
    const third = record(agent.id, [{ question: "Renew?" }], ["alpha"], NOW + 31 * DAY + HOUR)[0] as DecisionRecord;
    assert.equal(third.id, second.id);
    assert.equal(decisions.getDecision(first.id, NOW + 31 * DAY + HOUR)?.status, "resolved");
    assert.equal(decisions.listDecisions({ now: NOW + 31 * DAY + HOUR }).length, 2);
  });

  it("reverts an expired snooze before looking for duplicates", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const first = record(agent.id, [{ question: "Renew?" }])[0] as DecisionRecord;
    decisions.updateDecision(first.id, { status: "snoozed", snoozedUntil: NOW + HOUR }, NOW);
    const later = record(agent.id, [{ question: "Renew?" }], ["alpha"], NOW + 2 * HOUR)[0] as DecisionRecord;
    assert.equal(later.id, first.id);
    assert.equal(later.status, "open");
  });
});

describe("reading and updating decisions", () => {
  it("filters by status and project and reverts snoozed decisions on read", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const [a, b, c] = [
      record(agent.id, [{ question: "A?" }], ["alpha"])[0] as DecisionRecord,
      record(agent.id, [{ question: "B?" }], ["beta"])[0] as DecisionRecord,
      record(agent.id, [{ question: "C?" }], ["alpha", "beta"])[0] as DecisionRecord,
    ];
    decisions.updateDecision(a.id, { status: "snoozed", snoozedUntil: NOW + HOUR }, NOW);
    decisions.updateDecision(b.id, { status: "resolved", resolution: "ok" }, NOW);
    assert.deepEqual(decisions.listDecisions({ status: "open", now: NOW }).map((item) => item.id), [c.id]);
    assert.deepEqual(decisions.listDecisions({ status: "snoozed", now: NOW }).map((item) => item.id), [a.id]);
    assert.deepEqual(decisions.listDecisions({ projectId: "beta", now: NOW }).map((item) => item.id).sort(), [b.id, c.id].sort());
    assert.deepEqual(decisions.listDecisions({ status: "open", projectId: "alpha", now: NOW }).map((item) => item.id), [c.id]);
    assert.equal(decisions.listDecisions({ status: "open", now: NOW + HOUR }).length, 2);
    const reverted = decisions.getDecision(a.id, NOW + HOUR) as DecisionRecord;
    assert.equal(reverted.status, "open");
    assert.equal(reverted.snoozedUntil, null);
    assert.equal(decisions.listDecisions({ limit: 1, now: NOW }).length, 1);
    assert.equal(decisions.getDecision("missing", NOW), null);
  });

  it("validates status transitions, snooze times and resolutions", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const decision = record(agent.id, [{ question: "Renew?" }])[0] as DecisionRecord;
    assert.throws(() => decisions.updateDecision("missing", { status: "resolved" }, NOW), /decision not found/);
    assert.throws(() => decisions.updateDecision(decision.id, { status: "open" }, NOW), decisions.DecisionConflictError);
    assert.throws(() => decisions.updateDecision(decision.id, { status: "snoozed" }, NOW), /snoozedUntil must be a future/);
    assert.throws(() => decisions.updateDecision(decision.id, { status: "snoozed", snoozedUntil: NOW }, NOW), /snoozedUntil must be a future/);
    assert.throws(() => decisions.updateDecision(decision.id, { status: "acknowledged", snoozedUntil: NOW + HOUR }, NOW), /only applies to snoozed/);
    assert.throws(() => decisions.updateDecision(decision.id, { status: "acknowledged", resolution: "x" }, NOW), /only applies to resolved/);
    assert.throws(() => decisions.updateDecision(decision.id, { status: "resolved", resolution: "x".repeat(decisions.MAX_RESOLUTION + 1) }, NOW), /at most/);
    const acknowledged = decisions.updateDecision(decision.id, { status: "acknowledged" }, NOW + 1);
    assert.equal(acknowledged.status, "acknowledged");
    assert.equal(acknowledged.updatedAt, NOW + 1);
    const snoozed = decisions.updateDecision(decision.id, { status: "snoozed", snoozedUntil: NOW + HOUR }, NOW + 2);
    assert.equal(snoozed.snoozedUntil, NOW + HOUR);
    const resnoozed = decisions.updateDecision(decision.id, { status: "snoozed", snoozedUntil: NOW + 2 * HOUR }, NOW + 3);
    assert.equal(resnoozed.snoozedUntil, NOW + 2 * HOUR);
    const resolved = decisions.updateDecision(decision.id, { status: "resolved", resolution: "renewed" }, NOW + 4);
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.resolution, "renewed");
    assert.equal(resolved.snoozedUntil, null);
    assert.throws(() => decisions.updateDecision(decision.id, { status: "snoozed", snoozedUntil: NOW + HOUR }, NOW + 5), decisions.DecisionConflictError);
    const reopened = decisions.updateDecision(decision.id, { status: "open" }, NOW + 6);
    assert.equal(reopened.status, "open");
    assert.equal(reopened.resolution, null);
  });

  it("feeds the open decision count of the project overview", () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const first = record(agent.id, [{ question: "A?" }, { question: "B?" }], ["alpha"])[0] as DecisionRecord;
    const find = (now: number): number => overview.projectsOverview(now).find((item) => item.project.id === "alpha")?.openDecisions ?? -1;
    assert.equal(find(NOW), 2);
    decisions.updateDecision(first.id, { status: "snoozed", snoozedUntil: NOW + HOUR }, NOW);
    assert.equal(find(NOW), 1);
    assert.equal(find(NOW + HOUR), 2);
    decisions.updateDecision(first.id, { status: "resolved" }, NOW);
    assert.equal(find(NOW), 1);
  });
});

describe("decision routes", () => {
  it("lists with filters and rejects an unknown status", async () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const [a, b] = [record(agent.id, [{ question: "A?" }], ["alpha"])[0] as DecisionRecord, record(agent.id, [{ question: "B?" }], ["beta"])[0] as DecisionRecord];
    decisions.updateDecision(b.id, { status: "acknowledged" }, NOW);
    const all = await getJson<DecisionRecord[]>(BASE);
    assert.equal(all.status, 200);
    assert.equal(all.json.length, 2);
    assert.deepEqual((await getJson<DecisionRecord[]>(`${BASE}?status=open`)).json.map((item) => item.id), [a.id]);
    assert.deepEqual((await getJson<DecisionRecord[]>(`${BASE}?projectId=beta`)).json.map((item) => item.id), [b.id]);
    assert.deepEqual((await getJson<DecisionRecord[]>(`${BASE}?status=acknowledged&projectId=alpha`)).json, []);
    const invalid = await getJson<{ error: string }>(`${BASE}?status=bogus`);
    assert.equal(invalid.status, 400);
    assert.match(invalid.json.error, /status must be one of/);
    assert.equal((await getJson<DecisionRecord>(`${BASE}/${a.id}`)).json.question, "A?");
    assert.equal((await getJson(`${BASE}/missing`)).status, 404);
  });

  it("patches the status with validation and a broadcast", async () => {
    const agent = store.createAgent("Watcher", agentConfig(["alpha"]));
    const decision = record(agent.id, [{ question: "A?" }])[0] as DecisionRecord;
    const url = `${BASE}/${decision.id}`;
    const patch = (body: unknown) => s1Request(web.base, "PATCH", url, body);
    assert.equal((await patch({})).status, 400);
    assert.equal((await patch({ status: "bogus" })).status, 400);
    assert.equal((await patch({ status: "snoozed", snoozedUntil: "tomorrow" })).status, 400);
    assert.equal((await patch({ status: "snoozed", snoozedUntil: 1.5 })).status, 400);
    assert.equal((await patch({ status: "snoozed" })).status, 400);
    assert.equal((await patch({ status: "snoozed", snoozedUntil: Date.now() - 1000 })).status, 400);
    assert.equal((await patch({ status: "resolved", resolution: 5 })).status, 400);
    assert.equal((await patch({ status: "open" })).status, 409);
    assert.equal((await s1Request(web.base, "PATCH", `${BASE}/missing`, { status: "resolved" })).status, 404);
    const future = Date.now() + 24 * HOUR;
    const snoozed = await patch({ status: "snoozed", snoozedUntil: future });
    assert.equal(snoozed.status, 200);
    assert.equal((snoozed.json as DecisionRecord).snoozedUntil, future);
    const resolved = await patch({ status: "resolved", resolution: "done" });
    assert.equal((resolved.json as DecisionRecord).resolution, "done");
    assert.equal(((await patch({ status: "open" })).json as DecisionRecord).status, "open");
    assert.ok(broadcasts.includes("operations"));
  });
});
