import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";

const box = s1Sandbox("cch-ops-run-tokens-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const stats = await import("../src/operations/stats.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs;`);
});

const config = {
  objective: "Count tokens",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: 250000, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
};

describe("run view exposes both token numbers", () => {
  it("shows the number the limit counts next to the input total", async () => {
    const agent = store.createAgent("Counter", config);
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "completed" });
    store.updateAgentRun(run.id, { countedTokens: 550 });
    const view = stats.agentRunView(store.getAgentRun(run.id) as NonNullable<ReturnType<typeof store.getAgentRun>>);
    assert.equal(view.tokensCounted, 550);
    assert.equal(view.tokensIn, null);
    const listed = (await s1Request(web.base, "GET", `/ops/agents/${agent.id}/runs`)).json as { tokensCounted: number | null; tokensIn: number | null }[];
    assert.equal(listed[0]?.tokensCounted, 550);
    assert.ok("tokensIn" in (listed[0] ?? {}));
  });

  it("keeps a run without usage unknown instead of zero", () => {
    const agent = store.createAgent("Counter", config);
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "failed" });
    assert.equal(stats.agentRunView(run).tokensCounted, null);
  });
});
