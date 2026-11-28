import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-snapshot-reach-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collect = await import("../src/operations/collect-store.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const API = "/ops/agent-api";
let web: S1Listening;
let runToken = "";

const PROJECT_IDS = Array.from({ length: 9 }, (_, index) => `site-${index + 1}`);

const config = (sources: string[]): AgentConfig => ({
  objective: "Read the traffic numbers of every site",
  expectedOutcomes: [],
  projects: PROJECT_IDS,
  sources,
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
});

const series = (metric: string, dimensions: Record<string, string>) => ({
  metric,
  unit: "count",
  dimensions,
  points: [{ from: "2026-10-01", to: "2026-10-31", value: 5, completeness: "complete" as const }],
});

interface Reach {
  total: number;
  returned: number;
  note: string | null;
  series: { sourceId: string; projectId: string | null; metric: string }[];
}

const read = async (query: string): Promise<Reach> => {
  const res = await s1Request(web.base, "GET", `${API}/snapshots?${query}`, undefined, { "X-Ops-Run-Token": runToken });
  assert.equal(res.status, 200, res.text);
  return res.json as Reach;
};

let sourceId = "";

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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_sources; DELETE FROM ops_projects; DELETE FROM ops_snapshots;`);
  for (const id of PROJECT_IDS) store.upsertProject(id, `Site ${id.slice(5)}`, `slug-${id}`);
  sourceId = store.createSource({
    name: "Web analytics",
    kind: "mcp",
    projects: ["site-1", "slug-site-2"],
    config: { kind: "mcp", serverName: "analytics", command: "node", args: ["x.js"], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } as SourceConfig,
    mode: "collect",
  }).id;
  const rows = [
    ...Array.from({ length: 30 }, (_, index) => series(`bySlug ${index}`, { project: "slug-site-3" })),
    ...Array.from({ length: 30 }, (_, index) => series(`byId ${index}`, { project: "site-4" })),
    ...Array.from({ length: 24 }, (_, index) => series(`absent ${index}`, {})),
    ...Array.from({ length: 30 }, (_, index) => series(`unmatched ${index}`, { project: "Some Property Name" })),
  ];
  assert.equal(rows.length, 114);
  collect.insertSnapshot(sourceId, { contractVersion: 1, generatedAt: "2026-11-01T00:00:00Z", rawRef: null, revision: "r1", period: { from: "2026-10-01", to: "2026-10-31" }, series: rows, notes: [] }, Date.now());
  const agent = store.createAgent("Traffic", config([sourceId]));
  const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
  runToken = token.issueRunToken(run.id);
});

describe("snapshot reach for a source mapped to a subset of the agent's projects", () => {
  it("returns every series of the source when only sourceId is given, including the ones that match no project", async () => {
    const all = await read(`sourceId=${sourceId}&limit=200`);
    assert.equal(all.total, 114);
    assert.equal(all.series.filter((item) => item.metric.startsWith("unmatched")).length, 30);
    assert.equal(all.series.filter((item) => item.projectId === null).length, 30);
  });

  it("matches a series by the slug or the id in its project dimension", async () => {
    const bySlug = await read(`projectId=site-3&limit=200`);
    assert.equal(bySlug.total, 30);
    assert.ok(bySlug.series.every((item) => item.metric.startsWith("bySlug") && item.projectId === "site-3"));
    const byId = await read(`projectId=slug-site-4&limit=200`);
    assert.equal(byId.total, 30);
    assert.ok(byId.series.every((item) => item.metric.startsWith("byId")));
  });

  it("gives series without a project dimension to the projects the source is marked for, by id or by slug", async () => {
    const one = await read(`projectId=site-1&sourceId=${sourceId}&limit=200`);
    const two = await read(`projectId=site-2&limit=200`);
    assert.equal(one.total, 24);
    assert.equal(two.total, 24);
  });

  it("explains an empty answer for a project the source is not marked for and says how to reach the source's series", async () => {
    const none = await read(`projectId=site-9&sourceId=${sourceId}`);
    assert.equal(none.total, 0);
    assert.equal(none.series.length, 0);
    assert.match(none.note ?? "", /114 series/);
    assert.match(none.note ?? "", /30 .*no project/);
    assert.match(none.note ?? "", /sourceId/);
  });

  it("never gives the series that belong to no project to a project filter, and reaches them through the source", async () => {
    const mapped = await read(`projectId=site-1&limit=200`);
    assert.equal(mapped.total, 24);
    assert.ok(mapped.series.every((item) => item.metric.startsWith("absent")));
    assert.equal(mapped.note, null);
    const unmatched = await read(`sourceId=${sourceId}&metric=unmatched&limit=200`);
    assert.equal(unmatched.total, 30);
  });

  it("says when a source has no snapshot yet, and which filters found nothing for a metric", async () => {
    const fresh = store.createSource({
      name: "Fresh",
      kind: "mcp",
      projects: ["site-1"],
      config: { kind: "mcp", serverName: "fresh", command: "node", args: ["x.js"], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } as SourceConfig,
      mode: "collect",
    }).id;
    store.updateAgent(store.listAgents()[0]?.id as string, { config: config([sourceId, fresh]) });
    const run = store.createAgentRun({ agentId: store.listAgents()[0]?.id as string, revision: 2, trigger: "manual", status: "analyzing" });
    runToken = token.issueRunToken(run.id);
    const none = await read(`sourceId=${fresh}`);
    assert.equal(none.total, 0);
    assert.match(none.note ?? "", /Source .* has no snapshot yet\./);
    const metric = await read(`metric=no-such-metric`);
    assert.match(metric.note ?? "", /No series matched metric "no-such-metric"\./);
    assert.match(metric.note ?? "", /114 series/);
  });
});
