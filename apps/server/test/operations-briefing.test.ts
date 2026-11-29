import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { Briefing } from "../src/operations/briefing.js";
import type { SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { AgentConfig, NotifySeverity, OpsReportPayload } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-briefing-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const actions = await import("../src/operations/hub-actions.js");
const briefing = await import("../src/operations/briefing.js");
const runner = await import("../src/operations/runner.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let web: S1Listening;

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
  });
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
    `DELETE FROM ops_decisions; DELETE FROM ops_notifications; DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM hub_routines;`,
  );
  delegation.updateSettings({ features: { operations: true, delegated: true } });
});

const config = (overrides: Partial<AgentConfig> = {}, level: "read" | "hub-actions" = "read", consults: string[] = []): AgentConfig => ({
  objective: "Watch",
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
  permissions: { level, consults },
  ...overrides,
});

const payload = (summary: string): OpsReportPayload => ({ title: "t", period: { from: null, to: null }, summary, facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] });

function report(agentId: string, title: string, body: string, at: number, summary: string | null = null): string {
  const created = store.createReport({ agentId, title, body, periodFrom: "2026-03-01", periodTo: "2026-03-31", structured: summary === null ? null : payload(summary) });
  db.prepare(`UPDATE ops_reports SET created_at = ? WHERE id = ?`).run(at, created.id);
  return created.id;
}

const notify = (title: string, severity: NotifySeverity, now: number, body = "body", agentId = "a1") => actions.createNotification({ agentId, runId: null, title, body, severity, now }).record;

const raise = (question: string, due: string | null, projects: string[] = []) => {
  const result = actions.createAgentDecision({ agentId: "a1", runId: "run-1", question, options: ["yes", "no"], projects, owner: null, due, topic: null, decisionId: null });
  assert.ok(result && result.outcome !== "similar");
  return (result as { decision: { id: string } }).decision.id;
};

const fetchBriefing = async (query = ""): Promise<Briefing> => (await s1Request(web.base, "GET", `/ops/briefing${query}`)).json as Briefing;

describe("GET /briefing", () => {
  it("answers an empty but complete picture", async () => {
    const res = await s1Request(web.base, "GET", "/ops/briefing");
    assert.equal(res.status, 200, res.text);
    const body = res.json as Briefing;
    assert.deepEqual([body.critical, body.decisions, body.reports, body.projects, body.nextRuns, body.sourcesNeedingAttention, body.note], [[], [], [], [], [], [], null]);
    assert.deepEqual(body.counts, { criticalAlerts: 0, openDecisions: 0, overdueDecisions: 0, followUpsDue: 0, breaches: { warning: 0, critical: 0 } });
    assert.equal(typeof body.generatedAt, "number");
  });

  it("lists unread critical alerts with the body cut at 600 characters and the agent name", async () => {
    store.createAgent("Finance watcher", config(), "a1");
    notify("Warning only", "warning", 1000);
    const old = notify("Disk full", "critical", 2000, "x".repeat(900));
    const read = notify("Already read", "critical", 3000);
    actions.markNotificationRead(read.id, 4000);
    const body = await fetchBriefing();
    assert.deepEqual(body.critical.map((item) => item.id), [old.id]);
    assert.equal(body.critical[0]?.agentName, "Finance watcher");
    assert.equal(body.critical[0]?.body.length, 603);
    assert.ok(body.critical[0]?.body.endsWith("..."));
    assert.equal(body.counts.criticalAlerts, 1);
  });

  it("keeps an agent id that no longer exists as the agent name", async () => {
    notify("Orphan", "critical", 1000, "b", "gone");
    assert.equal((await fetchBriefing()).critical[0]?.agentName, "gone");
  });

  it("orders open decisions overdue first, then by due date, with project names and the overdue flag", async () => {
    store.upsertProject("alpha", "Alpha Shop");
    const none = raise("Which supplier should we keep for next season?", null, ["alpha"]);
    const soon = raise("Should the discount code expire on the first of next month?", "2999-01-05");
    const later = raise("Do we hire a part time support person this year?", "2999-06-30");
    const lateOne = raise("Is the old landing page still needed anywhere?", "2020-02-01");
    const lateTwo = raise("Can the legacy export be retired after the migration?", "2019-12-31");
    const resolved = raise("Was the refund policy change approved by legal?", "2020-01-01");
    db.prepare(`UPDATE ops_decisions SET status = 'resolved' WHERE id = ?`).run(resolved);
    const body = await fetchBriefing();
    assert.deepEqual(body.decisions.map((item) => item.id), [lateTwo, lateOne, soon, later, none]);
    assert.deepEqual(body.decisions.map((item) => item.overdue), [true, true, false, false, false]);
    assert.deepEqual(body.decisions[4]?.projects, ["Alpha Shop"]);
    assert.deepEqual(body.decisions[0]?.options, ["yes", "no"]);
    assert.equal(body.decisions[0]?.raisedCount, 1);
    assert.deepEqual(body.counts, { criticalAlerts: 0, openDecisions: 5, overdueDecisions: 2, followUpsDue: 0, breaches: { warning: 0, critical: 0 } });
  });

  it("returns at most 20 decisions but counts them all, and understands the common due formats", async () => {
    for (let index = 0; index < 22; index += 1) raise(`Unique decision number ${index} about the quarterly planning cycle ${"abcdefghijklmnopqrstuv"[index]}`, null);
    const body = await fetchBriefing();
    assert.equal(body.decisions.length, 20);
    assert.equal(body.counts.openDecisions, 22);
    const parse = briefing.parseDueDay;
    assert.equal(parse("2026-03-05"), new Date(2026, 2, 5).getTime());
    assert.equal(parse("2026/3/5 10:00"), new Date(2026, 2, 5).getTime());
    assert.equal(parse("25/03/2026"), new Date(2026, 2, 25).getTime());
    assert.equal(parse("03/25/2026"), new Date(2026, 2, 25).getTime());
    assert.equal(parse("04.04.2026"), new Date(2026, 3, 4).getTime());
    assert.equal(parse("04/05/2026"), null);
    assert.equal(parse("2026-13-40"), null);
    assert.equal(parse("next friday"), null);
    assert.equal(parse(null), null);
  });

  it("includes the latest report of every synthesizer agent only", async () => {
    store.createAgent("Weekly summary", config({}, "hub-actions"), "boss");
    store.createAgent("Revenue analyst", config(), "rev");
    store.createAgent("Management digest", config({}, "read", ["rev"]), "digest");
    store.createAgent("Quiet synthesizer", config({}, "hub-actions"), "quiet");
    const now = Date.now();
    report("boss", "Old summary", "old body", now - 3 * DAY);
    const latest = report("boss", "Weekly summary 12", "Body of the weekly summary", now - DAY, "Revenue is up 4% and two decisions wait.");
    report("rev", "Revenue deep dive", "details", now - HOUR);
    const digest = report("digest", "Digest", "digest body", now - 2 * DAY);
    const body = await fetchBriefing();
    assert.deepEqual(body.reports.map((item) => item.reportId), [latest, digest]);
    assert.equal(body.reports[0]?.agentName, "Weekly summary");
    assert.equal(body.reports[0]?.summary, "Revenue is up 4% and two decisions wait.");
    assert.equal(body.reports[0]?.body, "Body of the weekly summary");
    assert.deepEqual(body.reports[0]?.period, { from: "2026-03-01", to: "2026-03-31" });
    assert.equal(body.reports[1]?.summary, null);
    assert.equal(body.reports[0]?.bodyTruncated, false);
  });

  it("cuts a long report body at 12000 characters and tells how to fetch the rest with the report id", async () => {
    store.createAgent("Weekly summary", config({}, "hub-actions"), "boss");
    const id = report("boss", "Long", "y".repeat(13_000), Date.now());
    const [item] = (await fetchBriefing()).reports;
    assert.equal(item?.bodyTruncated, true);
    assert.ok(item?.body.startsWith("y".repeat(12_000)));
    assert.ok(!item?.body.startsWith("y".repeat(12_001)));
    assert.match(item?.body ?? "", new RegExp(`Report cut at 12000 characters.*ops_get.*${id}`));
  });

  it("shrinks the report bodies so the whole answer stays within the tool output limit, and says what was cut and how to fetch it", async () => {
    for (let index = 0; index < 6; index += 1) {
      store.createAgent(`Synthesizer ${index}`, config({}, "hub-actions"), `s${index}`);
      report(`s${index}`, `Report ${index}`, "z".repeat(12_000), Date.now() - index, `Summary ${index}`);
    }
    const res = await s1Request(web.base, "GET", "/ops/briefing", undefined, { "x-cchub-mask-secrets": "1" });
    const body = res.json as Briefing;
    assert.ok(res.text.length <= 45_000, String(res.text.length));
    assert.equal(body.reports.length, 6);
    assert.ok(body.reports.every((item) => item.bodyTruncated && item.summary?.startsWith("Summary")));
    const cutBodies = body.truncated.find((item) => item.what === "report bodies");
    assert.match(cutBodies?.fetch ?? "", /ops_get \{ what: "reports"/);
    assert.match(body.note ?? "", /truncated list says what and how to fetch it/);
  });

  it("pages the projects with projectsCursor when many projects have pins, each page within the limit, every project once", async () => {
    store.createSource({ name: "Big source", kind: "mcp", projects: [], config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, "big");
    const refs = Array.from({ length: 6 }, (_, index) => ({ sourceId: "big", metric: `a_rather_long_metric_name_number_${index}`, label: `A pinned number with a long label ${index}`, dimensions: { region: "north", segment: "enterprise customers", channel: "paid search" } }));
    for (let index = 0; index < 40; index += 1) {
      store.upsertProject(`p${String(index).padStart(2, "0")}`, `Project number ${index} with a fairly long name`);
      store.updateProject(`p${String(index).padStart(2, "0")}`, { keyMetrics: refs });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await s1Request(web.base, "GET", `/ops/briefing${cursor === null ? "" : `?projectsCursor=${cursor}`}`);
      assert.ok(res.text.length <= 45_000, `page ${pages}: ${res.text.length}`);
      const page = res.json as Briefing;
      assert.equal(page.projectsTotal, 40);
      seen.push(...page.projects.map((project) => project.id));
      if (cursor !== null) assert.deepEqual([page.critical, page.decisions, page.reports], [[], [], []]);
      cursor = page.projectsNextCursor;
      if (cursor !== null) {
        assert.equal(page.truncated.find((item) => item.what === "projects")?.fetch.includes(`projectsCursor: "${cursor}"`), true);
        assert.equal(page.projects.length > 0, true);
      }
      pages += 1;
    } while (cursor !== null && pages < 50);
    assert.ok(pages > 1);
    assert.deepEqual([...seen].sort(), Array.from({ length: 40 }, (_, index) => `p${String(index).padStart(2, "0")}`).sort());
    assert.equal(new Set(seen).size, seen.length);
    assert.equal((await s1Request(web.base, "GET", "/ops/briefing?projectsCursor=abc")).status, 400);
  });

  it("keeps long decisions, alerts and sources inside the limit by cutting each item and listing what was left out", async () => {
    for (let index = 0; index < 20; index += 1) notify(`Critical ${index} ${"t".repeat(400)}`, "critical", 1000 + index, "b".repeat(2_000));
    for (let index = 0; index < 22; index += 1) {
      const id = actions.createAgentDecision({ agentId: "a1", runId: "run-1", question: `Decision ${index} ${"q".repeat(900)} ${"abcdefghijklmnopqrstuv"[index]}`, options: Array.from({ length: 10 }, (_, option) => `option ${option} ${"o".repeat(300)}`), projects: [], owner: null, due: null, topic: null, decisionId: null });
      assert.ok(id);
    }
    const res = await s1Request(web.base, "GET", "/ops/briefing");
    const body = res.json as Briefing;
    assert.ok(res.text.length <= 45_000, String(res.text.length));
    assert.equal(body.counts.openDecisions, 22);
    assert.equal(body.counts.criticalAlerts, 20);
    assert.ok(body.decisions[0]!.question.length <= 503);
    assert.ok(body.decisions[0]!.options.length <= 8 && body.decisions[0]!.options[0]!.length <= 123);
    assert.ok(body.truncated.some((item) => item.what === "decisions" && item.total === 22 && item.shown === body.decisions.length && item.fetch.includes("ops_list")));
  });

  it("briefs on one agent only with agentId, any level, and answers 404 for an unknown agent", async () => {
    store.createAgent("Revenue analyst", config(), "rev");
    store.createAgent("Weekly summary", config({}, "hub-actions"), "boss");
    store.createAgent("No reports yet", config(), "empty");
    report("rev", "Revenue deep dive", "details", Date.now());
    report("boss", "Summary", "text", Date.now());
    const one = await fetchBriefing("?agentId=rev");
    assert.deepEqual(one.reports.map((item) => item.agentId), ["rev"]);
    assert.deepEqual((await fetchBriefing("?agentId=empty")).reports, []);
    assert.equal((await s1Request(web.base, "GET", "/ops/briefing?agentId=ghost")).status, 404);
  });

  it("lists the top 5 next runs, the sources that need attention and each project with its pins", async () => {
    store.upsertProject("alpha", "Alpha");
    for (let index = 0; index < 7; index += 1) {
      store.createAgent(`Scheduled ${index}`, config({ schedule: { kind: "interval", everyHours: 2 + index } }), `sched${index}`, "active");
      runner.syncAgentRoutine(`sched${index}`);
    }
    store.createSource({ name: "Broken one", kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, "src1");
    const source: SourceSnapshot = {
      contractVersion: 1,
      revision: "r",
      period: { from: "2026-01-01", to: "2026-03-31" },
      generatedAt: "2026-04-01T00:00:00Z",
      series: [{ metric: "visits", unit: "count", dimensions: { project: "alpha" }, points: [{ from: "2026-02-01", to: "2026-02-28", value: 10, completeness: "complete" }, { from: "2026-03-01", to: "2026-03-31", value: 15, completeness: "complete" }] } as SnapshotSeries],
      rawRef: null,
      notes: [],
    };
    store.createSource({ name: "Healthy", kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "demo2", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, "src2");
    const at = Date.now() - HOUR;
    const stored = collectStore.insertSnapshot("src2", source, at);
    collectStore.insertCollectionRun({ sourceId: "src2", startedAt: at, finishedAt: at + 1, status: "ok", snapshotId: stored.id, error: null, changes: null });
    store.recordSourceCollection("src2", at, "ok");
    db.exec(`UPDATE ops_sources SET state = 'ready' WHERE id = 'src2'`);
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "src2", metric: "visits", label: "Visits" }, { sourceId: "src2", metric: "revenue" }] });
    store.upsertProject("plain", "Plain");
    const body = await fetchBriefing();
    assert.equal(body.nextRuns.length, 5);
    assert.deepEqual(body.nextRuns.map((run) => run.kind), ["agent", "agent", "agent", "agent", "agent"]);
    assert.ok(body.nextRuns.every((run, index, list) => index === 0 || (list[index - 1] as { nextFireAt: number }).nextFireAt <= run.nextFireAt));
    assert.deepEqual(body.sourcesNeedingAttention.map((item) => [item.id, item.reason]), [["src1", "Source not configured"]]);
    const alpha = body.projects.find((project) => project.id === "alpha");
    assert.equal(alpha?.pins, 2);
    assert.deepEqual(alpha?.keyMetrics.map((pin) => [pin.label, pin.value, pin.sourceName]), [["Visits", 15, "Healthy"], ["revenue", null, "Healthy"]]);
    assert.equal(alpha?.keyMetrics[0]?.previous?.value, 10);
    assert.equal(alpha?.keyMetrics[0]?.delta.pct, 50);
    assert.equal(alpha?.keyMetrics[1]?.unknown, "no series matches this pin");
    const plain = body.projects.find((project) => project.id === "plain");
    assert.deepEqual([plain?.pins, plain?.keyMetrics], [0, []]);
  });

  it("refuses run tokens and answers 404 while the plugin is off", async () => {
    const token = await s1Request(web.base, "GET", "/ops/briefing", undefined, { "X-Ops-Run-Token": "A".repeat(43) });
    assert.equal(token.status, 403);
    delegation.updateSettings({ features: { operations: false, delegated: true } });
    assert.equal((await s1Request(web.base, "GET", "/ops/briefing")).status, 404);
    assert.equal((await s1Request(web.base, "GET", "/ops/metrics")).status, 404);
    assert.equal((await s1Request(web.base, "GET", "/ops/projects/alpha/brief")).status, 404);
  });
});
