import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { AgentConfig, ReportRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-metrics-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const actions = await import("../src/operations/hub-actions.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const HOUR = 3_600_000;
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

beforeEach(() => {
  db.exec(`DELETE FROM ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
  delegation.updateSettings({ features: { operations: true, delegated: true } });
  store.upsertProject("alpha", "Alpha Shop");
  store.upsertProject("beta", "Beta");
});

const monthly = (values: (number | null)[]): SnapshotPoint[] =>
  values.map((value, index) => ({ from: `2026-0${index + 1}-01`, to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10), value, completeness: value === null ? "unknown" : "complete" }));

const series = (metric: string, dimensions: Record<string, string>, values: (number | null)[]): SnapshotSeries => ({ metric, unit: "count", dimensions, points: monthly(values) });

function makeSource(id: string, projects: string[], items: SnapshotSeries[], state: "ready" | "not-configured" = "ready"): void {
  store.createSource({ name: `Source ${id}`, kind: "mcp", projects, config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, id);
  const at = Date.now() - HOUR;
  const snapshot: SourceSnapshot = { contractVersion: 1, revision: `r-${id}`, period: { from: "2026-01-01", to: "2026-03-31" }, generatedAt: "2026-04-01T00:00:00Z", series: items, rawRef: null, notes: ["note one"] };
  const stored = collectStore.insertSnapshot(id, snapshot, at);
  collectStore.insertCollectionRun({ sourceId: id, startedAt: at, finishedAt: at + 1, status: "ok", snapshotId: stored.id, error: null, changes: null });
  store.recordSourceCollection(id, at, "ok");
  db.prepare(`UPDATE ops_sources SET state = ? WHERE id = ?`).run(state, id);
}

const agentConfig = (projects: string[]): AgentConfig => ({
  objective: "Watch",
  expectedOutcomes: [],
  projects,
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
});

const get = (path: string) => s1Request(web.base, "GET", `/ops${path}`);

interface MetricsAnswer {
  total: number;
  returned: number;
  nextCursor: string | null;
  note: string | null;
  sources: { sourceId: string }[];
  series: { sourceId: string; projectId: string | null; metric: string; dimensions: Record<string, string>; recent: { value: number | null }[]; delta: { kind: string }; points?: unknown[] }[];
  snapshots?: { snapshotId: string }[];
}

describe("GET /metrics", () => {
  beforeEach(() => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [10, 20, 40, 80]), series("visits", { project: "beta" }, [1, 1, 1]), series("revenue", {}, [5, 6, 7]), series("orphan", { project: "ghost" }, [9, 9, 9])]);
    makeSource("s2", ["beta"], [series("signups", { project: "beta" }, [3, 4, 5])]);
  });

  it("lists the series of every source with their recent known points and the change", async () => {
    const res = await get("/metrics");
    assert.equal(res.status, 200, res.text);
    const body = res.json as MetricsAnswer;
    assert.equal(body.total, 5);
    assert.deepEqual(body.sources.map((item) => item.sourceId).sort(), ["s1", "s2"]);
    const visits = body.series.find((item) => item.metric === "visits" && item.dimensions.project === "alpha");
    assert.deepEqual(visits?.recent.map((point) => point.value), [20, 40, 80]);
    assert.equal(visits?.delta.kind, "change");
    assert.equal(body.series.find((item) => item.metric === "orphan")?.projectId, null);
  });

  it("filters by project id or slug, source and a case-insensitive metric substring", async () => {
    const byId = (await get("/metrics?projectId=alpha")).json as MetricsAnswer;
    assert.deepEqual(byId.series.map((item) => item.metric).sort(), ["revenue", "visits"]);
    const bySlug = (await get("/metrics?projectId=alpha-shop")).json as MetricsAnswer;
    assert.equal(bySlug.total, byId.total);
    const bySource = (await get("/metrics?sourceId=s2")).json as MetricsAnswer;
    assert.deepEqual(bySource.series.map((item) => item.metric), ["signups"]);
    const byMetric = (await get("/metrics?metric=VIS")).json as MetricsAnswer;
    assert.deepEqual(byMetric.series.map((item) => item.metric), ["visits", "visits"]);
    const orphans = (await get("/metrics?sourceId=s1&metric=orphan")).json as MetricsAnswer;
    assert.equal(orphans.total, 1);
  });

  it("pages with limit and cursor", async () => {
    const first = (await get("/metrics?limit=2")).json as MetricsAnswer;
    assert.equal(first.returned, 2);
    assert.equal(first.nextCursor, "2");
    assert.match(first.note ?? "", /Call again with cursor "2"/);
    const second = (await get(`/metrics?limit=2&cursor=${first.nextCursor}`)).json as MetricsAnswer;
    assert.equal(second.returned, 2);
    assert.notDeepEqual(second.series.map((item) => item.metric + JSON.stringify(item.dimensions)), first.series.map((item) => item.metric + JSON.stringify(item.dimensions)));
    assert.equal((await get("/metrics?cursor=abc")).status, 400);
  });

  it("returns the full points with full=true and the snapshot history with history=true", async () => {
    const full = (await get("/metrics?sourceId=s1&metric=revenue&full=true")).json as MetricsAnswer;
    assert.equal(full.series[0]?.points?.length, 3);
    const history = (await get("/metrics?sourceId=s1&history=true")).json as MetricsAnswer;
    assert.equal(history.snapshots?.length, 1);
    assert.equal((await get("/metrics?history=true")).status, 400);
  });

  it("explains an empty result and answers 404 for an unknown project or source", async () => {
    const none = (await get("/metrics?projectId=beta&metric=zzz")).json as MetricsAnswer;
    assert.equal(none.total, 0);
    assert.match(none.note ?? "", /No series matched/);
    assert.equal((await get("/metrics?projectId=ghost")).status, 404);
    assert.equal((await get("/metrics?sourceId=ghost")).status, 404);
    store.archiveSource("s2");
    assert.equal((await get("/metrics?sourceId=s2")).status, 404);
    assert.equal((await s1Request(web.base, "GET", "/ops/metrics", undefined, { "X-Ops-Run-Token": "A".repeat(43) })).status, 403);
  });
});

describe("answers stay within the output limit", () => {
  it("lowers the page of GET /metrics until it fits, even at the largest limit, and keeps paging to the end", async () => {
    const items = Array.from({ length: 400 }, (_, index) => series(`metric_with_a_fairly_long_name_${index}`, { project: "alpha", region: "north-east-region", segment: "enterprise-customers", channel: "paid-search-and-display", index: String(index) }, [1, 2, 3, 4]));
    makeSource("big", ["alpha"], items);
    let cursor: string | null = null;
    const seen = new Set<string>();
    let pages = 0;
    do {
      const res = await get(`/metrics?limit=200${cursor === null ? "" : `&cursor=${cursor}`}`);
      assert.ok(res.text.length <= 45_000, `page ${pages}: ${res.text.length}`);
      const page = res.json as MetricsAnswer;
      for (const item of page.series) seen.add(item.metric);
      assert.ok(page.returned < 200 || page.nextCursor === null);
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 40);
    assert.ok(pages > 1);
    assert.equal(seen.size, 400);
  });

  it("keeps the project brief small when a project has many sources and long decisions", async () => {
    for (let index = 0; index < 60; index += 1) makeSource(`src${index}`, ["alpha"], [series("visits", { project: "alpha" }, [1, 2, 3])]);
    for (let index = 0; index < 12; index += 1) actions.createAgentDecision({ agentId: "a1", runId: "r1", question: `Decision ${index} ${"q".repeat(900)} ${"abcdefghijkl"[index]}`, options: Array.from({ length: 10 }, (_, option) => `option ${option} ${"o".repeat(300)}`), projects: ["alpha"], owner: null, due: null, topic: null, decisionId: null });
    const res = await get("/projects/alpha/brief");
    assert.ok(res.text.length <= 45_000, String(res.text.length));
    const body = res.json as { sourcesTotal: number; sources: unknown[]; openDecisions: { items: { question: string; options: string[] }[] } };
    assert.equal(body.sourcesTotal, 60);
    assert.equal(body.sources.length, 25);
    assert.ok(body.openDecisions.items[0]!.question.length <= 503);
    assert.ok(body.openDecisions.items[0]!.options.length <= 8);
  });
});

describe("GET /projects/:id/brief", () => {
  beforeEach(() => {
    makeSource("s1", ["alpha"], [series("visits", { project: "alpha" }, [100, 100, 150]), series("signups", { project: "alpha" }, [10, 10, 11]), series("refunds", { project: "alpha" }, [0, 0, 4]), series("stray", { project: "ghost" }, [1, 2, 3])]);
    makeSource("s2", ["alpha"], [], "not-configured");
  });

  it("composes pinned readings, notable changes, decisions, gaps and sources for an id or a slug", async () => {
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "s1", metric: "visits", label: "Traffic" }, { sourceId: "s1", metric: "revenue" }] });
    actions.createAgentDecision({ agentId: "a1", runId: "r1", question: "Raise the free shipping threshold for the autumn season?", options: ["yes", "no"], projects: ["alpha"], owner: null, due: "2999-01-01", topic: null, decisionId: null });
    for (const reference of ["alpha", "alpha-shop"]) {
      const res = await get(`/projects/${reference}/brief`);
      assert.equal(res.status, 200, res.text);
      const body = res.json as {
        project: { id: string; keyMetrics: unknown[] };
        pinned: { label: string; value: number | null; previous: { value: number } | null; delta: { kind: string; pct: number | null }; unknown: string | null; sourceName: string; basis: string | null }[];
        pinnedNote: string | null;
        notableChanges: { metric: string; delta: { kind: string } }[];
        openDecisions: { total: number; items: { question: string; due: string }[] };
        dataGaps: { missingSources: { id: string; reason: string }[]; unmatchedSeries: { total: number } };
        sources: { id: string; state: string }[];
      };
      assert.equal(body.project.id, "alpha");
      assert.deepEqual(body.pinned.map((pin) => [pin.label, pin.value, pin.previous?.value ?? null, pin.delta.kind, pin.unknown]), [["Traffic", 150, 100, "change", null], ["revenue", null, null, "unknown", "no series matches this pin"]]);
      assert.equal(body.pinned[0]?.delta.pct, 50);
      assert.equal(body.pinned[0]?.sourceName, "Source s1");
      assert.equal(body.pinned[0]?.basis, "latest complete period");
      assert.equal(body.pinnedNote, null);
      assert.deepEqual(body.notableChanges.map((item) => item.metric), ["visits", "refunds"]);
      assert.equal(body.notableChanges[1]?.delta.kind, "from_zero");
      assert.equal(body.openDecisions.total, 1);
      assert.equal(body.openDecisions.items[0]?.due, "2999-01-01");
      assert.deepEqual(body.dataGaps.missingSources.map((item) => item.id), ["s2"]);
      assert.deepEqual(body.sources.map((item) => item.id).sort(), ["s1", "s2"]);
    }
  });

  it("tells the model to ask for pins when the project has none and answers 404 for an unknown project", async () => {
    const body = (await get("/projects/alpha/brief")).json as { pinned: unknown[]; pinnedNote: string };
    assert.deepEqual(body.pinned, []);
    assert.match(body.pinnedNote, /no pinned key metrics.*ops_save_project/);
    assert.equal((await get("/projects/ghost/brief")).status, 404);
  });
});

describe("GET /reports with projectId", () => {
  it("lists the reports of the agents that work on the project, newest first, within the limit", async () => {
    store.createAgent("On alpha", agentConfig(["alpha"]), "a-alpha");
    store.createAgent("On beta", agentConfig(["beta"]), "a-beta");
    const first = store.createReport({ agentId: "a-alpha", title: "First", body: "b" });
    const second = store.createReport({ agentId: "a-alpha", title: "Second", body: "b" });
    store.createReport({ agentId: "a-beta", title: "Other", body: "b" });
    db.prepare(`UPDATE ops_reports SET created_at = 1000 WHERE id = ?`).run(first.id);
    db.prepare(`UPDATE ops_reports SET created_at = 2000 WHERE id = ?`).run(second.id);
    const list = (await get("/reports?projectId=alpha-shop")).json as ReportRecord[];
    assert.deepEqual(list.map((item) => item.title), ["Second", "First"]);
    const limited = (await get("/reports?projectId=alpha&limit=1")).json as ReportRecord[];
    assert.deepEqual(limited.map((item) => item.title), ["Second"]);
    const narrowed = (await get("/reports?projectId=alpha&agentId=a-beta")).json as ReportRecord[];
    assert.deepEqual(narrowed, []);
    assert.equal(((await get("/reports")).json as ReportRecord[]).length, 3);
  });
});
