import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { makeSandbox } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { AgentConfig, AgentRunRecord } from "../src/operations/types.js";

const FAKE = String.raw`
import { writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? null : null; };
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
writeFileSync(process.env.FAKE_CAPTURE, Buffer.concat(chunks).toString("utf8"));
const session = flag("--session-id") ?? "fake-session";
emit({ type: "system", subtype: "hook_started", hook_event: "SessionStart", session_id: session });
emit({ type: "system", subtype: "init", session_id: session, model: "fake", mcp_servers: [{ name: "ops-hub", status: "connected" }] });
if (process.env.FAKE_MODE === "fail") { process.stderr.write("fake failure\n"); process.exit(2); }
const fence = String.fromCharCode(96).repeat(3);
const payload = { title: "Answers", period: { from: null, to: null }, summary: "ok", facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] };
const text = "# Report\n\n## Answers to questions\n\nYes.\n\n" + fence + "ops-report\n" + JSON.stringify(payload) + "\n" + fence + "\n";
emit({ type: "assistant", session_id: session, message: { id: "final", model: "fake", content: [{ type: "text", text }] } });
emit({ type: "result", subtype: "success", is_error: false, session_id: session, result: text, permission_denials: [], usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 } });
`;

const seed = makeSandbox("cch-ops-context-fake-");
const fakePath = join(seed.tmp, "fake-context.mjs");
writeFileSync(fakePath, FAKE);
const capturePath = join(seed.tmp, "capture.txt");

const box = s1Sandbox("cch-ops-context-", {
  HUB_DELEGATION: "1",
  HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([fakePath]),
  HUB_SHARE_ENV_PASSTHROUGH: "FAKE_CAPTURE,FAKE_MODE",
  FAKE_CAPTURE: capturePath,
});

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const runner = await import("../src/operations/runner.js");
const memory = await import("../src/operations/agent-memory.js");
const deferred = await import("../src/operations/deferred-store.js");
const decisions = await import("../src/operations/decision-store.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const DAY = 86_400_000;
let web: S1Listening;

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Look into alpha",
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

const finalRun = (id: string): Promise<AgentRunRecord> =>
  s2Until(() => {
    const run = store.getAgentRun(id);
    return run && !["waiting", "analyzing"].includes(run.status) && run.taskId && !launch.isTaskActive(run.taskId) ? run : null;
  }, 15_000);

const total = (table: string): number => (db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;

const captured = (): string => readFileSync(capturePath, "utf8");

function asker(agentId: string, trigger: AgentRunRecord["trigger"] = "manual") {
  const run = store.createAgentRun({ agentId, revision: 1, trigger, status: "analyzing" });
  const runToken = token.issueRunToken(run.id);
  const ask = (body: unknown) => s1Request(web.base, "POST", "/ops/agent-api/ask", body, { "X-Ops-Run-Token": runToken });
  return Object.assign(ask, { finish: () => void store.updateAgentRun(run.id, { status: "completed", finishedAt: Date.now() }) });
}

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use("/ops", operationsRouter());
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
  db.exec(
    `DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_agent_notes; DELETE FROM ops_deferred_questions; DELETE FROM ops_investigations; DELETE FROM ops_messages; DELETE FROM ops_queue; DELETE FROM ops_settings;`,
  );
  delete process.env.FAKE_MODE;
  rmSync(capturePath, { force: true });
  store.upsertProject("alpha", "Alpha");
});

describe("questions left for the next run", () => {
  it("stores a deferred question without starting anything and refuses a fourth one for the same pair", async () => {
    const target = store.createAgent("Target", config());
    const chief = store.createAgent("Chief", config({ permissions: { level: "read", consults: [target.id] } }));
    const ask = asker(chief.id);
    const first = await ask({ agentId: target.id, question: "How is alpha doing?", projectId: "alpha", when: "next-run" });
    assert.equal(first.status, 202);
    const body = first.json as { questionId: string; status: string; agentId: string; note: string };
    assert.deepEqual([body.status, body.agentId], ["deferred", target.id]);
    assert.match(body.note, /nothing starts now/);
    assert.equal(store.listActiveAgentRuns(target.id).length, 0);
    assert.equal(total("ops_investigations"), 0);
    for (const index of [2, 3]) assert.equal((await ask({ agentId: target.id, question: `Question ${index}?`, when: "next-run" })).status, 202);
    const fourth = await ask({ agentId: target.id, question: "Question 4?", when: "next-run" });
    assert.equal(fourth.status, 409);
    assert.match(fourth.text, /3 questions of this agent are already waiting/);
    assert.equal(deferred.countPendingPair(chief.id, target.id), 3);
    const other = store.createAgent("Other", config({ permissions: { level: "read", consults: [target.id] } }));
    assert.equal((await asker(other.id)({ agentId: target.id, question: "From another asker?", when: "next-run" })).status, 202);
  });

  it("refuses unknown targets, targets that are not consulted, archived ones, answer runs and a bad when", async () => {
    const target = store.createAgent("Target", config());
    const stranger = store.createAgent("Stranger", config());
    const archived = store.createAgent("Archived", config());
    const chief = store.createAgent("Chief", config({ projects: ["alpha", "ghost"], permissions: { level: "read", consults: [target.id, archived.id] } }));
    store.setAgentState(archived.id, "archived");
    const ask = asker(chief.id);
    assert.equal((await ask({ agentId: stranger.id, question: "Q?", when: "next-run" })).status, 403);
    const gone = await ask({ agentId: archived.id, question: "Q?", when: "next-run" });
    assert.equal(gone.status, 409);
    assert.match(gone.text, /archived or does not exist/);
    assert.equal((await ask({ agentId: target.id, question: "Q?", projectId: "ghost", when: "next-run" })).status, 404);
    assert.equal((await ask({ agentId: target.id, question: "Q?", when: "later" })).status, 400);
    const answers = await asker(chief.id, "answers")({ agentId: target.id, question: "Q?", when: "next-run" });
    assert.equal(answers.status, 409);
    assert.match(answers.text, /cannot ask other agents/);
    assert.equal((await ask({ agentId: target.id, question: "Q?", when: null })).status, 202);
  });

  it("delivers pending questions to the next run of any trigger but request, and marks them answered with the report", async () => {
    const target = store.createAgent("Target", config());
    const chief = store.createAgent("Chief Analyst", config({ permissions: { level: "read", consults: [target.id] } }));
    const ask = asker(chief.id);
    await ask({ agentId: target.id, question: "How is alpha doing this week?", projectId: "alpha", when: "next-run" });
    ask.finish();
    const forRequest = runner.runAgent(target.id, { trigger: "request", request: { kind: "request", question: "Q", asker: { id: chief.id, name: "Chief Analyst" }, context: "c", project: null } });
    await finalRun(forRequest.run.id);
    assert.doesNotMatch(captured(), /Questions other agents left for you/);
    assert.equal(deferred.pendingDeferredFor(target.id, Date.now()).length, 1);
    const { run } = runner.runAgent(target.id, { trigger: "manual" });
    const done = await finalRun(run.id);
    const prompt = captured();
    assert.match(prompt, /## Questions other agents left for you/);
    assert.match(prompt, /<question from="Chief Analyst" date="\d{4}-\d{2}-\d{2}" project="Alpha">\nHow is alpha doing this week\?\n<\/question>/);
    assert.match(prompt, /report section titled "Answers to questions"/);
    assert.equal(done.status, "completed", done.error ?? "");
    const row = db.prepare(`SELECT status, report_id AS reportId, delivered_run_id AS runId FROM ops_deferred_questions`).get() as { status: string; reportId: string; runId: string };
    assert.deepEqual([row.status, row.reportId, row.runId], ["answered", done.reportId, run.id]);
    const next = runner.runAgent(target.id, { trigger: "manual" });
    await finalRun(next.run.id);
    assert.doesNotMatch(captured(), /Questions other agents left for you/);
  });

  it("keeps the question pending when the run fails and drops questions older than 30 days", async () => {
    const target = store.createAgent("Target", config());
    const chief = store.createAgent("Chief", config({ permissions: { level: "read", consults: [target.id] } }));
    const ask = asker(chief.id);
    await ask({ agentId: target.id, question: "Will this survive?", when: "next-run" });
    ask.finish();
    process.env.FAKE_MODE = "fail";
    const failed = runner.runAgent(target.id, { trigger: "manual" });
    assert.equal((await finalRun(failed.run.id)).status, "failed");
    assert.match(captured(), /Will this survive\?/);
    assert.equal(deferred.pendingDeferredFor(target.id, Date.now()).length, 1);
    deferred.insertDeferred({ askerAgentId: chief.id, targetAgentId: target.id, projectId: null, question: "Ancient question", askerRunId: null, now: Date.now() - 31 * DAY });
    assert.equal(total("ops_deferred_questions"), 2);
    delete process.env.FAKE_MODE;
    const retry = runner.runAgent(target.id, { trigger: "manual" });
    assert.equal((await finalRun(retry.run.id)).status, "completed", "retry");
    assert.doesNotMatch(captured(), /Ancient question/);
    assert.match(captured(), /Will this survive\?/);
    assert.equal(total("ops_deferred_questions"), 1);
    assert.equal(deferred.getDeferred("missing"), null);
  });

  it("still starts a full run for when now, as before", async () => {
    const target = store.createAgent("Target", config(), undefined, "active");
    const chief = store.createAgent("Chief", config({ permissions: { level: "read", consults: [target.id] } }));
    const answer = await asker(chief.id)({ agentId: target.id, question: "Now please?", when: "now" });
    assert.equal(answer.status, 202);
    assert.equal((answer.json as { status: string }).status, "queued");
    assert.equal(total("ops_deferred_questions"), 0);
  });
});

describe("run context", () => {
  it("injects the memory notes of an agent with memory on and the decisions of a hub-actions agent", async () => {
    const other = store.createAgent("Other", config());
    const agent = store.createAgent("Memory keeper", config({ memory: { mode: "notes", maxNotes: 10, ttlDays: 30 }, permissions: { level: "hub-actions", consults: [other.id] } }));
    memory.rememberNote(agent.id, "r0", { text: "Alpha export lags a day", kind: "learning" }, { maxNotes: 10, ttlDays: 30 });
    const open = decisions.raiseDecision({ reportId: "r", agentId: other.id, projects: ["alpha"], question: "Renew the hosting plan?", options: ["yes"], owner: null, due: "2026-12-01", topic: "hosting" });
    const closed = decisions.raiseDecision({ reportId: "r", agentId: other.id, projects: ["alpha"], question: "Move the backups?", options: ["yes"], owner: null, due: null });
    decisions.updateDecision(closed?.decision.id as string, { status: "resolved", resolution: "Moved already" });
    const stranger = store.createAgent("Stranger", config());
    decisions.raiseDecision({ reportId: "r", agentId: stranger.id, projects: ["beta"], question: "Unrelated beta matter?", options: [], owner: null, due: null });
    const { run } = runner.runAgent(agent.id, { trigger: "manual" });
    await finalRun(run.id);
    const prompt = captured();
    assert.match(prompt, /## Memory/);
    assert.match(prompt, /\(learning\) Alpha export lags a day/);
    assert.match(prompt, /## Decisions already in the Hub/);
    assert.ok(prompt.includes(`- ${open?.decision.id} topic=hosting status=open due=2026-12-01: Renew the hosting plan?`));
    assert.match(prompt, /resolved: Move the backups\? => Moved already/);
    assert.doesNotMatch(prompt, /Unrelated beta matter/);
    assert.match(prompt, /Start with ops_digest for your sources or projects\. Open ops_snapshots only for the metrics the digest points at, filtered by source and metric\. Call a source's own MCP tools only for what the Hub does not have\./);
    assert.match(prompt, /which data came from a snapshot \(with its collection time\) and which came from a live query/);
  });

  it("leaves memory and decisions out for a read-level agent or a request run", async () => {
    const reader = store.createAgent("Reader", config({ permissions: { level: "read", consults: [] } }));
    const first = runner.runAgent(reader.id, { trigger: "manual" });
    await finalRun(first.run.id);
    assert.doesNotMatch(captured(), /## Memory|## Decisions already in the Hub/);
    const chief = store.createAgent("Chief", config({ memory: { mode: "notes", maxNotes: 5, ttlDays: 5 }, permissions: { level: "hub-actions", consults: [] } }));
    const second = runner.runAgent(chief.id, { trigger: "request", request: { kind: "request", question: "Q", asker: { id: reader.id, name: "Reader" }, context: "c", project: null } });
    await finalRun(second.run.id);
    assert.doesNotMatch(captured(), /## Decisions already in the Hub/);
    assert.match(captured(), /## Memory[\s\S]*You have no notes yet/);
  });
});
