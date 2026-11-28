import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, DecisionRecord, OpsReportPayload } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-decision-projects-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const decisions = await import("../src/operations/decision-store.js");
const overview = await import("../src/operations/overview.js");
const runner = await import("../src/operations/runner.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const NOW = Date.parse("2026-11-10T12:00:00Z");
const HOUR = 3_600_000;
let web: S1Listening;
let agentA = "";
let agentB = "";

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch",
  expectedOutcomes: [],
  projects: ["alpha", "beta", "gamma"],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  permissions: { level: "hub-actions", consults: [] },
  ...extra,
});

const report = (items: OpsReportPayload["decisions"]): OpsReportPayload => ({ title: "R", period: { from: null, to: null }, summary: "s", facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: items, sourcesUsed: [] });

before(async () => {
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
  db.exec(`DELETE FROM ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports;`);
  store.upsertProject("alpha", "Alpha", "alpha-site");
  store.upsertProject("beta", "Beta");
  store.upsertProject("gamma", "Gamma");
  store.upsertProject("outside", "Outside");
  agentA = store.createAgent("Agent A", config()).id;
  agentB = store.createAgent("Agent B", config()).id;
});

const stored = (items: OpsReportPayload["decisions"], agentId = agentA, now = NOW): DecisionRecord[] =>
  decisions.recordDecisions({ reportId: "r1", agentId, projects: store.getAgent(agentId)?.config.projects ?? [], payload: report(items), now });

describe("projects of a decision from a report", () => {
  it("ties a decision to the projects it names, by slug or id, and leaves the others general", () => {
    const [tied, general, mixed] = stored([
      { question: "Renew the alpha hosting plan?", options: ["yes"], owner: null, due: null, projects: ["alpha-site"] },
      { question: "Should we hire a second analyst?", options: [], owner: null, due: null },
      { question: "Change the shared billing provider?", options: [], owner: null, due: null, projects: ["BETA", "gamma", "outside", "missing", "alpha-site", "alpha"] },
    ]) as [DecisionRecord, DecisionRecord, DecisionRecord];
    assert.deepEqual(tied.projects, ["alpha"]);
    assert.deepEqual(general.projects, []);
    assert.deepEqual(mixed.projects, ["beta", "gamma", "alpha"]);
  });

  it("reads the projects of a decision from the report block and ignores bad entries", () => {
    const payload = runner.parseOpsReportPayload({
      title: "T",
      period: { from: null, to: null },
      summary: "s",
      decisions: [
        { question: "One?", options: [], projects: ["alpha", 4, " ", "beta"] },
        { question: "Two?", options: [], projects: [] },
        { question: "Three?", options: [], projects: "alpha" },
      ],
    });
    assert.deepEqual(payload?.decisions.map((item) => item.projects), [["alpha", "beta"], undefined, undefined]);
  });

  it("states in the run prompt that each decision lists only its own projects", () => {
    const agent = store.getAgent(agentA) ?? assert.fail("agent");
    const prompt = runner.buildAgentPrompt(agent, agent.config, { sources: [], unavailable: [], serverSources: {}, snapshotSources: [], paths: [], workspaceRoots: [], roots: [] }, NOW);
    assert.match(prompt, /"projects"\?: \[string\]/);
    assert.match(prompt, /list in projects only the projects .* it is really about; leave it empty when it is about the whole operation/);
  });
});

describe("tool path", () => {
  const session = (agentId: string) => {
    const run = store.createAgentRun({ agentId, revision: 1, trigger: "manual", status: "analyzing" });
    const runToken = token.issueRunToken(run.id);
    return (body: unknown) => s1Request(web.base, "POST", "/ops/agent-api/decisions", body, { "X-Ops-Run-Token": runToken });
  };

  it("creates a general decision when projects is missing or empty and resolves slugs", async () => {
    const call = session(agentA);
    const bare = await call({ question: "Should we move the office?", options: ["yes"] });
    assert.equal(bare.status, 201);
    assert.deepEqual(decisions.getDecision((bare.json as { id: string }).id)?.projects, []);
    const empty = await call({ question: "Should we hire a second analyst?", options: [], projects: [] });
    assert.deepEqual(decisions.getDecision((empty.json as { id: string }).id)?.projects, []);
    const tied = await call({ question: "Renew the alpha hosting plan?", options: [], projects: ["alpha-site", "beta", "alpha"] });
    assert.deepEqual(decisions.getDecision((tied.json as { id: string }).id)?.projects, ["alpha", "beta"]);
    assert.equal((await call({ question: "Something about outside?", options: [], projects: ["outside"] })).status, 403);
  });
});

describe("re-raise rules", () => {
  it("replaces the list when the same agent gives a non-empty one, never changes it for an empty one, and unions across agents", () => {
    const [first] = stored([{ question: "Renew the alpha hosting plan?", options: [], owner: null, due: null, projects: ["alpha", "beta", "gamma"] }]) as [DecisionRecord];
    const same = stored([{ question: "Renew the alpha hosting plan?", options: [], owner: null, due: null, projects: ["alpha"] }], agentA, NOW + HOUR)[0] as DecisionRecord;
    assert.deepEqual([same.id, same.projects], [first.id, ["alpha"]]);
    const empty = stored([{ question: "Renew the alpha hosting plan?", options: [], owner: null, due: null }], agentA, NOW + 2 * HOUR)[0] as DecisionRecord;
    assert.deepEqual(empty.projects, ["alpha"]);
    const other = stored([{ question: "Renew the alpha hosting plan?", options: [], owner: null, due: null, projects: ["gamma"] }], agentB, NOW + 3 * HOUR)[0] as DecisionRecord;
    assert.deepEqual(other.projects, ["alpha", "gamma"]);
    const generalOther = stored([{ question: "Renew the alpha hosting plan?", options: [], owner: null, due: null }], agentB, NOW + 4 * HOUR)[0] as DecisionRecord;
    assert.deepEqual(generalOther.projects, ["alpha", "gamma"]);
  });
});

describe("human route", () => {
  it("changes the projects of a decision without touching its status, by id or slug, and validates them", async () => {
    const [decision] = stored([{ question: "Renew the alpha hosting plan?", options: [], owner: null, due: null, projects: ["alpha", "beta", "gamma"] }]) as [DecisionRecord];
    decisions.updateDecision(decision.id, { status: "acknowledged" }, NOW);
    const url = `/ops/decisions/${decision.id}`;
    const moved = await s1Request(web.base, "PATCH", url, { projects: ["alpha-site", "beta", "beta"] });
    assert.equal(moved.status, 200);
    assert.deepEqual([(moved.json as DecisionRecord).projects, (moved.json as DecisionRecord).status], [["alpha", "beta"], "acknowledged"]);
    const general = await s1Request(web.base, "PATCH", url, { projects: [] });
    assert.deepEqual([(general.json as DecisionRecord).projects, (general.json as DecisionRecord).status], [[], "acknowledged"]);
    const both = await s1Request(web.base, "PATCH", url, { projects: ["gamma"], status: "resolved", resolution: "done" });
    assert.deepEqual([(both.json as DecisionRecord).projects, (both.json as DecisionRecord).status], [["gamma"], "resolved"]);
    assert.equal((await s1Request(web.base, "PATCH", url, { projects: ["nope"] })).status, 400);
    assert.equal((await s1Request(web.base, "PATCH", url, { projects: "alpha" })).status, 400);
    assert.equal((await s1Request(web.base, "PATCH", url, { projects: [4] })).status, 400);
    assert.equal((await s1Request(web.base, "PATCH", "/ops/decisions/missing", { projects: [] })).status, 404);
    assert.equal((await s1Request(web.base, "PATCH", url, {})).status, 400);
    assert.deepEqual(decisions.getDecision(decision.id)?.projects, ["gamma"]);
  });
});

describe("per-project count", () => {
  it("counts only the decisions tied to the project and never the general ones", () => {
    stored([
      { question: "Renew the alpha hosting plan?", options: [], owner: null, due: null, projects: ["alpha"] },
      { question: "Should we hire a second analyst?", options: [], owner: null, due: null },
      { question: "Change the beta billing provider?", options: [], owner: null, due: null, projects: ["beta"] },
    ]);
    const counts = Object.fromEntries(overview.projectsOverview(NOW).map((item) => [item.project.id, item.openDecisions]));
    assert.deepEqual([counts.alpha, counts.beta, counts.gamma, counts.outside], [1, 1, 0, 0]);
  });

  it("keeps a general decision visible to the agents that could see its author's decisions", async () => {
    const stranger = store.createAgent("Stranger", config({ projects: ["outside"], permissions: { level: "read", consults: [agentA] } }));
    const loner = store.createAgent("Loner", config({ projects: ["outside"], permissions: { level: "read", consults: [] } }));
    stored([{ question: "Should we hire a second analyst?", options: [], owner: null, due: null }]);
    const list = async (agentId: string): Promise<number> => {
      const run = store.createAgentRun({ agentId, revision: 1, trigger: "manual", status: "analyzing" });
      const res = await s1Request(web.base, "GET", "/ops/agent-api/decisions", undefined, { "X-Ops-Run-Token": token.issueRunToken(run.id) });
      return (res.json as { decisions: unknown[] }).decisions.length;
    };
    assert.equal(await list(agentA), 1);
    assert.equal(await list(stranger.id), 1);
    assert.equal(await list(loner.id), 0);
  });
});
