import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, McpSourceConfig, SourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-access-", { HUB_DELEGATION: "1" });

interface HubTool {
  name: string;
  inputSchema: { properties: Record<string, unknown>; additionalProperties: boolean };
  request: (args: Record<string, unknown>) => { method: string; path: string };
}

const here = dirname(fileURLToPath(import.meta.url));
const hub = (await import(pathToFileURL(join(here, "..", "hooks", "ops-hub-mcp.mjs")).href)) as { TOOLS: HubTool[] };
const guardScript = join(here, "..", "hooks", "guard.mjs");
const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const profile = await import("../src/operations/profile.js");
const runner = await import("../src/operations/runner.js");
const pack = await import("../src/operations/pack.js");
const validation = await import("../src/operations/validation.js");
const collect = await import("../src/operations/collect-store.js");
const collector = await import("../src/operations/collector.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const API = "/ops/agent-api";
const envFile = join(box.tmp, "payments.env");
const PAYMENT_SECRET = "sk-payments-secret-0123456789";
const HUB_READ_TOOLS = ["ops_list_projects", "ops_project_overview", "ops_list_agents", "ops_latest_report", "ops_digest", "ops_snapshots", "ops_decisions", "ops_ask", "ops_unmatched_series", "ops_files", "ops_memory", "ops_remember", "ops_confirm_note", "ops_forget", "ops_dashboard_catalog", "ops_dashboard_get"].map((tool) => `mcp__ops-hub__${tool}`);
const COLLECT = { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 };
let web: S1Listening;

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the alpha numbers",
  expectedOutcomes: [],
  projects: ["alpha"],
  sources: [],
  model: null,
  limits: { maxTurns: 8, maxDurationMin: 5, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  ...extra,
});

const mcpConfig = (serverName: string, extra: Partial<McpSourceConfig> = {}): McpSourceConfig => ({ kind: "mcp", serverName, command: "node", args: ["server.js"], env: {}, envFile: null, collect: { ...COLLECT }, ...extra });

const createSource = (name: string, sourceConfig: SourceConfig, mode: "collect" | "investigation" = "collect"): string =>
  store.createSource({ name, kind: sourceConfig.kind, projects: ["alpha"], config: sourceConfig, mode }).id;

const snapshotsOnly = (name = "Payments", serverName = "payments"): string => createSource(name, mcpConfig(serverName, { agentAccess: "snapshots", envFile }));

const seedSnapshot = (sourceId: string, value: number): void => {
  collect.insertSnapshot(
    sourceId,
    {
      contractVersion: 1,
      generatedAt: "2026-11-01T00:00:00Z",
      rawRef: null,
      revision: `r-${sourceId}-${value}`,
      period: { from: "2026-10-01", to: "2026-10-31" },
      series: [{ metric: "revenue", unit: "count", dimensions: {}, points: [{ from: "2026-10-01", to: "2026-10-31", value, completeness: "complete" }] }],
      notes: [],
    },
    Date.now(),
  );
};

function buildProfile(agentConfig: AgentConfig, taskId: string) {
  const agent = store.createAgent(`Agent ${taskId}`, agentConfig);
  const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" });
  return { agent, built: profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: run.id }, taskId) };
}

function guardDecision(policy: unknown, toolName: string): string | null {
  const result = spawnSync(process.execPath, [guardScript], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: toolName, tool_input: {}, cwd: box.tmp }),
    encoding: "utf8",
    env: { ...process.env, HUB_GUARD_SHELL: "0", HUB_GUARD_POLICY: JSON.stringify(policy) },
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.trim();
  return line === "" ? null : (JSON.parse(line) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
}

const call = (method: string, path: string, runToken: string, body?: unknown) => s1Request(web.base, method, `${API}${path}`, body, { "X-Ops-Run-Token": runToken });

function analyzing(agentId: string): string {
  const run = store.createAgentRun({ agentId, revision: 1, trigger: "manual", status: "analyzing" });
  return token.issueRunToken(run.id);
}

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, autonomy: "full", features: { operations: true, delegated: true } });
  writeFileSync(envFile, `PAYMENTS_TOKEN=${PAYMENT_SECRET}\n`);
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
  db.exec(
    `DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_projects; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs;`,
  );
  store.upsertProject("alpha", "Alpha");
});

describe("agent access validation", () => {
  it("defaults to tools and keeps the stored config unchanged when the field is absent or tools", () => {
    const plain = validation.parseSourceInput({ name: "Billing", config: mcpConfig("billing"), mode: "collect" });
    assert.equal("agentAccess" in plain.config, false);
    const tools = validation.parseSourceInput({ name: "Billing", config: { ...mcpConfig("billing"), agentAccess: "tools" }, mode: "investigation" });
    assert.equal("agentAccess" in tools.config, false);
    const nulled = validation.parseSourceConfig({ ...mcpConfig("billing"), agentAccess: null });
    assert.equal("agentAccess" in nulled, false);
    const snapshots = validation.parseSourceInput({ name: "Payments", config: { ...mcpConfig("payments"), agentAccess: "snapshots" }, mode: "collect" });
    assert.equal(snapshots.config.kind === "mcp" ? snapshots.config.agentAccess : null, "snapshots");
    assert.equal(validation.isSnapshotsOnly(snapshots.config), true);
    assert.equal(validation.isSnapshotsOnly(plain.config), false);
    assert.equal(validation.isSnapshotsOnly({ kind: "path", path: box.repoA }), false);
  });

  it("refuses snapshots without the collect mode, unknown values and the field on other kinds", () => {
    assert.throws(() => validation.parseSourceInput({ name: "Payments", config: { ...mcpConfig("payments"), agentAccess: "snapshots" } }), /config.agentAccess "snapshots" requires mode "collect"/);
    assert.throws(() => validation.parseSourceInput({ name: "Payments", config: { ...mcpConfig("payments"), agentAccess: "snapshots" }, mode: "investigation" }), /requires mode "collect"/);
    assert.throws(() => validation.parseSourceConfig({ ...mcpConfig("payments"), agentAccess: "everything" }), /config.agentAccess must be one of: tools, snapshots/);
    assert.throws(() => validation.parseSourceConfig({ kind: "path", path: box.repoA, agentAccess: "snapshots" }), /config.agentAccess is only supported for mcp sources/);
    assert.throws(() => validation.parseSourceConfig({ kind: "workspace", workspace: "pilot", agentAccess: "tools" }), /only supported for mcp sources/);
  });

  it("refuses switching a snapshots-only source to investigation through the source routes", async () => {
    const created = await s1Request(web.base, "POST", "/ops/sources", { name: "Payments", config: { ...mcpConfig("payments"), agentAccess: "snapshots" }, mode: "collect" });
    assert.equal(created.status, 201, created.text);
    const id = (created.json as { id: string; config: McpSourceConfig }).id;
    assert.equal((created.json as { config: McpSourceConfig }).config.agentAccess, "snapshots");
    const patched = await s1Request(web.base, "PUT", `/ops/sources/${id}`, { mode: "investigation" });
    assert.equal(patched.status, 400);
    assert.match(patched.text, /requires mode \\"collect\\"/);
    const widened = await s1Request(web.base, "PUT", `/ops/sources/${id}`, { config: { ...mcpConfig("payments") }, mode: "investigation" });
    assert.equal(widened.status, 200, widened.text);
    assert.equal("agentAccess" in (widened.json as { config: McpSourceConfig }).config, false);
    assert.equal(collector.isCollectSource(store.getSource(snapshotsOnly("Ledger", "ledger")) ?? assert.fail("missing")), true);
  });
});

describe("run profile of a snapshots-only source", () => {
  it("keeps the MCP server out of the run config, allowedTools and guard policy even under full autonomy", () => {
    assert.equal(delegation.getSettings().autonomy, "full");
    const payments = snapshotsOnly();
    const billing = createSource("Billing", mcpConfig("billing"));
    const { built } = buildProfile(config({ sources: [payments, billing] }), "task-access");
    try {
      const written = JSON.parse(readFileSync(built.mcpConfigPath ?? "", "utf8")) as { mcpServers: Record<string, unknown> };
      assert.deepEqual(Object.keys(written.mcpServers).sort(), ["billing", "ops-hub"]);
      assert.deepEqual(built.allowedTools, ["mcp__billing__*", ...HUB_READ_TOOLS]);
      assert.ok(!built.allowedTools?.some((tool) => tool.includes("payments")));
      assert.deepEqual(built.guardPolicy.mcp, ["billing", "ops-hub"]);
      assert.equal(built.permissionMode, "dontAsk");
      assert.equal(built.secrets.includes(PAYMENT_SECRET), false);
      assert.doesNotMatch(built.systemContext, /unavailable/);
      assert.match(guardDecision(built.guardPolicy, "mcp__payments__list_charges") ?? "", /MCP server not allowed in this run/);
      assert.equal(guardDecision(built.guardPolicy, "mcp__billing__list"), null);
      assert.equal(guardDecision(built.guardPolicy, "mcp__ops-hub__ops_snapshots"), null);
    } finally {
      built.cleanup();
    }
  });

  it("plans the source without claiming its server and lists it as snapshot-only in the prompt", () => {
    const payments = snapshotsOnly();
    const twin = createSource("Payments tools", mcpConfig("payments"));
    const agentConfig = config({ sources: [payments, twin] });
    const plan = profile.planSources(agentConfig);
    assert.deepEqual(plan.sources.map((item) => item.id), [payments, twin]);
    assert.deepEqual(plan.snapshotSources, [payments]);
    assert.deepEqual(plan.serverSources, { payments: twin });
    const mcp = profile.buildMcpConfig(plan);
    assert.deepEqual(Object.keys(mcp.mcpServers), ["payments"]);
    assert.deepEqual(mcp.unavailable, []);
    const agent = store.createAgent("Prompted", agentConfig);
    const prompt = runner.buildAgentPrompt(agent, agentConfig, plan, Date.now(), [], { access: runner.promptAccess(plan) });
    assert.ok(prompt.includes(`- ${payments} ("Payments", mcp, collect): ${runner.SNAPSHOT_ONLY_REACH}`));
    assert.match(runner.SNAPSHOT_ONLY_REACH, /^available through Hub snapshots: use ops_snapshots \/ ops_project_overview/);
    assert.ok(prompt.includes(`- ${twin} ("Payments tools", mcp, collect): MCP tools mcp__payments__*`));
    assert.match(runner.buildAgentPrompt(agent, agentConfig, plan, Date.now()), /available through Hub snapshots/);
  });

  it("does not read the env file of a snapshots-only source, so a missing file is not a gap", () => {
    const payments = createSource("Payments", mcpConfig("payments", { agentAccess: "snapshots", envFile: join(box.tmp, "absent.env") }));
    const built = profile.buildMcpConfig(profile.planSources(config({ sources: [payments] })));
    assert.deepEqual(built, { mcpServers: {}, secrets: [], unavailable: [], gaps: [], remoteServers: [] });
  });
});

describe("agent api for a snapshots-only source", () => {
  it("returns the stored snapshots of the source to an agent that lists it", async () => {
    const payments = snapshotsOnly();
    const other = createSource("Other", mcpConfig("other"));
    seedSnapshot(payments, 42);
    seedSnapshot(other, 7);
    const agent = store.createAgent("Reader", config({ sources: [payments] }));
    const runToken = analyzing(agent.id);
    const snapshots = await call("GET", `/snapshots?sourceId=${payments}`, runToken);
    assert.equal(snapshots.status, 200, snapshots.text);
    const rows = snapshots.json as { sources: { sourceId: string }[]; series: { sourceId: string; recent: { value: number }[] }[] };
    assert.deepEqual(rows.series.map((row) => [row.sourceId, row.recent[0]?.value]), [[payments, 42]]);
    assert.deepEqual(rows.sources.map((row) => row.sourceId), [payments]);
    assert.deepEqual((await call("GET", "/snapshots", runToken)).json, snapshots.json);
    const overview = await call("GET", "/projects/alpha/overview", runToken);
    assert.equal(overview.status, 200, overview.text);
    const detail = overview.json as { sources: { id: string }[]; snapshots: { sourceId: string }[] };
    assert.deepEqual(detail.sources.map((item) => item.id), [payments]);
    assert.deepEqual(detail.snapshots.map((item) => item.sourceId), [payments]);
    assert.equal((await call("GET", `/snapshots?sourceId=${other}`, runToken)).status, 403);
  });

  it("offers no agent path that starts a collection or picks a window", async () => {
    const payments = snapshotsOnly();
    seedSnapshot(payments, 42);
    const agent = store.createAgent("Reader", config({ sources: [payments] }));
    const runToken = analyzing(agent.id);
    const windowed = await call("GET", `/snapshots?sourceId=${payments}&from=2020-01-01&to=2020-01-31&lookbackDays=900`, runToken);
    assert.equal(windowed.status, 200);
    assert.deepEqual((windowed.json as { sources: { periodFrom: string; periodTo: string }[] }).sources.map((row) => [row.periodFrom, row.periodTo]), [["2026-10-01", "2026-10-31"]]);
    for (const [method, path] of [
      ["POST", `/sources/${payments}/collect`],
      ["POST", "/collect"],
      ["POST", "/snapshots"],
      ["POST", `/sources/${payments}/test`],
      ["GET", `/sources/${payments}/collections`],
    ] as const) {
      const response = await call(method, path, runToken, method === "POST" ? { sourceId: payments, from: "2020-01-01" } : undefined);
      assert.equal(response.status, 404, `${method} ${path}`);
    }
    const direct = await s1Request(web.base, "POST", `/ops/sources/${payments}/collect`, {}, { "X-Ops-Run-Token": runToken });
    assert.equal(direct.status, 403);
    assert.equal(collector.isCollecting(), false);
    assert.deepEqual(collect.listCollectionRuns(payments), []);
    assert.equal(collect.listSnapshots({ sourceId: payments }).length, 1);
  });

  it("exposes no Hub MCP tool that collects or takes a window", () => {
    assert.ok(hub.TOOLS.every((tool) => !/collect|window|refresh/i.test(tool.name)));
    const snapshots = hub.TOOLS.find((tool) => tool.name === "ops_snapshots") ?? assert.fail("ops_snapshots missing");
    assert.deepEqual(Object.keys(snapshots.inputSchema.properties).sort(), ["cursor", "full", "history", "limit", "metric", "pointsCursor", "projectId", "snapshotId", "sourceId"]);
    assert.equal(snapshots.inputSchema.additionalProperties, false);
    assert.equal(snapshots.request({ sourceId: "payments" }).method, "GET");
    assert.ok(hub.TOOLS.every((tool) => !tool.request({ projectId: "alpha", agentId: "a", sourceId: "s" }).path.includes("collect")));
  });
});

describe("pack round trip", () => {
  it("exports and imports the snapshots-only access and leaves old packs unchanged", () => {
    const payments = snapshotsOnly();
    const billing = createSource("Billing", mcpConfig("billing"));
    const exported = pack.exportPack();
    const exportedPayments = exported.sources.find((item) => item.id === payments)?.config;
    const exportedBilling = exported.sources.find((item) => item.id === billing)?.config;
    assert.equal(exportedPayments?.kind === "mcp" ? exportedPayments.agentAccess : null, "snapshots");
    assert.equal(exportedPayments?.kind === "mcp" ? exportedPayments.envFile : "kept", null);
    assert.equal(exportedBilling !== undefined && "agentAccess" in exportedBilling, false);
    const { warnings: _warnings, ...document } = exported;
    db.exec(`DELETE FROM ops_sources;`);
    const imported = pack.importPack(JSON.parse(JSON.stringify(document)), { dryRun: false });
    assert.deepEqual(imported.plan.sources.create.sort(), [payments, billing].sort());
    const restored = store.getSource(payments)?.config;
    assert.equal(restored?.kind === "mcp" ? restored.agentAccess : null, "snapshots");
    assert.equal(store.getSource(billing)?.config !== undefined && "agentAccess" in (store.getSource(billing)?.config ?? {}), false);
    const again = pack.importPack(JSON.parse(JSON.stringify(document)), { dryRun: true });
    assert.deepEqual(again.plan.sources.unchanged.sort(), [payments, billing].sort());
  });

  it("refuses a pack whose snapshots-only source is not in collect mode", () => {
    const document = {
      format: pack.PACK_FORMAT,
      version: pack.PACK_VERSION,
      timezone: "UTC",
      projects: [],
      sources: [{ id: "payments", name: "Payments", kind: "mcp", projects: [], config: { ...mcpConfig("payments"), agentAccess: "snapshots" }, mode: "investigation" }],
      agents: [],
      audiences: [],
    };
    assert.throws(() => pack.parsePack(document), /sources\[0\].*requires mode "collect"/);
  });
});
