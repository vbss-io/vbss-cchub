import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { ProjectDetail, ProjectOverview } from "../src/operations/overview.js";
import type { SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { AgentConfig, SourceMode } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-overview-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const overview = await import("../src/operations/overview.js");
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
  db.exec(`DROP TABLE IF EXISTS ops_decisions; DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings;`);
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
});

const series = (metric: string, dimensions: Record<string, string>, values: (number | null)[]): SnapshotSeries => ({
  metric,
  unit: "count",
  dimensions,
  points: values.map((value, index) => ({ from: `2026-0${index + 1}-01`, to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10), value, completeness: index === values.length - 1 ? "partial" : "complete" })),
});

const snapshot = (items: SnapshotSeries[], revision = "r1"): SourceSnapshot => ({
  contractVersion: 1,
  revision,
  period: { from: "2026-01-01", to: "2026-03-28" },
  generatedAt: "2026-03-29T00:00:00Z",
  series: items,
  rawRef: null,
  notes: ["demo"],
});

function makeSource(id: string, projects: string[], mode: SourceMode = "collect", everyHours = 24): string {
  return store.createSource(
    { name: `Source ${id}`, kind: "mcp", projects, config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours, lookbackDays: 35, changeThresholdPct: 10 } }, mode },
    id,
  ).id;
}

function collected(sourceId: string, at: number, status: "ok" | "unchanged" | "failed", items: SnapshotSeries[] | null = null): void {
  const stored = items ? collectStore.insertSnapshot(sourceId, snapshot(items, `r-${at}`), at) : null;
  collectStore.insertCollectionRun({ sourceId, startedAt: at, finishedAt: at + 1, status, snapshotId: stored?.id ?? null, error: status === "failed" ? "boom" : null, changes: null });
  store.recordSourceCollection(sourceId, at, status);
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

const byProject = (list: ProjectOverview[], id: string): ProjectOverview => {
  const found = list.find((entry) => entry.project.id === id);
  assert.ok(found, id);
  return found;
};

describe("project mapping and metrics", () => {
  it("maps series by dimensions.project, falls back to the source projects and computes latest, previous and deltaPct", async () => {
    const now = Date.now();
    const shared = makeSource("shared", ["alpha", "beta"]);
    const tagged = makeSource("tagged", []);
    makeSource("unlisted", []);
    collected(shared, now - HOUR, "ok", [series("orders", { region: "north" }, [100, 125]), series("visits", { project: "beta" }, [0, 40]), series("empty", {}, [])]);
    collected(tagged, now - HOUR, "ok", [series("signups", { project: "alpha", channel: "web" }, [null, 7]), series("single", { project: "alpha" }, [3])]);
    const res = await s1Request(web.base, "GET", "/ops/projects/overview");
    assert.equal(res.status, 200, res.text);
    const list = res.json as ProjectOverview[];
    assert.deepEqual(list.map((entry) => entry.project), [{ id: "alpha", name: "Alpha", slug: "alpha", keyMetrics: [] }, { id: "beta", name: "Beta", slug: "beta", keyMetrics: [] }]);
    const alpha = byProject(list, "alpha");
    assert.deepEqual(alpha.sources.map((source) => source.id).sort(), ["shared", "tagged"]);
    assert.deepEqual(alpha.metrics.map((metric) => `${metric.sourceId}:${metric.metric}`), ["tagged:signups", "tagged:single"]);
    assert.deepEqual(alpha.shared.map((group) => [group.sourceId, group.sourceName, group.metrics.map((metric) => metric.metric)]), [["shared", "Source shared", ["orders", "empty"]]]);
    const orders = alpha.shared[0]?.metrics[0];
    assert.deepEqual(orders?.latest, { from: "2026-02-01", to: "2026-02-28", value: 125, completeness: "partial" });
    assert.deepEqual(orders?.previous, { from: "2026-01-01", to: "2026-01-31", value: 100, completeness: "complete" });
    assert.equal(orders?.deltaPct, null, "a partial period is never compared with a complete one");
    assert.deepEqual(orders?.latestComplete, { from: "2026-01-01", to: "2026-01-31", value: 100, completeness: "complete" });
    assert.equal(orders?.previousComplete, null);
    assert.equal(orders?.current?.point.value, 125);
    assert.deepEqual(orders?.dimensions, { region: "north" });
    assert.equal(orders?.unit, "count");
    const empty = alpha.shared[0]?.metrics[1];
    assert.equal(empty?.latest, null);
    assert.equal(empty?.previous, null);
    assert.equal(empty?.deltaPct, null);
    assert.equal(alpha.metrics[0]?.deltaPct, null, "previous null");
    assert.equal(alpha.metrics[1]?.previous, null);
    assert.equal(alpha.metrics[1]?.deltaPct, null, "previous missing");
    const beta = byProject(list, "beta");
    assert.deepEqual(beta.sources.map((source) => source.id), ["shared"]);
    assert.deepEqual(beta.metrics.map((metric) => metric.metric), ["visits"]);
    assert.deepEqual(beta.shared[0]?.metrics.map((metric) => metric.metric), ["orders", "empty"]);
    assert.equal(beta.metrics[0]?.deltaPct, null, "no previous complete period");
    assert.equal(beta.openDecisions, 0);
  });

  it("sorts points by period before picking latest and previous", () => {
    const metric = overview.metricOf("s", {
      metric: "m",
      unit: "u",
      dimensions: {},
      points: [
        { from: "2026-03-01", to: "2026-03-31", value: 30, completeness: "complete" },
        { from: "2026-01-01", to: "2026-01-31", value: 10, completeness: "complete" },
        { from: "2026-03-01", to: "2026-03-15", value: 15, completeness: "partial" },
        { from: "2026-02-01", to: "2026-02-28", value: 20, completeness: "complete" },
      ],
    });
    assert.equal(metric.latest?.value, 30);
    assert.equal(metric.previous?.value, 15);
    assert.equal(metric.latestComplete?.value, 30);
    assert.equal(metric.previousComplete?.value, 20);
    assert.equal(metric.deltaPct, null, "the previous point is partial");
    assert.equal(metric.completeDelta.pct, 50);
  });
});

describe("stale flag", () => {
  it("is true after a failed collection or when the last success is older than 2 x everyHours", () => {
    const now = Date.now();
    const fresh = makeSource("fresh", ["alpha"], "collect", 6);
    const old = makeSource("old", ["alpha"], "collect", 6);
    const failing = makeSource("failing", ["alpha"], "collect", 6);
    makeSource("never", ["alpha"], "collect", 6);
    makeSource("investigation", ["alpha"], "investigation", 6);
    const noSuccess = makeSource("nosuccess", ["alpha"], "collect", 6);
    collected(fresh, now - 11 * HOUR, "ok", [series("m", {}, [1])]);
    collected(fresh, now - HOUR, "unchanged");
    collected(old, now - 13 * HOUR, "ok", [series("m", {}, [1])]);
    collected(failing, now - 2 * HOUR, "ok", [series("m", {}, [1])]);
    collected(failing, now - HOUR, "failed");
    store.recordSourceCollection(noSuccess, now - HOUR, "unchanged");
    const alpha = byProject(overview.projectsOverview(now), "alpha");
    const stale = Object.fromEntries(alpha.sources.map((source) => [source.id, source.stale]));
    assert.deepEqual(stale, { failing: true, fresh: false, investigation: false, never: false, nosuccess: true, old: true });
    const failingSource = alpha.sources.find((source) => source.id === failing);
    assert.equal(failingSource?.lastCollectedAt, now - HOUR);
    assert.equal(failingSource?.state, "not-configured");
    assert.equal(alpha.shared.find((group) => group.sourceId === failing)?.metrics[0]?.latest?.value, 1, "the previous snapshot is still shown");
  });
});

describe("reports and decisions", () => {
  it("lists the latest five reports of agents on the project and counts open decisions", async () => {
    const watcher = store.createAgent("Watcher", agentConfig(["alpha"]), "watcher");
    const other = store.createAgent("Other", agentConfig(["beta"]), "other");
    const ids: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const report = store.createReport({ agentId: watcher.id, title: `Report ${index}`, body: "body" });
      db.prepare(`UPDATE ops_reports SET created_at = ? WHERE id = ?`).run(1000 + index, report.id);
      ids.push(report.id);
    }
    store.markReportRead(ids[5] as string);
    store.createReport({ agentId: other.id, title: "Beta report", body: "body" });
    const alpha = byProject(overview.projectsOverview(), "alpha");
    assert.deepEqual(alpha.latestReports.map((report) => report.title), ["Report 5", "Report 4", "Report 3", "Report 2", "Report 1"]);
    assert.deepEqual(alpha.latestReports[0], { id: ids[5], agentId: watcher.id, title: "Report 5", createdAt: 1005, read: true });
    assert.equal(alpha.latestReports[1]?.read, false);
    assert.equal(alpha.openDecisions, 0);
    db.exec(`CREATE TABLE ops_decisions (id TEXT PRIMARY KEY, report_id TEXT NOT NULL, agent_id TEXT NOT NULL, projects TEXT NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL, owner TEXT, due TEXT, status TEXT NOT NULL, snoozed_until INTEGER, resolution TEXT, created_at INTEGER, updated_at INTEGER)`);
    const now = Date.now();
    const insert = db.prepare(`INSERT INTO ops_decisions (id, report_id, agent_id, projects, question, options, status, snoozed_until) VALUES (?, 'r', 'a', ?, 'q', '[]', ?, ?)`);
    insert.run("d1", JSON.stringify(["alpha"]), "open", null);
    insert.run("d2", JSON.stringify(["alpha", "beta"]), "snoozed", now - 1000);
    insert.run("d3", JSON.stringify(["alpha"]), "snoozed", now + HOUR);
    insert.run("d4", JSON.stringify(["alpha"]), "resolved", null);
    insert.run("d5", JSON.stringify(["beta"]), "acknowledged", null);
    const list = overview.projectsOverview(now);
    assert.equal(byProject(list, "alpha").openDecisions, 2);
    assert.equal(byProject(list, "beta").openDecisions, 1);
    assert.deepEqual(byProject(list, "beta").latestReports.map((report) => report.title), ["Beta report"]);
  });
});

describe("project slugs", () => {
  it("tags series and source projects by slug or id, case-insensitively and trimmed, and keeps unknown values unmatched", () => {
    const now = Date.now();
    store.updateProject("alpha", { slug: "alpha-site" });
    store.updateProject("beta", { slug: "beta-site" });
    const bySlug = makeSource("by-slug", ["  Alpha-Site "]);
    const byId = makeSource("by-id", ["beta"]);
    const tagged = makeSource("tagged", []);
    makeSource("stray", ["nobody"]);
    collected(bySlug, now - HOUR, "ok", [series("orders", {}, [1, 2])]);
    collected(byId, now - HOUR, "ok", [series("hits", {}, [3, 4])]);
    collected(tagged, now - HOUR, "ok", [series("a", { project: "ALPHA-SITE" }, [1, 2]), series("b", { project: "beta" }, [1, 2]), series("c", { project: "beta-site" }, [5, 6]), series("d", { project: "ghost" }, [1, 2])]);
    const list = overview.projectsOverview(now);
    const alpha = byProject(list, "alpha");
    const beta = byProject(list, "beta");
    assert.deepEqual(alpha.sources.map((source) => source.id).sort(), ["by-slug", "tagged"]);
    assert.deepEqual(alpha.metrics.map((metric) => metric.metric), ["a"]);
    assert.deepEqual(alpha.shared.flatMap((group) => group.metrics.map((metric) => metric.metric)), ["orders"]);
    assert.deepEqual(beta.sources.map((source) => source.id).sort(), ["by-id", "tagged"]);
    assert.deepEqual(beta.metrics.map((metric) => metric.metric).sort(), ["b", "c"]);
    assert.deepEqual(beta.shared.flatMap((group) => group.metrics.map((metric) => metric.metric)), ["hits"]);
    assert.equal([...alpha.metrics, ...beta.metrics].some((metric) => metric.metric === "d"), false);
    const detail = overview.projectOverview("alpha", now);
    assert.deepEqual(detail.snapshots.flatMap((entry) => entry.series.map((item) => item.metric)).sort(), ["a", "orders"]);
  });

  it("lets a project id win over another project's slug", () => {
    store.upsertProject("shop", "Zeta");
    db.prepare(`UPDATE ops_projects SET slug = 'shop' WHERE id = 'alpha'`).run();
    const source = makeSource("clash", []);
    collected(source, Date.now() - HOUR, "ok", [series("x", { project: "shop" }, [1, 2])]);
    const list = overview.projectsOverview();
    assert.deepEqual(byProject(list, "shop").metrics.map((metric) => metric.metric), ["x"]);
    assert.deepEqual(byProject(list, "alpha").metrics, []);
  });

  it("serves the slug-tagged series through the overview route", async () => {
    store.updateProject("beta", { slug: "beta-site" });
    collected(makeSource("route", []), Date.now() - HOUR, "ok", [series("visits", { project: "Beta-Site" }, [1, 2])]);
    const res = await s1Request(web.base, "GET", "/ops/projects/beta/overview");
    assert.deepEqual((res.json as ProjectDetail).metrics.map((metric) => metric.metric), ["visits"]);
  });
});

describe("project detail", () => {
  it("returns the same shape plus the series of the latest snapshot per source, filtered to the project", async () => {
    const now = Date.now();
    const shared = makeSource("shared", ["alpha", "beta"]);
    makeSource("silent", ["alpha"]);
    collected(shared, now - 2 * HOUR, "ok", [series("orders", {}, [1, 2])]);
    collected(shared, now - HOUR, "ok", [series("orders", {}, [5, 10]), series("visits", { project: "beta" }, [1, 2])]);
    const res = await s1Request(web.base, "GET", "/ops/projects/alpha/overview");
    assert.equal(res.status, 200, res.text);
    const detail = res.json as ProjectDetail;
    assert.deepEqual(detail.project, { id: "alpha", name: "Alpha", slug: "alpha", keyMetrics: [] });
    assert.deepEqual(detail.sources.map((source) => source.id), ["shared", "silent"]);
    assert.equal(detail.metrics.length, 0);
    assert.equal(detail.shared[0]?.metrics[0]?.latest?.value, 10);
    assert.equal(detail.snapshots.length, 1);
    const [latest] = detail.snapshots;
    assert.equal(latest?.sourceId, shared);
    assert.equal(latest?.collectedAt, now - HOUR);
    assert.equal(latest?.revision, `r-${now - HOUR}`);
    assert.equal(latest?.periodFrom, "2026-01-01");
    assert.equal(latest?.periodTo, "2026-03-28");
    assert.deepEqual(latest?.notes, ["demo"]);
    assert.deepEqual(latest?.series.map((item) => item.metric), ["orders"]);
    assert.equal(latest?.series[0]?.points.length, 2);
    assert.deepEqual(Object.keys(detail).sort(), ["latestReports", "metrics", "openDecisions", "pinned", "project", "shared", "snapshots", "sources"]);
    const missing = await s1Request(web.base, "GET", "/ops/projects/missing/overview");
    assert.equal(missing.status, 404);
  });
});
