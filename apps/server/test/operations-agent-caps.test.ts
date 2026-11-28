import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-caps-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collect = await import("../src/operations/collect-store.js");
const token = await import("../src/operations/run-token.js");
const stats = await import("../src/operations/stats.js");
const output = await import("../src/operations/agent-output.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the numbers",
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

const mcpSource = (name: string, projects: string[]): string =>
  store.createSource({ name, kind: "mcp", projects, config: { kind: "mcp", serverName: name.toLowerCase(), command: "node", args: ["x.js"], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } as SourceConfig, mode: "collect" }).id;

const snapshot = (sourceId: string): void =>
  void collect.insertSnapshot(sourceId, { contractVersion: 1, generatedAt: "2026-11-01T00:00:00Z", rawRef: null, revision: `r-${sourceId}`, period: { from: "2026-10-01", to: "2026-10-31" }, series: [{ metric: "visits", unit: "count", dimensions: {}, points: [{ from: "2026-10-01", to: "2026-10-31", value: 7, completeness: "complete" }] }], notes: [] }, Date.now());

function session(agentId: string): { runId: string; get: (path: string) => ReturnType<typeof s1Request> } {
  const run = store.createAgentRun({ agentId, revision: 1, trigger: "manual", status: "analyzing" });
  const runToken = token.issueRunToken(run.id);
  return { runId: run.id, get: (path) => s1Request(web.base, "GET", `/ops/agent-api${path}`, undefined, { "X-Ops-Run-Token": runToken }) };
}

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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_sources; DELETE FROM ops_projects; DELETE FROM ops_snapshots; DELETE FROM ops_run_sources;`);
  store.upsertProject("alpha", "Alpha");
});

describe("agent list cap", () => {
  it("pages the agent list inside the output cap", async () => {
    const helpers = Array.from({ length: 150 }, (_, index) => store.createAgent(`Helper ${String(index).padStart(3, "0")}`, config({ objective: `Objective ${index} ${"long ".repeat(70)}` })).id);
    const chief = store.createAgent("Chief", config({ permissions: { level: "read", consults: helpers } }));
    const { get } = session(chief.id);
    const first = await get("/agents");
    assert.equal(first.status, 200);
    assert.ok(first.text.length <= output.OUTPUT_CAP_CHARS, `${first.text.length}`);
    const page = first.json as { total: number; returned: number; nextCursor: string | null; note: string | null; agents: { id: string }[] };
    assert.equal(page.total, 151);
    assert.ok(page.returned < 100 && page.returned > 0);
    assert.equal(page.agents.length, page.returned);
    assert.equal(page.nextCursor, String(page.returned));
    assert.match(page.note ?? "", /Output cut to stay within the tool output limit/);
    const second = (await get(`/agents?cursor=${page.nextCursor}&limit=200`)).json as { agents: { id: string }[] };
    assert.ok(second.agents.length > 0);
    assert.equal(new Set([...page.agents, ...second.agents].map((agent) => agent.id)).size, page.agents.length + second.agents.length);
    assert.equal((await get("/agents?limit=0")).status, 400);
  });
});

describe("sources used by a run", () => {
  it("counts the sources served through snapshots, project overviews and history, and nothing for old runs", async () => {
    const [a, b, c, d] = [mcpSource("A", ["alpha"]), mcpSource("B", ["alpha"]), mcpSource("C", ["alpha"]), mcpSource("D", ["alpha"])] as [string, string, string, string];
    for (const id of [a, b, c, d]) snapshot(id);
    const agent = store.createAgent("Reader", config({ sources: [a, b, c] }));
    const run = session(agent.id);
    const record = (): string[] => stats.sourcesUsedByRun({ ...(store.getAgentRun(run.runId) as NonNullable<ReturnType<typeof store.getAgentRun>>), taskId: "task-1" });
    assert.deepEqual(record(), []);
    assert.equal((await run.get(`/snapshots?sourceId=${a}`)).status, 200);
    assert.deepEqual(record(), [a]);
    assert.equal((await run.get(`/snapshots?sourceId=${b}&history=true`)).status, 200);
    assert.deepEqual(record(), [a, b].sort());
    const overview = await run.get(`/projects/alpha/overview?sourceId=${c}`);
    assert.equal(overview.status, 200);
    assert.deepEqual(record(), [a, b, c].sort());
    assert.equal((await run.get(`/snapshots?sourceId=${d}`)).status, 403);
    assert.deepEqual(record(), [a, b, c].sort());
    assert.equal((await run.get(`/snapshots?sourceId=${a}&metric=nothing-matches`)).status, 200);
    const old = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "completed" });
    assert.deepEqual(stats.sourcesUsedByRun({ ...old, taskId: "task-2" }), []);
    assert.deepEqual(stats.sourcesUsedByRun({ ...old, taskId: null }), []);
  });
});
