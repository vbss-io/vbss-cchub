import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, ChainConfig, ChainRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-chain-pack-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const chains = await import("../src/operations/chain-store.js");
const pack = await import("../src/operations/pack.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

const agentConfig = (): AgentConfig => ({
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
});

const chainConfig = (stages: string[][], extra: Partial<ChainConfig> = {}): ChainConfig => ({ description: "Both steps", stages: stages.map((agents) => ({ agents })), schedule: { kind: "daily", time: "08:30" }, onFailure: "stop", ...extra });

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
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_chains; DELETE FROM ops_chain_runs; DELETE FROM ops_agent_runs;`);
});

const seed = (): { a: string; b: string; chain: ChainRecord } => {
  const a = store.createAgent("Alpha", agentConfig(), "alpha", "active");
  const b = store.createAgent("Beta", agentConfig(), "beta");
  return { a: a.id, b: b.id, chain: chains.createChain("Pipeline", chainConfig([[a.id], [b.id]]), "pipeline", "active") };
};

describe("pack chains", () => {
  it("exports chains with their agents and round-trips them as paused chains", () => {
    const { chain } = seed();
    const exported = pack.exportPack();
    assert.deepEqual(exported.chains, [{ id: chain.id, name: "Pipeline", config: chain.config }]);

    const plain = JSON.parse(JSON.stringify(exported)) as Record<string, unknown>;
    db.exec(`DELETE FROM ops_chains; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions;`);
    const dry = pack.importPack(plain, { dryRun: true });
    assert.deepEqual(dry.plan.chains, { create: ["pipeline"], update: [], unchanged: [] });
    assert.equal(chains.listChains().length, 0);

    pack.importPack(plain, { dryRun: false });
    const imported = chains.getChain("pipeline") as ChainRecord;
    assert.equal(imported.state, "paused");
    assert.deepEqual(imported.config, chain.config);
    assert.equal(imported.name, "Pipeline");
    assert.deepEqual(pack.importPack(plain, { dryRun: true }).plan.chains, { create: [], update: [], unchanged: ["pipeline"] });
  });

  it("updates a changed chain and pauses it, leaving an unchanged one untouched", () => {
    const { a, chain } = seed();
    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as { chains: { id: string; name: string; config: ChainConfig }[] };
    exported.chains[0] = { id: chain.id, name: "Pipeline", config: chainConfig([[a]], { onFailure: "continue" }) };
    const plan = pack.importPack(exported, { dryRun: false }).plan;
    assert.deepEqual(plan.chains.update, ["pipeline"]);
    const updated = chains.getChain("pipeline") as ChainRecord;
    assert.equal(updated.state, "paused");
    assert.equal(updated.config.onFailure, "continue");

    chains.updateChain("pipeline", { state: "active" });
    exported.chains[0] = { id: chain.id, name: "Renamed", config: updated.config };
    pack.importPack(exported, { dryRun: false });
    const renamed = chains.getChain("pipeline") as ChainRecord;
    assert.equal(renamed.name, "Renamed");
    assert.equal(renamed.state, "active");
  });

  it("brings an archived chain back as paused", () => {
    seed();
    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as { chains: { id: string; name: string; config: ChainConfig }[] };
    chains.updateChain("pipeline", { state: "archived" });
    exported.chains[0] = { ...(exported.chains[0] as { id: string; name: string; config: ChainConfig }), name: "Back" };
    pack.importPack(exported, { dryRun: false });
    assert.equal(chains.getChain("pipeline")?.state, "paused");
  });

  it("leaves out archived chains and warns about chains whose agents are archived", () => {
    const { a, b } = seed();
    chains.createChain("Old", chainConfig([[a]]), "old", "archived");
    store.setAgentState(b, "archived");
    const exported = pack.exportPack();
    assert.deepEqual(exported.chains, []);
    assert.deepEqual(exported.warnings.filter((item) => item.source === "pipeline").map((item) => item.location), ["chain"]);
    assert.match(exported.warnings.find((item) => item.source === "pipeline")?.reason ?? "", /archived or unknown agent/);
  });

  it("imports packs without a chains key and reports an empty plan", () => {
    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as Record<string, unknown>;
    delete exported.chains;
    const result = pack.importPack(exported, { dryRun: true });
    assert.deepEqual(result.plan.chains, { create: [], update: [], unchanged: [] });
  });

  it("rejects chains that reference unknown agents, duplicate ids or invalid configs, naming the path", () => {
    const { a } = seed();
    const base = JSON.parse(JSON.stringify(pack.exportPack())) as Record<string, unknown>;
    const withChains = (items: unknown): Record<string, unknown> => ({ ...base, chains: items });
    assert.throws(() => pack.importPack(withChains([{ id: "x", name: "X", config: chainConfig([["ghost"]]) }]), { dryRun: true }), /chain "x": config.stages references unknown or archived agent "ghost"/);
    assert.throws(() => pack.importPack(withChains([{ id: "x", name: "X", config: chainConfig([[a]]) }, { id: "x", name: "Y", config: chainConfig([[a]]) }]), { dryRun: true }), /chains has duplicate id "x"/);
    assert.throws(() => pack.importPack(withChains([{ id: "x", name: "X", config: { stages: [] } }]), { dryRun: true }), /chains\[0\]: config.stages must be a non-empty array/);
    assert.throws(() => pack.importPack(withChains([{ id: "x", name: "", config: chainConfig([[a]]) }]), { dryRun: true }), /chains\[0\]: chains\[0\].name is required/);
    assert.throws(() => pack.importPack(withChains({}), { dryRun: true }), /pack.chains must be an array/);
    assert.throws(() => pack.importPack(withChains([{ id: "bad id", name: "X", config: chainConfig([[a]]) }]), { dryRun: true }), /chains\[0\].id must match/);
    const archivedInPack = { ...base, agents: (base.agents as { id: string }[]).map((agent) => ({ ...agent, archived: true })), chains: [{ id: "x", name: "X", config: chainConfig([[a]]) }] };
    assert.throws(() => pack.importPack(archivedInPack, { dryRun: true }), /unknown or archived agent/);
    assert.equal(chains.listChains().length, 1);
  });

  it("serves chains in the export route and accepts them in the import route", async () => {
    seed();
    const exported = await s1Request(web.base, "GET", "/ops/pack/export");
    assert.equal((exported.json as { chains: unknown[] }).chains.length, 1);
    db.exec(`DELETE FROM ops_chains;`);
    const dry = await s1Request(web.base, "POST", "/ops/pack/import", { pack: exported.json });
    assert.equal(dry.status, 200, dry.text);
    assert.deepEqual((dry.json as { plan: { chains: { create: string[] } } }).plan.chains.create, ["pipeline"]);
    const real = await s1Request(web.base, "POST", "/ops/pack/import", { pack: exported.json, dryRun: false });
    assert.equal(real.status, 200, real.text);
    assert.equal(chains.getChain("pipeline")?.state, "paused");
  });
});

describe("pack import and the mirrored routine", () => {
  const routineStore = async () => await import("../src/routine-store.js");
  const runner = async () => await import("../src/operations/chain-runner.js");

  it("disables the routine of a chain the import pauses and enables nothing for a new chain", async () => {
    const { chain } = seed();
    const chainRunner = await runner();
    const routines = await routineStore();
    for (const routine of routines.listRoutines()) routines.deleteRoutine(routine.id);
    chainRunner.syncChainRoutine(chain.id);
    assert.equal(routines.getRoutineByChain(chain.id)?.enabled, true);

    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as { chains: { id: string; name: string; config: ChainConfig }[] };
    exported.chains[0] = { id: chain.id, name: "Pipeline", config: { ...chain.config, schedule: { kind: "daily", time: "10:15" } } };
    pack.importPack(exported, { dryRun: false });
    assert.equal(chains.getChain(chain.id)?.state, "paused");
    const routine = routines.getRoutineByChain(chain.id);
    assert.equal(routine?.enabled, false);
    assert.equal(routine?.nextFireAt, null);
    assert.deepEqual(routine?.schedule, { kind: "daily", time: "10:15" });

    db.exec(`DELETE FROM ops_chains;`);
    for (const stale of routines.listRoutines()) routines.deleteRoutine(stale.id);
    pack.importPack(exported, { dryRun: false });
    assert.equal(routines.listRoutines().length, 0);
  });

  it("cancels the running chain run of a chain the import pauses", async () => {
    const { a, chain } = seed();
    const chainRunner = await runner();
    const attached = store.createAgentRun({ agentId: a, revision: 1, trigger: "manual", status: "analyzing" });
    const run = chainRunner.startChainRun(chain.id, { trigger: "manual" });
    assert.equal(run.status, "running");
    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as { chains: { id: string; name: string; config: ChainConfig }[] };
    exported.chains[0] = { id: chain.id, name: "Pipeline", config: { ...chain.config, onFailure: "continue" } };
    pack.importPack(exported, { dryRun: false });
    const closed = chains.getChainRun(run.id);
    assert.equal(closed?.status, "cancelled");
    assert.equal(closed?.steps[1]?.note, "the chain was paused");
    assert.equal(store.getAgentRun(attached.id)?.status, "analyzing");
  });
});
