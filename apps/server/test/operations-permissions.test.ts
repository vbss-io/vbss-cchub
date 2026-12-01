import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-permissions-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const validation = await import("../src/operations/validation.js");
const pack = await import("../src/operations/pack.js");
const profile = await import("../src/operations/profile.js");
const runner = await import("../src/operations/runner.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const BASE = "/ops";
let web: S1Listening;

const rawConfig = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ objective: "Watch", projects: [], sources: [], ...extra });
const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({ ...validation.parseAgentConfig(rawConfig()), ...extra });
const ACTION_TOOLS = ["ops_create_decision", "ops_notify", "ops_open_investigation", "ops_propose_delegation", "ops_dashboard_propose"].map((tool) => `mcp__ops-hub__${tool}`);

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use(BASE, operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_settings;`);
});

describe("permissions validation", () => {
  it("parses level and consults, removes duplicates and keeps old configs without the field", () => {
    assert.equal("permissions" in validation.parseAgentConfig(rawConfig()), false);
    assert.equal("permissions" in validation.parseAgentConfig(rawConfig({ permissions: null })), false);
    assert.deepEqual(validation.parseAgentConfig(rawConfig({ permissions: {} })).permissions, { level: "read", consults: [] });
    assert.deepEqual(validation.parseAgentConfig(rawConfig({ permissions: { level: "hub-actions", consults: ["a", "b", "a"] } })).permissions, { level: "hub-actions", consults: ["a", "b"] });
    assert.throws(() => validation.parseAgentConfig(rawConfig({ permissions: { level: "admin" } })), /config.permissions.level must be one of: read, hub-actions/);
    assert.throws(() => validation.parseAgentConfig(rawConfig({ permissions: { consults: "a" } })), /config.permissions.consults must be an array/);
    assert.throws(() => validation.parseAgentConfig(rawConfig({ permissions: [] })), /config.permissions must be an object/);
  });

  it("defaults to read with no consults and checks self and unknown consults", () => {
    assert.deepEqual(validation.permissionsOf(config()), { level: "read", consults: [] });
    const withConsults = config({ permissions: { level: "read", consults: ["me", "ghost"] } });
    assert.throws(() => validation.assertConsults(withConsults, "me", () => true), /cannot include the agent itself/);
    assert.throws(() => validation.assertConsults(withConsults, null, (id) => id === "me"), /unknown agent "ghost"/);
    assert.doesNotThrow(() => validation.assertConsults(config(), "me", () => false));
  });
});

describe("agent routes", () => {
  it("store consults of existing agents and refuse unknown, archived and self consults", async () => {
    const helper = store.createAgent("Helper", config());
    const archived = store.createAgent("Gone", config());
    store.setAgentState(archived.id, "archived");
    const unknown = await s1Request(web.base, "POST", `${BASE}/agents`, { name: "Chief", config: rawConfig({ permissions: { consults: ["ghost"] } }) });
    assert.equal(unknown.status, 400);
    assert.match(unknown.text, /unknown agent \\"ghost\\"/);
    assert.equal((await s1Request(web.base, "POST", `${BASE}/agents`, { name: "Chief", config: rawConfig({ permissions: { consults: [archived.id] } }) })).status, 400);
    const created = await s1Request(web.base, "POST", `${BASE}/agents`, { name: "Chief", config: rawConfig({ permissions: { level: "hub-actions", consults: [helper.id] } }) });
    assert.equal(created.status, 201);
    const chief = created.json as { id: string; config: AgentConfig };
    assert.deepEqual(chief.config.permissions, { level: "hub-actions", consults: [helper.id] });
    const self = await s1Request(web.base, "PUT", `${BASE}/agents/${chief.id}`, { config: rawConfig({ permissions: { consults: [chief.id] } }) });
    assert.equal(self.status, 400);
    assert.match(self.text, /cannot include the agent itself/);
    const plain = await s1Request(web.base, "POST", `${BASE}/agents`, { name: "Plain", config: rawConfig() });
    assert.equal("permissions" in (plain.json as { config: AgentConfig }).config, false);
  });
});

describe("pack", () => {
  const packOf = (agents: unknown[]): Record<string, unknown> => ({ format: pack.PACK_FORMAT, version: pack.PACK_VERSION, timezone: "UTC", projects: [], sources: [], agents, audiences: [] });

  it("imports consults of agents in the pack or already installed and exports them back", () => {
    const installed = store.createAgent("Installed", config(), "installed");
    const doc = packOf([
      { id: "observer", name: "Observer", config: rawConfig() },
      { id: "chief", name: "Chief", config: rawConfig({ permissions: { level: "hub-actions", consults: ["observer", installed.id] } }) },
    ]);
    const result = pack.importPack(doc, { dryRun: false });
    assert.deepEqual(result.plan.agents.create, ["observer", "chief"]);
    assert.deepEqual(store.getAgent("chief")?.config.permissions, { level: "hub-actions", consults: ["observer", installed.id] });
    const exported = pack.exportPack().agents.find((agent) => agent.id === "chief");
    assert.deepEqual(exported?.config.permissions, { level: "hub-actions", consults: ["observer", installed.id] });
    assert.equal("permissions" in (pack.exportPack().agents.find((agent) => agent.id === "observer")?.config ?? {}), false);
    assert.deepEqual(pack.importPack(pack.exportPack(), { dryRun: true }).plan.agents.update, []);
  });

  it("refuses unknown and self consults", () => {
    assert.throws(() => pack.importPack(packOf([{ id: "chief", name: "Chief", config: rawConfig({ permissions: { consults: ["ghost"] } }) }]), { dryRun: true }), /agent "chief": config.permissions.consults references unknown agent "ghost"/);
    assert.throws(() => pack.importPack(packOf([{ id: "chief", name: "Chief", config: rawConfig({ permissions: { consults: ["chief"] } }) }]), { dryRun: true }), /cannot include the agent itself/);
  });
});

describe("run profile and prompt", () => {
  const profileOf = (agentConfig: AgentConfig) => {
    const agent = store.createAgent("Agent", agentConfig);
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    return { run, built: profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: run.id }, "task-permissions") };
  };

  it("gives read-level agents only the read tools and blocks the action tools", () => {
    const { run, built } = profileOf(config());
    try {
      for (const tool of ACTION_TOOLS) {
        assert.ok(!built.allowedTools?.includes(tool), tool);
        assert.ok(built.disallowedTools?.includes(tool), tool);
      }
      assert.ok(built.allowedTools?.includes("mcp__ops-hub__ops_ask"));
      const written = JSON.parse(readFileSync(built.mcpConfigPath ?? "", "utf8")) as { mcpServers: Record<string, { env: Record<string, string> }> };
      const hubEnv = written.mcpServers["ops-hub"]?.env ?? {};
      assert.equal(hubEnv.OPS_HUB_TOOLS, "read");
      assert.equal(token.runOfToken(hubEnv.OPS_RUN_TOKEN)?.id, run.id);
      assert.ok(built.secrets.includes(hubEnv.OPS_RUN_TOKEN ?? ""));
      assert.match(built.systemContext, /ops-hub/);
    } finally {
      built.cleanup();
    }
  });

  it("gives hub-actions agents every Hub tool", () => {
    const { built } = profileOf(config({ permissions: { level: "hub-actions", consults: [] } }));
    try {
      for (const tool of ACTION_TOOLS) {
        assert.ok(built.allowedTools?.includes(tool), tool);
        assert.ok(!built.disallowedTools?.includes(tool), tool);
      }
    } finally {
      built.cleanup();
    }
  });

  it("gives request runs of a hub-actions agent only the read tools", () => {
    const agent = store.createAgent("Agent", config({ permissions: { level: "hub-actions", consults: [] } }));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "request", status: "analyzing" });
    const built = profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: run.id }, "task-request");
    try {
      for (const tool of ACTION_TOOLS) {
        assert.ok(!built.allowedTools?.includes(tool), tool);
        assert.ok(built.disallowedTools?.includes(tool), tool);
      }
      const written = JSON.parse(readFileSync(built.mcpConfigPath ?? "", "utf8")) as { mcpServers: Record<string, { env: Record<string, string> }> };
      assert.equal(written.mcpServers["ops-hub"]?.env.OPS_HUB_TOOLS, "read");
    } finally {
      built.cleanup();
    }
    assert.equal(runner.hubAccess(agent.config, "request").level, "read");
    assert.equal(runner.hubAccess(agent.config, "manual").level, "hub-actions");
    const prompt = runner.buildAgentPrompt(agent, agent.config, profile.planSources(agent.config), Date.now(), [], { hub: runner.hubAccess(agent.config, "request") });
    assert.match(prompt, /Permission level: read/);
    assert.doesNotMatch(prompt, /ops_notify/);
  });

  it("keeps the ops-hub server name for the Hub", () => {
    const taken = store.createSource({ name: "Taken", kind: "mcp", projects: [], config: { kind: "mcp", serverName: "ops-hub", command: "node", args: [], env: {}, envFile: null }, mode: "investigation" }).id;
    const workspace = store.createSource({ name: "Pilot", kind: "workspace", projects: [], config: { kind: "workspace", workspace: "pilot", mcpServers: ["ops-hub"] }, mode: "investigation" }).id;
    const plan = profile.planSources(config({ sources: [taken, workspace] }));
    assert.deepEqual(plan.sources, []);
    assert.deepEqual(plan.unavailable.map((item) => item.reason), [profile.RESERVED_SERVER_PROBLEM, profile.RESERVED_SERVER_PROBLEM]);
  });

  it("describes the Hub tools, the level and the consulted agents in the run prompt", () => {
    const helper = store.createAgent("Helper", config());
    const chief = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [helper.id, "ghost"] } }));
    const plan = profile.planSources(chief.config);
    const prompt = runner.buildAgentPrompt(chief, chief.config, plan, Date.now(), [], { hub: runner.hubAccess(chief.config) });
    assert.match(prompt, /## Hub tools \(MCP server ops-hub\)/);
    assert.match(prompt, /Permission level: hub-actions/);
    assert.match(prompt, new RegExp(`"Helper" \\(${helper.id}\\), "ghost" \\(ghost\\)`));
    assert.match(prompt, /a human must approve/);
    const reader = runner.buildAgentPrompt(helper, helper.config, plan, Date.now(), [], { hub: runner.hubAccess(helper.config) });
    assert.match(reader, /Permission level: read/);
    assert.match(reader, /You cannot ask other agents in this run/);
    assert.doesNotMatch(reader, /ops_notify/);
    assert.doesNotMatch(runner.buildAgentPrompt(helper, helper.config, plan, Date.now()), /## Hub tools/);
  });

  it("refuses request and answer runs for paused and archived agents", () => {
    const paused = store.createAgent("Paused", config(), undefined, "paused");
    const archived = store.createAgent("Archived", config(), undefined, "archived");
    for (const trigger of ["request", "answers"] as const) {
      assert.throws(() => runner.runAgent(paused.id, { trigger }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "not-active");
      assert.throws(() => runner.runAgent(archived.id, { trigger }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "archived");
    }
    assert.deepEqual(store.listAgentRuns(paused.id), []);
  });
});
