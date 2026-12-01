import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, DecisionActionRun, DecisionRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-verdict-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const decisions = await import("../src/operations/decision-store.js");
const runner = await import("../src/operations/runner.js");
const profile = await import("../src/operations/profile.js");
const token = await import("../src/operations/run-token.js");
const setupGuide = await import("../src/operations/setup-guide.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const DAY = 86_400_000;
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

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Review",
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

beforeEach(() => {
  db.exec(`DELETE FROM ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
  store.upsertProject("alpha", "Alpha");
});

let serial = 0;
const open = (question = `Raise the budget number ${(serial += 1)}?`, extra: Partial<Parameters<typeof decisions.raiseDecision>[0]> = {}): DecisionRecord => {
  const result = decisions.raiseDecision({ reportId: "r1", agentId: "a1", projects: ["alpha"], question, options: ["yes", "no"], owner: null, due: null, ...extra });
  assert.ok(result);
  return result.decision;
};

const patch = (id: string, body: unknown, headers: Record<string, string> = {}) => s1Request(web.base, "PATCH", `/ops/decisions/${id}`, body, headers);
const get = (id: string): DecisionRecord => decisions.getDecision(id) as DecisionRecord;
const code = (res: { json: unknown }): string => (res.json as { code: string }).code;

const decide = async (decision: DecisionRecord, extra: Record<string, unknown> = {}): Promise<DecisionRecord> => {
  const res = await patch(decision.id, { status: "resolved", chosenOption: "yes", resolution: "Chosen: yes", followUpInDays: 3, ...extra });
  assert.equal(res.status, 200, res.text);
  return res.json as DecisionRecord;
};

const run = (status: DecisionActionRun["status"], extra: Partial<DecisionActionRun> = {}): DecisionActionRun => ({ option: "yes", origin: "owner", kind: "investigate", status, startedAt: 1_000, finishedAt: status === "running" ? null : 2_000, agentRunId: "run-1", reportId: null, taskId: null, agentId: null, summary: null, error: null, ...extra });

describe("It worked", () => {
  it("stores the text, sets outcomeAt, clears the follow-up and marks the decision done", async () => {
    const decision = await decide(open());
    const before = Date.now();
    const res = await patch(decision.id, { status: "resolved", worked: true, outcome: "  The budget held.  " });
    assert.equal(res.status, 200, res.text);
    const body = res.json as DecisionRecord;
    assert.equal(body.status, "resolved");
    assert.equal(body.done, true);
    assert.equal(body.outcome, "The budget held.");
    assert.ok(body.outcomeAt !== null && body.outcomeAt >= before);
    assert.equal(body.followUpAt, null);
    assert.equal(body.chosenOption, "yes");
    assert.deepEqual(body.attempts, []);
    assert.ok(body.updatedAt > decision.updatedAt);
  });

  it("uses Worked. when there is no text and works without status in the body", async () => {
    const decision = await decide(open());
    const res = await patch(decision.id, { worked: true });
    assert.equal(res.status, 200, res.text);
    assert.equal((res.json as DecisionRecord).outcome, "Worked.");
    assert.equal(get(decision.id).done, true);
  });

  it("works while the action is still running", async () => {
    const decision = await decide(open());
    decisions.storeActionRun(decision.id, run("running"), Date.now());
    assert.equal((await patch(decision.id, { worked: true })).status, 200);
  });

  it("is refused on a decision that is not decided, that has an outcome or that is a duplicate", async () => {
    const plain = open();
    const notDecided = await patch(plain.id, { worked: true });
    assert.equal(notDecided.status, 409, notDecided.text);
    assert.equal(code(notDecided), "invalid-transition");
    const judged = await decide(open());
    await patch(judged.id, { worked: true });
    const again = await patch(judged.id, { worked: true });
    assert.equal(again.status, 409, again.text);
    const first = open();
    const second = open();
    decisions.mergeDecision(second.id, first.id);
    assert.equal((await patch(second.id, { worked: false, outcome: "nope" })).status, 409);
    assert.equal(get(second.id).done, false);
  });

  it("reads a done decision as not done once it is reopened by hand, and clears the outcome", async () => {
    const decision = await decide(open());
    await patch(decision.id, { worked: true });
    const reopened = (await patch(decision.id, { status: "open" })).json as DecisionRecord;
    assert.equal(reopened.done, false);
    assert.equal(reopened.outcome, null);
    assert.deepEqual(reopened.attempts, []);
  });
});

describe("It did not work", () => {
  it("reopens the decision, clears the choice and keeps the try, with the action as history", async () => {
    const decision = await decide(open());
    decisions.storeActionRun(decision.id, run("completed", { reportId: "rep-1" }), Date.now());
    const res = await patch(decision.id, { status: "resolved", worked: false, outcome: "The drop continued." });
    assert.equal(res.status, 200, res.text);
    const body = res.json as DecisionRecord;
    assert.equal(body.status, "open");
    assert.equal(body.chosenOption, null);
    assert.equal(body.resolution, null);
    assert.equal(body.outcome, null);
    assert.equal(body.outcomeAt, null);
    assert.equal(body.followUpAt, null);
    assert.equal(body.resolvedAt, null);
    assert.equal(body.done, false);
    assert.equal(body.actionRun?.status, "completed");
    assert.equal(body.actionRun?.reportId, "rep-1");
    assert.deepEqual(body.actionHistory, []);
    assert.ok(body.updatedAt > decision.updatedAt);
    assert.equal(body.attempts.length, 1);
    const attempt = body.attempts[0];
    assert.deepEqual({ ...attempt, at: typeof attempt?.at }, { at: "number", chosenOption: "yes", resolution: "Chosen: yes", outcome: "The drop continued.", actionKind: "investigate", actionStatus: "completed" });
  });

  it("records no action kind when nothing ran and keeps an empty outcome as null", async () => {
    const decision = await decide(open());
    const body = (await patch(decision.id, { worked: false })).json as DecisionRecord;
    assert.deepEqual(body.attempts.map((item) => [item.actionKind, item.actionStatus, item.outcome]), [[null, null, null]]);
  });

  it("keeps the last five attempts, newest first, across five rounds of deciding", async () => {
    const decision = open();
    for (let round = 1; round <= 7; round += 1) {
      await decide(get(decision.id), { chosenOption: round % 2 === 0 ? "no" : "yes", resolution: `round ${round}` });
      const res = await patch(decision.id, { worked: false, outcome: `failed ${round}` });
      assert.equal(res.status, 200, res.text);
    }
    const attempts = get(decision.id).attempts;
    assert.equal(attempts.length, 5);
    assert.deepEqual(attempts.map((item) => item.outcome), ["failed 7", "failed 6", "failed 5", "failed 4", "failed 3"]);
    assert.ok(attempts[0] && attempts[1] && attempts[0].at >= attempts[1].at);
    assert.equal(attempts[0]?.chosenOption, "yes");
    assert.equal(attempts[1]?.chosenOption, "no");
  });

  it("is refused with 409 already-ran while the action is still running and leaves everything untouched", async () => {
    const decision = await decide(open());
    decisions.storeActionRun(decision.id, run("running"), Date.now());
    const shot = JSON.stringify(get(decision.id));
    const res = await patch(decision.id, { worked: false, outcome: "It is not working" });
    assert.equal(res.status, 409, res.text);
    assert.equal(code(res), "already-ran");
    assert.match((res.json as { error: string }).error, /the action is still running/);
    assert.equal(JSON.stringify(get(decision.id)), shot);
  });

  it("lets an agent re-raise the reopened decision as an update, and never as already-resolved", async () => {
    const decision = open("Is the drop in signups real or a tracking problem?");
    await decide(decision);
    await patch(decision.id, { worked: false, outcome: "Still dropping" });
    const again = decisions.raiseDecision({ reportId: "r2", agentId: "a1", projects: ["alpha"], question: "Is the drop in signups real or a tracking problem?", options: ["yes", "no"], owner: null, due: null, source: "report" });
    assert.equal(again?.outcome, "updated");
    assert.equal(again?.decision.id, decision.id);
    assert.equal(again?.decision.attempts.length, 1);
  });
});

describe("what the PATCH must carry for a verdict", () => {
  const refused: [string, Record<string, unknown>, RegExp][] = [
    ["a worked that is not a boolean", { worked: "yes" }, /worked must be a boolean/],
    ["another status", { status: "open", worked: true }, /worked applies to a decided decision/],
    ["an outcome that is not text", { worked: true, outcome: 5 }, /outcome must be a string/],
    ["an outcome over 2000 characters", { worked: true, outcome: "o".repeat(2001) }, /at most 2000 characters/],
    ["a follow-up", { worked: true, followUpInDays: 3 }, /cannot be combined with followUpInDays/],
    ["projects", { worked: false, projects: ["alpha"] }, /cannot be combined with projects/],
  ];
  for (const [name, body, message] of refused) {
    it(`refuses ${name} with a 400 and leaves the decision as it was`, async () => {
      const decision = await decide(open());
      const shot = JSON.stringify(get(decision.id));
      const res = await patch(decision.id, body);
      assert.equal(res.status, 400, res.text);
      assert.match((res.json as { error: string }).error, message);
      assert.equal(JSON.stringify(get(decision.id)), shot);
    });
  }

  it("answers 404 for a missing decision and 403 for a run token", async () => {
    assert.equal((await patch("missing", { worked: true })).status, 404);
    const decision = await decide(open());
    const agent = store.createAgent("Writer", config(), undefined, "active");
    const created = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const res = await patch(decision.id, { worked: true }, { "X-Ops-Run-Token": token.issueRunToken(created.id) });
    assert.equal(res.status, 403);
    assert.equal(get(decision.id).done, false);
    store.updateAgentRun(created.id, { status: "completed", finishedAt: Date.now() });
  });
});

describe("reading the new fields", () => {
  it("lists done and attempts, and reads old rows as not done with no attempts", async () => {
    const decision = await decide(open());
    await patch(decision.id, { worked: true });
    const listed = ((await s1Request(web.base, "GET", "/ops/decisions")).json as DecisionRecord[]).find((item) => item.id === decision.id);
    assert.equal(listed?.done, true);
    assert.deepEqual(listed?.attempts, []);
    const legacy = open();
    db.prepare(`UPDATE ops_decisions SET done = 0, attempts = 'not json' WHERE id = ?`).run(legacy.id);
    assert.deepEqual([get(legacy.id).done, get(legacy.id).attempts], [false, []]);
  });

  it("shows the agent api done and the attempts with their texts cut, and no way to write them", async () => {
    const author = store.createAgent("Author", config({ permissions: { level: "hub-actions", consults: [] } }), undefined, "active");
    const decision = open("A decision the author raised earlier?", { agentId: author.id });
    await decide(decision);
    await patch(decision.id, { worked: false, outcome: "x".repeat(900) });
    const created = store.createAgentRun({ agentId: author.id, revision: 1, trigger: "manual", status: "analyzing" });
    const runToken = token.issueRunToken(created.id);
    const listed = await s1Request(web.base, "GET", "/ops/agent-api/decisions", undefined, { "X-Ops-Run-Token": runToken });
    assert.equal(listed.status, 200, listed.text);
    const row = (listed.json as { decisions: { id: string; done: boolean; attempts: { outcome: string; resolution: string }[]; actionHistory?: unknown }[] }).decisions.find((item) => item.id === decision.id);
    assert.equal(row?.done, false);
    assert.equal(row?.attempts.length, 1);
    assert.equal(row?.attempts[0]?.outcome.length, 303);
    assert.equal("actionHistory" in (row ?? {}), false);
    for (const body of [{ worked: true }, { done: true }, { attempts: [] }]) {
      const attempt = await s1Request(web.base, "PATCH", `/ops/agent-api/decisions/${decision.id}`, body, { "X-Ops-Run-Token": runToken });
      assert.ok(attempt.status === 404 || attempt.status === 403 || attempt.status === 405, `${attempt.status}`);
    }
    const created2 = await s1Request(web.base, "POST", "/ops/agent-api/decisions", { question: "Another decision to open now?", options: ["a", "b"], projects: [], done: true, attempts: [{ outcome: "x" }] }, { "X-Ops-Run-Token": runToken });
    assert.ok(created2.status === 201 || created2.status === 200, created2.text);
    const stored = decisions.listDecisions().find((item) => item.question === "Another decision to open now?");
    assert.deepEqual([stored?.done, stored?.attempts], [false, []]);
    store.updateAgentRun(created.id, { status: "completed", finishedAt: Date.now() });
  });
});

describe("the prompt of an agent", () => {
  it("marks a reopened decision with the number of failed attempts and the latest outcome cut at 140 characters", async () => {
    const agent = store.createAgent("Raiser", config(), "raiser", "active");
    const decision = open("Should we raise the budget for storage?", { agentId: agent.id });
    await decide(decision);
    await patch(decision.id, { worked: false, outcome: "first failure" });
    await decide(get(decision.id));
    await patch(decision.id, { worked: false, outcome: `${"y".repeat(150)}` });
    const reviewer = store.createAgent("Reviewer2", config({ permissions: { level: "hub-actions", consults: [agent.id] } }), "reviewer2", "active");
    const text = runner.buildAgentPrompt(reviewer, reviewer.config, profile.planSources(reviewer.config), Date.now(), [], { decisions: runner.decisionPromptContext(reviewer, "manual", Date.now()) });
    const line = text.split("\n").find((item) => item.startsWith(`- ${decision.id}`)) ?? "";
    assert.match(line, /status=open/);
    assert.ok(line.includes(`| reopened: 2 earlier attempt(s) did not work; latest outcome: ${"y".repeat(140)}...`), line);
    assert.match(text, /do not propose again an option that already failed unless the data changed/);
    assert.match(text, /A decision marked done is settled/);
  });

  it("marks a done decision as settled and does not mark an ordinary open one", async () => {
    const agent = store.createAgent("Reviewer", config({ permissions: { level: "hub-actions", consults: [] } }), "reviewer", "active");
    const done = open("Did the certificate renew in time?", { agentId: agent.id });
    await decide(done);
    await patch(done.id, { worked: true });
    const plain = open("Is the export still failing at night?", { agentId: agent.id });
    const text = runner.buildAgentPrompt(agent, agent.config, profile.planSources(agent.config), Date.now(), [], { decisions: runner.decisionPromptContext(agent, "manual", Date.now()) });
    assert.match(text, new RegExp(`- ${done.id} resolved: [^\\n]*\\| outcome \\(recorded by a human \\d{4}-\\d{2}-\\d{2}\\): Worked\\. \\| done: it worked, settled`));
    const plainLine = text.split("\n").find((item) => item.startsWith(`- ${plain.id}`)) ?? "";
    assert.doesNotMatch(plainLine, /reopened/);
  });
});

describe("the setup guide", () => {
  it("explains deciding, judging the result and reopening after it did not work", () => {
    const text = setupGuide.setupGuideMarkdown();
    for (const word of ["decides a decision (the API status stays `resolved`)", "\"It worked\" stores the outcome", "`done: true`", "\"It did not work\" reopens the decision in the same step", "`attempts` (at most 5, newest first", "reopened: N earlier attempt(s) did not work", "no tool of this Hub writes `done` or `attempts`"]) assert.ok(text.includes(word), word);
  });
});

describe("timestamps", () => {
  it("moves updatedAt on every verdict even in the same millisecond", async () => {
    const decision = await decide(open());
    const first = get(decision.id).updatedAt;
    const judged = decisions.recordVerdict(decision.id, { worked: false, outcome: "again" }, first - DAY);
    assert.ok(judged.updatedAt > first);
  });
});
