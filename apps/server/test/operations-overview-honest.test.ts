import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { OverviewMetric, ProjectGaps, ProjectOverview } from "../src/operations/overview.js";
import type { Completeness, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { SourceState } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-honest-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const overview = await import("../src/operations/overview.js");
const reason = await import("../src/operations/metric-reason.js");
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

const monthly = (metric: string, dimensions: Record<string, string>, values: [number | null, Completeness][], unit = "count"): SnapshotSeries => ({
  metric,
  unit,
  dimensions,
  points: values.map(([value, completeness], index) => ({ from: `2026-0${index + 1}-01`, to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10), value, completeness })),
});

const snapshot = (series: SnapshotSeries[], notes: string[] = []): SourceSnapshot => ({
  contractVersion: 1,
  revision: "r1",
  period: { from: "2026-01-01", to: "2026-03-28" },
  generatedAt: "2026-03-29T00:00:00Z",
  series,
  rawRef: null,
  notes,
});

function makeSource(id: string, projects: string[], state: SourceState = "ready"): string {
  const source = store.createSource(
    { name: `Source ${id}`, kind: "mcp", projects, config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" },
    id,
  );
  if (state !== "ready") store.recordSourceCheck(id, state, { ok: false, connectionChecked: true, checkedAt: Date.now(), summary: "bad", tools: [], health: null, problems: ["API key missing", "second problem"] });
  else store.recordSourceCheck(id, "ready", { ok: true, connectionChecked: true, checkedAt: Date.now(), summary: "ok", tools: [], health: null, problems: [] });
  return source.id;
}

function collected(sourceId: string, series: SnapshotSeries[], notes: string[] = [], status: "ok" | "failed" = "ok", error: string | null = null): void {
  const at = Date.now() - HOUR;
  const stored = collectStore.insertSnapshot(sourceId, snapshot(series, notes), at);
  collectStore.insertCollectionRun({ sourceId, startedAt: at, finishedAt: at + 1, status, snapshotId: stored.id, error, changes: null });
  store.recordSourceCollection(sourceId, at, status);
}

const byProject = (list: ProjectOverview[], id: string): ProjectOverview => {
  const found = list.find((entry) => entry.project.id === id);
  assert.ok(found, id);
  return found;
};

const find = (list: OverviewMetric[], metric: string): OverviewMetric => {
  const found = list.find((entry) => entry.metric === metric);
  assert.ok(found, metric);
  return found;
};

describe("shared versus own series", () => {
  it("shows a series without a project only under the shared group of each project the source is marked for, never in the own numbers", () => {
    const shared = makeSource("shared", ["alpha", "beta"]);
    const onlyBeta = makeSource("only-beta", ["beta"]);
    const own = makeSource("own", []);
    collected(shared, [monthly("total_visits", {}, [[10, "complete"], [12, "complete"]])]);
    collected(onlyBeta, [monthly("cdn_hits", {}, [[3, "complete"]])]);
    collected(own, [monthly("signups", { project: "alpha" }, [[4, "complete"], [5, "complete"]])]);
    const list = overview.projectsOverview();
    const alpha = byProject(list, "alpha");
    const beta = byProject(list, "beta");
    assert.deepEqual(alpha.metrics.map((metric) => metric.metric), ["signups"]);
    assert.deepEqual(alpha.shared.map((group) => [group.sourceId, group.sourceName, group.metrics.map((metric) => metric.metric)]), [["shared", "Source shared", ["total_visits"]]]);
    assert.deepEqual(beta.metrics, []);
    assert.deepEqual(beta.shared.map((group) => group.sourceId), ["only-beta", "shared"]);
    const all = list.flatMap((entry) => entry.metrics.map((metric) => metric.metric));
    assert.equal(all.includes("total_visits"), false, "no per-project headline card carries a source-level number");
    assert.equal(alpha.shared[0]?.metrics[0]?.completeDelta.pct, 20);
  });

  it("serves the shared groups and the honest comparison through the overview route", async () => {
    collected(makeSource("route", ["alpha"]), [monthly("hits", {}, [[0, "complete"], [8, "complete"], [3, "partial"]])]);
    const res = await s1Request(web.base, "GET", "/ops/projects/alpha/overview");
    assert.equal(res.status, 200, res.text);
    const detail = res.json as ProjectOverview;
    const hits = find(detail.shared[0]?.metrics ?? [], "hits");
    assert.deepEqual(hits.completeDelta, { kind: "from_zero", pct: null, abs: 8, reason: null });
    assert.equal(hits.current?.point.value, 3);
    assert.equal(hits.average, null);
    assert.equal(hits.deltaPct, null);
  });
});

describe("unmatched series and gaps", () => {
  it("lists series whose project matches no id or slug, with source and value, and leaves matched ones out", async () => {
    store.updateProject("beta", { slug: "beta-site" });
    const source = makeSource("account", ["alpha"]);
    collected(source, [
      monthly("subscriptions", { project: "account" }, [[5, "complete"], [6, "complete"]], "USD"),
      monthly("minutes", { project: "BETA-SITE" }, [[1, "complete"]]),
      monthly("orphan_empty", { project: "ghost" }, []),
    ]);
    const gaps = overview.projectGaps();
    assert.deepEqual(gaps.unmatched.map((entry) => [entry.sourceId, entry.sourceName, entry.project, entry.metric.metric]), [
      ["account", "Source account", "account", "subscriptions"],
      ["account", "Source account", "ghost", "orphan_empty"],
    ]);
    assert.equal(gaps.unmatched[0]?.metric.latestComplete?.value, 6);
    assert.equal(gaps.unmatched[0]?.metric.unit, "USD");
    assert.equal(gaps.unmatched[1]?.metric.missing?.code, "no_points");
    const res = await s1Request(web.base, "GET", "/ops/projects/gaps");
    assert.equal(res.status, 200, res.text);
    assert.deepEqual((res.json as ProjectGaps).unmatched.map((entry) => entry.project), ["account", "ghost"]);
    assert.deepEqual(byProject(overview.projectsOverview(), "beta").metrics.map((metric) => metric.metric), ["minutes"]);
  });

  it("lists sources that are not ready, never collected or failed, with a short reason and the projects they are marked for", () => {
    makeSource("ok", ["alpha"]);
    collected("ok", [monthly("m", {}, [[1, "complete"]])]);
    makeSource("nokey", ["alpha", "beta", "nobody"], "not-configured");
    makeSource("expired", ["beta"], "credential-expired");
    makeSource("fresh", ["alpha"]);
    makeSource("broken", ["alpha"]);
    collected("broken", [monthly("m", {}, [[1, "complete"]])], [], "failed", "timeout after 90s");
    const gaps = overview.projectGaps();
    const entry = Object.fromEntries(gaps.missingSources.map((item) => [item.id, item]));
    assert.deepEqual(Object.keys(entry).sort(), ["broken", "expired", "fresh", "nokey"]);
    assert.deepEqual(entry.nokey, { id: "nokey", sourceId: "nokey", name: "Source nokey", state: "not-configured", reason: "Source not configured: API key missing", projectIds: ["alpha", "beta"] });
    assert.equal(entry.expired?.reason, "Source credential expired: API key missing");
    assert.equal(entry.fresh?.reason, "Never collected");
    assert.equal(entry.broken?.reason, "Last collection failed: timeout after 90s");
    assert.equal(byProject(overview.projectsOverview(), "alpha").sources.find((item) => item.id === "ok")?.reason, null);
    assert.equal(byProject(overview.projectsOverview(), "alpha").sources.find((item) => item.id === "nokey")?.reason, "Source not configured: API key missing");
  });

  it("returns empty lists when everything is matched and ready", () => {
    collected(makeSource("fine", ["alpha"]), [monthly("m", { project: "alpha" }, [[1, "complete"]])]);
    assert.deepEqual(overview.projectGaps(), { unmatched: [], missingSources: [] });
  });
});

describe("reasons for a missing value", () => {
  it("names a source that is not ready, with its first problem, ahead of anything else", () => {
    const source = makeSource("down", [], "not-configured");
    const series = monthly("visits", { project: "alpha" }, [[null, "unknown"]]);
    collected(source, [series]);
    assert.deepEqual(find(byProject(overview.projectsOverview(), "alpha").metrics, "visits").missing, { code: "source_not_ready", detail: "Source not configured: API key missing" });
  });

  it("names a source that was never collected", () => {
    const source = makeSource("never", []);
    const stored = collectStore.insertSnapshot(source, snapshot([monthly("visits", { project: "alpha" }, [[null, "unknown"]])]), Date.now());
    assert.ok(stored);
    assert.deepEqual(find(byProject(overview.projectsOverview(), "alpha").metrics, "visits").missing, { code: "never_collected", detail: "Never collected" });
  });

  it("names a failed last collection with its error", () => {
    const source = makeSource("flaky", []);
    collected(source, [monthly("visits", { project: "alpha" }, [[null, "unknown"]])], [], "failed", "HTTP 503");
    assert.deepEqual(find(byProject(overview.projectsOverview(), "alpha").metrics, "visits").missing, { code: "collection_failed", detail: "Last collection failed: HTTP 503" });
    const bare = makeSource("bare", []);
    collected(bare, [monthly("clicks", { project: "alpha" }, [[null, "unknown"]])], [], "failed");
    assert.equal(find(byProject(overview.projectsOverview(), "alpha").metrics, "clicks").missing?.detail, "Last collection failed");
  });

  it("uses the first snapshot note that mentions the metric when the source marked the point unknown", () => {
    const source = makeSource("notes", []);
    collected(source, [monthly("rage_clicks", { project: "alpha" }, [[null, "unknown"]]), monthly("plain", { project: "alpha" }, [[null, "unknown"]])], ["unrelated note", "rage_clicks: window outside retention", "rage_clicks: second"]);
    const metrics = byProject(overview.projectsOverview(), "alpha").metrics;
    assert.deepEqual(find(metrics, "rage_clicks").missing, { code: "unknown_by_source", detail: "rage_clicks: window outside retention" });
    assert.deepEqual(find(metrics, "plain").missing, { code: "unknown_by_source", detail: "The source marked this value unknown" });
  });

  it("explains a withheld or still partial period and a series with no points", () => {
    const source = makeSource("held", []);
    collected(source, [monthly("held", { project: "alpha" }, [[null, "partial"]]), monthly("bare", { project: "alpha" }, [])]);
    const metrics = byProject(overview.projectsOverview(), "alpha").metrics;
    assert.equal(find(metrics, "held").missing?.code, "period_withheld");
    assert.equal(find(metrics, "bare").missing?.code, "no_points");
  });

  it("leaves missing empty when a complete or partial value exists", () => {
    const source = makeSource("full", []);
    collected(source, [monthly("done", { project: "alpha" }, [[3, "complete"]]), monthly("sofar", { project: "alpha" }, [[2, "partial"]])]);
    const metrics = byProject(overview.projectsOverview(), "alpha").metrics;
    assert.equal(find(metrics, "done").missing, null);
    assert.equal(find(metrics, "sofar").missing, null);
    assert.equal(find(metrics, "sofar").current?.point.value, 2);
  });

  it("treats a ready non-collect source as having no source-level problem", () => {
    const investigation = store.createSource({ name: "Docs", kind: "path", projects: ["alpha"], config: { kind: "path", path: "C:/x" }, mode: "investigation" }, "docs");
    store.recordSourceCheck(investigation.id, "ready", { ok: true, connectionChecked: true, checkedAt: Date.now(), summary: "ok", tools: [], health: null, problems: [] });
    assert.equal(reason.sourceProblem(store.getSource("docs") as NonNullable<ReturnType<typeof store.getSource>>, null), null);
    assert.deepEqual(overview.projectGaps().missingSources, []);
  });
});

describe("daily series in the overview", () => {
  it("headlines the last complete day, averages 7 days against the 7 before and keeps today apart", async () => {
    const days = Array.from({ length: 15 }, (_, index) => {
      const date = `2026-11-${String(index + 1).padStart(2, "0")}`;
      return { from: date, to: date, value: index < 7 ? 10 : index < 14 ? 30 : 4, completeness: (index === 14 ? "partial" : "complete") as Completeness };
    });
    collected(makeSource("daily", []), [{ metric: "followers", unit: "count", dimensions: { project: "alpha" }, points: days }]);
    const res = await s1Request(web.base, "GET", "/ops/projects/alpha/overview");
    assert.equal(res.status, 200, res.text);
    const followers = find((res.json as ProjectOverview).metrics, "followers");
    assert.equal(followers.kind, "daily");
    assert.equal(followers.latestComplete?.value, 30);
    assert.equal(followers.latestComplete?.from, "2026-11-14");
    assert.equal(followers.average?.current.average, 30);
    assert.equal(followers.average?.previous.average, 10);
    assert.deepEqual(followers.completeDelta, { kind: "change", pct: 200, abs: 20, reason: null });
    assert.equal(followers.deltaPct, null, "latest is the partial day");
    assert.equal(followers.current?.point.value, 4);
    assert.equal(followers.missing, null);
  });
});

const target = (metric: string, dimensions: Record<string, string> = {}) => ({ metric, dimensions });

describe("note matching", () => {
  it("matches a note only at an exact metric name boundary and prefers the longest name", () => {
    const names = ["clicks", "clicks_total", "rage_clicks", "visits"];
    const notes = ["clicks_total: window outside retention", "rage_clicks@zone=a: sampled", "visits", "clicks: no rows", "see clicks_total_extra: other"];
    assert.equal(reason.noteFor(target("clicks_total"), names, notes), "clicks_total: window outside retention");
    assert.equal(reason.noteFor(target("clicks"), names, notes), "clicks: no rows");
    assert.equal(reason.noteFor(target("rage_clicks", { zone: "a" }), names, notes), "rage_clicks@zone=a: sampled");
    assert.equal(reason.noteFor(target("visits"), names, notes), "visits");
    assert.equal(reason.noteFor(target("clicks_total_extra"), names, notes), "see clicks_total_extra: other");
    assert.equal(reason.noteFor(target("clicks_total"), names, ["see clicks_total_extra: other"]), null);
  });

  it("does not match a name inside another word or without a delimiter after it", () => {
    assert.equal(reason.noteFor(target("clicks"), ["clicks"], ["rage_clicks: x", "clicks are low", "clicks.total: y", "xclicks: z"]), null);
    assert.equal(reason.noteFor(target("a.b"), ["a.b", "axb"], ["axb: other", "a.b: dotted"]), "a.b: dotted");
    assert.equal(reason.noteFor(target("x"), [], []), null);
  });

  it("applies a metric@project note only to series of that project, by id or slug", () => {
    const projects = [{ id: "alpha", slug: "alpha-site" }, { id: "beta", slug: "beta-site" }];
    const names = ["visits"];
    const notes = ["visits@alpha-site: no rows for the site"];
    assert.equal(reason.noteFor(target("visits", { project: "alpha" }), names, notes, projects), "visits@alpha-site: no rows for the site");
    assert.equal(reason.noteFor(target("visits", { project: "alpha-site" }), names, notes, projects), "visits@alpha-site: no rows for the site");
    assert.equal(reason.noteFor(target("visits", { project: "beta" }), names, notes, projects), null);
    assert.equal(reason.noteFor(target("visits"), names, notes, projects), null);
    assert.equal(reason.noteFor(target("visits", { project: "beta" }), names, ["visits@alpha: x", "visits: general"], projects), "visits: general");
    assert.equal(reason.noteFor(target("visits", { project: "beta" }), names, ["visits@beta: for beta"], projects), "visits@beta: for beta");
  });

  it("applies a metric@dimension=value note only to series with that dimension", () => {
    assert.equal(reason.noteFor(target("reach", { zone: "b" }), ["reach"], ["reach@zone=a: sampled"]), null);
    assert.equal(reason.noteFor(target("reach", { zone: "a" }), ["reach"], ["reach@zone=a: sampled"]), "reach@zone=a: sampled");
  });

  it("applies a comma separated list before the colon to each listed metric", () => {
    const names = ["likes", "reach", "reach_total"];
    const notes = ["likes, reach: api window closed", "reach_total: other"];
    assert.equal(reason.noteFor(target("likes"), names, notes), "likes, reach: api window closed");
    assert.equal(reason.noteFor(target("reach"), names, notes), "likes, reach: api window closed");
    assert.equal(reason.noteFor(target("reach_total"), names, notes), "reach_total: other");
    assert.equal(reason.noteFor(target("likes", { project: "alpha" }), names, ["likes@beta, reach@alpha: scoped"], [{ id: "alpha", slug: "a" }, { id: "beta", slug: "b" }]), null);
    assert.equal(reason.noteFor(target("reach", { project: "alpha" }), names, ["likes@beta, reach@alpha: scoped"], [{ id: "alpha", slug: "a" }, { id: "beta", slug: "b" }]), "likes@beta, reach@alpha: scoped");
  });

  it("uses the matching note in the overview and the generic text when none matches", () => {
    const source = makeSource("notes2", []);
    collected(
      source,
      [monthly("clicks", { project: "alpha" }, [[null, "unknown"]]), monthly("clicks_total", { project: "alpha" }, [[null, "unknown"]]), monthly("clicks_total", { project: "beta" }, [[null, "unknown"]])],
      ["clicks_total@alpha: window outside retention"],
    );
    const list = overview.projectsOverview();
    assert.equal(find(byProject(list, "alpha").metrics, "clicks_total").missing?.detail, "clicks_total@alpha: window outside retention");
    assert.equal(find(byProject(list, "alpha").metrics, "clicks").missing?.detail, "The source marked this value unknown");
    assert.equal(find(byProject(list, "beta").metrics, "clicks_total").missing?.detail, "The source marked this value unknown");
  });
});

describe("reasons for every displayed null point", () => {
  it("gives the open null period its own reason although an earlier complete period exists", () => {
    const source = makeSource("open", []);
    collected(source, [monthly("visits", { project: "alpha" }, [[7, "complete"], [null, "unknown"]])], ["visits@alpha: no rows yet"]);
    const visits = find(byProject(overview.projectsOverview(), "alpha").metrics, "visits");
    assert.equal(visits.latestComplete?.value, 7);
    assert.equal(visits.missing, null);
    assert.deepEqual(visits.current?.missing, { code: "unknown_by_source", detail: "visits@alpha: no rows yet" });
    assert.deepEqual(visits.pointMissing.latest, visits.current?.missing);
    assert.equal(visits.pointMissing.latestComplete, null);
    assert.equal(visits.pointMissing.previous, null);
  });

  it("explains a partial null point as withheld and a not-ready source ahead of both", () => {
    const held = makeSource("held2", []);
    collected(held, [monthly("a", { project: "alpha" }, [[1, "complete"], [null, "partial"]])]);
    assert.equal(find(byProject(overview.projectsOverview(), "alpha").metrics, "a").current?.missing?.code, "period_withheld");
    const down = makeSource("down2", [], "paused");
    collected(down, [monthly("b", { project: "alpha" }, [[1, "complete"], [null, "unknown"]])]);
    const b = find(byProject(overview.projectsOverview(), "alpha").metrics, "b");
    assert.equal(b.current?.missing?.code, "source_not_ready");
    assert.equal(b.pointMissing.latest?.code, "source_not_ready");
  });

  it("gives a trailing unknown day its reason in a daily series", () => {
    const days = Array.from({ length: 16 }, (_, index) => {
      const date = `2026-11-${String(index + 1).padStart(2, "0")}`;
      const unknown = index === 15;
      return { from: date, to: date, value: unknown ? null : 2, completeness: (unknown ? "unknown" : "complete") as Completeness };
    });
    collected(makeSource("trail", []), [{ metric: "followers", unit: "count", dimensions: { project: "alpha" }, points: days }], ["followers: api lag"]);
    const followers = find(byProject(overview.projectsOverview(), "alpha").metrics, "followers");
    assert.equal(followers.latestComplete?.from, "2026-11-15");
    assert.equal(followers.current?.point.from, "2026-11-16");
    assert.equal(followers.current?.missing?.detail, "followers: api lag");
  });

  it("keeps the legacy trio consistent: deltaPct only for comparable complete periods", () => {
    const source = makeSource("legacy", []);
    collected(source, [
      monthly("ok", { project: "alpha" }, [[100, "complete"], [150, "complete"]]),
      monthly("partial", { project: "alpha" }, [[100, "complete"], [150, "partial"]]),
      { metric: "gap", unit: "count", dimensions: { project: "alpha" }, points: [{ from: "2026-01-01", to: "2026-01-31", value: 1, completeness: "complete" }, { from: "2026-03-01", to: "2026-03-31", value: 2, completeness: "complete" }] },
      monthly("zero", { project: "alpha" }, [[0, "complete"], [5, "complete"]]),
    ]);
    const metrics = byProject(overview.projectsOverview(), "alpha").metrics;
    assert.equal(find(metrics, "ok").deltaPct, 50);
    assert.equal(find(metrics, "partial").deltaPct, null);
    assert.equal(find(metrics, "partial").completeDelta.kind, "unknown");
    assert.equal(find(metrics, "gap").deltaPct, null);
    assert.equal(find(metrics, "zero").deltaPct, null);
    assert.equal(find(metrics, "zero").completeDelta.kind, "from_zero");
  });
});

describe("series nobody owns", () => {
  it("lists a project-less series whose marked projects are gone, or that is not marked at all", () => {
    const orphaned = makeSource("orphaned", ["gone-project"]);
    const loose = makeSource("loose", []);
    const fine = makeSource("fine2", ["alpha"]);
    collected(orphaned, [monthly("total", {}, [[3, "complete"]])]);
    collected(loose, [monthly("hits", {}, [[4, "complete"]])]);
    collected(fine, [monthly("seen", {}, [[5, "complete"]])]);
    const gaps = overview.projectGaps();
    assert.deepEqual(gaps.unmatched.map((entry) => [entry.sourceId, entry.project, entry.markedFor, entry.metric.metric]), [
      ["loose", null, [], "hits"],
      ["orphaned", null, ["gone-project"], "total"],
    ]);
    assert.equal(byProject(overview.projectsOverview(), "alpha").shared.some((group) => group.sourceId === "fine2"), true);
  });
});

describe("collections table reasons", () => {
  it("gives every null point of the project's collections its own reason and leaves values without one", () => {
    const source = makeSource("table", []);
    collected(source, [monthly("visits", { project: "alpha" }, [[5, "complete"], [null, "unknown"], [null, "partial"]])], ["visits@alpha: no rows yet"]);
    const detail = overview.projectOverview("alpha");
    const points = detail.snapshots[0]?.series[0]?.points ?? [];
    assert.deepEqual(points.map((entry) => entry.missing?.code ?? null), [null, "unknown_by_source", "period_withheld"]);
    assert.equal(points[1]?.missing?.detail, "visits@alpha: no rows yet");
    assert.equal(points[0]?.value, 5);
    const down = makeSource("table-down", [], "paused");
    collected(down, [monthly("clicks", { project: "alpha" }, [[null, "unknown"]])]);
    const other = overview.projectOverview("alpha").snapshots.find((entry) => entry.sourceId === down);
    assert.equal(other?.series[0]?.points[0]?.missing?.code, "source_not_ready");
  });

  it("carries the source state on unmatched series", () => {
    const down = makeSource("unmatched-down", [], "not-configured");
    collected(down, [monthly("total", { project: "ghost" }, [[2, "complete"]])]);
    const entry = overview.projectGaps().unmatched.find((item) => item.sourceId === down);
    assert.equal(entry?.sourceState, "not-configured");
  });
});
