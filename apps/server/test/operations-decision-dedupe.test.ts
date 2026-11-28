import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, DecisionRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-dedupe-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const decisions = await import("../src/operations/decision-store.js");
const runner = await import("../src/operations/runner.js");
const profile = await import("../src/operations/profile.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-11-10T12:00:00Z");
let web: S1Listening;
let agentA = "";
let agentB = "";

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch",
  expectedOutcomes: [],
  projects: ["alpha", "beta"],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  permissions: { level: "hub-actions", consults: [] },
  ...extra,
});

interface Raise {
  agent?: string;
  question: string;
  options?: string[];
  owner?: string | null;
  due?: string | null;
  projects?: string[];
  topic?: string | null;
  decisionId?: string | null;
  report?: string;
  now?: number;
}

function raise(input: Raise) {
  const result = decisions.raiseDecision({
    reportId: input.report ?? "report-1",
    agentId: input.agent ?? agentA,
    projects: input.projects ?? ["alpha"],
    question: input.question,
    options: input.options ?? ["yes", "no"],
    owner: input.owner ?? null,
    due: input.due ?? null,
    topic: input.topic,
    decisionId: input.decisionId,
    now: input.now ?? NOW,
  });
  return result ?? assert.fail("expected a result");
}

const open = (question: string, extra: Partial<Raise> = {}): DecisionRecord => raise({ question, ...extra }).decision;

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
  db.exec(`DELETE FROM ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports;`);
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
  agentA = store.createAgent("Agent A", config()).id;
  agentB = store.createAgent("Agent B", config()).id;
});

describe("similarity helpers", () => {
  it("keeps tokens of four letters or more and any token with a digit", () => {
    assert.deepEqual([...decisions.significantTokens("Do we renew the Q4 plan for AWS?")].sort(), ["plan", "q4", "renew"]);
    assert.equal(decisions.similarity(new Set(), new Set(["plan"])), 0);
    assert.equal(decisions.similarity(new Set(["plan", "renew"]), new Set(["plan", "cost"])), 1 / 3);
  });

  it("parses a topic slug", () => {
    assert.equal(decisions.parseTopic(undefined), null);
    assert.equal(decisions.parseTopic(null), null);
    assert.equal(decisions.parseTopic("renew-plan-2026"), "renew-plan-2026");
    for (const value of ["Renew", "-renew", "a b", "x".repeat(61), 4]) assert.throws(() => decisions.parseTopic(value), /must be a slug/);
  });
});

describe("dedupe matrix", () => {
  it("updates the decision named by decisionId, across agents, and counts the re-raise", () => {
    const first = raise({ question: "Renew the plan?", owner: "ana", due: "2026-12-01", projects: ["alpha"] });
    assert.equal(first.outcome, "created");
    const again = raise({ agent: agentB, question: "Renew the plan on the yearly tier?", options: ["yearly", "monthly"], owner: "bo", projects: ["beta"], decisionId: first.decision.id, report: "report-2", now: NOW + HOUR });
    assert.equal(again.outcome, "updated");
    assert.equal(again.decision.id, first.decision.id);
    assert.equal(again.decision.agentId, agentA);
    assert.equal(again.decision.raisedCount, 2);
    assert.equal(again.decision.question, "Renew the plan on the yearly tier?");
    assert.deepEqual(again.decision.options, ["yearly", "monthly"]);
    assert.equal(again.decision.owner, "bo");
    assert.equal(again.decision.due, "2026-12-01");
    assert.deepEqual(again.decision.projects, ["beta"]);
    assert.equal(again.decision.reportId, "report-2");
    assert.equal(decisions.listDecisions({ now: NOW }).length, 1);
  });

  it("keeps stored fields when the re-raise gives none and ignores an unknown decisionId", () => {
    const first = raise({ question: "Renew the plan?", owner: "ana", due: "2026-12-01", options: ["yes"], projects: ["alpha"] });
    const again = raise({ question: "Renew the plan?", options: [], projects: [], topic: "renewal", now: NOW + HOUR });
    assert.equal(again.outcome, "updated");
    assert.deepEqual([again.decision.owner, again.decision.due, again.decision.options, again.decision.projects, again.decision.topic], ["ana", "2026-12-01", ["yes"], ["alpha"], "renewal"]);
    const stray = raise({ question: "Completely different matter about storage?", decisionId: "does-not-exist", now: NOW + 2 * HOUR });
    assert.equal(stray.outcome, "created");
    assert.notEqual(stray.decision.id, first.decision.id);
  });

  it("updates by topic even when the question changed and across agents", () => {
    const first = raise({ question: "Should we move the backups to cold storage?", topic: "backup-tier" });
    const again = raise({ agent: agentB, question: "Cold storage for backups: yes or no?", topic: "backup-tier", now: NOW + HOUR });
    assert.equal(again.outcome, "updated");
    assert.equal(again.decision.id, first.decision.id);
    assert.equal(again.decision.question, "Cold storage for backups: yes or no?");
    assert.equal(again.decision.raisedCount, 2);
  });

  it("updates by normalized question across agents", () => {
    const first = raise({ question: "Renew the plan?" });
    const again = raise({ agent: agentB, question: "  renew THE plan " });
    assert.equal(again.outcome, "updated");
    assert.equal(again.decision.id, first.decision.id);
  });

  it("merges a similar question without overwriting it, keeping the earlier due and adding new options", () => {
    const first = raise({ question: "Should we renew the hosting contract with provider Acme in December?", options: ["renew", "cancel"], due: "2026-12-05", projects: ["alpha"], report: "report-1" });
    const merged = raise({ agent: agentB, question: "Renew hosting contract Acme December", options: ["cancel", "negotiate"], due: "2026-12-01", projects: ["alpha", "beta"], report: "report-2", now: NOW + HOUR });
    assert.equal(merged.outcome, "merged");
    assert.equal(merged.decision.id, first.decision.id);
    assert.equal(merged.decision.question, first.decision.question);
    assert.equal(merged.decision.raisedCount, 2);
    assert.equal(merged.decision.reportId, "report-2");
    assert.equal(merged.decision.due, "2026-12-01");
    assert.deepEqual(merged.decision.options, ["renew", "cancel", "negotiate"]);
    assert.deepEqual(merged.decision.projects, ["alpha"]);
    const later = raise({ question: "Renew hosting contract Acme December please", due: "2026-12-20", options: [], now: NOW + 2 * HOUR });
    assert.equal(later.outcome, "merged");
    assert.equal(later.decision.due, "2026-12-01");
    assert.equal(later.decision.raisedCount, 3);
  });

  it("keeps an existing due when the other is not a date, takes the only one present and caps merged options at ten", () => {
    const first = raise({ question: "Should we renew the hosting contract with provider Acme in December?", due: "next quarter", options: [] });
    const withText = raise({ question: "Renew hosting contract Acme December", due: "2026-12-01", options: Array.from({ length: 12 }, (_, index) => `option ${index}`) });
    assert.equal(withText.outcome, "merged");
    assert.equal(withText.decision.due, "next quarter");
    assert.equal(withText.decision.options.length, 10);
    const noDue = raise({ question: "Should we pause the analytics subscription for Zeta next month?", due: null });
    const gotDue = raise({ question: "Pause analytics subscription Zeta next month", due: "2026-12-09" });
    assert.equal(noDue.decision.id, gotDue.decision.id);
    assert.equal(gotDue.decision.due, "2026-12-09");
    assert.notEqual(first.decision.id, noDue.decision.id);
  });

  it("does not merge below the threshold, with disjoint projects, or when nothing is significant", () => {
    raise({ question: "Should we renew the hosting contract with provider Acme in December?", projects: ["alpha"] });
    assert.equal(raise({ question: "Renew the domain registration for Acme", projects: ["alpha"] }).outcome, "created");
    assert.equal(raise({ question: "Renew hosting contract Acme December", projects: ["beta"] }).outcome, "created");
    assert.equal(raise({ question: "Go? Now? Why?" }).outcome, "created");
    assert.equal(raise({ question: "Go? Now? Why?", agent: agentB }).outcome, "updated");
    assert.equal(decisions.listDecisions({ now: NOW }).length, 4);
  });

  it("merges when either project list is empty", () => {
    const first = raise({ question: "Should we renew the hosting contract with provider Acme in December?", projects: [] });
    const merged = raise({ question: "Renew hosting contract Acme December", projects: ["alpha"] });
    assert.equal(merged.outcome, "merged");
    assert.equal(merged.decision.id, first.decision.id);
  });

  it("creates nothing when a matching decision was resolved in the last 30 days and says how it was settled", () => {
    const first = raise({ question: "Renew the plan?", topic: "renewal" });
    decisions.updateDecision(first.decision.id, { status: "resolved", resolution: "Renewed for a year" }, NOW + HOUR);
    for (const input of [{ question: "Renew the plan?" }, { question: "Something else entirely about taxes", topic: "renewal" }, { question: "Renew the plan now?" }]) {
      const result = raise({ ...input, now: NOW + 2 * DAY });
      assert.equal(result.outcome, "already-resolved");
      assert.equal(result.decision.id, first.decision.id);
      assert.equal(result.decision.resolution, "Renewed for a year");
    }
    assert.equal(decisions.listDecisions({ now: NOW + 2 * DAY }).length, 1);
    assert.equal(raise({ question: "Renew the plan?", now: NOW + HOUR + 31 * DAY }).outcome, "created");
  });

  it("prefers an open similar decision over a resolved match and a decisionId of a resolved decision falls through", () => {
    const old = raise({ question: "Renew the plan?" });
    decisions.updateDecision(old.decision.id, { status: "resolved", resolution: "done" }, NOW);
    const open = raise({ question: "Should we renew the hosting contract with provider Acme in December?", now: NOW + HOUR });
    const merged = raise({ question: "Renew hosting contract Acme December", now: NOW + 2 * HOUR });
    assert.equal(merged.outcome, "merged");
    assert.equal(merged.decision.id, open.decision.id);
    const viaId = raise({ question: "Brand new topic about office chairs", decisionId: old.decision.id, now: NOW + 3 * HOUR });
    assert.equal(viaId.outcome, "created");
    assert.notEqual(viaId.decision.id, old.decision.id);
  });

  it("never changes the status of the decision that is raised again, snoozed or acknowledged", () => {
    const snoozed = raise({ question: "Renew the plan?" });
    decisions.updateDecision(snoozed.decision.id, { status: "snoozed", snoozedUntil: NOW + 5 * HOUR }, NOW);
    const again = raise({ agent: agentB, question: "Renew the plan?", now: NOW + HOUR });
    assert.deepEqual([again.outcome, again.decision.status, again.decision.snoozedUntil], ["updated", "snoozed", NOW + 5 * HOUR]);
    const acknowledged = raise({ question: "Should we renew the hosting contract with provider Acme in December?" });
    decisions.updateDecision(acknowledged.decision.id, { status: "acknowledged" }, NOW);
    const merged = raise({ question: "Renew hosting contract Acme December", now: NOW + HOUR });
    assert.deepEqual([merged.outcome, merged.decision.status], ["merged", "acknowledged"]);
  });

  it("returns null for a question without letters or digits", () => {
    assert.equal(decisions.raiseDecision({ reportId: "r", agentId: agentA, projects: [], question: "?!", options: [], owner: null, due: null }), null);
  });
});

describe("decisions from reports", () => {
  it("passes topic and decisionId from the report block and ignores an invalid topic", () => {
    const first = raise({ question: "Renew the plan?" });
    const payload = runner.parseOpsReportPayload({
      title: "T",
      period: { from: null, to: null },
      summary: "s",
      decisions: [
        { question: "Extend the plan by a year?", options: ["yes"], decisionId: first.decision.id, topic: "Not A Slug" },
        { question: "Pick a vendor?", options: ["a", "b"], topic: "vendor-pick" },
        { question: "Settled already?", options: [] },
      ],
    });
    assert.deepEqual(payload?.decisions[0], { question: "Extend the plan by a year?", options: ["yes"], owner: null, due: null, decisionId: first.decision.id });
    assert.deepEqual(payload?.decisions[1], { question: "Pick a vendor?", options: ["a", "b"], owner: null, due: null, topic: "vendor-pick" });
    const stored = decisions.recordDecisions({ reportId: "report-9", agentId: agentB, projects: ["alpha"], payload: payload as NonNullable<typeof payload>, now: NOW + HOUR });
    assert.equal(stored.length, 3);
    assert.equal(stored[0]?.id, first.decision.id);
    assert.equal(stored[0]?.raisedCount, 2);
    assert.equal(stored[1]?.topic, "vendor-pick");
    decisions.updateDecision(stored[2]?.id as string, { status: "resolved", resolution: "yes" }, NOW + 2 * HOUR);
    const again = decisions.recordDecisions({ reportId: "report-10", agentId: agentB, projects: ["alpha"], payload: { ...(payload as NonNullable<typeof payload>), decisions: [{ question: "Settled already?", options: [], owner: null, due: null }] }, now: NOW + 3 * HOUR });
    assert.deepEqual(again, []);
  });
});

describe("agent tool answers", () => {
  const session = (agentId: string) => {
    const run = store.createAgentRun({ agentId, revision: 1, trigger: "manual", status: "analyzing" });
    const runToken = token.issueRunToken(run.id);
    return (body: unknown) => s1Request(web.base, "POST", "/ops/agent-api/decisions", body, { "X-Ops-Run-Token": runToken });
  };

  it("reports created, updated, merged and already-resolved and links nothing new for a settled one", async () => {
    const callA = session(agentA);
    const callB = session(agentB);
    const created = await callA({ question: "Renew the plan?", options: ["yes", "no"], projects: ["alpha"], topic: "renewal" });
    assert.equal(created.status, 201);
    const id = (created.json as { id: string }).id;
    assert.deepEqual(created.json, { id, outcome: "created" });
    const updated = await callB({ question: "Renew plan please?", options: [], projects: [], topic: "renewal" });
    assert.deepEqual([updated.status, updated.json], [200, { id, outcome: "updated" }]);
    const viaId = await callB({ question: "Plan renewal with new evidence", options: [], projects: [], decisionId: id });
    assert.deepEqual(viaId.json, { id, outcome: "updated" });
    const second = (await callA({ question: "Should we renew the hosting contract with provider Acme in December?", options: ["renew"], projects: ["alpha"] })).json as { id: string };
    const merged = await callB({ question: "Renew hosting contract Acme December", options: [], projects: ["alpha"] });
    assert.deepEqual([merged.status, merged.json], [200, { id: second.id, outcome: "merged" }]);
    decisions.updateDecision(id, { status: "resolved", resolution: "Renewed" });
    const settled = await callB({ question: "Renew the plan?", options: [], projects: [], topic: "renewal" });
    assert.deepEqual([settled.status, settled.json], [200, { id, outcome: "already-resolved", resolution: "Renewed" }]);
    assert.equal((await callA({ question: "x", options: [], projects: [], topic: "Bad Topic" })).status, 400);
    assert.equal(decisions.listDecisions({ now: Date.now() }).length, 2);
  });
});

describe("human routes", () => {
  it("resolves with a chosen option that must be one of the options and clears it when reopened", async () => {
    const decision = open("Pick a vendor?", { options: ["a", "b"] });
    const url = `/ops/decisions/${decision.id}`;
    assert.equal((await s1Request(web.base, "PATCH", url, { status: "acknowledged", chosenOption: "a" })).status, 400);
    assert.equal((await s1Request(web.base, "PATCH", url, { status: "resolved", chosenOption: "z" })).status, 400);
    assert.equal((await s1Request(web.base, "PATCH", url, { status: "resolved", chosenOption: 4 })).status, 400);
    const resolved = await s1Request(web.base, "PATCH", url, { status: "resolved", chosenOption: "b", resolution: "going with b" });
    assert.equal(resolved.status, 200);
    assert.deepEqual([(resolved.json as DecisionRecord).chosenOption, (resolved.json as DecisionRecord).resolution], ["b", "going with b"]);
    const reopened = (await s1Request(web.base, "PATCH", url, { status: "open" })).json as DecisionRecord;
    assert.deepEqual([reopened.chosenOption, reopened.resolution, reopened.status], [null, null, "open"]);
    const plain = (await s1Request(web.base, "PATCH", url, { status: "resolved" })).json as DecisionRecord;
    assert.equal(plain.chosenOption, null);
  });

  it("merges a duplicate into another open decision and refuses self, resolved and missing ones", async () => {
    const keep = open("Should we renew the hosting contract with provider Acme in December?", { options: ["renew"] });
    const dup = open("Pick the vendor for the new warehouse robots", { options: ["a", "b"] });
    raise({ question: "Pick the vendor for the new warehouse robots", options: [] });
    raise({ question: "Pick the vendor for the new warehouse robots", options: [] });
    const merge = (id: string, body: unknown) => s1Request(web.base, "POST", `/ops/decisions/${id}/merge`, body);
    assert.equal((await merge(dup.id, {})).status, 400);
    assert.equal((await merge(dup.id, { into: dup.id })).status, 400);
    assert.equal((await merge("missing", { into: keep.id })).status, 404);
    assert.equal((await merge(dup.id, { into: "missing" })).status, 404);
    const done = await merge(dup.id, { into: keep.id });
    assert.equal(done.status, 200);
    const merged = done.json as DecisionRecord;
    assert.deepEqual([merged.status, merged.duplicateOf, merged.resolution], ["resolved", keep.id, `Duplicate of ${keep.id}`]);
    const target = decisions.getDecision(keep.id) as DecisionRecord;
    assert.equal(target.raisedCount, 1 + 3);
    assert.deepEqual(target.options, ["renew", "a", "b"]);
    assert.equal(target.status, "open");
    assert.equal((await merge(dup.id, { into: keep.id })).status, 409);
    const third = open("Another unrelated question about parking");
    assert.equal((await merge(third.id, { into: dup.id })).status, 409);
    const reopened = (await s1Request(web.base, "PATCH", `/ops/decisions/${dup.id}`, { status: "open" })).json as DecisionRecord;
    assert.equal(reopened.duplicateOf, null);
    const listed = (await s1Request(web.base, "GET", "/ops/decisions")).json as DecisionRecord[];
    assert.ok(listed.every((item) => "topic" in item && "raisedCount" in item && "chosenOption" in item && "duplicateOf" in item));
  });
});

describe("prompt", () => {
  const prompt = (decisionsView: { open: DecisionRecord[]; settled: DecisionRecord[] }): string => {
    const agent = store.getAgent(agentA) ?? assert.fail("agent missing");
    return runner.buildAgentPrompt(agent, agent.config, profile.planSources(agent.config), NOW, [], { decisions: decisionsView, hub: runner.hubAccess(agent.config) });
  };

  it("lists open and recently resolved decisions compactly with the rule, at most 30 lines", () => {
    const first = open("A long question " + "x".repeat(300), { topic: "long-one", due: "2026-12-01" });
    const closed = open("Already settled matter about taxes");
    decisions.updateDecision(closed.id, { status: "resolved", resolution: "Settled in favour of option one " + "y".repeat(300) }, NOW);
    const text = prompt({ open: [decisions.getDecision(first.id, NOW) as DecisionRecord], settled: [decisions.getDecision(closed.id, NOW) as DecisionRecord] });
    assert.match(text, /## Decisions already in the Hub/);
    assert.match(text, /Never open a decision that is already listed/);
    assert.match(text, /pass its decisionId|with its decisionId/);
    assert.match(text, /A resolved decision is settled unless new data contradicts its resolution/);
    const line = text.split("\n").find((item) => item.startsWith(`- ${first.id}`)) ?? "";
    assert.match(line, /topic=long-one status=open due=2026-12-01: A long question x+\.\.\.$/);
    assert.ok(line.length < 260);
    const settledLine = text.split("\n").find((item) => item.startsWith(`- ${closed.id}`)) ?? "";
    assert.match(settledLine, /resolved: Already settled matter about taxes => Settled in favour of option one y+\.\.\.$/);
    const many = Array.from({ length: 40 }, (_, index) => ({ ...first, id: `d-${index}`, topic: null }));
    const listed = prompt({ open: many, settled: [] }).split("\n").filter((item) => item.startsWith("- d-") || /more decisions not shown/.test(item));
    assert.equal(listed.length, 30);
    assert.match(listed[29] ?? "", /^- 11 more decisions not shown$/);
    assert.match(prompt({ open: [], settled: [] }), /Decisions already in the Hub[\s\S]*- none/);
  });
});
