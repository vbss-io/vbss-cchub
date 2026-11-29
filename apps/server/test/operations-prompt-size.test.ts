import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const box = s1Sandbox("cch-ops-prompt-size-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collect = await import("../src/operations/collect-store.js");
const profile = await import("../src/operations/profile.js");
const runner = await import("../src/operations/runner.js");
const { db } = await import("../src/db.js");
const hub = (await import(pathToFileURL(join(here, "..", "hooks", "ops-hub-mcp.mjs")).href)) as { toolsFor: (level: string) => { name: string; description: string; inputSchema: unknown }[] };

const PROJECTS = 10;
const OPS_RUN_ID = "0f0e0d0c-1111-4222-8333-444455556666";
const ids = Array.from({ length: PROJECTS }, (_, index) => `proj-${index}`);
let sources: string[] = [];
let agentId = "";

const day = (offset: number): string => new Date(Date.UTC(2026, 9, 1 + offset)).toISOString().slice(0, 10);

const custos = (): AgentConfig => ({
  objective: "Track cloud cost and revenue of every project, compare with the previous week and flag relevant deviations with the source of each number.",
  expectedOutcomes: ["Cost summary per project", "Deviations above 10 percent", "Source gaps"],
  projects: ids,
  sources,
  model: null,
  limits: { maxTurns: 40, maxDurationMin: 10, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: "owner",
  outputFormat: "markdown",
  stopConditions: ["Stop when the period has no data", "Stop when a source fails twice"],
  schedule: null,
  instructions: "Compare the last complete week with the previous one. Show cost in dollars and the delta in percent. Never add partial periods to complete ones. List each project without data as a gap, never as zero. Cite source and period of every fact.",
  permissions: { level: "read", consults: [] },
});

function context(): { prompt: string; system: string; tools: string } {
  const agent = store.getAgent(agentId) ?? assert.fail("agent missing");
  const plan = profile.planSources(agent.config);
  return {
    prompt: runner.buildAgentPrompt(agent, agent.config, plan, Date.UTC(2026, 10, 28), [], { access: runner.promptAccess(plan), hub: runner.hubAccess(agent.config) }),
    system: profile.opsSystemContext({ agentId, revision: 1, opsRunId: OPS_RUN_ID }, []),
    tools: JSON.stringify(hub.toolsFor("read").map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))),
  };
}

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  for (const [index, id] of ids.entries()) store.upsertProject(id, `Project Number ${index}`);
  const mcp = (name: string): string =>
    store.createSource({ name, kind: "mcp", projects: [], config: { kind: "mcp", serverName: name.toLowerCase(), command: "node", args: ["x.js"], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } as SourceConfig, mode: "collect" }).id;
  sources = [mcp("AzureCost"), mcp("StripeRevenue"), store.createSource({ name: "Finance", kind: "path", projects: [], config: { kind: "path", path: box.repoA, excludePaths: [] } as SourceConfig, mode: "investigation" }).id];
  agentId = store.createAgent("Custos", custos()).id;
});

after(() => {
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

describe("what goes into an Operations run context", () => {
  it("lists the projects compactly and tells the agent to filter by project first", () => {
    const { prompt, system } = context();
    for (const [index, id] of ids.entries()) assert.ok(prompt.includes(`- ${id} (slug project-number-${index}, "Project Number ${index}")`), id);
    assert.match(system, /start from ops_list_projects, then read one project or source at a time/);
    assert.match(system, /projectId, sourceId, metric, limit, cursor/);
    assert.match(system, /treat that path as off limits: report it as a gap/);
  });

  it("does not grow with the stored snapshots: no overview, series or point is injected", () => {
    const before = context();
    const series = ids.flatMap((id, projectIndex) =>
      Array.from({ length: 12 }, (_, metricIndex) => ({
        metric: `Cost ${metricIndex}`,
        unit: "USD",
        dimensions: { project: id },
        points: Array.from({ length: 30 }, (_, offset) => ({ from: day(offset), to: day(offset), value: projectIndex * 1000 + metricIndex * 31 + offset, completeness: "complete" as const })),
      })),
    );
    assert.ok(series.reduce((total, item) => total + item.points.length, 0) >= 3000);
    collect.insertSnapshot(sources[0] as string, { contractVersion: 1, generatedAt: "2026-11-01T00:00:00Z", rawRef: null, revision: "r1", period: { from: "2026-10-01", to: "2026-10-30" }, series, notes: [] }, Date.now());
    const after = context();
    assert.equal(after.prompt, before.prompt);
    assert.equal(after.system, before.system);
    assert.equal(after.tools, before.tools);
    assert.doesNotMatch(after.prompt, /completeDelta|latestComplete|"points"|Cost 11/);
  });

  it("keeps the static context of the Custos shape small", () => {
    const { prompt, system, tools } = context();
    assert.ok(prompt.length < 4_500, `prompt ${prompt.length}`);
    assert.ok(system.length < 1_800, `system ${system.length}`);
    assert.ok(tools.length < 10_600, `tools ${tools.length}`);
  });
});
