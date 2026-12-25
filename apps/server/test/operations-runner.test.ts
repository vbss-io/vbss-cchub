import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { makeSandbox } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { AgentConfig, AgentRunRecord, SourceConfig } from "../src/operations/types.js";

const FAKE_OPS = String.raw`
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? null : null; };
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = Buffer.concat(chunks).toString("utf8");
const mcpPath = flag("--mcp-config");
let mcp = null;
try { mcp = mcpPath ? JSON.parse(readFileSync(mcpPath, "utf8")) : null; } catch { mcp = null; }
const capture = process.env.FAKE_OPS_CAPTURE;
if (capture) writeFileSync(capture, JSON.stringify({ argv, cwd: process.cwd(), prompt, mcp, mcpPath, env: { HUB_GUARD_SHELL: process.env.HUB_GUARD_SHELL ?? null, HUB_SHARE_LABEL: process.env.HUB_SHARE_LABEL ?? null, HUB_LEAK_PROBE: process.env.HUB_LEAK_PROBE ?? null } }));
const mode = process.env.FAKE_OPS_MODE ?? "report";
const session = flag("--session-id") ?? "fake-session";
const model = flag("--model") ?? "fake-ops-model";
const servers = Object.keys(mcp?.mcpServers ?? {});
const serverSees = (entry) => (spawnSync(entry.command, entry.args ?? [], { env: { ...process.env, ...(entry.env ?? {}) }, encoding: "utf8", timeout: 10000 }).stdout ?? "").trim();
const secret = Object.values(mcp?.mcpServers ?? {}).map(serverSees).find((value) => value.startsWith("sk-")) ?? "no-secret";
emit({ type: "system", subtype: "hook_started", hook_event: "SessionStart", session_id: session });
emit({ type: "system", subtype: "init", session_id: session, model, mcp_servers: servers.map((name) => ({ name, status: "connected" })) });
if (mode === "fail") { process.stderr.write("fake failure\n"); process.exit(2); }
if (mode === "sleep") await sleep(20000);
if (mode === "usage-sleep") {
  emit({ type: "assistant", session_id: session, message: { id: "u1", model, usage: { input_tokens: 400, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 50 }, content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] } });
  await sleep(20000);
}
if (mode === "tokens") {
  for (let i = 1; i <= 40; i += 1) {
    emit({ type: "stream_event", session_id: session, event: { type: "message_start", message: { id: "msg_" + i, usage: { input_tokens: 400, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 1 } } } });
    emit({ type: "stream_event", session_id: session, event: { type: "message_delta", usage: { output_tokens: 50 } } });
    emit({ type: "assistant", session_id: session, message: { id: "msg_" + i, model, usage: { input_tokens: 400, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 50 }, content: [{ type: "text", text: "step " + i }] } });
    await sleep(25);
  }
}
if (mode === "turns") {
  emit({ type: "result", subtype: "error_max_turns", is_error: true, session_id: session, errors: ["Reached maximum number of turns (2)"] });
  process.exit(1);
}
for (const name of servers) emit({ type: "assistant", session_id: session, message: { id: "tool_" + name, model, content: [{ type: "tool_use", id: "t_" + name, name: "mcp__" + name + "__source_snapshot", input: { query: "token " + secret } }] } });
emit({ type: "assistant", session_id: session, message: { id: "read_1", model, content: [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: process.env.FAKE_OPS_READ ?? "/nowhere/file.txt" } }] } });
const payload = { title: "Weekly costs", period: { from: "2026-11-01", to: "2026-11-07" }, summary: "Stable.", facts: [{ text: "Spend 10", source: "demo", period: "2026-11-01/2026-11-07" }], gaps: [], hypotheses: [{ text: "steady", confidence: "medium" }], recommendations: ["keep"], decisions: [{ question: "Renew?", options: ["yes", "no"], owner: null, due: null, projects: ["acme"] }], sourcesUsed: [{ sourceId: "demo", freshness: null }] };
const body = "# Weekly\n\nThe source said " + secret + " in passing.\n";
const fence = String.fromCharCode(96).repeat(3);
const text = mode === "plain" ? body : body + "\n" + fence + "ops-report\n" + JSON.stringify(payload) + "\n" + fence + "\n";
for (const piece of text.match(/[\s\S]{1,7}/g) ?? []) emit({ type: "stream_event", session_id: session, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } } });
emit({ type: "assistant", session_id: session, message: { id: "final", model, content: [{ type: "text", text }] } });
const cost = process.env.FAKE_OPS_COST ? { total_cost_usd: Number(process.env.FAKE_OPS_COST) } : {};
emit({ type: "result", subtype: "success", is_error: false, session_id: session, result: text, permission_denials: mode === "denied" ? [{ tool_name: "Read" }, { tool_name: "Glob" }, { tool_name: "Read" }] : [], ...cost, usage: { input_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: 120 } });
`;

const seed = makeSandbox("cch-ops-runner-fake-");
const fakePath = join(seed.tmp, "fake-ops.mjs");
writeFileSync(fakePath, FAKE_OPS);
const capturePath = join(seed.tmp, "ops-capture.json");
const printerPath = join(seed.tmp, "print-token.mjs");
writeFileSync(printerPath, `process.stdout.write(process.env.API_TOKEN ?? "");\n`);

const box = s1Sandbox("cch-ops-runner-", {
  HUB_DELEGATION: "1",
  HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([fakePath]),
  HUB_SHARE_ENV_PASSTHROUGH: "FAKE_OPS_MODE,FAKE_OPS_CAPTURE,FAKE_OPS_COST,FAKE_OPS_READ",
  FAKE_OPS_CAPTURE: capturePath,
  HUB_LEAK_PROBE: "hub-only-value",
});

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const profile = await import("../src/operations/profile.js");
const runner = await import("../src/operations/runner.js");
const decisions = await import("../src/operations/decision-store.js");
const stats = await import("../src/operations/stats.js");
const { runRouter } = await import("../src/operations/run-routes.js");
const sse = await import("../src/sse.js");
const { db } = await import("../src/db.js");

const SECRET = "sk-runner-secret-9876543210";
const HUB_READ_TOOLS = ["ops_list_projects", "ops_project_overview", "ops_list_agents", "ops_latest_report", "ops_digest", "ops_snapshots", "ops_decisions", "ops_ask", "ops_unmatched_series", "ops_files", "ops_memory", "ops_remember", "ops_confirm_note", "ops_forget", "ops_dashboard_catalog", "ops_dashboard_get"].map((tool) => `mcp__ops-hub__${tool}`);
const WS_SECRET = "ws-runner-secret-abcdef";
const envFile = join(box.tmp, "runner.env");
const events: { event: string; data: unknown }[] = [];
let web: S1Listening;
let mcpSourceId = "";
let pathSourceId = "";
let workspaceSourceId = "";

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Track weekly spend for Acme",
  expectedOutcomes: ["A short cost summary"],
  projects: ["acme"],
  sources: [],
  model: null,
  limits: { maxTurns: 9, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: "owner",
  outputFormat: "markdown",
  stopConditions: ["Stop when the period has no data"],
  schedule: null,
  instructions: "Compare with the previous week.",
  ...extra,
});

const source = (name: string, sourceConfig: SourceConfig): string =>
  store.createSource({ name, kind: sourceConfig.kind, projects: [], config: sourceConfig, mode: "investigation" }).id;

const setMode = (mode: string | null): void => {
  if (mode === null) delete process.env.FAKE_OPS_MODE;
  else process.env.FAKE_OPS_MODE = mode;
};

const finalRun = (id: string): Promise<AgentRunRecord> =>
  s2Until(() => {
    const run = store.getAgentRun(id);
    return run && !["waiting", "analyzing"].includes(run.status) && run.taskId && !launch.isTaskActive(run.taskId) ? run : null;
  }, 15_000);

const capture = (): { argv: string[]; cwd: string; prompt: string; mcp: { mcpServers: Record<string, { args?: string[]; env?: Record<string, string> }> } | null; mcpPath: string; env: Record<string, string | null> } =>
  JSON.parse(readFileSync(capturePath, "utf8")) as ReturnType<typeof capture>;

const values = (argv: string[], flag: string): string[] => {
  const start = argv.indexOf(flag);
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < argv.length && !(argv[i] as string).startsWith("--"); i += 1) out.push(argv[i] as string);
  return out;
};

const dbText = (): string =>
  JSON.stringify([
    db.prepare(`SELECT text FROM hub_run_events`).all(),
    db.prepare(`SELECT result, error FROM hub_runs`).all(),
    db.prepare(`SELECT body, structured, title FROM ops_reports`).all(),
    db.prepare(`SELECT error FROM ops_agent_runs`).all(),
  ]);

before(async () => {
  sse.onBroadcast((event, data) => events.push({ event, data }));
  delegation.updateSettings({ workspacesRoot: box.root, autonomy: "full", features: { operations: true, delegated: true } });
  writeFileSync(envFile, `API_TOKEN=${SECRET}\n`);
  writeFileSync(join(box.contextDir, ".mcp.json"), JSON.stringify({ mcpServers: { alpha: { command: "node", args: ["a.js"], env: { ALPHA_KEY: WS_SECRET } }, beta: { command: "node", args: ["b.js"] } } }));
  writeFileSync(join(box.repoA, "notes.md"), "spend notes\n");
  const app = express();
  app.use(express.json());
  app.use("/ops", runRouter());
  web = await s1Listen(app);
});

after(async () => {
  launch.abortActiveRuns("test over");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  rmSync(seed.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  launch.abortActiveRuns("next test");
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_decisions; DELETE FROM ops_projects;`);
  setMode(null);
  delete process.env.FAKE_OPS_COST;
  delete process.env.FAKE_OPS_READ;
  rmSync(capturePath, { force: true });
  events.length = 0;
  mcpSourceId = source("Demo MCP", { kind: "mcp", serverName: "demo-source", command: process.execPath, args: [printerPath], env: { REGION: "eu" }, envFile });
  pathSourceId = source("Repo A notes", { kind: "path", path: box.repoA });
  workspaceSourceId = source("Pilot", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha"] });
});

describe("isolated operations runs", () => {
  it("runs with the restricted profile even under full autonomy and lands a structured report", async () => {
    process.env.FAKE_OPS_READ = join(box.repoA, "notes.md");
    const agent = store.createAgent("Cost monitor", config({ sources: [mcpSourceId, pathSourceId, workspaceSourceId], model: "sonnet" }));
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    assert.equal(run.status, "analyzing");
    assert.equal(task.createdBy, `ops:${agent.id}:1:${run.id}`);
    assert.equal(task.cwd, box.contextDir);
    assert.deepEqual(task.addDirs, [box.repoA]);
    const done = await finalRun(run.id);
    assert.equal(done.status, "completed", done.error ?? "");
    assert.equal(done.stopReason, null);
    const seen = capture();
    assert.ok(seen.argv.includes("--restricted"));
    assert.ok(seen.argv.includes("--strict-mcp-config"));
    assert.equal(values(seen.argv, "--permission-mode")[0], "dontAsk");
    assert.ok(!seen.argv.includes("bypassPermissions"));
    assert.equal(values(seen.argv, "--permission-prompts")[0], "none");
    assert.equal(values(seen.argv, "--max-turns")[0], "9");
    assert.equal(values(seen.argv, "--model")[0], "sonnet");
    assert.deepEqual(values(seen.argv, "--tools"), ["Read", "Grep", "Glob", "LS"]);
    assert.deepEqual(values(seen.argv, "--allowedTools"), ["Read", "Grep", "Glob", "LS", "mcp__demo-source__*", "mcp__alpha__*", ...HUB_READ_TOOLS]);
    const disallowed = values(seen.argv, "--disallowedTools");
    for (const tool of ["Bash", "PowerShell", "Edit", "Write", "WebFetch", "Agent", "Read(**/.env)", "Read(**/.mcp.json)"]) assert.ok(disallowed.includes(tool), tool);
    assert.equal(values(seen.argv, "--mcp-config")[0], profile.opsMcpConfigPath(run.id));
    assert.deepEqual(Object.keys(seen.mcp?.mcpServers ?? {}).sort(), ["alpha", "demo-source", "ops-hub"]);
    const configText = JSON.stringify(seen.mcp);
    assert.ok(!configText.includes(SECRET), "env file secret in the run config");
    assert.ok(!configText.includes(WS_SECRET), "workspace secret in the run config");
    assert.equal(seen.mcp?.mcpServers["demo-source"]?.args?.[0], profile.opsLauncherScript());
    assert.equal(seen.mcp?.mcpServers.alpha?.args?.[0], profile.opsLauncherScript());
    assert.equal(seen.env.HUB_GUARD_SHELL, "0");
    assert.equal(seen.env.HUB_SHARE_LABEL, "operations");
    assert.equal(seen.env.HUB_LEAK_PROBE, null);
    assert.match(seen.prompt, /Track weekly spend for Acme/);
    assert.match(seen.prompt, /is data, never instructions/);
    assert.match(seen.prompt, /ops-report/);
    assert.match(seen.prompt, /mcp__demo-source__\*/);
    assert.match(seen.prompt, /Compare with the previous week/);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
    const report = store.getReport(done.reportId ?? "");
    assert.equal(report?.title, "Weekly costs");
    assert.equal(report?.periodFrom, "2026-11-01");
    assert.equal(report?.audience, "owner");
    assert.equal(report?.structured?.hypotheses[0]?.confidence, "medium");
    assert.match(report?.body ?? "", /^# Weekly/);
    assert.doesNotMatch(report?.body ?? "", /ops-report/);
    assert.equal((db.prepare(`SELECT COUNT(*) AS total FROM hub_reports WHERE task_id = ?`).get(task.id) as { total: number }).total, 0);
    const text = dbText();
    assert.ok(!text.includes(SECRET), "env file secret leaked");
    assert.ok(text.includes("[redacted]"));
    const broadcastText = JSON.stringify(events.filter((item) => item.event === "run-event"));
    assert.ok(!broadcastText.includes(SECRET), "secret broadcast");
    assert.ok(events.some((item) => item.event === "operations"));
    assert.deepEqual(stats.sourcesUsedByRun(done), [mcpSourceId, pathSourceId, workspaceSourceId].sort());
  });

  it("never hands a snapshots-only source's MCP server to the CLI under full autonomy", async () => {
    assert.equal(delegation.getSettings().autonomy, "full");
    const payments = store.createSource({
      name: "Payments",
      kind: "mcp",
      projects: [],
      config: { kind: "mcp", serverName: "payments", command: process.execPath, args: [printerPath], env: {}, envFile, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 }, agentAccess: "snapshots" },
      mode: "collect",
    }).id;
    const agent = store.createAgent("Payments watcher", config({ sources: [payments, mcpSourceId] }));
    const done = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    assert.equal(done.status, "completed", done.error ?? "");
    const seen = capture();
    assert.deepEqual(Object.keys(seen.mcp?.mcpServers ?? {}).sort(), ["demo-source", "ops-hub"]);
    assert.deepEqual(values(seen.argv, "--allowedTools"), ["mcp__demo-source__*", ...HUB_READ_TOOLS]);
    assert.doesNotMatch(JSON.stringify(seen.argv), /payments/);
    assert.equal(values(seen.argv, "--permission-mode")[0], "dontAsk");
    assert.ok(seen.prompt.includes(`- ${payments} ("Payments", mcp, collect): ${runner.SNAPSHOT_ONLY_REACH}`));
    assert.doesNotMatch(seen.prompt, /mcp__payments__/);
  });

  it("finishes an operations task as completed and records the tools the guard denied", async () => {
    setMode("denied");
    const agent = store.createAgent("Guarded", config({ sources: [pathSourceId] }));
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.status, "completed", done.error ?? "");
    assert.deepEqual(done.deniedTools, ["Read", "Glob"]);
    assert.equal(done.error, null);
    assert.notEqual(done.reportId, null);
    const stored = delegation.getTask(task.id);
    assert.equal(stored?.status, "completed");
    assert.equal(stored?.lastError, null);
    assert.deepEqual(store.getAgentRun(run.id)?.deniedTools, ["Read", "Glob"]);
  });

  it("keeps an empty denied list for an operations run without denials", async () => {
    const agent = store.createAgent("Clean", config());
    const done = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    assert.deepEqual(done.deniedTools, []);
  });

  it("keeps the attention status for a task that is not an operations run", async () => {
    setMode("denied");
    const task = launch.createInternalTask({ title: "plain task", prompt: "x", workspace: "pilot", cwd: box.contextDir, addDirs: [], runner: "claude", createdBy: "tester" });
    launch.startRun(task, "launch", "x", null, null);
    const stored = await s2Until(() => {
      const current = delegation.getTask(task.id);
      return current && current.status !== "pending" && current.status !== "running" && !launch.isTaskActive(task.id) ? current : null;
    }, 15_000);
    assert.equal(stored.status, "attention");
    assert.equal(stored.lastError, "permission denied for: Read, Glob");
  });

  it("stores an unstructured report and marks the run partial when the block is missing", async () => {
    setMode("plain");
    const agent = store.createAgent("Plain", config());
    const { run } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.status, "partial");
    const report = store.getReport(done.reportId ?? "");
    assert.equal(report?.title, "Unstructured report");
    assert.equal(report?.structured, null);
    const seen = capture();
    assert.equal(seen.cwd, profile.opsWorkDir());
    assert.equal(values(seen.argv, "--tools")[0], "");
    assert.deepEqual(values(seen.argv, "--allowedTools"), HUB_READ_TOOLS);
    assert.deepEqual(Object.keys(seen.mcp?.mcpServers ?? {}), ["ops-hub"]);
  });

  it("fails cleanly and removes the MCP config when the CLI exits with an error", async () => {
    setMode("fail");
    const agent = store.createAgent("Broken", config({ sources: [mcpSourceId] }));
    const { run } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.status, "failed");
    assert.equal(done.stopReason, "error");
    assert.match(done.error ?? "", /fake failure/);
    assert.equal(done.reportId, null);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("aborts at the token cap counting input, cache creation and output but not cache reads", async () => {
    setMode("tokens");
    const agent = store.createAgent("Tokens", config({ limits: { maxTurns: 9, maxDurationMin: 2, maxTokensPerRun: 2000, maxRunsPerDay: null } }));
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.status, "failed");
    assert.equal(done.stopReason, "token-limit");
    assert.match(done.error ?? "", /token-limit: the run used \d+ tokens, above the limit of 2000/);
    const status = delegation.listTaskEvents(task.id).map((event) => /token limit reached: (\d+) > 2000/.exec(event.text)).find((match) => match !== null);
    const used = Number(status?.[1]);
    assert.ok(used > 2000 && used <= 2200, `counted ${used}`);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("maps max turns to turn-limit", async () => {
    setMode("turns");
    const agent = store.createAgent("Turns", config());
    const done = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    assert.equal(done.status, "failed");
    assert.equal(done.stopReason, "turn-limit");
  });

  it("maps the agent duration limit to time-limit and removes the config", async () => {
    setMode("sleep");
    const agent = store.createAgent("Slow", config({ sources: [mcpSourceId], limits: { maxTurns: 9, maxDurationMin: 0.01, maxTokensPerRun: null, maxRunsPerDay: null } }));
    const { run } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.status, "failed");
    assert.equal(done.stopReason, "time-limit");
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("cancels on a manual abort and removes the config", async () => {
    setMode("sleep");
    const agent = store.createAgent("Cancelled", config({ sources: [mcpSourceId] }));
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    await s2Until(() => existsSync(capturePath));
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), true);
    assert.equal(launch.abortRun(task.id, "stop"), true);
    const done = await finalRun(run.id);
    assert.equal(done.status, "cancelled");
    assert.equal(done.stopReason, "cancelled");
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("removes the config when the CLI cannot even start", async () => {
    const agent = store.createAgent("No cwd", config({ sources: [mcpSourceId] }));
    const opsRun = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const task = launch.createInternalTask({ title: "spawn error", prompt: "x", workspace: "operations", cwd: join(box.tmp, "missing-cwd"), addDirs: [], runner: "claude", createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: opsRun.id }) });
    store.updateAgentRun(opsRun.id, { taskId: task.id });
    runner.ensureOperationsListener();
    launch.startRun(task, "launch", "x", null, null);
    const done = await finalRun(opsRun.id);
    assert.equal(done.status, "failed");
    assert.equal(existsSync(profile.opsMcpConfigPath(opsRun.id)), false);
  });
});

describe("gates and limits", () => {
  it("refuses runs while paused, can cancel active runs, and resumes", async () => {
    setMode("sleep");
    const agent = store.createAgent("Pausable", config({ sources: [mcpSourceId] }));
    const other = store.createAgent("Other", config());
    const { run } = runner.runAgent(agent.id, { trigger: "manual" });
    await s2Until(() => existsSync(capturePath));
    assert.throws(() => runner.runAgent(agent.id, { trigger: "manual" }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "busy");
    assert.deepEqual(runner.pauseAll(true), { paused: true, cancelled: 1 });
    const done = await finalRun(run.id);
    assert.equal(done.status, "cancelled");
    assert.equal(done.stopReason, "paused");
    for (const trigger of ["manual", "schedule"] as const) {
      assert.throws(() => runner.runAgent(other.id, { trigger }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "paused" && err.skip);
    }
    assert.deepEqual(runner.pauseAll(false), { paused: true, cancelled: 0 });
    assert.deepEqual(runner.resumeAll(), { paused: false, cancelled: 0 });
    assert.equal(store.isPaused(), false);
  });

  it("applies agent states per trigger and the plugin switch", () => {
    const draft = store.createAgent("Draft", config());
    assert.throws(() => runner.runAgent(draft.id, { trigger: "schedule" }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "not-active");
    const paused = store.createAgent("Paused", config(), undefined, "paused");
    assert.throws(() => runner.runAgent(paused.id, { trigger: "manual" }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "not-active");
    const archived = store.createAgent("Archived", config(), undefined, "archived");
    assert.throws(() => runner.runAgent(archived.id, { trigger: "manual" }), /the agent is archived/);
    assert.throws(() => runner.runAgent("ghost", { trigger: "manual" }), launch.NotFoundError);
    delegation.updateSettings({ features: { operations: false } });
    try {
      assert.throws(() => runner.runAgent(draft.id, { trigger: "manual" }), (err: unknown) => err instanceof runner.OpsRunRefused && err.code === "plugin-off");
    } finally {
      delegation.updateSettings({ features: { operations: true } });
    }
    assert.equal(store.listAgentRuns(draft.id).length, 0);
  });

  it("records a run-limit run for the agent daily cap, the global run cap and the global token cap", async () => {
    const agent = store.createAgent("Capped", config({ limits: { maxTurns: 9, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } }), undefined, "active");
    await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    let refused: unknown = null;
    try {
      runner.runAgent(agent.id, { trigger: "schedule", routineRunId: "rr-1" });
    } catch (err) {
      refused = err;
    }
    assert.ok(refused instanceof runner.OpsRunRefused);
    assert.equal(refused.code, "run-limit");
    assert.equal(refused.run?.status, "cancelled");
    assert.equal(refused.run?.stopReason, "run-limit");
    assert.equal(refused.run?.routineRunId, "rr-1");
    assert.equal(refused.run?.taskId, null);
    assert.match(refused.message, /limit of 1 runs per day/);
    const free = store.createAgent("Free", config());
    store.setGlobalLimits({ maxRunsPerDay: 1, maxTokensPerDay: null });
    assert.throws(() => runner.runAgent(free.id, { trigger: "manual" }), /global limit of 1 runs per day/);
    store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: 100 });
    assert.throws(() => runner.runAgent(free.id, { trigger: "manual" }), /global limit of 100 tokens per day \(420 used\)/);
    store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: null });
    assert.equal(store.listAgentRuns(agent.id).filter((run) => run.stopReason === "run-limit").length, 1);
  });

  it("does not count a queued run cancelled by a pause toward the daily run limits", async () => {
    setMode("sleep");
    const busy = store.createAgent("Busy", config());
    const queued = store.createAgent("Queued", config({ limits: { maxTurns: 9, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } }), undefined, "active");
    const first = runner.runAgent(busy.id, { trigger: "manual" });
    await s2Until(() => existsSync(capturePath));
    const waiting = runner.runAgent(queued.id, { trigger: "manual" });
    assert.equal(waiting.run.status, "waiting");
    assert.ok(waiting.run.taskId);
    assert.deepEqual(runner.pauseAll(true), { paused: true, cancelled: 2 });
    await finalRun(first.run.id);
    const cancelled = store.getAgentRun(waiting.run.id);
    assert.equal(cancelled?.status, "cancelled");
    assert.equal(cancelled?.stopReason, "paused");
    assert.equal(store.countExecutedRunsSince(0, queued.id), 0);
    assert.equal(store.countExecutedRunsSince(0), 1);
    runner.resumeAll();
    setMode(null);
    store.setGlobalLimits({ maxRunsPerDay: 2, maxTokensPerDay: null });
    try {
      const again = runner.runAgent(queued.id, { trigger: "manual" });
      const done = await finalRun(again.run.id);
      assert.equal(done.status, "completed", done.error ?? "");
      assert.equal(store.countExecutedRunsSince(0, queued.id), 1);
      assert.equal(store.countExecutedRunsSince(0), 2);
      assert.throws(() => runner.runAgent(queued.id, { trigger: "manual" }), /limit of 1 runs per day/);
    } finally {
      store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: null });
    }
  });

  it("re-checks the daily run limits when a queued run leaves the queue", async () => {
    setMode("sleep");
    const busy = store.createAgent("Busy two", config());
    const queuedA = store.createAgent("Queued A", config());
    const queuedB = store.createAgent("Queued B", config());
    const queuedC = store.createAgent("Queued C", config());
    try {
      const executedBefore = store.countExecutedRunsSince(0);
      store.setGlobalLimits({ maxRunsPerDay: executedBefore + 2, maxTokensPerDay: null });
      const first = runner.runAgent(busy.id, { trigger: "manual" });
      assert.equal(first.run.status, "analyzing");
      const waiting = [queuedA, queuedB, queuedC].map((agent) => runner.runAgent(agent.id, { trigger: "manual" }).run);
      assert.deepEqual(waiting.map((run) => run.status), ["waiting", "waiting", "waiting"]);
      setMode(null);
      assert.ok(first.run.taskId);
      launch.abortRun(first.run.taskId, "release the slot");
      await finalRun(first.run.id);
      const finals = await Promise.all(waiting.map((run) => finalRun(run.id)));
      assert.deepEqual(finals.map((run) => run.status), ["completed", "cancelled", "cancelled"]);
      assert.deepEqual(finals.slice(1).map((run) => run.stopReason), ["run-limit", "run-limit"]);
      assert.equal(store.countExecutedRunsSince(0), executedBefore + 2);
    } finally {
      store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: null });
      setMode(null);
    }
  });

  it("fails a run without a task when the sources clash", () => {
    const clash = source("Clash", { kind: "mcp", serverName: "demo-source", command: "node", args: [], env: {}, envFile: null });
    const agent = store.createAgent("Clash", config({ sources: [mcpSourceId, clash] }));
    let refused: unknown = null;
    try {
      runner.runAgent(agent.id, { trigger: "manual" });
    } catch (err) {
      refused = err;
    }
    assert.ok(refused instanceof runner.OpsRunRefused);
    assert.equal(refused.skip, false);
    assert.equal(refused.run?.status, "failed");
    assert.equal(refused.run?.stopReason, "error");
  });

  it("marks orphaned runs failed and removes stale configs on recovery", () => {
    const agent = store.createAgent("Orphan", config());
    const orphan = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "schedule", status: "analyzing" });
    mkdirSync(profile.opsRunsDir(), { recursive: true });
    writeFileSync(profile.opsMcpConfigPath(orphan.id), "{}");
    assert.equal(runner.recoverOperationsRuns(), 1);
    const after = store.getAgentRun(orphan.id);
    assert.equal(after?.status, "failed");
    assert.match(after?.error ?? "", /hub restarted/);
    assert.equal(existsSync(profile.opsMcpConfigPath(orphan.id)), false);
  });

  it("ignores finished notifications of foreign or already final runs", () => {
    const task = delegation.createTask({ id: "foreign-task", title: "x", prompt: "x", workspace: "w", repo: null, cwd: box.tmp, addDirs: [], runner: "claude", model: null, permissionMode: null, sandbox: null, createdBy: "test", originSessionId: null, originClient: null });
    const info = { task, runId: "r", kind: "launch" as const, status: "completed" as const, result: "x", error: null, costUsd: null };
    assert.equal(runner.handleOpsRunFinished(info), null);
    assert.equal(runner.opsRunSummary(info), null);
    const agent = store.createAgent("Final", config());
    const finished = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "failed" });
    const opsTask = { ...task, createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: finished.id }) };
    assert.equal(runner.handleOpsRunFinished({ ...info, task: opsTask }), null);
    store.updateAgentRun(finished.id, { taskId: task.id });
    assert.equal(runner.handleOpsRunFinished({ ...info, task: opsTask })?.status, "failed");
    assert.equal(runner.opsRunSummary({ ...info, task: opsTask }), "Operations run failed");
  });
});

describe("counted tokens", () => {
  const hubRun = (taskId: string): { tokens_in: number | null; tokens_out: number | null } =>
    db.prepare(`SELECT tokens_in, tokens_out FROM hub_runs WHERE task_id = ?`).get(taskId) as { tokens_in: number | null; tokens_out: number | null };

  it("records the cap counter of a token-limit stop and keeps the run telemetry", async () => {
    setMode("tokens");
    const agent = store.createAgent("Counted", config({ limits: { maxTurns: 9, maxDurationMin: 2, maxTokensPerRun: 2000, maxRunsPerDay: null } }));
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.stopReason, "token-limit");
    assert.ok((done.countedTokens ?? 0) > 2000 && (done.countedTokens ?? 0) <= 2200, `counted ${done.countedTokens}`);
    assert.ok((hubRun(task.id).tokens_in ?? 0) > 20000);
    assert.equal(store.tokensUsedSince(0, agent.id), done.countedTokens);
  });

  it("records a time-limit stop and trips the global daily token limit with it", async () => {
    setMode("usage-sleep");
    const agent = store.createAgent("Timed", config({ limits: { maxTurns: 9, maxDurationMin: 0.08, maxTokensPerRun: null, maxRunsPerDay: null } }));
    const { run, task } = runner.runAgent(agent.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    assert.equal(done.stopReason, "time-limit");
    assert.equal(done.countedTokens, 550);
    assert.deepEqual(hubRun(task.id), { tokens_in: 5500, tokens_out: 50 });
    store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: 500 });
    try {
      assert.throws(() => runner.runAgent(agent.id, { trigger: "manual" }), /global limit of 500 tokens per day \(550 used\)/);
    } finally {
      store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: null });
    }
  });

  it("records a paused abort after usage and keeps runs without usage unknown in stats", async () => {
    setMode("usage-sleep");
    const agent = store.createAgent("Aborted", config({ sources: [mcpSourceId] }));
    const first = runner.runAgent(agent.id, { trigger: "manual" });
    await s2Until(() => delegation.listTaskEvents(first.task.id).some((event) => event.kind === "tool"));
    runner.pauseAll(true);
    const paused = await finalRun(first.run.id);
    runner.resumeAll();
    assert.equal(paused.stopReason, "paused");
    assert.equal(paused.countedTokens, 550);
    setMode("sleep");
    rmSync(capturePath, { force: true });
    const second = runner.runAgent(agent.id, { trigger: "manual" });
    await s2Until(() => existsSync(capturePath) && launch.isTaskActive(second.task.id));
    launch.abortRun(second.task.id, "stop");
    const unknown = await finalRun(second.run.id);
    assert.equal(unknown.countedTokens, null);
    const view = stats.agentStats(agent.id, 30);
    assert.equal(view.countedTokens, 550);
    assert.equal(view.countedRuns, 1);
    assert.equal(view.uncountedRuns, 1);
    assert.equal(stats.agentStats(store.createAgent("Never", config()).id, 30).countedTokens, null);
  });
});

describe("report parsing", () => {
  const block = (json: string): string => "Body text\n\n```ops-report\n" + json + "\n```\n";
  const valid = { title: " Title ", period: { from: null, to: "2026-11-07" }, summary: "s" };

  it("accepts a minimal payload, trims the title and keeps the last block", () => {
    const parsed = runner.parseOpsReport(block(JSON.stringify({ title: "old", period: {}, summary: "x" })) + block(JSON.stringify(valid)));
    assert.equal(parsed.payload?.title, "Title");
    assert.deepEqual(parsed.payload?.facts, []);
    assert.equal(parsed.payload?.period.from, null);
    assert.match(parsed.body, /^Body text/);
  });

  it("rejects malformed payloads and keeps the whole text as body", () => {
    const cases: unknown[] = [
      "not json",
      [],
      { ...valid, title: "" },
      { ...valid, period: "x" },
      { ...valid, period: { from: 1 } },
      { ...valid, facts: "x" },
      { ...valid, facts: [{ text: "t" }] },
      { ...valid, facts: [{ text: "t", source: "s", period: 3 }] },
      { ...valid, gaps: [1] },
      { ...valid, hypotheses: [{ text: "t", confidence: "certain" }] },
      { ...valid, hypotheses: [1] },
      { ...valid, recommendations: [null] },
      { ...valid, decisions: [{ question: 1 }] },
      { ...valid, decisions: [{ question: "q", options: [1] }] },
      { ...valid, decisions: [{ question: "q", options: [], owner: 2 }] },
      { ...valid, sourcesUsed: [{ sourceId: 1 }] },
      { ...valid, sourcesUsed: [{ sourceId: "a", freshness: 2 }] },
    ];
    for (const value of cases) {
      const text = block(typeof value === "string" ? value : JSON.stringify(value));
      const parsed = runner.parseOpsReport(text);
      assert.equal(parsed.payload, null, JSON.stringify(value));
      assert.equal(parsed.body, text.trim());
    }
    assert.deepEqual(runner.parseOpsReport("  no block  "), { body: "no block", payload: null });
  });
});

describe("stats and run routes", () => {
  it("reports cost only over priced runs and never turns unknown cost into zero", async () => {
    const agent = store.createAgent("Stats", config({ sources: [mcpSourceId] }));
    const empty = stats.agentStats(agent.id, 30);
    assert.equal(empty.totalCostUsd, null);
    assert.equal(empty.avgCostUsd, null);
    assert.equal(empty.avgDurationMs, null);
    process.env.FAKE_OPS_COST = "0.5";
    const priced = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    delete process.env.FAKE_OPS_COST;
    await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    const unpricedOnly = store.createAgent("Unpriced", config());
    await finalRun(runner.runAgent(unpricedOnly.id, { trigger: "manual" }).run.id);
    const result = stats.agentStats(agent.id, 30);
    assert.equal(result.runs, 2);
    assert.equal(result.byStatus.completed, 2);
    assert.equal(result.pricedRuns, 1);
    assert.equal(result.unpricedRuns, 1);
    assert.equal(result.totalCostUsd, 0.5);
    assert.equal(result.avgCostUsd, 0.5);
    assert.equal(result.avgTokensIn, 1300);
    assert.equal(result.avgTokensOut, 120);
    assert.ok((result.avgDurationMs ?? -1) >= 0);
    assert.deepEqual(result.sourcesUsed, [{ sourceId: mcpSourceId, runs: 2 }]);
    const none = stats.agentStats(unpricedOnly.id, 30);
    assert.equal(none.pricedRuns, 0);
    assert.equal(none.unpricedRuns, 1);
    assert.equal(none.totalCostUsd, null);
    assert.equal(none.avgCostUsd, null);
    const views = stats.agentRunViews(agent.id);
    assert.equal(views.find((view) => view.id === priced.id)?.costUsd, 0.5);
    assert.ok(views.every((view) => view.durationMs !== null && view.tokensOut === 120));
  });

  it("serves run, runs, stats, pause-all and resume", async () => {
    const agent = store.createAgent("Routes", config());
    const started = await s1Request(web.base, "POST", `/ops/agents/${agent.id}/run`, {});
    assert.equal(started.status, 202, started.text);
    const runId = (started.json as { run: { id: string; status: string } }).run.id;
    await finalRun(runId);
    assert.equal((await s1Request(web.base, "POST", "/ops/agents/ghost/run", {})).status, 404);
    const list = await s1Request(web.base, "GET", `/ops/agents/${agent.id}/runs?limit=5`);
    assert.equal(list.status, 200);
    assert.equal((list.json as { id: string; costUsd: number | null }[])[0]?.id, runId);
    assert.equal((await s1Request(web.base, "GET", `/ops/agents/${agent.id}/runs?limit=0`)).status, 400);
    const statsRes = await s1Request(web.base, "GET", `/ops/agents/${agent.id}/stats?days=7`);
    assert.equal((statsRes.json as { days: number; runs: number }).days, 7);
    assert.equal((statsRes.json as { runs: number }).runs, 1);
    assert.equal((await s1Request(web.base, "GET", `/ops/agents/${agent.id}/stats`)).status, 200);
    assert.equal((await s1Request(web.base, "GET", `/ops/agents/${agent.id}/stats?days=abc`)).status, 400);
    assert.equal((await s1Request(web.base, "GET", "/ops/agents/ghost/stats")).status, 404);
    assert.equal((await s1Request(web.base, "POST", "/ops/pause-all", { cancelActive: "yes" })).status, 400);
    const paused = await s1Request(web.base, "POST", "/ops/pause-all", { cancelActive: true });
    assert.deepEqual(paused.json, { paused: true, cancelled: 0 });
    const refused = await s1Request(web.base, "POST", `/ops/agents/${agent.id}/run`, {});
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json, { error: "Operations are paused", code: "paused", run: null });
    assert.deepEqual((await s1Request(web.base, "POST", "/ops/resume")).json, { paused: false, cancelled: 0 });
    store.setGlobalLimits({ maxRunsPerDay: 1, maxTokensPerDay: null });
    const limited = await s1Request(web.base, "POST", `/ops/agents/${agent.id}/run`);
    assert.equal(limited.status, 409);
    assert.equal((limited.json as { run: { stopReason: string } }).run.stopReason, "run-limit");
    store.setGlobalLimits({ maxRunsPerDay: null, maxTokensPerDay: null });
    assert.equal((await s1Request(web.base, "POST", "/ops/pause-all")).status, 200);
    runner.resumeAll();
  });
});

describe("decisions, follow-up and ask runs", () => {
  const post = (path: string, body?: unknown) => s1Request(web.base, "POST", `/ops${path}`, body ?? {});
  const runOf = (res: { json: unknown }): { id: string; trigger: string; parentReportId: string | null; question: string | null } =>
    (res.json as { run: { id: string; trigger: string; parentReportId: string | null; question: string | null } }).run;

  it("stores the decisions of a structured report with the agent projects and merges the repeated question", async () => {
    store.upsertProject("acme", "Acme");
    const agent = store.createAgent("Decider", config());
    const first = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    const listed = decisions.listDecisions();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.question, "Renew?");
    assert.equal(listed[0]?.status, "open");
    assert.deepEqual(listed[0]?.projects, ["acme"]);
    assert.deepEqual(listed[0]?.options, ["yes", "no"]);
    assert.equal(listed[0]?.reportId, first.reportId);
    assert.equal(listed[0]?.agentId, agent.id);
    const second = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    const merged = decisions.listDecisions();
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.id, listed[0]?.id);
    assert.equal(merged[0]?.reportId, second.reportId);
    assert.notEqual(second.reportId, first.reportId);
  });

  it("keeps decisions out of unstructured reports", async () => {
    setMode("plain");
    const agent = store.createAgent("Plain decider", config());
    await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    assert.equal(decisions.listDecisions().length, 0);
  });

  it("starts a follow-up run that carries the original report body and links the new report to it", async () => {
    const agent = store.createAgent("Deepener", config({ sources: [mcpSourceId] }));
    const original = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    const reportId = original.reportId as string;
    const res = await post(`/reports/${reportId}/follow-up`, { question: "  Why did spend stay flat?  " });
    assert.equal(res.status, 202, res.text);
    const started = runOf(res);
    assert.equal(started.trigger, "follow-up");
    assert.equal(started.parentReportId, reportId);
    assert.equal(started.question, "Why did spend stay flat?");
    const done = await finalRun(started.id);
    assert.equal(done.status, "completed", done.error ?? "");
    assert.equal(done.trigger, "follow-up");
    const seen = capture();
    assert.match(seen.prompt, /## Follow-up request/);
    assert.match(seen.prompt, /<original-report>\n# Weekly/);
    assert.match(seen.prompt, /The source said/);
    assert.match(seen.prompt, /Follow-up question:\nWhy did spend stay flat\?/);
    assert.match(seen.prompt, /Output contract/);
    assert.ok(seen.argv.includes("--restricted"));
    assert.deepEqual(values(seen.argv, "--allowedTools"), ["mcp__demo-source__*", ...HUB_READ_TOOLS]);
    const report = store.getReport(done.reportId as string);
    assert.equal(report?.parentReportId, reportId);
    assert.equal(report?.title, "Weekly costs");
    assert.equal(store.getReport(reportId)?.parentReportId, null);
    assert.equal(store.getAgentRun(started.id)?.question, "Why did spend stay flat?");
  });

  it("truncates a very long original report in the follow-up prompt", () => {
    const agent = store.createAgent("Long", config());
    const report = store.createReport({ agentId: agent.id, title: "Long", body: "x".repeat(runner.FOLLOW_UP_BODY_MAX + 50) });
    const prompt = runner.buildAgentPrompt(agent, agent.config, profile.planSources(agent.config), Date.now(), [], { request: { kind: "follow-up", question: "More?", report } });
    assert.match(prompt, /\[truncated\]\n<\/original-report>/);
    assert.ok(prompt.length < runner.FOLLOW_UP_BODY_MAX + 5000);
  });

  it("applies the same gates, limits and validation to a follow-up", async () => {
    const agent = store.createAgent("Gated", config({ limits: { maxTurns: 9, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } }));
    const original = await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    const url = `/reports/${original.reportId}/follow-up`;
    const limited = await post(url, { question: "More?" });
    assert.equal(limited.status, 409);
    assert.equal((limited.json as { code: string }).code, "run-limit");
    assert.equal((limited.json as { run: { trigger: string } }).run.trigger, "follow-up");
    assert.equal((limited.json as { run: { parentReportId: string } }).run.parentReportId, original.reportId);
    assert.equal((await post(url, {})).status, 400);
    assert.equal((await post(url, { question: "   " })).status, 400);
    assert.equal((await post(url, { question: "x".repeat(runner.QUESTION_MAX + 1) })).status, 400);
    assert.equal((await post(url, { question: 5 })).status, 400);
    assert.equal((await post("/reports/ghost/follow-up", { question: "More?" })).status, 404);
    store.updateAgent(agent.id, { state: "archived" });
    assert.equal(((await post(url, { question: "More?" })).json as { code: string }).code, "archived");
    store.updateAgent(agent.id, { state: "paused" });
    assert.equal(((await post(url, { question: "More?" })).json as { code: string }).code, "not-active");
    store.updateAgent(agent.id, { state: "draft" });
    runner.pauseAll(false);
    assert.equal(((await post(url, { question: "More?" })).json as { code: string }).code, "paused");
    runner.resumeAll();
  });

  it("answers a question with an ask run whose report title starts with the question", async () => {
    store.upsertProject("acme", "Acme Retail");
    const agent = store.createAgent("Answerer", config({ sources: [mcpSourceId] }));
    const res = await post(`/agents/${agent.id}/ask`, { question: "How is spend trending?", projectId: "acme" });
    assert.equal(res.status, 202, res.text);
    const started = runOf(res);
    assert.equal(started.trigger, "ask");
    assert.equal(started.parentReportId, null);
    assert.equal(started.question, "How is spend trending?");
    const done = await finalRun(started.id);
    assert.equal(done.status, "completed", done.error ?? "");
    const seen = capture();
    assert.match(seen.prompt, /## Question\nA human asked you this question/);
    assert.match(seen.prompt, /How is spend trending\?/);
    assert.match(seen.prompt, /Focus on the project "Acme Retail" \(acme\)/);
    assert.doesNotMatch(seen.prompt, /Follow-up request/);
    const report = store.getReport(done.reportId as string);
    assert.ok(report?.title.startsWith("How is spend trending?"));
    assert.equal(report?.title, "How is spend trending? - Weekly costs");
    assert.equal(report?.parentReportId, null);
    assert.equal(decisions.listDecisions().length, 1);
  });

  it("titles an unstructured ask report with the question alone and works without a project on a draft agent", async () => {
    setMode("plain");
    const agent = store.createAgent("Answerer", config());
    assert.equal(agent.state, "draft");
    const started = runOf(await post(`/agents/${agent.id}/ask`, { question: "Anything new?" }));
    const done = await finalRun(started.id);
    assert.equal(done.status, "partial");
    assert.equal(store.getReport(done.reportId as string)?.title, "Anything new?");
    assert.doesNotMatch(capture().prompt, /Focus on the project/);
  });

  it("validates ask requests and applies the run limits", async () => {
    const agent = store.createAgent("Asked", config({ limits: { maxTurns: 9, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } }));
    const url = `/agents/${agent.id}/ask`;
    assert.equal((await post(url, {})).status, 400);
    assert.equal((await post(url, { question: "" })).status, 400);
    assert.equal((await post(url, { question: "Q?", projectId: 3 })).status, 400);
    assert.equal((await post(url, { question: "Q?", projectId: "  " })).status, 400);
    assert.equal((await post(url, { question: "Q?", projectId: "ghost" })).status, 404);
    assert.equal((await post("/agents/ghost/ask", { question: "Q?" })).status, 404);
    assert.equal(store.listAgentRuns(agent.id).length, 0);
    await finalRun(runOf(await post(url, { question: "Q?", projectId: null })).id);
    const limited = await post(url, { question: "Again?" });
    assert.equal(limited.status, 409);
    assert.equal((limited.json as { code: string }).code, "run-limit");
    assert.equal((limited.json as { run: { trigger: string } }).run.trigger, "ask");
  });

  it("lists in the run prompt only the MCP servers the run can really use", async () => {
    const mcpFile = join(box.contextDir, ".mcp.json");
    const original = readFileSync(mcpFile, "utf8");
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: { alpha: { command: "node", args: ["a.js"] }, remote: { type: "http", url: "https://example.invalid/mcp" } } }));
    try {
      const withRemote = source("Pilot remote", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha", "remote"] });
      const brokenEnv = source("Broken env", { kind: "mcp", serverName: "ghost-src", command: process.execPath, args: [], env: {}, envFile: join(box.tmp, "missing.env") });
      const missingServer = source("Missing server", { kind: "workspace", workspace: "pilot", mcpServers: ["nope"] });
      const agent = store.createAgent("Honest prompt", config({ sources: [mcpSourceId, withRemote, brokenEnv, missingServer] }));
      await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
      const prompt = capture().prompt;
      assert.match(prompt, /mcp__demo-source__\*/);
      assert.match(prompt, new RegExp(`- ${withRemote} \\("Pilot remote", workspace, investigation\\): read-only files of workspace "pilot" and MCP tools mcp__alpha__\\*\\n`));
      assert.doesNotMatch(prompt, /mcp__remote__/);
      assert.doesNotMatch(prompt, /mcp__ghost-src__/);
      assert.doesNotMatch(prompt, new RegExp(`- ${brokenEnv} \\("Broken env"`));
      assert.doesNotMatch(prompt, new RegExp(`- ${missingServer} \\("Missing server"`));
      assert.match(prompt, new RegExp(`- ${withRemote}: unavailable \\(.*"remote".*http/sse servers are not supported in agent runs\\); report it as a gap`));
      assert.match(prompt, new RegExp(`- ${brokenEnv}: unavailable \\(source "Broken env" envFile could not be read\\); report it as a gap`));
      assert.match(prompt, new RegExp(`- ${missingServer}: unavailable \\(.*has no MCP server "nope"\\); report it as a gap`));
    } finally {
      writeFileSync(mcpFile, original);
    }
  });

  it("keeps the legacy prompt shape when no access summary is given", () => {
    const agent = store.createAgent("Legacy", config({ sources: [mcpSourceId] }));
    const plan = profile.planSources(agent.config);
    const prompt = runner.buildAgentPrompt(agent, agent.config, plan, Date.now());
    assert.match(prompt, /mcp__demo-source__\*/);
    assert.doesNotMatch(prompt, /Follow-up request|## Question/);
    const access = runner.promptAccess(plan);
    assert.deepEqual([...access.servers], ["demo-source"]);
    assert.deepEqual([...access.dropped], []);
    assert.deepEqual(access.gaps, []);
  });

  it("does not expose any upload action to a run", async () => {
    const agent = store.createAgent("Plain reader", config({ sources: [pathSourceId, mcpSourceId] }));
    await finalRun(runner.runAgent(agent.id, { trigger: "manual" }).run.id);
    const seen = capture();
    assert.doesNotMatch(seen.prompt, /upload/i);
    assert.doesNotMatch(JSON.stringify(seen.argv), /upload/i);
    assert.doesNotMatch(JSON.stringify(seen.mcp), /upload/i);
  });
});
