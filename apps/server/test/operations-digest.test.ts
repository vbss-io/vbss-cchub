import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { DigestSource } from "../src/operations/digest.js";
import type { AgentConfig, KeyMetricRef } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-digest-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const digest = await import("../src/operations/digest.js");
const runSources = await import("../src/operations/run-sources.js");
const token = await import("../src/operations/run-token.js");
const agentOutput = await import("../src/operations/agent-output.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;
const NOW = Date.parse("2026-10-15T12:00:00Z");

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
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_settings; DELETE FROM ops_pin_states;`);
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
});

const month = (index: number, value: number | null, completeness: SnapshotPoint["completeness"] = "complete"): SnapshotPoint => ({
  from: `2026-${String(index + 1).padStart(2, "0")}-01`,
  to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10),
  value,
  completeness: value === null ? "unknown" : completeness,
});

const series = (metric: string, values: (number | null)[], dimensions: Record<string, string> = {}, unit = "count", partialLast = false): SnapshotSeries => ({
  metric,
  unit,
  dimensions,
  points: values.map((value, index) => month(index, value, partialLast && index === values.length - 1 ? "partial" : "complete")),
});

function makeSource(id: string, items: SnapshotSeries[], projects = ["alpha"], notes: string[] = [], name = `Source ${id}`): void {
  store.createSource({ name, kind: "mcp", projects, config: { kind: "mcp", serverName: id, command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, id);
  const snapshot: SourceSnapshot = { contractVersion: 1, revision: "r1", period: { from: "2026-01-01", to: "2026-12-31" }, generatedAt: "2026-04-01T00:00:00Z", series: items, rawRef: null, notes };
  collectStore.insertSnapshot(id, snapshot, NOW - 3_600_000);
}

const pinned = (...refs: KeyMetricRef[]): void => void store.updateProject("alpha", { keyMetrics: refs });

const read = async (path: string) => s1Request(web.base, "GET", `/ops${path}`);

interface Answer {
  total: number;
  returned: number;
  nextCursor: string | null;
  note: string | null;
  projectId: string | null;
  sources: DigestSource[];
}

describe("digest of one source", () => {
  const items = (): SnapshotSeries[] => [
    series("revenue", [100, 110, 165], {}, "USD"),
    series("revenue", [50, 55, 110], { channel: "web" }, "USD"),
    series("refunds", [0, 0, 5], {}, "USD"),
    series("orders", [10, 12, 99], {}, "count", true),
    series("visits", [100, null, null]),
    series("ghost", [null, null]),
    series("flat", [7, 7, 7]),
    series("latency", [10, 11, 10, 12, 11, 10, 11, 100], {}, "ms"),
    series("stable", [10, 11, 10, 12, 11, 10, 11, 11], {}, "ms"),
    series("short", [1, 1, 1, 1, 50]),
    series("cert_days_to_expiry", [30, 20, 9], { name: "a" }, "days"),
    series("cert_days_to_expiry", [60, 50, 40], { name: "b" }, "days"),
    series("license_days_to_expiry", [3], {}, "days"),
    series("avg_wait_days", [2], {}, "days"),
    series("remaining_days", [5], {}, "days"),
    series("license_renew_days", [6], {}, "days"),
    series("growing", [1, 2, 3, 4, 5, 6, 7, 8], {}, "ms"),
  ];

  it("summarises pins, changes, outliers, expiring series and notes with the contract fields", () => {
    makeSource("s1", items(), ["alpha"], ["first note", "x".repeat(300), "n3", "n4", "n5", "n6", "n7"]);
    pinned({ sourceId: "s1", metric: "revenue", label: "Revenue", limits: { min: 200 } });
    const source = store.getSource("s1");
    assert.ok(source);
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(Object.keys(result).sort(), ["changes", "collectedAt", "expiring", "notes", "outliers", "period", "pins", "seriesTotal", "sourceId", "sourceName", "unknownSeries"]);
    assert.equal(result.sourceId, "s1");
    assert.equal(result.sourceName, "Source s1");
    assert.equal(result.collectedAt, NOW - 3_600_000);
    assert.deepEqual(result.period, { from: "2026-01-01", to: "2026-12-31" });
    assert.equal(result.seriesTotal, 17);
    assert.equal(result.unknownSeries, 1);
    assert.deepEqual(result.pins, [{ project: "alpha", label: "Revenue", value: 165, state: "warning", period: { from: "2026-03-01", to: "2026-03-31" } }]);
    assert.equal(result.notes.length, 5);
    assert.equal(result.notes[1]?.length, 203);
    assert.ok(result.notes[1]?.endsWith("..."));
  });

  it("lists changes on complete periods only, totals first, then breakdowns, from_zero last and never an unknown", () => {
    makeSource("s1", items());
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    const names = result.changes.map((change) => `${change.metric}${Object.keys(change.dimensions).length > 0 ? "*" : ""}`);
    assert.deepEqual(names.slice(0, 6), ["short", "latency", "revenue", "orders", "growing", "refunds"]);
    const total = result.changes.find((change) => change.metric === "revenue" && Object.keys(change.dimensions).length === 0);
    assert.deepEqual(total, { project: "alpha", metric: "revenue", dimensions: {}, value: 165, previous: 110, deltaPct: 50, period: { from: "2026-03-01", to: "2026-03-31" } });
    const orders = result.changes.find((change) => change.metric === "orders");
    assert.equal(orders?.value, 12, "the partial 99 is never compared with a complete period");
    assert.equal(orders?.previous, 10);
    assert.equal(result.changes.some((change) => ["visits", "ghost", "flat", "stable"].includes(change.metric)), false);
    const lastTotalIndex = Math.max(...result.changes.map((change, index) => (Object.keys(change.dimensions).length === 0 ? index : -1)));
    const firstBreakdown = result.changes.findIndex((change) => Object.keys(change.dimensions).length > 0);
    assert.ok(firstBreakdown > lastTotalIndex, "breakdowns come after every total");
    assert.equal(names[6], "revenue*");
    const refunds = result.changes.find((change) => change.metric === "refunds");
    assert.deepEqual([refunds?.previous, refunds?.value, refunds?.deltaPct], [0, 5, null]);
  });

  it("keeps the top 12 by size of change", () => {
    const many = Array.from({ length: 15 }, (_, index) => series(`metric${index}`, [100, 100 + (index + 1) * 10]));
    makeSource("s1", many);
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.equal(result.changes.length, 12);
    assert.deepEqual(result.changes.map((change) => change.deltaPct).slice(0, 3), [150, 140, 130]);
    assert.equal(result.changes.at(-1)?.deltaPct, 40);
  });

  it("flags the latest complete value outside the 10th to 90th percentile of its own last 12 complete points, needing 6", () => {
    makeSource("s1", items());
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(result.outliers.map((item) => item.metric), ["latency"]);
    const [latency] = result.outliers;
    assert.equal(latency?.value, 100);
    assert.ok((latency?.typicalHigh as number) < 100 && (latency?.typicalHigh as number) > 11);
    assert.ok((latency?.typicalLow as number) <= 11);
    assert.deepEqual(latency?.period, { from: "2026-08-01", to: "2026-08-31" });
    assert.equal(result.outliers.some((item) => item.metric === "short"), false);
    assert.equal(result.outliers.some((item) => item.metric === "growing"), false, "a steady climb is not an outlier");
  });

  it("takes the typical range from the points before the latest one and needs 6 of them", () => {
    makeSource("s1", [series("six", [10, 11, 10, 12, 11, 100], {}, "ms"), series("seven", [10, 11, 10, 12, 11, 10, 100], {}, "ms"), series("falling", [8, 7, 6, 5, 4, 3, 2, 1], {}, "ms")]);
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(result.outliers.map((item) => item.metric), ["seven"]);
    const [seven] = result.outliers;
    assert.ok((seven?.typicalHigh as number) < 13, "the 100 itself must not stretch the range");
  });

  it("flags a spike or a drop after a flat series and anything different after a zero-width range", () => {
    makeSource("s1", [
      series("spike", [5, 5, 5, 5, 5, 5, 5, 500], {}, "ms"),
      series("drop", [80, 80, 80, 80, 80, 80, 80, 2], {}, "ms"),
      series("from_zero", [0, 0, 0, 0, 0, 0, 0, 900], {}, "ms"),
      series("flat", [7, 7, 7, 7, 7, 7, 7, 7], {}, "ms"),
      series("rising", [1, 2, 3, 4, 5, 6, 7, 8], {}, "ms"),
      series("falling", [8, 7, 6, 5, 4, 3, 2, 1], {}, "ms"),
      series("tiny", [5, 5, 5, 5, 5, 5, 5, 5.5], {}, "ms"),
    ]);
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(result.outliers.map((item) => item.metric).sort(), ["drop", "from_zero", "spike", "tiny"]);
    const spike = result.outliers.find((item) => item.metric === "spike");
    assert.deepEqual([spike?.typicalLow, spike?.typicalHigh], [5, 5]);
  });

  it("fits a source without a snapshot in the cap too", () => {
    store.createSource({ name: "Never collected", kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "n", command: "node", args: [], env: {}, envFile: null }, mode: "collect" }, "never");
    store.updateProject("alpha", { keyMetrics: Array.from({ length: 12 }, (_, index) => ({ sourceId: "never", metric: `m${index}`, label: `Label ${index}`, dimensions: { host: "h".repeat(190), zone: "z".repeat(190) }, showOnHome: index < 6 })) });
    store.upsertProject("beta2", "Beta Two");
    for (const id of ["p2", "p3", "p4", "p5", "p6"]) {
      store.upsertProject(id, `Project ${id}`);
      store.updateProject(id, { keyMetrics: Array.from({ length: 12 }, (_, index) => ({ sourceId: "never", metric: `m${index}`, label: `Label ${index}`, dimensions: { host: "h".repeat(190), zone: "z".repeat(190) }, showOnHome: index < 6 })) });
    }
    const source = store.getSource("never") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, null, store.listProjects(), null, NOW);
    assert.ok(JSON.stringify(result).length <= digest.DIGEST_SOURCE_CHARS, String(JSON.stringify(result).length));
    assert.ok((result.omitted?.pins ?? 0) > 0);
  });

  it("counts the omitted field inside the 6,000 characters", () => {
    for (let notes = 1; notes <= 12; notes += 1) {
      const huge = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`dimension${index}`, "v".repeat(190 + notes)]));
      const items = Array.from({ length: 30 }, (_, index) => ({ ...series(`metric${index}`, [10, 11, 10, 12, 11, 10, 11, 100 + index], huge, "ms"), dimensions: { ...huge, id: String(index) } }));
      db.exec(`DELETE FROM ops_sources; DELETE FROM ops_snapshots;`);
      makeSource("s1", items, ["alpha"], []);
      const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
      const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
      assert.ok(JSON.stringify(result).length <= digest.DIGEST_SOURCE_CHARS, `${notes}: ${JSON.stringify(result).length}`);
    }
  });

  it("does not use an open period as the latest value of an outlier", () => {
    makeSource("s1", [series("latency", [10, 11, 10, 12, 11, 10, 11, 100], {}, "ms", true)]);
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(result.outliers, []);
  });

  it("caps outliers at 8, ranked by distance", () => {
    const many = Array.from({ length: 10 }, (_, index) => series(`metric${index}`, [10, 11, 10, 12, 11, 10, 11, 100 + index * 50], {}, "ms"));
    makeSource("s1", many);
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.equal(result.outliers.length, 8);
    assert.equal(result.outliers[0]?.metric, "metric9");
  });

  it("finds expiring series by name, or by unit days with an expiry word, soonest first, within 14 days", () => {
    makeSource("s1", items());
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(result.expiring.map((item) => [item.metric, item.value]), [["license_days_to_expiry", 3], ["remaining_days", 5], ["license_renew_days", 6], ["cert_days_to_expiry", 9]]);
    assert.deepEqual(result.expiring[3]?.dimensions, { name: "a" });
  });

  it("keeps an already expired series and ignores a series with no known value", () => {
    makeSource("s1", [series("cert_days_to_expiry", [-2], {}, "days"), series("key_days_to_expiry", [null], {}, "days")]);
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(result.expiring.map((item) => item.value), [-2]);
  });

  it("stays within 6,000 characters, drops notes, outliers, expiring, changes and pins in that order and says what it left out", () => {
    const huge = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`dimension${index}`, "v".repeat(190)]));
    const items = Array.from({ length: 40 }, (_, index) => ({ ...series(`metric${index}`, [10, 11, 10, 12, 11, 10, 11, 100 + index], huge, "ms"), dimensions: { ...huge, id: String(index) } }));
    makeSource("s1", [...items, series("cert_days_to_expiry", [4], huge, "days")], ["alpha"], ["n".repeat(200), "m".repeat(200)]);
    pinned({ sourceId: "s1", metric: "metric1", dimensions: { ...huge, id: "1" }, label: "Pinned one" });
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.ok(JSON.stringify(result).length <= digest.DIGEST_SOURCE_CHARS, String(JSON.stringify(result).length));
    assert.ok((result.omitted?.notes ?? 0) > 0 || (result.omitted?.outliers ?? 0) > 0);
    assert.ok(result.omitted !== undefined);
    assert.equal(result.pins.length, 1, "pins are the last thing to go");
  });

  it("answers a source without a snapshot with a note and zero counts", () => {
    store.createSource({ name: "Empty", kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "e", command: "node", args: [], env: {}, envFile: null }, mode: "collect" }, "empty");
    const source = store.getSource("empty") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, null, store.listProjects(), null, NOW);
    assert.equal(result.collectedAt, null);
    assert.equal(result.seriesTotal, 0);
    assert.deepEqual(result.notes, ["No snapshot has been collected for this source yet."]);
  });

  it("returns pins as unknown, never as zero, when the series is missing or unknown", () => {
    makeSource("s1", [series("ghost", [null])]);
    pinned({ sourceId: "s1", metric: "ghost", label: "Ghost", limits: { min: 1 } }, { sourceId: "s1", metric: "absent", label: "Absent" });
    const source = store.getSource("s1") as NonNullable<ReturnType<typeof store.getSource>>;
    const result = digest.digestSource(source, collectStore.latestSnapshot("s1"), store.listProjects(), null, NOW);
    assert.deepEqual(result.pins.map((item) => [item.label, item.value, item.state]), [["Ghost", null, "unknown"], ["Absent", null, "unknown"]]);
  });
});

describe("percentile", () => {
  const cases: [number[], number, number][] = [
    [[1, 2, 3, 4, 5], 0.5, 3],
    [[1, 2, 3, 4, 5], 0, 1],
    [[1, 2, 3, 4, 5], 1, 5],
    [[10, 20], 0.1, 11],
    [[7], 0.9, 7],
  ];
  for (const [values, fraction, expected] of cases) it(`p${fraction * 100} of ${values.join(",")} is ${expected}`, () => assert.equal(digest.percentile(values, fraction), expected));
});

describe("digest routes", () => {
  beforeEach(() => {
    makeSource("s1", [series("revenue", [100, 110, 165], { project: "alpha" }, "USD"), series("revenue", [10, 11, 5], { project: "beta" }, "USD")], ["alpha", "beta"]);
    makeSource("s2", [series("visits", [10, 20, 30])], ["beta"]);
    store.createSource({ name: "Folder", kind: "path", projects: ["alpha"], config: { kind: "path", path: box.root }, mode: "investigation" }, "folder");
  });

  it("pages all sources that have a snapshot and skips folders", async () => {
    const res = await read("/digest?limit=1");
    assert.equal(res.status, 200, res.text);
    const first = res.json as Answer;
    assert.deepEqual([first.total, first.returned], [2, 1]);
    assert.equal(first.nextCursor, "1");
    const second = (await read("/digest?limit=1&cursor=1")).json as Answer;
    assert.equal(second.nextCursor, null);
    assert.deepEqual([first.sources[0]?.sourceId, second.sources[0]?.sourceId].sort(), ["s1", "s2"]);
  });

  it("filters by source, and by project to the series and pins of that project only", async () => {
    pinned({ sourceId: "s1", metric: "revenue", dimensions: {}, label: "Revenue" });
    const bySource = (await read("/digest?sourceId=s1")).json as Answer;
    assert.equal(bySource.sources.length, 1);
    assert.equal(bySource.sources[0]?.seriesTotal, 2);
    const byProject = (await read("/digest?projectId=alpha")).json as Answer;
    assert.deepEqual(byProject.sources.map((item) => item.sourceId), ["s1"]);
    assert.equal(byProject.sources[0]?.seriesTotal, 1);
    assert.equal(byProject.projectId, "alpha");
    assert.deepEqual(byProject.sources[0]?.changes.map((change) => change.project), ["alpha"]);
    const bySlug = (await read("/digest?projectId=beta")).json as Answer;
    assert.deepEqual(bySlug.sources.map((item) => item.sourceId).sort(), ["s1", "s2"]);
  });

  it("answers 404 for an unknown or archived source and 400 for bad paging", async () => {
    assert.equal((await read("/digest?sourceId=nope")).status, 404);
    store.archiveSource("s2");
    assert.equal((await read("/digest?sourceId=s2")).status, 404);
    assert.equal((await read("/digest?cursor=abc")).status, 400);
    assert.equal((await read("/digest?limit=0")).status, 400);
    assert.equal((await read("/digest?limit=x")).status, 400);
    assert.equal((await read("/digest?projectId=missing")).status, 404);
  });

  it("returns valid JSON within the output cap however many sources there are", async () => {
    const huge = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`dimension${index}`, "v".repeat(150)]));
    for (let index = 0; index < 25; index += 1) {
      makeSource(`bulk${index}`, Array.from({ length: 30 }, (_, at) => ({ ...series(`m${at}`, [10, 11, 10, 12, 11, 10, 11, 100 + at], huge, "ms"), dimensions: { ...huge, id: String(at) } })), ["alpha"]);
    }
    const res = await read("/digest?limit=20");
    assert.equal(res.status, 200);
    assert.ok(res.text.length <= agentOutput.OUTPUT_CAP_CHARS, String(res.text.length));
    const body = JSON.parse(res.text) as Answer;
    assert.ok(body.nextCursor !== null && body.returned < 20);
    assert.ok(body.sources.every((item) => JSON.stringify(item).length <= digest.DIGEST_SOURCE_CHARS));
  });
});

describe("digest for an agent", () => {
  const config = (sources: string[]): AgentConfig => ({
    objective: "Look at numbers",
    expectedOutcomes: [],
    projects: ["alpha"],
    sources,
    model: null,
    limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
    audience: null,
    outputFormat: "markdown",
    stopConditions: [],
    schedule: null,
    instructions: "",
  });

  const asAgent = (sources: string[]): { runId: string; call: (path: string) => ReturnType<typeof s1Request> } => {
    const agent = store.createAgent("Reader", config(sources));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const runToken = token.issueRunToken(run.id);
    return { runId: run.id, call: (path) => s1Request(web.base, "GET", `/ops/agent-api${path}`, undefined, { "X-Ops-Run-Token": runToken }) };
  };

  beforeEach(() => {
    makeSource("s1", [series("revenue", [100, 110, 165])], ["alpha"]);
    makeSource("s2", [series("visits", [10, 20, 30])], ["alpha"]);
  });

  it("serves only the sources of the agent and counts them as used by the run", async () => {
    const { runId, call } = asAgent(["s1"]);
    const res = await call("/digest");
    assert.equal(res.status, 200, res.text);
    const body = res.json as Answer;
    assert.deepEqual(body.sources.map((item) => item.sourceId), ["s1"]);
    assert.deepEqual([...runSources.sourcesServedToRun(runId)], ["s1"]);
  });

  it("refuses a source that is not one of the agent's", async () => {
    const { call } = asAgent(["s1"]);
    assert.equal((await call("/digest?sourceId=s2")).status, 403);
  });

  it("refuses a project that is not one of the agent's and accepts a slug of its own", async () => {
    const { call } = asAgent(["s1"]);
    assert.equal((await call("/digest?projectId=beta")).status, 403);
    assert.equal((await call("/digest?projectId=alpha")).status, 200);
  });

  it("needs a run token", async () => {
    assert.equal((await s1Request(web.base, "GET", "/ops/agent-api/digest")).status, 401);
  });

  it("counts a source that the digest did not serve as not used", async () => {
    const { runId, call } = asAgent(["s1", "s2"]);
    await call("/digest?sourceId=s2");
    assert.deepEqual([...runSources.sourcesServedToRun(runId)], ["s2"]);
  });
});
