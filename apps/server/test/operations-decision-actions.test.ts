import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2InitRepo } from "./helpers/s2-env.js";
import type { AgentConfig, AgentRunRecord, DecisionAction, DecisionRecord, OpsReportPayload } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-decision-actions-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const decisions = await import("../src/operations/decision-store.js");
const parse = await import("../src/operations/decision-action-parse.js");
const runner = await import("../src/operations/runner.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const API = "/ops/agent-api";
let web: S1Listening;

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the alpha numbers and keep a short role summary for other agents to read",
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

interface Cast {
  author: { id: string };
  peer: { id: string };
  outsider: { id: string };
  gone: { id: string };
  reader: { id: string };
}

let cast: Cast;

function analyzing(agentId: string, trigger: AgentRunRecord["trigger"] = "manual"): string {
  const agent = store.getAgent(agentId);
  const run = store.createAgentRun({ agentId, revision: agent?.currentRevision ?? 1, trigger, status: "analyzing" });
  return token.issueRunToken(run.id);
}

const call = (method: string, path: string, runToken: string, body?: unknown) => s1Request(web.base, method, `${API}${path}`, body, { "X-Ops-Run-Token": runToken });

const investigate = (option: string, agentId: string, question = "Which invoices are affected?"): DecisionAction => ({ option, kind: "investigate", agentId, question });
const delegate = (option: string, extra: Partial<Extract<DecisionAction, { kind: "delegate" }>> = {}): DecisionAction => ({ option, kind: "delegate", workspace: "pilot", title: "Reissue the certificate", prompt: "Reissue the certificate for the staging host and report the new expiry date.", ...extra });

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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_projects; DELETE FROM ops_settings; DELETE FROM ops_decisions;`);
  store.upsertProject("alpha", "Alpha");
  const peer = store.createAgent("Peer", config(), undefined, "active");
  const outsider = store.createAgent("Outsider", config(), undefined, "active");
  const gone = store.createAgent("Gone", config(), undefined, "archived");
  const author = store.createAgent("Author", config({ permissions: { level: "hub-actions", consults: [peer.id, gone.id] } }), undefined, "active");
  const reader = store.createAgent("Reader", config({ permissions: { level: "read", consults: [peer.id] } }), undefined, "active");
  cast = { author, peer, outsider, gone, reader };
});

const create = (runToken: string, body: Record<string, unknown>) => call("POST", "/decisions", runToken, { question: "The certificate expires in 5 days: what now?", options: ["DNS only", "Reissue now", "Accept the risk"], projects: [], ...body });
const stored = (): DecisionRecord[] => decisions.listDecisions();
const runsAndTasks = (): number => store.listAgentRuns(cast.peer.id).length + store.listAgentRuns(cast.author.id).filter((run) => run.status !== "analyzing").length + delegation.listTasks({ limit: 50, includeArchived: true }).length;

describe("actions on options through the agent api", () => {
  it("stores valid actions of both kinds normalized and starts nothing", async () => {
    const runToken = analyzing(cast.author.id);
    const before = runsAndTasks();
    const res = await create(runToken, {
      actions: [
        investigate("DNS only", cast.peer.id, "  Which records point at the old host?  "),
        delegate("Reissue now", { workspace: "pilot", repo: "repo-a", title: "  Reissue the certificate  " }),
      ],
    });
    assert.equal(res.status, 201, res.text);
    const decision = stored()[0] as DecisionRecord;
    assert.deepEqual(decision.actions, [
      { option: "DNS only", kind: "investigate", agentId: cast.peer.id, question: "Which records point at the old host?" },
      { option: "Reissue now", kind: "delegate", workspace: "pilot", repo: "repo-a", title: "Reissue the certificate", prompt: "Reissue the certificate for the staging host and report the new expiry date." },
    ]);
    assert.equal(decision.actionRun, null);
    assert.equal(runsAndTasks(), before);
  });

  it("lets the author investigate with itself and keeps the old shape when no action is sent", async () => {
    const runToken = analyzing(cast.author.id);
    assert.equal((await create(runToken, { actions: [investigate("DNS only", cast.author.id)] })).status, 201);
    assert.equal((await create(runToken, { question: "Another unrelated question about invoices?" })).status, 201);
    const rows = stored();
    assert.equal(rows.find((item) => item.question.startsWith("Another"))?.actions.length, 0);
    assert.equal(rows.find((item) => item.question.startsWith("The cert"))?.actions.length, 1);
  });

  const refused: [string, () => Record<string, unknown>, RegExp][] = [
    ["an option that is not one of the options", () => ({ actions: [investigate("dns only", cast.peer.id)] }), /option must be one of the options/],
    ["two actions on the same option", () => ({ actions: [investigate("DNS only", cast.peer.id), delegate("DNS only")] }), /only one action is allowed per option/],
    ["six actions", () => ({ options: ["a1", "b2", "c3", "d4", "e5", "f6"], actions: ["a1", "b2", "c3", "d4", "e5", "f6"].map((option) => investigate(option, cast.peer.id)) }), /at most 5 actions/],
    ["an unknown kind", () => ({ actions: [{ option: "DNS only", kind: "restart" }] }), /kind must be one of/],
    ["actions that are not an array", () => ({ actions: { option: "DNS only" } }), /actions must be an array/],
    ["an entry that is not an object", () => ({ actions: ["DNS only"] }), /must be an object/],
    ["an unknown agent", () => ({ actions: [investigate("DNS only", "nobody")] }), /not an Operations agent/],
    ["an archived agent", () => ({ actions: [investigate("DNS only", cast.gone.id)] }), /is archived/],
    ["an agent the author may not consult", () => ({ actions: [investigate("DNS only", cast.outsider.id)] }), /may consult/],
    ["an empty question", () => ({ actions: [investigate("DNS only", cast.peer.id, "   ")] }), /question is required/],
    ["a question over 1000 characters", () => ({ actions: [investigate("DNS only", cast.peer.id, "q".repeat(1001))] }), /question must be at most 1000/],
    ["an unknown workspace", () => ({ actions: [delegate("Reissue now", { workspace: "missing" })] }), /workspace .{1,3}missing.{1,3} not found/],
    ["a repo outside the workspace", () => ({ actions: [delegate("Reissue now", { repo: "other" })] }), /repo .{1,3}other.{1,3} is not in workspace/],
    ["a title over 120 characters", () => ({ actions: [delegate("Reissue now", { title: "t".repeat(121) })] }), /title must be at most 120/],
    ["an empty prompt", () => ({ actions: [delegate("Reissue now", { prompt: "  " })] }), /prompt is required/],
    ["a prompt over 20000 characters", () => ({ actions: [delegate("Reissue now", { prompt: "p".repeat(20_001) })] }), /prompt must be at most 20000/],
    ["a prompt that carries a token", () => ({ actions: [delegate("Reissue now", { prompt: `Reissue it with ghp_${"a".repeat(24)} as the credential` })] }), /looks like a GitHub token/],
    ["a question that carries a password in a URL", () => ({ actions: [investigate("DNS only", cast.peer.id, "Check https://admin:s3cretpass@db.example.test/status")] }), /contains a password/],
    ["a title that carries a token", () => ({ actions: [delegate("Reissue now", { title: `Use ghp_${"b".repeat(24)}` })] }), /looks like a GitHub token/],
  ];
  for (const [name, build, message] of refused) {
    it(`refuses ${name} with a 400 and stores nothing`, async () => {
      const runToken = analyzing(cast.author.id);
      const res = await create(runToken, build());
      assert.equal(res.status, 400, res.text);
      assert.match(res.text, message);
      assert.equal(stored().length, 0);
    });
  }

  it("refuses a delegate action from a read agent and an investigate action it may not consult", async () => {
    const runToken = analyzing(cast.reader.id);
    const delegated = await create(runToken, { actions: [delegate("Reissue now")] });
    assert.equal(delegated.status, 403, delegated.text);
    const sideways = await create(runToken, { actions: [investigate("DNS only", cast.outsider.id)] });
    assert.equal(sideways.status, 403, sideways.text);
    const fine = await create(runToken, { actions: [investigate("DNS only", cast.peer.id)] });
    assert.equal(fine.status, 403, "a read agent cannot create decisions at all");
    assert.equal(stored().length, 0);
  });

  it("refuses a delegate action from a run that answers another agent", async () => {
    const author = store.getAgent(cast.author.id) as { config: AgentConfig };
    const parsed = parse.parseDecisionActions([delegate("Reissue now")], ["Reissue now"], { id: cast.author.id, config: author.config, trigger: "request" });
    assert.deepEqual(parsed.actions, []);
    assert.match(parsed.problems.join(" "), /hub-actions permission level/);
  });

  it("never lets an agent start an action or mark one as started", async () => {
    const runToken = analyzing(cast.author.id);
    for (const extra of [{ runAction: true }, { runAction: false }, { actionOption: "DNS only" }, { expectedUpdatedAt: 1 }, { actionRun: { option: "DNS only", kind: "investigate", status: "completed" } }]) {
      const res = await create(runToken, { actions: [investigate("DNS only", cast.peer.id)], ...extra });
      assert.equal(res.status, 403, res.text);
      assert.match(res.text, /only a person can run it/);
    }
    assert.equal(stored().length, 0);
    const readerToken = analyzing(cast.reader.id);
    assert.equal((await create(readerToken, { runAction: true })).status, 403);
  });

  it("shows an agent which options carry an action but never the text", async () => {
    const runToken = analyzing(cast.author.id);
    await create(runToken, { actions: [delegate("Reissue now", { prompt: "Secret internal step list" })] });
    const listed = await call("GET", "/decisions", runToken);
    const row = (listed.json as { decisions: Record<string, unknown>[] }).decisions[0] as { actions: unknown[]; actionRun?: unknown };
    assert.deepEqual(row.actions, [{ option: "Reissue now", kind: "delegate" }]);
    assert.equal("actionRun" in row, false);
    assert.doesNotMatch(listed.text, /Secret internal/);
  });

  it("is refused for a run token on the human decision routes", async () => {
    const runToken = analyzing(cast.author.id);
    const created = await create(runToken, { actions: [investigate("DNS only", cast.peer.id)] });
    const id = (created.json as { id: string }).id;
    const attempt = await s1Request(web.base, "PATCH", `/ops/decisions/${id}`, { status: "resolved", chosenOption: "DNS only", actionOption: "DNS only", runAction: true, expectedUpdatedAt: 1 }, { "X-Ops-Run-Token": runToken });
    assert.equal(attempt.status, 403);
    assert.equal(decisions.getDecision(id)?.status, "open");
    assert.equal(decisions.getDecision(id)?.actionRun, null);
  });
});

describe("re-raising a decision with actions", () => {
  const raise = (extra: Partial<Parameters<typeof decisions.raiseDecision>[0]> = {}) => {
    const result = decisions.raiseDecision({ reportId: "r1", agentId: cast.author.id, projects: [], question: "Is the renewal going ahead this quarter?", options: ["Renew", "Wait"], owner: null, due: null, ...extra });
    assert.ok(result);
    return result;
  };

  it("replaces the options and the actions when the same agent gives options", () => {
    const first = raise({ actions: [investigate("Wait", cast.peer.id)], now: 1000 });
    const again = raise({ options: ["Renew now", "Renew later"], actions: [delegate("Renew now")], decisionId: first.decision.id, now: 2000 });
    assert.equal(again.outcome, "updated");
    assert.deepEqual(again.decision.options, ["Renew now", "Renew later"]);
    assert.deepEqual(again.decision.actions.map((item) => item.option), ["Renew now"]);
    assert.equal(again.decision.raisedCount, 2);
  });

  it("clears the actions when the same agent re-raises with options and no actions, and keeps both when it gives no options", () => {
    const first = raise({ actions: [investigate("Wait", cast.peer.id)], now: 1000 });
    const kept = raise({ options: [], decisionId: first.decision.id, now: 1500 });
    assert.deepEqual(kept.decision.options, ["Renew", "Wait"]);
    assert.equal(kept.decision.actions.length, 1);
    const cleared = raise({ options: ["Renew", "Wait"], decisionId: first.decision.id, now: 2000 });
    assert.deepEqual(cleared.decision.actions, []);
  });

  it("does not let another agent add or change actions, only add distinct options", () => {
    const first = raise({ actions: [investigate("Wait", cast.peer.id)], now: 1000 });
    const other = raise({ agentId: cast.peer.id, decisionId: first.decision.id, options: ["Escalate to finance"], actions: [delegate("Escalate to finance")], now: 2000 });
    assert.equal(other.outcome, "updated");
    assert.deepEqual(other.decision.options, ["Renew", "Wait", "Escalate to finance"]);
    assert.deepEqual(other.decision.actions, first.decision.actions);
  });

  it("moves updatedAt forward whenever the actions change, even within the same millisecond", () => {
    const first = raise({ actions: [investigate("Wait", cast.peer.id)], now: 5000 });
    const changed = raise({ options: ["Renew", "Wait"], actions: [investigate("Wait", cast.peer.id, "A different question for the same option?")], decisionId: first.decision.id, now: 5000 });
    assert.ok(changed.decision.updatedAt > first.decision.updatedAt, `${changed.decision.updatedAt} > ${first.decision.updatedAt}`);
    assert.notDeepEqual(changed.decision.actions, first.decision.actions);
  });

  it("starts nothing and leaves actionRun empty on create and re-raise", () => {
    const before = runsAndTasks();
    const first = raise({ actions: [investigate("Wait", cast.peer.id), delegate("Renew")], now: 1000 });
    raise({ options: ["Renew", "Wait"], actions: [delegate("Renew")], decisionId: first.decision.id, now: 2000 });
    assert.equal(decisions.getDecision(first.decision.id)?.actionRun, null);
    assert.equal(runsAndTasks(), before);
  });
});

describe("options stop piling up", () => {
  const raiseFrom = (agentId: string, options: string[], decisionId: string | null = null) => {
    const result = decisions.raiseDecision({ reportId: "r1", agentId, projects: [], question: "Should the platform fee change next month?", options, owner: null, due: null, decisionId });
    assert.ok(result);
    return result.decision;
  };

  it("merges across agents only the options that are not near duplicates", () => {
    const first = raiseFrom(cast.author.id, ["Raise the fee", "Keep the fee as it is"]);
    const merged = raiseFrom(cast.peer.id, ["raise the fee!", "Raise the fee now", "Keep fee as is", "Ask the board", "Hold until the audit"], first.id);
    assert.deepEqual(merged.options, ["Raise the fee", "Keep the fee as it is", "Ask the board", "Hold until the audit"]);
  });

  it("treats options with the same normalized text as equal and caps the list at 10", () => {
    const first = raiseFrom(cast.author.id, ["Renew"]);
    const names = ["alpha plan", "bravo scheme", "charlie route", "delta option", "echo variant", "foxtrot branch", "golf choice", "hotel tactic", "india gambit", "juliet maneuver"];
    const merged = raiseFrom(cast.peer.id, ["RENEW.", ...names], first.id);
    assert.equal(merged.options.length, 10);
    assert.equal(merged.options.filter((item) => item.toLowerCase().startsWith("renew")).length, 1);
  });

  it("keeps the helper stable on short tokens and numbers", () => {
    assert.equal(decisions.nearDuplicateOption("Do it", "Do not"), false);
    assert.equal(decisions.nearDuplicateOption("Wait one more week", "Wait one more week."), true);
    assert.equal(decisions.nearDuplicateOption("Investigate the drop now", "Investigate the drop immediately"), true);
    assert.equal(decisions.nearDuplicateOption("Accept the risk", "Allow and force the reissue"), false);
  });
});

describe("actions from a report block", () => {
  const payload = (actions: unknown[], options: string[] = ["Look deeper", "Wait a week"]): OpsReportPayload => ({
    title: "Weekly",
    period: { from: null, to: null },
    summary: "s",
    facts: [],
    gaps: [],
    hypotheses: [],
    recommendations: [],
    decisions: [{ question: "Investigate the 95.7% drop now or wait one more week?", options, owner: null, due: null, actions }],
    sourcesUsed: [],
  });

  it("keeps the valid actions, drops the invalid ones, still creates the decision and notes what was dropped", () => {
    const dropped: string[] = [];
    const [decision] = decisions.recordDecisions({
      reportId: "r1",
      agentId: cast.author.id,
      projects: [],
      payload: payload([investigate("Look deeper", cast.peer.id), investigate("Wait a week", "nobody"), delegate("Look deeper", { workspace: "missing" })]),
      dropped,
    });
    assert.ok(decision);
    assert.deepEqual(decision.actions, [investigate("Look deeper", cast.peer.id)]);
    assert.equal(dropped.length, 2);
    assert.match(dropped.join(" "), /not an Operations agent/);
    assert.match(dropped.join(" "), /only one action is allowed per option|workspace .{1,3}missing.{1,3} not found/);
  });

  it("drops an action with a credential in its text and a delegate from a read agent but keeps the decision", () => {
    const dropped: string[] = [];
    const bad = delegate("Look deeper", { prompt: `Use ghp_${"c".repeat(24)} to log in` });
    const [decision] = decisions.recordDecisions({ reportId: "r1", agentId: cast.reader.id, projects: [], payload: payload([bad, delegate("Wait a week")]), dropped });
    assert.ok(decision);
    assert.deepEqual(decision.actions, []);
    assert.equal(dropped.length, 2);
  });

  it("parses actions from the final message and notes the drop in the run record", () => {
    const fence = "```";
    const block = { ...payload([investigate("Look deeper", cast.peer.id), { option: "Nope", kind: "investigate", agentId: cast.peer.id, question: "q" }]), decisions: payload([]).decisions.map((item) => ({ ...item, actions: [investigate("Look deeper", cast.peer.id), { option: "Nope", kind: "investigate", agentId: cast.peer.id, question: "q" }] })) };
    const parsed = runner.parseOpsReport(`Body\n\n${fence}ops-report\n${JSON.stringify(block)}\n${fence}\n`);
    assert.equal(parsed.payload?.decisions[0]?.actions?.length, 2);
    const absent = runner.parseOpsReport(`Body\n\n${fence}ops-report\n${JSON.stringify(payload([]))}\n${fence}\n`);
    assert.equal(absent.payload?.decisions[0]?.actions, undefined);
  });

  it("puts the action rule in the run prompt, with the delegate rule only for hub-actions agents", () => {
    const build = (level: "read" | "hub-actions"): string => {
      const agent = store.getAgent(level === "read" ? cast.reader.id : cast.author.id) as NonNullable<ReturnType<typeof store.getAgent>>;
      return runner.buildAgentPrompt(agent, agent.config, { sources: [], unavailable: [], serverSources: {}, snapshotSources: [], paths: [], workspaceRoots: [], roots: [] }, Date.now(), [], { hub: runner.hubAccess(agent.config) });
    };
    assert.match(build("read"), /Optional actions on a decision/);
    assert.doesNotMatch(build("read"), /"kind": "delegate"/);
    assert.match(build("hub-actions"), /"kind": "delegate"/);
    assert.match(build("hub-actions"), /no action on options that mean waiting, accepting or doing nothing/);
    assert.match(build("hub-actions"), /nothing runs on its own/);
  });
});

describe("storage", () => {
  it("adds the columns to a table that predates them and reads old rows as no actions", () => {
    const row = db.prepare(`SELECT actions, action_run FROM ops_decisions LIMIT 1`).get();
    assert.equal(row, undefined);
    db.prepare(`INSERT INTO ops_decisions (id, report_id, agent_id, projects, question, options, status, created_at, updated_at) VALUES ('old', 'r', 'a', '[]', 'Old question here?', '["yes"]', 'open', 1, 1)`).run();
    const old = decisions.getDecision("old") as DecisionRecord;
    assert.deepEqual(old.actions, []);
    assert.equal(old.actionRun, null);
  });
});

describe("options must be distinguishable", () => {
  const ZW = "​";
  const twins: [string, string[]][] = [
    ["case", ["Wait", "wait"]],
    ["outer spaces", ["Wait", "  Wait  "]],
    ["inner spacing", ["Wait a week", "Wait   a  week"]],
    ["full-width letters", ["Wait", "Ｗait"]],
    ["a ligature", ["Office hours", "Oﬃce hours"]],
  ];
  for (const [name, options] of twins) {
    it(`refuses options that differ only by ${name} on the tool path`, async () => {
      const runToken = analyzing(cast.author.id);
      const res = await create(runToken, { options });
      assert.equal(res.status, 400, res.text);
      assert.match(res.text, /repeats options\[0\]/);
      assert.equal(stored().length, 0);
    });
  }

  const hidden: [string, string][] = [
    ["a zero-width space", `Wa${ZW}it`],
    ["a zero-width joiner", "Wa‍it"],
    ["a byte order mark", "﻿Wait"],
    ["a bidi control", "Wa‮it"],
    ["a bell", "Wa\u0007it"],
    ["a newline", "Wait\nnow"],
    ["a tab", "Wait\tnow"],
  ];
  for (const [name, option] of hidden) {
    it(`refuses an option with ${name} on the tool path`, async () => {
      const runToken = analyzing(cast.author.id);
      const res = await create(runToken, { options: ["Plain", option] });
      assert.equal(res.status, 400, res.text);
      assert.match(res.text, /control or zero-width/);
      assert.equal(stored().length, 0);
    });
  }

  it("keeps the first of two twins on the report path, drops the later one and its action, and notes it", () => {
    const dropped: string[] = [];
    const [decision] = decisions.recordDecisions({
      reportId: "r1",
      agentId: cast.author.id,
      projects: [],
      payload: {
        title: "Weekly",
        period: { from: null, to: null },
        summary: "s",
        facts: [],
        gaps: [],
        hypotheses: [],
        recommendations: [],
        decisions: [{ question: "Should the platform fee change next month?", options: ["Wait", "wait ", `Ho${ZW}ld`, "Hold", "Escalate"], owner: null, due: null, actions: [investigate("Escalate", cast.peer.id)] }],
        sourcesUsed: [],
      },
      dropped,
    });
    assert.deepEqual(decision?.options, ["Wait", "Hold", "Escalate"]);
    assert.equal(decision?.actions.length, 1);
    assert.equal(dropped.length, 2);
    assert.match(dropped.join(" "), /repeats options\[0\]/);
    assert.match(dropped.join(" "), /control or zero-width/);
  });

  it("stores at most 10 options on every path", () => {
    const many = Array.from({ length: 14 }, (_, index) => `Distinct choice number ${String.fromCharCode(97 + index).repeat(3)}`);
    const dropped: string[] = [];
    const [fromReport] = decisions.recordDecisions({
      reportId: "r1",
      agentId: cast.author.id,
      projects: [],
      payload: { title: "w", period: { from: null, to: null }, summary: "s", facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [{ question: "A report decision with a long list of choices?", options: many, owner: null, due: null }], sourcesUsed: [] },
      dropped,
    });
    assert.equal(fromReport?.options.length, 10);
    assert.match(dropped.join(" "), /at most 10 options/);
    const direct = decisions.raiseDecision({ reportId: "r1", agentId: cast.author.id, projects: [], question: "A direct decision with a long list of choices?", options: many, owner: null, due: null });
    assert.equal(direct?.decision.options.length, 10);
    const replaced = decisions.raiseDecision({ reportId: "r2", agentId: cast.author.id, projects: [], question: "A direct decision with a long list of choices?", options: ["Only one"], owner: null, due: null, decisionId: direct?.decision.id });
    const replacedAgain = decisions.raiseDecision({ reportId: "r3", agentId: cast.author.id, projects: [], question: "A direct decision with a long list of choices?", options: many, owner: null, due: null, decisionId: replaced?.decision.id });
    assert.equal(replacedAgain?.decision.options.length, 10);
  });

  it("refuses more than 10 options on the tool path", async () => {
    const runToken = analyzing(cast.author.id);
    const res = await create(runToken, { options: Array.from({ length: 11 }, (_, index) => `Distinct choice number ${String.fromCharCode(97 + index).repeat(3)}`) });
    assert.equal(res.status, 400, res.text);
    assert.equal(stored().length, 0);
  });

  it("accepts options that really differ", async () => {
    const runToken = analyzing(cast.author.id);
    assert.equal((await create(runToken, { options: ["DNS only", "Reissue now", "Accept the risk", "Wait one more week"] })).status, 201);
  });
});

describe("credentials in action text", () => {
  const delegated = (prompt: string) => create(analyzing(cast.author.id), { actions: [delegate("Reissue now", { prompt })] });

  const refused: [string, string, RegExp][] = [
    ["a DB_PASSWORD assignment", "Connect with DB_PASSWORD=hunter2hunter2 and run the migration", /secret-like name DB_PASSWORD/],
    ["an API_KEY assignment with a colon", "Use API_KEY: 8f3a9c1d2e7b4a60 for the call", /secret-like name API_KEY/],
    ["a JSON password field", 'Send {"password": "abcdefgh12345"} to the endpoint', /secret-like name password/],
    ["a client secret assignment", "client_secret=abcdEFGH1234ijkl", /secret-like name client_secret/],
    ["a PEM private key header", "Use this key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIE", /private key/],
    ["an OpenSSH private key header", "-----BEGIN OPENSSH PRIVATE KEY-----", /private key/],
    ["a token split by a zero-width character", `Use ghp_${"a".repeat(10)}​${"a".repeat(14)} please`, /looks like a GitHub token/],
    ["a PEM header split by a zero-width character", "-----BEGIN PRIV​ATE KEY-----", /private key/],
    ["an assignment whose name is split by a zero-width character", "DB_PASS​WORD=hunter2hunter2", /secret-like name/],
  ];
  for (const [name, prompt, message] of refused) {
    it(`refuses ${name}`, async () => {
      const res = await delegated(prompt);
      assert.equal(res.status, 400, res.text);
      assert.match(res.text, message);
      assert.equal(stored().length, 0);
    });
  }

  it("refuses the same text in a question and in a title", async () => {
    const runToken = analyzing(cast.author.id);
    assert.equal((await create(runToken, { actions: [investigate("DNS only", cast.peer.id, "Is DB_PASSWORD=hunter2hunter2 still valid?")] })).status, 400);
    assert.equal((await create(runToken, { actions: [delegate("Reissue now", { title: "Rotate DB_PASSWORD=hunter2hunter2" })] })).status, 400);
    assert.equal(stored().length, 0);
  });

  const harmless = [
    "Set the PASSWORD variable in the dashboard, then report the new expiry date.",
    "Export API_KEY=<your key> and run the checker.",
    "Export API_KEY=<your-api-key-here> before the call.",
    "Set TOKEN=changeme only in the example file.",
    "Show SECRET=xxxxxxxx as the masked form.",
    "The line reads PASSWORD=******** in the log.",
    "api_key: REDACTED in the log excerpt",
    "Use ${DB_PASSWORD} from the environment.",
    "PASSWORD=short",
    "Run with timeout=30s and retries=5 against the staging host.",
    "Note: the token rotation runs every night and the password policy is unchanged.",
  ];
  for (const text of harmless) {
    it(`lets harmless text through: ${text.slice(0, 40)}`, async () => {
      assert.equal(parse.credentialReason(text), null);
      assert.equal((await delegated(text)).status, 201);
    });
  }
});

describe("repositories of a delegate action", () => {
  it("accepts the repo of a workspace when it is a git root", async () => {
    const res = await create(analyzing(cast.author.id), { actions: [delegate("Reissue now", { repo: "repo-a" })] });
    assert.equal(res.status, 201, res.text);
  });

  it("refuses a repo folder that sits inside another repository without being its root", async () => {
    const outer = join(box.tmp, "outer-api");
    const inner = join(outer, "inner");
    s2InitRepo(outer);
    mkdirSync(inner, { recursive: true });
    writeFileSync(join(box.root, "nestedapi.code-workspace"), JSON.stringify({ folders: [{ name: "inner", path: "../outer-api/inner" }] }));
    const res = await create(analyzing(cast.author.id), { actions: [delegate("Reissue now", { workspace: "nestedapi", repo: "inner" })] });
    assert.equal(res.status, 400, res.text);
    assert.match(res.text, /the repo is not a git repository root/);
    assert.equal(stored().length, 0);
  });
});
