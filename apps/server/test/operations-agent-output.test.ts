import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";
import type { SnapshotPoint, SnapshotSeries } from "../src/operations/source-contract.js";

const here = dirname(fileURLToPath(import.meta.url));
const box = s1Sandbox("cch-ops-agent-output-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collect = await import("../src/operations/collect-store.js");
const token = await import("../src/operations/run-token.js");
const output = await import("../src/operations/agent-output.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");
const hub = (await import(pathToFileURL(join(here, "..", "hooks", "ops-hub-mcp.mjs")).href)) as {
  MAX_TEXT_CHARS: number;
  createOpsHubServer: (config: { url: string; token: string; level: string; fetch: typeof fetch; write: (message: unknown) => void }) => { handle: (message: unknown) => Promise<void> };
};

const API = "/ops/agent-api";
const PROJECTS = 10;
const SERIES_PER_PROJECT = 12;
const POINTS_PER_SERIES = 30;
const BIG_SERIES = 60;
const GHOSTS = 80;
const BUDGET = output.TOOL_OUTPUT_BUDGET_CHARS;
let web: S1Listening;
let sourceA = "";
let sourceB = "";
let foreign = "";

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch every project and report the numbers honestly",
  expectedOutcomes: [],
  projects: Array.from({ length: PROJECTS }, (_, index) => `proj-${index}`),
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

const mcpSource = (name: string): string =>
  store.createSource({ name, kind: "mcp", projects: [], config: { kind: "mcp", serverName: name.toLowerCase(), command: "node", args: ["x.js"], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } as SourceConfig, mode: "collect" }).id;

const dayText = (offset: number): string => new Date(Date.UTC(2026, 9, 1 + offset)).toISOString().slice(0, 10);

const points = (count: number, seed: number): SnapshotPoint[] =>
  Array.from({ length: count }, (_, index) => ({ from: dayText(index), to: dayText(index), value: index % 11 === 5 ? null : seed + index, completeness: index === count - 1 ? ("partial" as const) : ("complete" as const) }));

const series = (metric: string, project: string, count: number, seed: number): SnapshotSeries => ({ metric, unit: "count", dimensions: { project, channel: "web" }, points: points(count, seed) });

const insert = (sourceId: string, all: SnapshotSeries[], notes: string[] = []): void => {
  collect.insertSnapshot(sourceId, { contractVersion: 1, generatedAt: "2026-11-01T00:00:00Z", rawRef: null, revision: `r-${sourceId}`, period: { from: "2026-10-01", to: "2026-10-30" }, series: all, notes }, Date.now());
};

const call = (path: string, runToken: string | null) => s1Request(web.base, "GET", `${API}${path}`, undefined, runToken === null ? {} : { "X-Ops-Run-Token": runToken });

function analyzing(agentId: string): string {
  const agent = store.getAgent(agentId);
  const run = store.createAgentRun({ agentId, revision: agent?.currentRevision ?? 1, trigger: "manual", status: "analyzing" });
  return token.issueRunToken(run.id);
}

interface SeriesRow {
  sourceId: string;
  projectId: string | null;
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  pointCount: number;
  recent?: { from: string; to: string; value: number | null; completeness: string }[];
  points?: unknown[];
  pointsNewer?: number;
  pointsOlder?: number;
  delta: { kind: string };
}

interface SnapshotPage {
  total: number;
  returned: number;
  nextCursor: string | null;
  note: string | null;
  full: boolean;
  snapshotId: string | null;
  nextPointsCursor?: string | null;
  pointsNote?: string;
  history?: boolean;
  snapshots?: { snapshotId: string; collectedAt: number; seriesCount: number; periodFrom: string | null }[];
  sources: { sourceId: string; notes: string[] }[];
  series: SeriesRow[];
}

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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_sources; DELETE FROM ops_projects; DELETE FROM ops_settings; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs;`);
  for (let index = 0; index < PROJECTS; index += 1) store.upsertProject(`proj-${index}`, `Project Number ${index}`);
  store.upsertProject("other", "Other");
  sourceA = mcpSource("Alpha");
  sourceB = mcpSource("Beta");
  foreign = mcpSource("Foreign");
  const half = PROJECTS / 2;
  const make = (from: number, to: number): SnapshotSeries[] =>
    Array.from({ length: to - from }, (_, projectIndex) => projectIndex + from).flatMap((projectIndex) =>
      Array.from({ length: SERIES_PER_PROJECT }, (_, metricIndex) => series(metricIndex % 2 === 0 ? `Visits ${metricIndex}` : `Revenue ${metricIndex}`, `proj-${projectIndex}`, POINTS_PER_SERIES, projectIndex * 100 + metricIndex)),
    );
  insert(sourceA, make(0, half), ["Collected from the analytics export", "x".repeat(900)]);
  insert(sourceB, make(half, PROJECTS));
  insert(foreign, [series("Secret", "proj-0", 5, 1)]);
});

describe("synthetic snapshot set", () => {
  it("holds at least 3000 points over 10 projects", () => {
    const total = collect.latestSnapshot(sourceA)?.series.length ?? 0;
    assert.equal(total, (PROJECTS / 2) * SERIES_PER_PROJECT);
    assert.ok((PROJECTS * SERIES_PER_PROJECT * POINTS_PER_SERIES) >= 3000);
    assert.equal(collect.latestSnapshot(sourceB)?.series.length, (PROJECTS / 2) * SERIES_PER_PROJECT);
  });
});

describe("ops_list_projects", () => {
  it("returns compact rows with the source ids and no metrics", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const res = await call("/projects", analyzing(agent.id));
    assert.equal(res.status, 200, res.text);
    const body = res.json as { total: number; returned: number; nextCursor: string | null; note: string | null; projects: { id: string; slug: string; name: string; sourceIds: string[] }[] };
    assert.equal(body.total, PROJECTS);
    assert.equal(body.returned, PROJECTS);
    assert.equal(body.nextCursor, null);
    assert.equal(body.note, null);
    for (const row of body.projects) assert.deepEqual(Object.keys(row).sort(), ["id", "name", "slug", "sourceIds"]);
    assert.deepEqual(body.projects[0], { id: "proj-0", slug: "project-number-0", name: "Project Number 0", sourceIds: [sourceA] });
    assert.deepEqual(body.projects[9]?.sourceIds, [sourceB]);
    assert.ok(res.text.length < BUDGET);
    assert.doesNotMatch(res.text, /completeDelta|latestComplete|points/);
  });

  it("pages with limit and cursor and refuses a bad cursor", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const runToken = analyzing(agent.id);
    const first = (await call("/projects?limit=4", runToken)).json as { returned: number; nextCursor: string; note: string; projects: { id: string }[] };
    assert.equal(first.returned, 4);
    assert.equal(first.nextCursor, "4");
    assert.match(first.note, /cursor "4"/);
    const second = (await call(`/projects?limit=4&cursor=${first.nextCursor}`, runToken)).json as { projects: { id: string }[]; nextCursor: string };
    assert.deepEqual(second.projects.map((row) => row.id), ["proj-4", "proj-5", "proj-6", "proj-7"]);
    const last = (await call(`/projects?limit=4&cursor=${second.nextCursor}`, runToken)).json as { projects: { id: string }[]; nextCursor: string | null };
    assert.deepEqual(last.projects.map((row) => row.id), ["proj-8", "proj-9"]);
    assert.equal(last.nextCursor, null);
    for (const bad of ["abc", "-1", "1.5", "99999999999"]) assert.equal((await call(`/projects?cursor=${bad}`, runToken)).status, 400, bad);
  });
});

describe("ops_snapshots", () => {
  it("is compact and bounded by default and pages through every series exactly once", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const runToken = analyzing(agent.id);
    const first = await call("/snapshots", runToken);
    assert.equal(first.status, 200, first.text);
    const page = first.json as SnapshotPage;
    assert.equal(page.total, PROJECTS * SERIES_PER_PROJECT);
    assert.ok(page.returned <= output.SERIES_LIMIT_DEFAULT);
    assert.equal(page.returned, page.series.length);
    assert.ok(first.text.length < BUDGET, `${first.text.length} chars`);
    assert.equal(page.full, false);
    assert.notEqual(page.nextCursor, null);
    assert.match(page.note ?? "", /Call again with cursor/);
    for (const row of page.series) {
      assert.ok((row.recent?.length ?? 99) <= 3);
      assert.equal(row.pointCount, POINTS_PER_SERIES);
      assert.equal(row.points, undefined);
      assert.ok(row.recent?.every((point) => point.value !== null && point.from.length === 10 && ["complete", "partial"].includes(point.completeness)));
      assert.equal(typeof row.delta.kind, "string");
    }
    const keys: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await call(cursor === null ? "/snapshots?limit=30" : `/snapshots?limit=30&cursor=${cursor}`, runToken);
      assert.ok(res.text.length < BUDGET, `${res.text.length} chars`);
      const current = res.json as SnapshotPage;
      keys.push(...current.series.map((row) => `${row.sourceId}|${row.projectId}|${row.metric}`));
      cursor = current.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 20);
    assert.equal(keys.length, PROJECTS * SERIES_PER_PROJECT);
    assert.equal(new Set(keys).size, keys.length);
  });

  it("returns the last three known points with period and completeness", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA] }));
    const res = await call("/snapshots?projectId=proj-0&metric=visits%200", analyzing(agent.id));
    const row = (res.json as SnapshotPage).series[0] as SeriesRow;
    assert.equal(row.metric, "Visits 0");
    assert.deepEqual(row.recent?.map((point) => [point.from, point.value, point.completeness]), [
      ["2026-10-27", 26, "complete"],
      ["2026-10-29", 28, "complete"],
      ["2026-10-30", 29, "partial"],
    ]);
    assert.equal(row.delta.kind, "change");
  });

  it("filters by project id or slug, source and metric text", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const runToken = analyzing(agent.id);
    const byId = (await call("/snapshots?projectId=proj-7", runToken)).json as SnapshotPage;
    const bySlug = (await call("/snapshots?projectId=project-number-7", runToken)).json as SnapshotPage;
    assert.equal(byId.total, SERIES_PER_PROJECT);
    assert.deepEqual(bySlug.series, byId.series);
    assert.ok(byId.series.every((row) => row.sourceId === sourceB && row.projectId === "proj-7" && row.dimensions.project === "proj-7"));
    assert.equal(byId.nextCursor, null);
    const onlyA = (await call(`/snapshots?sourceId=${sourceA}`, runToken)).json as SnapshotPage;
    assert.equal(onlyA.total, (PROJECTS / 2) * SERIES_PER_PROJECT);
    assert.deepEqual([...new Set(onlyA.series.map((row) => row.sourceId))], [sourceA]);
    const revenue = (await call("/snapshots?metric=REVENUE&projectId=proj-2", runToken)).json as SnapshotPage;
    assert.equal(revenue.total, SERIES_PER_PROJECT / 2);
    assert.ok(revenue.series.every((row) => row.metric.startsWith("Revenue")));
    assert.equal(((await call("/snapshots?metric=nothing-like-this", runToken)).json as SnapshotPage).total, 0);
    assert.deepEqual(((await call(`/snapshots?sourceId=${sourceA}&projectId=proj-7`, runToken)).json as SnapshotPage).series, []);
  });

  it("keeps the notes of the sources short and lists only the sources on the page", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const page = (await call("/snapshots?projectId=proj-1", analyzing(agent.id))).json as SnapshotPage;
    assert.deepEqual(page.sources.map((source) => source.sourceId), [sourceA]);
    assert.equal(page.sources[0]?.notes.length, 2);
    assert.ok(page.sources[0]?.notes.every((note) => note.length <= 203));
  });

  it("returns points only with full, for at most 20 series, newest 120 points", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const runToken = analyzing(agent.id);
    const res = await call("/snapshots?full=true&limit=200", runToken);
    const page = res.json as SnapshotPage;
    assert.equal(page.full, true);
    assert.ok(page.returned <= output.FULL_SERIES_MAX);
    assert.ok(res.text.length < BUDGET, `${res.text.length} chars`);
    assert.ok(page.series.every((row) => (row.points?.length ?? 0) === POINTS_PER_SERIES && row.pointsOlder === 0 && row.pointsNewer === 0 && row.recent === undefined));
    assert.equal(page.nextPointsCursor, null);
    assert.equal(page.pointsNote, undefined);
    assert.notEqual(page.nextCursor, null);
    const long = mcpSource("Long");
    insert(long, [series("Long daily", "proj-3", 400, 1)]);
    const reader = store.createAgent("Long reader", config({ sources: [long] }));
    const longPage = (await call("/snapshots?full=1", analyzing(reader.id))).json as SnapshotPage;
    assert.equal(longPage.series[0]?.points?.length, output.FULL_POINTS_MAX);
    assert.equal(longPage.series[0]?.pointsOlder, 400 - output.FULL_POINTS_MAX);
    assert.equal(longPage.series[0]?.pointCount, 400);
    assert.equal(longPage.nextPointsCursor, "0.1.120");
    assert.match(longPage.pointsNote ?? "", /pointsCursor "0\.1\.120"/);
    const seen: string[] = (longPage.series[0]?.points as { from: string }[]).map((point) => point.from);
    let pointsCursor: string | null = longPage.nextPointsCursor ?? null;
    let windows = 1;
    while (pointsCursor !== null && windows < 10) {
      const window = (await call(`/snapshots?full=1&pointsCursor=${pointsCursor}`, analyzing(reader.id))).json as SnapshotPage;
      const row = window.series[0] as SeriesRow;
      assert.equal(window.series.length, 1);
      seen.unshift(...((row.points ?? []) as { from: string }[]).map((point) => point.from));
      pointsCursor = window.nextPointsCursor ?? null;
      windows += 1;
    }
    assert.equal(windows, 4);
    assert.equal(seen.length, 400);
    assert.equal(new Set(seen).size, 400);
    assert.deepEqual(seen, [...seen].sort());
    assert.equal((await call("/snapshots?pointsCursor=0.1.120", analyzing(reader.id))).status, 400);
    for (const bad of ["120", "a.b.c", "1.2", "1.2.3.4"]) assert.equal((await call(`/snapshots?full=1&pointsCursor=${bad}`, analyzing(reader.id))).status, 400, bad);
    assert.equal((await call("/snapshots?pointsCursor=120", analyzing(reader.id))).status, 400);
  });

  it("clamps the limit and answers a refused source, project or cursor", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB], projects: ["proj-0", "proj-1"] }));
    const runToken = analyzing(agent.id);
    assert.equal(((await call("/snapshots?limit=5", runToken)).json as SnapshotPage).returned, 5);
    assert.ok(((await call("/snapshots?limit=100000", runToken)).json as SnapshotPage).returned <= output.SERIES_LIMIT_MAX);
    assert.equal((await call("/snapshots?limit=0", runToken)).status, 400);
    assert.equal((await call(`/snapshots?sourceId=${foreign}`, runToken)).status, 403);
    assert.equal((await call("/snapshots?projectId=proj-5", runToken)).status, 403);
    assert.equal((await call("/snapshots?projectId=other", runToken)).status, 403);
    assert.equal((await call("/snapshots?cursor=zzz", runToken)).status, 400);
    assert.equal((await call("/snapshots", null)).status, 401);
    const scoped = (await call("/snapshots", runToken)).json as SnapshotPage;
    assert.ok(scoped.series.every((row) => row.sourceId !== foreign));
  });

  it("says when the budget cut a page short and how to continue", async () => {
    const wide = mcpSource("Wide");
    insert(
      wide,
      Array.from({ length: 150 }, (_, index) => ({ metric: `Wide metric with a long descriptive name number ${index}`, unit: "count", dimensions: { project: "proj-8", region: "south-america", channel: "paid-search", device: "mobile", segment: "returning" }, points: points(30, index) })),
    );
    const agent = store.createAgent("Reader", config({ sources: [wide] }));
    const runToken = analyzing(agent.id);
    const res = await call("/snapshots?limit=200", runToken);
    const page = res.json as SnapshotPage;
    assert.ok(res.text.length < BUDGET, `${res.text.length} chars`);
    assert.equal(page.total, 150);
    assert.ok(page.returned > 1 && page.returned < 150, `${page.returned}`);
    assert.equal(page.nextCursor, String(page.returned));
    assert.match(page.note ?? "", new RegExp(`Output cut to stay within the tool output limit: ${page.returned} of 150 remaining shown`));
    assert.match(page.note ?? "", /narrow with projectId, sourceId or metric/);
    const rest = (await call(`/snapshots?limit=200&cursor=${page.nextCursor}`, runToken)).json as SnapshotPage;
    assert.equal(rest.series[0]?.metric, "Wide metric with a long descriptive name number " + page.returned);
  });
});

describe("ops_project_overview", () => {
  it("returns one project, bounded, with snapshot headers instead of series", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB, foreign] }));
    const runToken = analyzing(agent.id);
    const res = await call("/projects/project-number-3/overview", runToken);
    assert.equal(res.status, 200, res.text);
    const body = res.json as { total: number; project: { id: string }; metrics: { sourceId: string; metric: string }[]; shared: unknown[]; snapshots: { sourceId: string; seriesCount: number; series?: unknown }[] };
    assert.equal(body.project.id, "proj-3");
    assert.ok(res.text.length < BUDGET, `${res.text.length} chars`);
    assert.equal(body.total, SERIES_PER_PROJECT);
    assert.ok(body.metrics.every((metric) => metric.sourceId === sourceA));
    assert.ok(body.snapshots.every((snapshot) => snapshot.series === undefined && snapshot.seriesCount > 0));
    const filtered = (await call("/projects/proj-3/overview?metric=revenue&limit=2", runToken)).json as { total: number; returned: number; nextCursor: string | null; metrics: { metric: string }[] };
    assert.equal(filtered.total, SERIES_PER_PROJECT / 2);
    assert.equal(filtered.returned, 2);
    assert.ok(filtered.metrics.every((metric) => metric.metric.startsWith("Revenue")));
    assert.equal(filtered.nextCursor, "2");
    assert.equal((await call(`/projects/proj-3/overview?sourceId=${sourceB}`, runToken)).status, 200);
    assert.equal(((await call(`/projects/proj-3/overview?sourceId=${sourceB}`, runToken)).json as { total: number }).total, 0);
  });

  it("pages a project with many metrics under the output budget", async () => {
    const heavy = mcpSource("Heavy");
    insert(heavy, Array.from({ length: BIG_SERIES }, (_, index) => series(`Metric ${index}`, "proj-9", 25, index)));
    const agent = store.createAgent("Reader", config({ sources: [heavy] }));
    const runToken = analyzing(agent.id);
    let cursor: string | null = null;
    const seen: string[] = [];
    let pages = 0;
    do {
      const res = await call(cursor === null ? "/projects/proj-9/overview?limit=100" : `/projects/proj-9/overview?limit=100&cursor=${cursor}`, runToken);
      assert.ok(res.text.length < BUDGET, `${res.text.length} chars`);
      const body = res.json as { nextCursor: string | null; metrics: { metric: string }[]; note: string | null };
      if (body.nextCursor !== null) assert.match(body.note ?? "", /Call again with cursor/);
      seen.push(...body.metrics.map((metric) => metric.metric));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 20);
    assert.ok(pages > 1);
    assert.equal(new Set(seen).size, BIG_SERIES);
  });

  it("refuses projects and sources the agent does not own", async () => {
    const agent = store.createAgent("Reader", config({ sources: [sourceA], projects: ["proj-0"] }));
    const runToken = analyzing(agent.id);
    assert.equal((await call("/projects/proj-1/overview", runToken)).status, 403);
    assert.equal((await call("/projects/project-number-1/overview", runToken)).status, 403);
    assert.equal((await call(`/projects/proj-0/overview?sourceId=${sourceB}`, runToken)).status, 403);
    assert.equal((await call("/projects/proj-0/overview?cursor=x", runToken)).status, 400);
    assert.equal((await call("/projects/project-number-0/overview", runToken)).status, 200);
  });
});

describe("other ops tools", () => {
  it("pages unmatched series under the budget and filters them", async () => {
    const orphan = mcpSource("Orphan");
    insert(orphan, Array.from({ length: GHOSTS }, (_, index) => series(`Ghost ${index}`, `ghost-${index}`, 25, index)));
    const agent = store.createAgent("Reader", config({ sources: [orphan, sourceA] }));
    const runToken = analyzing(agent.id);
    const first = await call("/unmatched", runToken);
    assert.ok(first.text.length < BUDGET, `${first.text.length} chars`);
    const body = first.json as { total: number; returned: number; nextCursor: string | null; unmatched: { sourceId: string }[] };
    assert.equal(body.total, GHOSTS);
    assert.ok(body.returned <= 25);
    assert.notEqual(body.nextCursor, null);
    const filtered = (await call(`/unmatched?metric=ghost 41&sourceId=${orphan}`, runToken)).json as { total: number };
    assert.equal(filtered.total, 1);
    assert.equal((await call(`/unmatched?sourceId=${foreign}`, runToken)).status, 403);
  });

  it("keeps reports and decisions paged and bounded", async () => {
    const agent = store.createAgent("Writer", config({ sources: [sourceA] }));
    for (let index = 0; index < 5; index += 1) store.createReport({ agentId: agent.id, title: `Report ${index}`, body: "b".repeat(19_000) });
    const runToken = analyzing(agent.id);
    const reports = await call(`/reports/latest?agentId=${agent.id}&limit=5`, runToken);
    assert.ok(reports.text.length < BUDGET + 20_000);
    const page = reports.json as { total: number; returned: number; nextCursor: string | null; reports: { body: string }[] };
    assert.equal(page.total, 5);
    assert.ok(page.returned < 5);
    assert.notEqual(page.nextCursor, null);
    assert.ok(page.reports.every((report) => report.body.length <= 20_000 + 20));
    const next = (await call(`/reports/latest?agentId=${agent.id}&limit=5&cursor=${page.nextCursor}`, runToken)).json as { reports: { title: string }[] };
    assert.ok(next.reports.length >= 1);
    const decisions = (await call("/decisions", runToken)).json as { total: number; returned: number; nextCursor: string | null; decisions: unknown[] };
    assert.deepEqual([decisions.total, decisions.returned, decisions.nextCursor, decisions.decisions], [0, 0, null, []]);
  });
});

describe("through the MCP server", () => {
  it("keeps every read tool's text under 60% of the CLI limit and parseable", async () => {
    const heavy = mcpSource("HeavyMcp");
    insert(heavy, Array.from({ length: BIG_SERIES }, (_, index) => series(`Metric ${index}`, "proj-9", 25, index)));
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB, heavy] }));
    const runToken = analyzing(agent.id);
    const replies: { id: number; result: { content: { text: string }[]; isError: boolean } }[] = [];
    const server = hub.createOpsHubServer({ url: `${web.base}${API}`, token: runToken, level: "read", fetch: globalThis.fetch, write: (message) => replies.push(message as (typeof replies)[number]) });
    const calls: [string, Record<string, unknown>][] = [
      ["ops_list_projects", {}],
      ["ops_project_overview", { projectId: "proj-9" }],
      ["ops_snapshots", {}],
      ["ops_snapshots", { full: true, limit: 20 }],
      ["ops_snapshots", { projectId: "project-number-9", metric: "metric" }],
      ["ops_unmatched_series", {}],
      ["ops_decisions", {}],
    ];
    for (const [index, [name, args]] of calls.entries()) await server.handle({ jsonrpc: "2.0", id: index + 1, method: "tools/call", params: { name, arguments: args } });
    assert.equal(replies.length, calls.length);
    for (const reply of replies) {
      assert.equal(reply.result.isError, false, reply.result.content[0]?.text);
      const text = reply.result.content[0]?.text ?? "";
      assert.ok(text.length <= BUDGET, `${calls[reply.id - 1]?.[0]} ${text.length}`);
      assert.ok(text.length <= hub.MAX_TEXT_CHARS);
      assert.doesNotThrow(() => JSON.parse(text));
    }
    assert.equal(BUDGET, hub.MAX_TEXT_CHARS);
    assert.equal(output.OUTPUT_CAP_CHARS, hub.MAX_TEXT_CHARS);
    assert.equal(BUDGET, Math.floor(output.CLI_TOOL_OUTPUT_TOKENS * output.JSON_CHARS_PER_TOKEN * 0.6));
  });
});

describe("points cursors across series pages", () => {
  it("returns every point of every series exactly once and never leaves its own series page", async () => {
    const many = mcpSource("Many");
    const total = 30;
    const long = (index: number, count: number): SnapshotSeries => ({ metric: `Long ${String(index).padStart(2, "0")}`, unit: "count", dimensions: { project: "proj-4" }, points: points(count, index) });
    insert(many, Array.from({ length: total }, (_, index) => long(index, index % 3 === 0 ? 130 : 400)));
    const agent = store.createAgent("Walker", config({ sources: [many] }));
    const runToken = analyzing(agent.id);
    const seen = new Map<string, number>();
    const pageSeries: string[][] = [];
    let cursor: string | null = null;
    let outer = 0;
    while (outer < 40) {
      const first = await call(cursor === null ? "/snapshots?full=true" : `/snapshots?full=true&cursor=${cursor}`, runToken);
      assert.ok(first.text.length <= BUDGET, `${first.text.length} chars`);
      const page = first.json as SnapshotPage;
      const own = new Set(page.series.map((row) => row.metric));
      pageSeries.push([...own]);
      const record = (rows: SeriesRow[]): void => {
        for (const row of rows) {
          assert.ok(own.has(row.metric), `${row.metric} is not on this page`);
          for (const point of row.points as { from: string }[]) seen.set(`${row.metric}|${point.from}`, (seen.get(`${row.metric}|${point.from}`) ?? 0) + 1);
        }
      };
      record(page.series);
      let chain = page.nextPointsCursor ?? null;
      let inner = 0;
      while (chain !== null && inner < 10) {
        const older = await call(`/snapshots?full=true&pointsCursor=${chain}`, runToken);
        assert.ok(older.text.length <= BUDGET, `${older.text.length} chars`);
        const window = older.json as SnapshotPage;
        assert.equal(window.nextCursor, null);
        assert.ok(window.series.every((row) => (row.pointsNewer ?? 0) > 0));
        record(window.series);
        chain = window.nextPointsCursor ?? null;
        inner += 1;
      }
      assert.equal(chain, null);
      outer += 1;
      cursor = page.nextCursor;
      if (cursor === null) break;
    }
    assert.ok(pageSeries.length > 2);
    assert.equal(new Set(pageSeries.flat()).size, total);
    assert.equal(pageSeries.flat().length, total);
    const expected = Array.from({ length: total }, (_, index) => (index % 3 === 0 ? 130 : 400)).reduce((sum, count) => sum + count, 0);
    assert.equal(seen.size, expected);
    assert.ok([...seen.values()].every((count) => count === 1));
  });
});

describe("snapshot history", () => {
  it("pages through every stored snapshot of a source with real cursors", async () => {
    const stored = 251;
    for (let index = 1; index < stored; index += 1) {
      collect.insertSnapshot(sourceA, { contractVersion: 1, generatedAt: "2026-09-01T00:00:00Z", rawRef: null, revision: `bulk-${index}`, period: { from: "2026-08-01", to: "2026-08-31" }, series: [series("Old", "proj-0", 2, index)], notes: [] }, Date.now() - index * 1_000);
    }
    const agent = store.createAgent("Reader", config({ sources: [sourceA] }));
    const runToken = analyzing(agent.id);
    const ids: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await call(cursor === null ? `/snapshots?history=true&sourceId=${sourceA}&limit=100` : `/snapshots?history=true&sourceId=${sourceA}&limit=100&cursor=${cursor}`, runToken);
      assert.ok(res.text.length <= BUDGET, `${res.text.length} chars`);
      const page = res.json as SnapshotPage;
      assert.equal(page.total, stored);
      ids.push(...(page.snapshots ?? []).map((item) => item.snapshotId));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    assert.equal(pages, 3);
    assert.equal(ids.length, stored);
    assert.equal(new Set(ids).size, stored);
    const last = (await call(`/snapshots?history=true&sourceId=${sourceA}&limit=100&cursor=200`, runToken)).json as SnapshotPage;
    assert.equal(last.returned, 51);
    assert.equal(last.nextCursor, null);
    assert.equal(last.snapshots?.[last.snapshots.length - 1]?.seriesCount, 1);
  });


  const older = (sourceId: string, factor: number): void => {
    collect.insertSnapshot(sourceId, { contractVersion: 1, generatedAt: "2026-10-01T00:00:00Z", rawRef: null, revision: `old-${factor}`, period: { from: "2026-09-01", to: "2026-09-30" }, series: [series("Visits 0", "proj-0", 5, factor), series("Only old", "proj-0", 5, factor)], notes: ["old collection"] }, Date.now() - factor * 86_400_000);
  };

  it("lists the earlier snapshots of one source, newest first and paged", async () => {
    for (const factor of [1, 2, 3]) older(sourceA, factor);
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const runToken = analyzing(agent.id);
    const first = (await call(`/snapshots?history=true&sourceId=${sourceA}&limit=2`, runToken)).json as SnapshotPage;
    assert.equal(first.history, true);
    assert.equal(first.total, 4);
    assert.equal(first.returned, 2);
    assert.equal(first.nextCursor, "2");
    assert.ok((first.snapshots?.[0]?.seriesCount ?? 0) > 2);
    const second = (await call(`/snapshots?history=true&sourceId=${sourceA}&limit=2&cursor=2`, runToken)).json as SnapshotPage;
    assert.deepEqual(second.snapshots?.map((item) => item.seriesCount), [2, 2]);
    assert.equal(second.nextCursor, null);
    assert.ok((first.snapshots?.[1]?.collectedAt ?? 0) >= (second.snapshots?.[0]?.collectedAt ?? 0));
    assert.equal((await call("/snapshots?history=true", runToken)).status, 400);
    assert.equal((await call(`/snapshots?history=true&sourceId=${foreign}`, runToken)).status, 403);
    assert.equal((await call(`/snapshots?history=true&sourceId=${sourceA}&snapshotId=x`, runToken)).status, 400);
  });

  it("reads one earlier snapshot with the same filters and paging", async () => {
    for (const factor of [1, 2]) older(sourceA, factor);
    const agent = store.createAgent("Reader", config({ sources: [sourceA, sourceB] }));
    const runToken = analyzing(agent.id);
    const history = (await call(`/snapshots?history=true&sourceId=${sourceA}`, runToken)).json as SnapshotPage;
    const oldest = history.snapshots?.[history.snapshots.length - 1] as { snapshotId: string };
    const page = (await call(`/snapshots?snapshotId=${oldest.snapshotId}&metric=only`, runToken)).json as SnapshotPage;
    assert.equal(page.snapshotId, oldest.snapshotId);
    assert.deepEqual(page.series.map((row) => [row.sourceId, row.metric, row.recent?.length]), [[sourceA, "Only old", 3]]);
    assert.deepEqual(page.sources.map((source) => source.notes), [["old collection"]]);
    const full = (await call(`/snapshots?snapshotId=${oldest.snapshotId}&full=true&projectId=proj-0&limit=1&cursor=1`, runToken)).json as SnapshotPage;
    assert.deepEqual(full.series.map((row) => [row.metric, row.points?.length]), [["Only old", 5]]);
    const latest = (await call("/snapshots?metric=only", runToken)).json as SnapshotPage;
    assert.equal(latest.total, 0);
    assert.equal((await call(`/snapshots?snapshotId=${oldest.snapshotId}&sourceId=${sourceB}`, runToken)).status, 400);
    assert.equal((await call("/snapshots?snapshotId=does-not-exist", runToken)).status, 404);
    const stranger = collect.latestSnapshot(foreign)?.id ?? "";
    assert.equal((await call(`/snapshots?snapshotId=${stranger}`, runToken)).status, 403);
  });
});

describe("hard output cap", () => {
  it("keeps the note inside the cap when a page is cut", () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({ index, pad: "q".repeat(8_000) }));
    const page = output.pageOf(rows, { limit: 8, cursor: 0 });
    const body = output.composePage(page, 0, (items, meta) => ({ ...meta, items }));
    assert.ok(JSON.stringify(body).length <= output.OUTPUT_CAP_CHARS);
    assert.match(body.note ?? "", /Call again with cursor/);
    const edge = Array.from({ length: 6 }, (_, index) => ({ index, pad: "e".repeat(7_400) }));
    for (const budget of [44_000, 45_000, 60_000]) {
      const cut = output.composePage(output.pageOf(edge, { limit: 6, cursor: 0, budget }), 0, (items, meta) => ({ ...meta, items }));
      assert.ok(JSON.stringify(cut).length <= output.OUTPUT_CAP_CHARS, `${budget}`);
    }
  });

  it("shortens the long fields of a single oversized item and still returns valid JSON", () => {
    const huge = { id: "r1", title: "T".repeat(100_000), tags: Array.from({ length: 5_000 }, (_, index) => `tag-${index}`), nested: { list: Array.from({ length: 400 }, () => ({ text: "n".repeat(3_000) })) }, count: 7 };
    const page = output.pageOf([huge], { limit: 1, cursor: 0 });
    const body = output.composePage(page, 0, (items, meta) => ({ ...meta, items }));
    const text = JSON.stringify(body);
    assert.ok(text.length <= output.OUTPUT_CAP_CHARS, `${text.length}`);
    const parsed = JSON.parse(text) as { returned: number; note: string; items: { id: string; title: string; tags: unknown[]; count: number }[] };
    assert.equal(parsed.returned, 1);
    assert.equal(parsed.items[0]?.id, "r1");
    assert.equal(parsed.items[0]?.count, 7);
    assert.match(parsed.items[0]?.title ?? "", /\.\.\.\[truncated \d+ characters\]$/);
    assert.ok(parsed.items[0]?.tags.some((tag) => typeof tag === "string" && /more items truncated/.test(tag)));
    assert.match(parsed.note, /Long fields were shortened/);
  });

  it("skips items that cannot be shortened enough and says so", () => {
    const body = output.composePage({ items: [1], total: 3, nextCursor: "1", note: null }, 0, () => ({ total: 3, returned: 1, nextCursor: "1", note: "n", wide: Object.fromEntries(Array.from({ length: 4_000 }, (_, index) => [`key-${index}`, index])) }));
    const text = JSON.stringify(body);
    assert.ok(text.length <= output.OUTPUT_CAP_CHARS);
    assert.deepEqual([body.returned, body.nextCursor], [0, "1"]);
    assert.match(body.note ?? "", /too large to return/);
  });

  it("windows rows that were read at an offset", () => {
    const rows = Array.from({ length: 5 }, (_, index) => ({ index }));
    const page = output.windowPage(rows, { offset: 10, total: 30, limit: 5 });
    assert.deepEqual([page.items.length, page.total, page.nextCursor], [5, 30, "15"]);
    assert.match(page.note ?? "", /cursor "15"/);
    assert.equal(output.windowPage(rows, { offset: 25, total: 30, limit: 5 }).nextCursor, null);
  });
});

describe("page helpers", () => {
  it("cuts by budget but always returns at least one item, and numbers the next page", () => {
    const all = Array.from({ length: 10 }, (_, index) => ({ index, pad: "x".repeat(100) }));
    const cut = output.pageOf(all, { limit: 10, cursor: 0, budget: 400 });
    assert.deepEqual(cut.items.map((item) => item.index), [0, 1, 2]);
    assert.equal(cut.nextCursor, "3");
    assert.match(cut.note ?? "", /Output cut to stay within the tool output limit: 3 of 10 remaining shown \(10 in total\)/);
    const tiny = output.pageOf(all, { limit: 10, cursor: 4, budget: 10 });
    assert.deepEqual(tiny.items.map((item) => item.index), [4]);
    const done = output.pageOf(all, { limit: 10, cursor: 7, budget: 10_000 });
    assert.deepEqual([done.items.length, done.nextCursor, done.note], [3, null, null]);
    const limited = output.pageOf(all, { limit: 2, cursor: 0, budget: 10_000 });
    assert.doesNotMatch(limited.note ?? "", /Output cut/);
    assert.deepEqual(output.metaOf(limited), { total: 10, returned: 2, nextCursor: "2", note: limited.note });
    assert.equal(output.pageOf([], { limit: 5, cursor: 0 }).total, 0);
    assert.equal(output.budgetAfter({ a: 1 }) < output.PAGE_BUDGET_CHARS, true);
    assert.equal(output.budgetAfter("x".repeat(BUDGET)), 0);
  });

  it("never returns a page above the output cap, even for items the page budget let through", () => {
    const heavy = Array.from({ length: 6 }, (_, index) => ({ index, pad: "z".repeat(20_000) }));
    const page = output.pageOf(heavy, { limit: 6, cursor: 0, budget: 200_000 });
    assert.equal(page.items.length, 6);
    const body = output.composePage(page, 0, (items, meta) => ({ ...meta, header: "h".repeat(3_000), items }));
    assert.ok(JSON.stringify(body).length <= output.OUTPUT_CAP_CHARS);
    assert.equal(body.returned, 2);
    assert.equal(body.nextCursor, "2");
    assert.match(body.note ?? "", /Output cut to stay within the tool output limit: 2 of 6 remaining shown/);
    const single = output.composePage(output.pageOf(heavy.slice(0, 1), { limit: 1, cursor: 0 }), 0, (items, meta) => ({ ...meta, items }));
    assert.equal(single.returned, 1);
    const listed = output.headList(Array.from({ length: 40 }, (_, index) => index));
    assert.deepEqual([listed.items.length, listed.omitted], [output.HEADER_ITEMS_MAX, 40 - output.HEADER_ITEMS_MAX]);
  });

  it("parses cursors strictly and clips notes", () => {
    assert.equal(output.parseCursor(undefined), 0);
    assert.equal(output.parseCursor(""), 0);
    assert.equal(output.parseCursor("12"), 12);
    for (const bad of ["x", "-3", "1e3", 4, "9999999999"]) assert.throws(() => output.parseCursor(bad), /cursor must be the nextCursor/);
    assert.equal(output.clipNotes(["a", "b", "c", "d"]).length, 3);
    assert.equal(output.clipNotes(["y".repeat(500)])[0]?.length, 203);
    assert.deepEqual(output.compactSeries("s", null, series("m", "p", 0, 0)).recent, []);
  });
});
