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
  distinct?: boolean;
  source?: "tool" | "report";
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
    distinct: input.distinct,
    source: input.source,
    now: input.now ?? NOW,
  });
  return result ?? assert.fail("expected a result");
}

const normalizeText = (text: string): string => decisions.normalizeQuestion(text);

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

describe("digit tokens", () => {
  it("never calls two questions similar when their digit tokens differ", () => {
    assert.deepEqual([...decisions.digitTokens("Approve the refund for customer 1042?")], ["1042"]);
    raise({ question: "Approve the refund request of customer 1042?" });
    const other = raise({ question: "Approve the refund request of customer 2077?" });
    assert.equal(other.outcome, "created");
    const same = raise({ question: "Please approve the refund request of customer 1042 today?", report: "r2" });
    assert.equal(same.outcome, "similar");
  });
});

describe("dedupe matrix", () => {
  it("updates the decision named by decisionId from the same agent, replacing its text, options and projects", () => {
    const first = raise({ question: "Renew the plan?", owner: "ana", due: "2026-12-01", projects: ["alpha"] });
    assert.equal(first.outcome, "created");
    const again = raise({ question: "Renew the plan on the yearly tier?", options: ["yearly", "monthly"], owner: "bo", projects: ["beta"], decisionId: first.decision.id, report: "report-2", now: NOW + HOUR });
    assert.equal(again.outcome, "updated");
    assert.equal(again.decision.id, first.decision.id);
    assert.equal(again.decision.raisedCount, 2);
    assert.equal(again.decision.question, "Renew the plan on the yearly tier?");
    assert.deepEqual(again.decision.options, ["yearly", "monthly"]);
    assert.equal(again.decision.owner, "bo");
    assert.equal(again.decision.due, "2026-12-01");
    assert.deepEqual(again.decision.projects, ["beta"]);
    assert.equal(again.decision.reportId, "report-2");
    assert.equal(decisions.listDecisions({ now: NOW }).length, 1);
  });

  it("unions projects and merges options, keeping the question, owner and due, when another agent raises it again", () => {
    const first = raise({ question: "Renew the plan?", owner: null, due: "2026-12-01", options: ["yes", "no"], projects: ["alpha"] });
    const byId = raise({ agent: agentB, question: "Rewritten by the other agent", options: ["later", "yes"], owner: "bo", due: "2026-11-20", projects: ["beta"], decisionId: first.decision.id, now: NOW + HOUR });
    assert.equal(byId.outcome, "updated");
    assert.deepEqual([byId.decision.question, byId.decision.options, byId.decision.projects, byId.decision.owner, byId.decision.due, byId.decision.agentId], ["Renew the plan?", ["yes", "no", "later"], ["alpha", "beta"], "bo", "2026-12-01", agentA]);
    const byTopicDecision = raise({ question: "Should we move the backups to cold storage?", topic: "backup-tier", options: Array.from({ length: 8 }, (_, index) => `o${index}`) });
    const byTopic = raise({ agent: agentB, question: "Cold storage for backups: yes or no?", topic: "backup-tier", options: Array.from({ length: 8 }, (_, index) => `p${index}`), now: NOW + 2 * HOUR });
    assert.equal(byTopic.decision.id, byTopicDecision.decision.id);
    assert.equal(byTopic.decision.question, "Should we move the backups to cold storage?");
    assert.equal(byTopic.decision.options.length, 10);
    const byQuestion = raise({ agent: agentB, question: "  renew THE plan ", projects: [], options: [], now: NOW + 3 * HOUR });
    assert.equal(byQuestion.decision.id, first.decision.id);
    assert.equal(byQuestion.decision.raisedCount, 3);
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

  it("answers similar without creating anything and lists up to three candidates, open or recently resolved", () => {
    const open1 = raise({ question: "Should we renew the hosting contract with provider Acme in December?", projects: ["alpha"] });
    const closed = raise({ question: "Renew the hosting contract with Acme for next year please", projects: ["alpha"], distinct: true });
    decisions.updateDecision(closed.decision.id, { status: "resolved", resolution: "Renewed" }, NOW + HOUR);
    raise({ question: "Hosting contract renewal with provider Acme in December", distinct: true });
    raise({ question: "Renew hosting contract provider Acme December", distinct: true });
    const answer = raise({ agent: agentB, question: "Renew hosting contract Acme December", now: NOW + 2 * HOUR });
    assert.equal(answer.outcome, "similar");
    assert.equal(answer.candidates.length, 3);
    assert.ok(answer.candidates.some((item) => item.id === open1.decision.id));
    assert.equal(decisions.listDecisions({ now: NOW + 2 * HOUR }).length, 4);
    const resolvedOnly = raise({ question: "Renew the hosting contract with Acme for next year", now: NOW + 2 * HOUR, projects: ["alpha"] });
    assert.equal(resolvedOnly.outcome, "similar");
    assert.ok(resolvedOnly.candidates.some((item) => item.resolution === "Renewed"));
  });

  it("creates the decision anyway with distinct, and a report links it to the best match with similarTo", () => {
    const first = raise({ question: "Should we renew the hosting contract with provider Acme in December?" });
    const viaId = raise({ question: "Renew hosting contract Acme December", decisionId: "unknown-id", now: NOW + HOUR });
    assert.equal(viaId.outcome, "similar");
    const distinct = raise({ question: "Renew hosting contract provider Acme December again", distinct: true, now: NOW + 2 * HOUR });
    assert.equal(distinct.outcome, "created");
    assert.equal(distinct.decision.similarTo, null);
    const fromReport = raise({ agent: agentB, question: "Hosting contract Acme: renew in December?", source: "report", now: NOW + 3 * HOUR });
    assert.equal(fromReport.outcome, "created");
    assert.ok([first.decision.id, distinct.decision.id].includes(fromReport.decision.similarTo as string));
    assert.equal(decisions.listDecisions({ now: NOW + 3 * HOUR }).length, 3);
    const plainReport = raise({ question: "Something else entirely about taxes", source: "report" });
    assert.equal(plainReport.decision.similarTo, null);
  });

  it("ignores an unknown or resolved decisionId and runs the normal checks", () => {
    const closed = raise({ question: "Renew the plan?", topic: "renewal" });
    decisions.updateDecision(closed.decision.id, { status: "resolved", resolution: "done" }, NOW);
    const viaResolvedId = raise({ question: "Another wording about renewals", topic: "renewal", decisionId: closed.decision.id, now: NOW + HOUR });
    assert.equal(viaResolvedId.outcome, "already-resolved");
    const viaUnknown = raise({ question: "Brand new topic about office chairs", decisionId: "nope", now: NOW + 2 * HOUR });
    assert.equal(viaUnknown.outcome, "created");
    assert.equal(raise({ question: "Office chairs: a brand new topic", decisionId: "nope", now: NOW + 3 * HOUR }).outcome, "similar");
  });

  it("clears similarTo when the decision is merged or its target is gone", () => {
    const first = raise({ question: "Should we renew the hosting contract with provider Acme in December?" });
    const linked = raise({ agent: agentB, question: "Hosting contract Acme: renew in December?", source: "report", now: NOW + HOUR });
    assert.equal(linked.decision.similarTo, first.decision.id);
    db.prepare(`DELETE FROM ops_decisions WHERE id = ?`).run(first.decision.id);
    assert.equal(decisions.getDecision(linked.decision.id, NOW + HOUR)?.similarTo, null);
    const target = raise({ question: "Pick the vendor for the warehouse robots" });
    const other = raise({ question: "Warehouse robots: pick a vendor", source: "report", options: [] });
    assert.equal(other.decision.similarTo, target.decision.id);
    decisions.mergeDecision(other.decision.id, target.decision.id, NOW + 2 * HOUR);
    assert.equal(decisions.getDecision(other.decision.id, NOW + 2 * HOUR)?.similarTo, null);
  });

  it("does not call similar below the threshold, with disjoint projects, or when nothing is significant", () => {
    raise({ question: "Should we renew the hosting contract with provider Acme in December?", projects: ["alpha"] });
    assert.equal(raise({ question: "Renew the domain registration for Acme", projects: ["alpha"] }).outcome, "created");
    assert.equal(raise({ question: "Renew hosting contract Acme December", projects: ["beta"] }).outcome, "created");
    assert.equal(raise({ question: "Go? Now? Why?" }).outcome, "created");
    assert.equal(raise({ question: "Go? Now? Why?", agent: agentB }).outcome, "updated");
    assert.equal(raise({ question: "Renew hosting contract Acme this December", projects: [] }).outcome, "similar");
    assert.equal(decisions.listDecisions({ now: NOW }).length, 4);
  });

  it("creates nothing only for the same topic or exact question settled in the last 30 days", () => {
    const first = raise({ question: "Renew the plan?", topic: "renewal" });
    decisions.updateDecision(first.decision.id, { status: "resolved", resolution: "Renewed for a year" }, NOW + HOUR);
    for (const input of [{ question: "Renew the plan?" }, { question: "Something else entirely about taxes", topic: "renewal" }]) {
      const result = raise({ ...input, now: NOW + 2 * DAY });
      assert.equal(result.outcome, "already-resolved");
      assert.equal(result.decision.id, first.decision.id);
      assert.equal(result.decision.resolution, "Renewed for a year");
    }
    assert.equal(decisions.listDecisions({ now: NOW + 2 * DAY }).length, 1);
    assert.equal(raise({ question: "Renew the plan now?", now: NOW + 2 * DAY }).outcome, "similar");
    assert.equal(raise({ question: "Renew the plan?", now: NOW + HOUR + 31 * DAY }).outcome, "created");
  });

  it("treats a raise of a question a human merged as a raise on the final target, never a new row", () => {
    const keep = raise({ question: "Pick the vendor for the warehouse robots", topic: "robots", agent: agentA });
    const dup = raise({ question: "Which supplier should we use for the new robots?", topic: "supplier", agent: agentB, distinct: true });
    decisions.mergeDecision(dup.decision.id, keep.decision.id, NOW + HOUR);
    const byQuestion = raise({ question: "Which supplier should we use for the new robots?", now: NOW + 2 * HOUR });
    assert.deepEqual([byQuestion.outcome, byQuestion.decision.id, byQuestion.decision.raisedCount], ["updated", keep.decision.id, 3]);
    const byTopic = raise({ question: "Something worded differently", topic: "supplier", agent: agentB, now: NOW + 3 * HOUR });
    assert.deepEqual([byTopic.outcome, byTopic.decision.id], ["updated", keep.decision.id]);
    const similar = raise({ question: "Which supplier should we pick for the new robots?", now: NOW + 4 * HOUR });
    assert.equal(similar.outcome, "similar");
    assert.deepEqual(similar.candidates.map((item) => item.id), [keep.decision.id]);
    const fromReport = raise({ question: "Which supplier should we pick for the new robots?", source: "report", now: NOW + 5 * HOUR });
    assert.equal(fromReport.decision.similarTo, keep.decision.id);
    decisions.updateDecision(keep.decision.id, { status: "resolved", resolution: "Vendor A" }, NOW + 6 * HOUR);
    const settled = raise({ question: "Which supplier should we use for the new robots?", now: NOW + 7 * HOUR });
    assert.deepEqual([settled.outcome, settled.decision.id, settled.decision.resolution], ["already-resolved", keep.decision.id, "Vendor A"]);
    assert.equal(raise({ question: "Which supplier should we use for the new robots?", distinct: true, now: NOW + 8 * HOUR }).outcome, "created");
    assert.equal(raise({ question: "Which supplier should we use for the new robots?", now: NOW + 40 * DAY }).outcome, "updated");
  });

  it("compares digit tokens after normalizing thousands separators and trailing zero decimals", () => {
    assert.deepEqual([...decisions.digitTokens("Pay 49.00 now")], ["49"]);
    assert.deepEqual([...decisions.digitTokens("Pay $49 and 49.50 and 1,000 and 1.000 and 1000 and 007 and Q4.")].sort(), ["1000", "49", "49.5", "7", "q4"].sort());
    assert.equal(decisions.normalizeNumber("1,5"), "1.5");
    assert.equal(decisions.normalizeNumber("12,345,678"), "12345678");
    assert.equal(decisions.normalizeNumber("1.2.3"), "123");
    raise({ question: "Should we approve the refund of 49 dollars for the customer account?" });
    assert.equal(raise({ question: "Approve the refund of 49.00 dollars for the customer account please" }).outcome, "similar");
    assert.equal(raise({ question: "Approve the refund of 50 dollars for the customer account please" }).outcome, "created");
    raise({ question: "Should we approve the budget of 1,000 euros for the new campaign?" });
    for (const written of ["1000", "1.000"]) assert.equal(raise({ question: `Approve the budget of ${written} euros for the new campaign please` }).outcome, "similar", written);
  });

  it("settles only a question whose projects overlap, and lets distinct override already-resolved", () => {
    const first = raise({ question: "Renew the plan?", topic: "renewal", projects: ["alpha"] });
    decisions.updateDecision(first.decision.id, { status: "resolved", resolution: "done" }, NOW);
    assert.equal(raise({ question: "Renew the plan?", topic: "renewal", projects: ["beta"], now: NOW + HOUR }).outcome, "created");
    assert.equal(raise({ question: "Renew the plan?", projects: [], now: NOW + HOUR }).outcome, "updated");
  });

  it("lets distinct override already-resolved on the tool path", () => {
    const first = raise({ question: "Renew the plan?", topic: "renewal", projects: ["alpha"] });
    decisions.updateDecision(first.decision.id, { status: "resolved", resolution: "done" }, NOW);
    assert.equal(raise({ question: "Renew the plan?", projects: [], now: NOW + HOUR }).outcome, "already-resolved");
    assert.equal(raise({ question: "Renew the plan?", projects: ["alpha"], distinct: true, now: NOW + HOUR }).outcome, "created");
    assert.equal(raise({ question: "Renew the plan?", projects: ["alpha"], now: NOW + HOUR }).outcome, "updated");
  });

  it("never overwrites the stored topic on a cross-agent raise and fills a missing one", () => {
    const first = raise({ question: "Renew the plan?", topic: "renewal" });
    const other = raise({ agent: agentB, question: "Renew the plan?", topic: "something-else", now: NOW + HOUR });
    assert.equal(other.decision.topic, "renewal");
    const sameTopic = raise({ agent: agentB, question: "Totally different words", topic: "renewal", options: ["x"], projects: ["beta"], now: NOW + 2 * HOUR });
    assert.deepEqual([sameTopic.outcome, sameTopic.decision.id, sameTopic.decision.question, sameTopic.decision.projects], ["updated", first.decision.id, "Renew the plan?", ["alpha", "beta"]]);
    const bare = raise({ question: "Pick the vendor for the warehouse robots" });
    assert.equal(raise({ agent: agentB, question: "Pick the vendor for the warehouse robots", topic: "vendors", now: NOW + 3 * HOUR }).decision.topic, "vendors");
    assert.equal(bare.decision.topic, null);
  });

  it("lands a decisionId of a merged duplicate on the final open target, whatever the wording", () => {
    const a = raise({ question: "Pick the vendor for the warehouse robots" });
    const b = raise({ question: "Order new shelving for the loading dock" });
    const c = raise({ question: "Schedule the annual fire safety inspection" });
    decisions.mergeDecision(a.decision.id, b.decision.id, NOW + HOUR);
    decisions.mergeDecision(b.decision.id, c.decision.id, NOW + 2 * HOUR);
    const landed = raise({ question: "Completely unrelated wording about parking", decisionId: a.decision.id, now: NOW + 3 * HOUR });
    assert.deepEqual([landed.outcome, landed.decision.id, landed.decision.question], ["updated", c.decision.id, "Schedule the annual fire safety inspection"]);
    assert.equal(decisions.listDecisions({ now: NOW + 3 * HOUR }).length, 3);
    decisions.updateDecision(c.decision.id, { status: "resolved", resolution: "Done" }, NOW + 4 * HOUR);
    const settled = raise({ question: "Another wording entirely", decisionId: b.decision.id, now: NOW + 5 * HOUR });
    assert.deepEqual([settled.outcome, settled.decision.id], ["already-resolved", c.decision.id]);
  });

  it("resolves a given decisionId first: a merged duplicate lands on its own target even when the wording or topic matches another open decision", () => {
    const a = raise({ question: "Pick the vendor for the warehouse robots", topic: "robots" });
    const b = raise({ question: "Order new shelving for the loading dock" });
    const c = raise({ question: "Schedule the annual fire safety inspection", topic: "inspection" });
    decisions.mergeDecision(a.decision.id, b.decision.id, NOW + HOUR);
    const before = JSON.stringify(decisions.getDecision(c.decision.id, NOW + HOUR));
    const byQuestion = raise({ question: "Schedule the annual fire safety inspection", decisionId: a.decision.id, now: NOW + 2 * HOUR });
    assert.deepEqual([byQuestion.outcome, byQuestion.decision.id], ["updated", b.decision.id]);
    const byTopic = raise({ question: "Some other wording", topic: "inspection", decisionId: a.decision.id, now: NOW + 3 * HOUR });
    assert.deepEqual([byTopic.outcome, byTopic.decision.id], ["updated", b.decision.id]);
    assert.equal(JSON.stringify(decisions.getDecision(c.decision.id, NOW + 3 * HOUR)), before);
    const own = raise({ question: "Schedule the annual fire safety inspection", decisionId: b.decision.id, now: NOW + 4 * HOUR });
    assert.equal(own.decision.id, b.decision.id);
    decisions.updateDecision(b.decision.id, { status: "resolved", resolution: "Done" }, NOW + 5 * HOUR);
    const settled = raise({ question: "Schedule the annual fire safety inspection", decisionId: a.decision.id, now: NOW + 6 * HOUR });
    assert.deepEqual([settled.outcome, settled.decision.id], ["already-resolved", b.decision.id]);
    const late = raise({ question: "Schedule the annual fire safety inspection", decisionId: a.decision.id, now: NOW + 60 * DAY });
    assert.equal(late.outcome, "similar");
    assert.equal(JSON.stringify(decisions.getDecision(c.decision.id, NOW + 60 * DAY)).includes('"raisedCount":1'), true);
  });

  it("ignores the id of a resolved decision that is not a duplicate and runs the normal checks", () => {
    const resolved = raise({ question: "Renew the plan?" });
    decisions.updateDecision(resolved.decision.id, { status: "resolved", resolution: "done" }, NOW);
    const open = raise({ question: "Schedule the annual fire safety inspection", topic: "inspection", now: NOW + HOUR });
    const result = raise({ question: "Schedule the annual fire safety inspection", decisionId: resolved.decision.id, now: NOW + 2 * HOUR });
    assert.deepEqual([result.outcome, result.decision.id], ["updated", open.decision.id]);
  });

  it("never overwrites the question of a merge target, even for the same agent", () => {
    const target = raise({ question: "Pick the vendor for the warehouse robots", topic: "robots" });
    const dup = raise({ question: "Which supplier should we use for the new robots?", topic: "supplier", distinct: true });
    decisions.mergeDecision(dup.decision.id, target.decision.id, NOW + HOUR);
    const byDupTopic = raise({ question: "Supplier question reworded completely", topic: "supplier", now: NOW + 2 * HOUR });
    const byDupId = raise({ question: "Another rewording for the dup", decisionId: dup.decision.id, now: NOW + 3 * HOUR });
    const byOwnTopic = raise({ question: "Vendor for robots, reworded", topic: "robots", now: NOW + 4 * HOUR });
    const byOwnId = raise({ question: "Reworded once more", decisionId: target.decision.id, now: NOW + 5 * HOUR });
    for (const result of [byDupTopic, byDupId, byOwnTopic, byOwnId]) assert.deepEqual([result.outcome, result.decision.id, result.decision.question], ["updated", target.decision.id, "Pick the vendor for the warehouse robots"]);
    decisions.updateDecision(dup.decision.id, { status: "open" }, NOW + 6 * HOUR);
    const questions = decisions.listDecisions({ now: NOW + 6 * HOUR }).filter((item) => item.status !== "resolved").map((item) => normalizeText(item.question));
    assert.equal(new Set(questions).size, questions.length);
    const plain = raise({ question: "Order new shelving for the loading dock" });
    const rewritten = raise({ question: "Order new shelving for the loading dock", options: ["a"], now: NOW + 7 * HOUR });
    assert.equal(rewritten.decision.id, plain.decision.id);
    const byId = raise({ question: "Order new shelving, reworded", decisionId: plain.decision.id, now: NOW + 8 * HOUR });
    assert.equal(byId.decision.question, "Order new shelving, reworded");
  });

  it("keeps the sum of raised counts over the rows that are not duplicates equal to the real number of raises", () => {
    for (const seed of [1, 7, 42, 2026, 99, 12345]) {
      db.exec(`DELETE FROM ops_decisions`);
      let state = seed;
      const next = (limit: number): number => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state % limit;
      };
      const questions: string[] = [];
      let raises = 0;
      for (let step = 0; step < 300; step += 1) {
        const now = NOW + step * HOUR;
        const all = decisions.listDecisions({ now, limit: 1000 });
        const open = all.filter((item) => item.status === "open" && item.duplicateOf === null);
        const duplicates = all.filter((item) => item.duplicateOf !== null);
        const roll = next(100);
        const kind = roll < 20 ? 0 : roll < 55 ? 1 : roll < 80 ? 2 : 3;
        if (kind === 0 || open.length < 3) {
          const text = `Distinct matter number ${questions.length} about ${["robots", "shelving", "parking", "billing", "hiring"][questions.length % 5]}`;
          questions.push(text);
          raise({ question: text, distinct: true, now });
          raises += 1;
        } else if (kind === 1) {
          const source = open[next(open.length)] as DecisionRecord;
          const target = open.filter((item) => item.id !== source.id)[next(open.length - 1)] as DecisionRecord;
          decisions.mergeDecision(source.id, target.id, now);
        } else if (kind === 2 && duplicates.length > 0) {
          decisions.updateDecision((duplicates[next(duplicates.length)] as DecisionRecord).id, { status: "open" }, now);
        } else {
          const text = questions[next(questions.length)] as string;
          const dup = duplicates.length > 0 && next(2) === 0 ? (duplicates[next(duplicates.length)] as DecisionRecord) : null;
          const before = new Map(all.map((item) => [item.id, JSON.stringify(item)]));
          const result = raise({ question: text, decisionId: dup?.id, now });
          assert.equal(result.outcome, "updated");
          raises += 1;
          if (dup) {
            let final: DecisionRecord = dup;
            while (final.duplicateOf !== null) final = all.find((item) => item.id === final.duplicateOf) as DecisionRecord;
            assert.equal(result.decision.id, final.id, `seed ${seed} step ${step}`);
            for (const item of decisions.listDecisions({ now, limit: 1000 })) if (item.id !== final.id) assert.equal(JSON.stringify(item), before.get(item.id), `seed ${seed} step ${step} touched ${item.id}`);
          }
        }
        const sum = decisions.listDecisions({ now, limit: 1000 }).filter((item) => item.duplicateOf === null).reduce((total, item) => total + item.raisedCount, 0);
        assert.equal(sum, raises, `seed ${seed} step ${step}`);
      }
    }
  });

  it("gives a reopened duplicate back from the final target of a chained merge", () => {
    const a = raise({ question: "Pick the vendor for the warehouse robots" });
    const b = raise({ question: "Order new shelving for the loading dock" });
    const c = raise({ question: "Schedule the annual fire safety inspection" });
    raise({ question: "Pick the vendor for the warehouse robots", options: [] });
    decisions.mergeDecision(a.decision.id, b.decision.id, NOW + HOUR);
    decisions.mergeDecision(b.decision.id, c.decision.id, NOW + 2 * HOUR);
    assert.equal(decisions.getDecision(c.decision.id, NOW + 3 * HOUR)?.raisedCount, 1 + 2 + 1);
    const reopened = decisions.updateDecision(a.decision.id, { status: "open" }, NOW + 3 * HOUR);
    assert.equal(reopened.duplicateOf, null);
    assert.equal(decisions.getDecision(c.decision.id, NOW + 3 * HOUR)?.raisedCount, 2);
    assert.equal(decisions.getDecision(b.decision.id, NOW + 3 * HOUR)?.raisedCount, 1);
  });

  it("a decisionId of a resolved decision falls through and never changes the status of a raised-again one", () => {
    const old = raise({ question: "Renew the plan?" });
    decisions.updateDecision(old.decision.id, { status: "resolved", resolution: "done" }, NOW);
    const viaId = raise({ question: "Brand new topic about office chairs", decisionId: old.decision.id, now: NOW + HOUR });
    assert.equal(viaId.outcome, "created");
    const snoozed = raise({ question: "Pick the vendor for the warehouse robots" });
    decisions.updateDecision(snoozed.decision.id, { status: "snoozed", snoozedUntil: NOW + 5 * HOUR }, NOW);
    const again = raise({ agent: agentB, question: "Pick the vendor for the warehouse robots", now: NOW + HOUR });
    assert.deepEqual([again.outcome, again.decision.status, again.decision.snoozedUntil], ["updated", "snoozed", NOW + 5 * HOUR]);
    const acknowledged = raise({ question: "Should we renew the hosting contract with provider Acme in December?" });
    decisions.updateDecision(acknowledged.decision.id, { status: "acknowledged" }, NOW);
    const same = raise({ question: "Should we renew the hosting contract with provider Acme in December?", now: NOW + HOUR });
    assert.deepEqual([same.outcome, same.decision.status], ["updated", "acknowledged"]);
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

  it("reports created, updated, already-resolved and similar, and takes decisionId or distinct to go ahead", async () => {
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
    const similar = await callB({ question: "Renew hosting contract Acme December", options: [], projects: ["alpha"] });
    assert.equal(similar.status, 200);
    assert.deepEqual(similar.json, { outcome: "similar", candidates: [{ id: second.id, status: "open", question: "Should we renew the hosting contract with provider Acme in December?", resolution: null }] });
    assert.equal(decisions.listDecisions({ now: Date.now() }).length, 2);
    const distinct = await callB({ question: "Renew hosting contract Acme December", options: [], projects: ["alpha"], distinct: true });
    assert.deepEqual([distinct.status, (distinct.json as { outcome: string }).outcome], [201, "created"]);
    assert.equal((await callB({ question: "Renew hosting contract Acme December", options: [], projects: ["alpha"], distinct: "yes" })).status, 400);
    decisions.updateDecision(id, { status: "resolved", resolution: "Renewed" });
    const settled = await callB({ question: "Renew the plan?", options: [], projects: [], topic: "renewal" });
    assert.deepEqual([settled.status, settled.json], [200, { id, outcome: "already-resolved", resolution: "Renewed" }]);
    assert.equal((await callA({ question: "x", options: [], projects: [], topic: "Bad Topic" })).status, 400);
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
    assert.equal((decisions.getDecision(keep.id) as DecisionRecord).raisedCount, 1);
    assert.equal((await s1Request(web.base, "PATCH", `/ops/decisions/${dup.id}`, { status: "open" })).status, 409);
    const listed = (await s1Request(web.base, "GET", "/ops/decisions")).json as DecisionRecord[];
    assert.ok(listed.every((item) => "topic" in item && "raisedCount" in item && "chosenOption" in item && "duplicateOf" in item && "similarTo" in item));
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
