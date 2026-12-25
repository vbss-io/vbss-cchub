import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { SourceChangedEvent } from "../src/operations/collector.js";
import type { CollectSettings, SourceConfig, SourceMode, SourceRecord, SourceState } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-collect-", { HUB_DELEGATION: "1" });

const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const SECRET = "collect-secret-value-7f3a9c";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Math.floor(Date.now() / DAY) * DAY - 7 * DAY + 12 * HOUR;
const WINDOW_NOW = Date.parse("2026-11-18T12:00:00Z");
const utcDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

const delegation = await import("../src/delegation-store.js");
const { config } = await import("../src/config.js");
const hubConfig = config as { delegationEnabled: boolean; previewMode: boolean };
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const collector = await import("../src/operations/collector.js");
const routines = await import("../src/routines.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const envFile = join(box.tmp, "collect.env");
const tracePath = join(box.tmp, "trace.log");
const changed: SourceChangedEvent[] = [];
let web: S1Listening;

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  writeFileSync(envFile, `SYNTH_SECRET=${SECRET}\n`);
  collector.onSourceChanged((event) => void changed.push(event));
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
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_settings; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs;`);
  store.setTimezone("UTC");
  changed.length = 0;
  rmSync(tracePath, { force: true });
});

interface MakeOptions {
  mode?: SourceMode;
  state?: SourceState;
  collect?: CollectSettings;
  envFile?: string | null;
  command?: string;
  lastCollectedAt?: number;
}

const synthConfig = (env: Record<string, string>, options: MakeOptions = {}): SourceConfig => ({
  kind: "mcp",
  serverName: "demo-store",
  command: options.command ?? process.execPath,
  args: [SYNTH],
  env,
  envFile: options.envFile ?? null,
  ...(options.collect ? { collect: options.collect } : {}),
});

const check = { ok: true, connectionChecked: true, checkedAt: NOW, summary: "ok", tools: [], health: null, problems: [] };

function makeSource(name: string, env: Record<string, string> = {}, options: MakeOptions = {}): SourceRecord {
  const created = store.createSource({ name, kind: "mcp", projects: ["acme"], config: synthConfig(env, options), mode: options.mode ?? "collect" });
  if (options.state) store.recordSourceCheck(created.id, options.state, { ...check, ok: options.state === "ready" });
  if (options.lastCollectedAt !== undefined) store.recordSourceCollection(created.id, options.lastCollectedAt, "ok");
  return store.getSource(created.id) as SourceRecord;
}

function setEnv(id: string, env: Record<string, string>, options: MakeOptions = {}): SourceRecord {
  db.prepare(`UPDATE ops_sources SET config = ? WHERE id = ?`).run(JSON.stringify(synthConfig(env, options)), id);
  return store.getSource(id) as SourceRecord;
}

const collect = (source: SourceRecord, now = NOW): ReturnType<typeof collector.collectSource> => collector.collectSource(source, { now, timeoutMs: 8000 });

const snapshotCount = (id: string): number => (db.prepare(`SELECT COUNT(*) AS total FROM ops_snapshots WHERE source_id = ?`).get(id) as { total: number }).total;

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

describe("collection window", () => {
  it("uses the pack timezone for today and goes back lookbackDays", () => {
    assert.deepEqual(collector.collectionWindow(WINDOW_NOW, 35, "UTC"), { from: "2026-10-14", to: "2026-11-18" });
    assert.deepEqual(collector.collectionWindow(WINDOW_NOW, 1, "Pacific/Kiritimati"), { from: "2026-11-18", to: "2026-11-19" });
    assert.deepEqual(collector.collectionWindow(Date.parse("2026-11-18T02:00:00Z"), 2, "America/Sao_Paulo"), { from: "2026-11-15", to: "2026-11-17" });
    assert.equal(collector.localDate(WINDOW_NOW, "Not/AZone"), "2026-11-18");
  });

  it("is due when never collected or when everyHours passed", () => {
    const fresh = makeSource("Fresh");
    assert.equal(collector.isCollectionDue(fresh, NOW), true);
    const recent = makeSource("Recent", {}, { lastCollectedAt: NOW - 2 * HOUR, collect: { everyHours: 3, lookbackDays: 5, changeThresholdPct: 10 } });
    assert.equal(collector.isCollectionDue(recent, NOW), false);
    assert.equal(collector.isCollectionDue(recent, NOW + HOUR), true);
    assert.deepEqual(collector.collectSettingsOf(fresh.config), { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 });
    assert.deepEqual(collector.collectSettingsOf({ kind: "path", path: "x" }), { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 });
  });
});

describe("collector against the synthetic MCP", () => {
  it("stores the first snapshot for the window and records an ok run without a change event", async () => {
    const source = makeSource("Demo store");
    const run = await collect(source);
    assert.equal(run.status, "ok", run.error ?? "");
    assert.equal(run.changes, null);
    assert.ok(run.durationMs !== null && run.durationMs >= 0);
    const snapshot = collectStore.getSnapshot(run.snapshotId ?? "");
    assert.equal(snapshot?.periodFrom, utcDay(NOW - 35 * DAY));
    assert.equal(snapshot?.periodTo, utcDay(NOW));
    assert.equal(snapshot?.revision, `demo-store-${utcDay(NOW - 35 * DAY)}-${utcDay(NOW)}`);
    assert.equal(snapshot?.collectedAt, NOW);
    assert.equal(snapshot?.series[0]?.metric, "orders");
    assert.equal(snapshot?.series[0]?.points.length, 36);
    assert.deepEqual(snapshot?.notes, []);
    const stored = store.getSource(source.id);
    assert.equal(stored?.lastCollectedAt, NOW);
    assert.equal(stored?.lastCollectionStatus, "ok");
    assert.equal(stored?.state, "not-configured");
    assert.equal(changed.length, 0);
  });

  it("stores the new snapshot on the same revision when only a redacted label differs, without a change event", async () => {
    const source = makeSource("Relabelled", { SYNTH_REVISION: "r1", SYNTH_PROJECT: "[redacted]" });
    const first = await collect(source);
    const second = await collect(setEnv(source.id, { SYNTH_REVISION: "r1", SYNTH_PROJECT: "plataforma" }), NOW + HOUR);
    assert.equal(second.status, "ok", second.error ?? "");
    assert.notEqual(second.snapshotId, first.snapshotId);
    assert.equal(second.changes, null);
    assert.equal(snapshotCount(source.id), 2);
    assert.equal(collectStore.latestSnapshot(source.id)?.series[0]?.dimensions.project, "plataforma");
    assert.equal(changed.length, 0);
    const third = await collect(setEnv(source.id, { SYNTH_REVISION: "r1", SYNTH_PROJECT: "plataforma" }), NOW + 2 * HOUR);
    assert.equal(third.status, "unchanged");
    assert.equal(third.snapshotId, second.snapshotId);
    assert.equal(snapshotCount(source.id), 2);
  });

  it("stores the new snapshot on the same revision when the notes differ", async () => {
    const source = makeSource("Noted", { SYNTH_REVISION: "r1" });
    const first = await collect(source);
    const second = await collect(setEnv(source.id, { SYNTH_REVISION: "r1", SYNTH_LEAK: "SYNTH_NOTE", SYNTH_NOTE: "a visible note" }), NOW + HOUR);
    assert.equal(second.status, "ok", second.error ?? "");
    assert.notEqual(second.snapshotId, first.snapshotId);
    assert.deepEqual(collectStore.latestSnapshot(source.id)?.notes, ["debug a visible note"]);
    assert.equal(second.changes, null);
  });

  it("diffs normally on the same revision when values differ", async () => {
    const source = makeSource("Same revision new values", { SYNTH_REVISION: "r1" });
    await collect(source);
    const second = await collect(setEnv(source.id, { SYNTH_REVISION: "r1", SYNTH_VALUE_SCALE: "2" }), NOW + HOUR);
    assert.equal(second.status, "ok", second.error ?? "");
    assert.ok((second.changes?.total ?? 0) > 0);
    assert.equal(changed.length, 1);
  });

  it("keeps a single snapshot row while the revision does not change", async () => {
    const source = makeSource("Stable", { SYNTH_REVISION: "r1" });
    const first = await collect(source);
    const second = await collect(source, NOW + HOUR);
    assert.equal(second.status, "unchanged");
    assert.equal(second.snapshotId, first.snapshotId);
    assert.equal(snapshotCount(source.id), 1);
    assert.equal(store.getSource(source.id)?.lastCollectionStatus, "unchanged");
    assert.equal(store.getSource(source.id)?.lastCollectedAt, NOW + HOUR);
    assert.equal(changed.length, 0);
    assert.deepEqual(collectStore.listCollectionRuns(source.id).map((item) => item.status), ["unchanged", "ok"]);
  });

  it("diffs a new revision and emits source-changed with the compact summary", async () => {
    const source = makeSource("Changing", { SYNTH_REVISION: "r1" });
    const first = await collect(source);
    const next = setEnv(source.id, { SYNTH_REVISION: "r2", SYNTH_VALUE_SCALE: "3", SYNTH_DROP_FIRST: "1" });
    const run = await collect(next, NOW + HOUR);
    assert.equal(run.status, "ok");
    assert.equal(snapshotCount(source.id), 2);
    assert.equal(run.changes?.removedPoints, 1);
    assert.equal(run.changes?.changedValues, 35);
    assert.equal(run.changes?.newPoints, 0);
    assert.equal(run.changes?.total, 36);
    assert.equal(run.changes?.items.length, 20);
    assert.equal(run.changes?.truncated, true);
    assert.equal(run.changes?.items[0]?.kind, "changed");
    assert.equal(run.changes?.items[0]?.deltaPct, 200);
    assert.equal(changed.length, 1);
    assert.equal(changed[0]?.sourceId, source.id);
    assert.equal(changed[0]?.previousSnapshotId, first.snapshotId);
    assert.equal(changed[0]?.snapshotId, run.snapshotId);
    assert.equal(changed[0]?.sourceName, "Changing");
    const listed = collectStore.listCollectionRuns(source.id, 1)[0];
    assert.equal(listed?.changes?.changedValues, 35);
  });

  it("does not count points that fell out of the moving window as removed", async () => {
    const source = makeSource("Moving", {});
    await collect(source);
    const next = await collect(source, NOW + 24 * HOUR);
    assert.equal(next.status, "ok");
    assert.equal(next.changes?.removedPoints, 0);
    assert.equal(next.changes?.newPoints, 1);
    assert.equal(next.changes?.total, 1);
    const shrunk = await collect(setEnv(source.id, {}, { collect: { everyHours: 24, lookbackDays: 10, changeThresholdPct: 10 } }), NOW + 48 * HOUR);
    assert.equal(shrunk.status, "ok");
    assert.equal(shrunk.changes?.removedPoints, 0);
    assert.equal(shrunk.changes?.newPoints, 1);
    assert.equal(shrunk.changes?.total, 1);
  });

  it("emits no source-changed event when the window only moves and the data is the same", async () => {
    const source = makeSource("Quiet window", { SYNTH_REVISION: "r1" });
    await collect(source);
    const same = await collect(setEnv(source.id, { SYNTH_REVISION: "r2" }), NOW + HOUR);
    assert.equal(same.changes?.total, 0);
    const shrunk = await collect(setEnv(source.id, { SYNTH_REVISION: "r3" }, { collect: { everyHours: 24, lookbackDays: 10, changeThresholdPct: 10 } }), NOW + 2 * HOUR);
    assert.equal(shrunk.status, "ok");
    assert.equal(shrunk.changes?.removedPoints, 0);
    assert.equal(shrunk.changes?.total, 0);
    assert.equal(changed.length, 0);
  });

  it("respects changeThresholdPct and reports new points", async () => {
    const collect1000 = { everyHours: 24, lookbackDays: 35, changeThresholdPct: 1000 };
    const source = makeSource("Threshold", { SYNTH_REVISION: "r1", SYNTH_DROP_FIRST: "1" }, { collect: collect1000 });
    await collect(source);
    const run = await collect(setEnv(source.id, { SYNTH_REVISION: "r2", SYNTH_VALUE_SCALE: "3" }, { collect: collect1000 }), NOW + HOUR);
    assert.equal(run.changes?.changedValues, 0);
    assert.equal(run.changes?.newPoints, 1);
    assert.equal(run.changes?.items[0]?.kind, "new");
    assert.equal(run.changes?.truncated, false);
    assert.equal(changed.length, 1);
    const quiet = await collect(setEnv(source.id, { SYNTH_REVISION: "r3", SYNTH_VALUE_SCALE: "3" }, { collect: collect1000 }), NOW + 2 * HOUR);
    assert.equal(quiet.status, "ok");
    assert.equal(quiet.changes?.total, 0);
    assert.equal(changed.length, 1);
  });

  it("keeps the previous snapshot on failure, marks the source failed and never writes zeros", async () => {
    const source = makeSource("Flaky", { SYNTH_REVISION: "r1" });
    const first = await collect(source);
    const before = collectStore.getSnapshot(first.snapshotId ?? "");
    const failures: [Record<string, string>, MakeOptions, RegExp][] = [
      [{ SYNTH_SNAPSHOT: "fail" }, {}, /snapshot unavailable/],
      [{ SYNTH_SNAPSHOT: "garbage" }, {}, /did not return JSON/],
      [{ SYNTH_SNAPSHOT: "invalid" }, {}, /source contract/],
      [{}, { command: join(box.tmp, "missing-binary") }, /cannot start the MCP server/],
    ];
    let at = NOW;
    for (const [env, options, pattern] of failures) {
      at += HOUR;
      const run = await collect(setEnv(source.id, env, options), at);
      assert.equal(run.status, "failed");
      assert.equal(run.snapshotId, null);
      assert.match(run.error ?? "", pattern);
      assert.equal(store.getSource(source.id)?.lastCollectionStatus, "failed");
      assert.equal(store.getSource(source.id)?.lastCollectedAt, at);
    }
    assert.equal(snapshotCount(source.id), 1);
    assert.deepEqual(collectStore.latestSnapshot(source.id), before);
    assert.ok(before?.series[0]?.points.every((point) => point.value !== null && point.value > 0));
    assert.equal(changed.length, 0);
  });

  it("keeps the last good snapshot when every value comes back unknown", async () => {
    const source = makeSource("Went dark", { SYNTH_REVISION: "r1" });
    const first = await collect(source);
    const good = collectStore.getSnapshot(first.snapshotId ?? "");
    const dark = await collect(setEnv(source.id, { SYNTH_REVISION: "r2", SYNTH_SNAPSHOT: "unknown" }), NOW + HOUR);
    assert.equal(dark.status, "failed");
    assert.equal(dark.error, collector.NO_DATA_ERROR);
    assert.equal(dark.error, "no data returned (every value unknown)");
    assert.equal(dark.snapshotId, null);
    assert.equal(dark.changes, null);
    assert.equal(snapshotCount(source.id), 1);
    assert.deepEqual(collectStore.latestSnapshot(source.id), good);
    assert.equal(store.getSource(source.id)?.lastCollectionStatus, "failed");
    assert.equal(store.getSource(source.id)?.lastCollectedAt, NOW + HOUR);
    assert.equal(changed.length, 0);
    const sameRevision = await collect(setEnv(source.id, { SYNTH_REVISION: "r1", SYNTH_SNAPSHOT: "unknown" }), NOW + 2 * HOUR);
    assert.equal(sameRevision.status, "failed");
    assert.equal(sameRevision.error, collector.NO_DATA_ERROR);
    const recovered = await collect(setEnv(source.id, { SYNTH_REVISION: "r3" }), NOW + 3 * HOUR);
    assert.equal(recovered.status, "ok", recovered.error ?? "");
    assert.equal(snapshotCount(source.id), 2);
    assert.equal(store.getSource(source.id)?.lastCollectionStatus, "ok");
  });

  it("stores a first-ever all-unknown snapshot and keeps storing while nothing known came before", async () => {
    const source = makeSource("Never had data", { SYNTH_REVISION: "u1", SYNTH_SNAPSHOT: "unknown" });
    const first = await collect(source);
    assert.equal(first.status, "ok", first.error ?? "");
    const stored = collectStore.getSnapshot(first.snapshotId ?? "");
    assert.ok(stored?.series[0]?.points.every((point) => point.value === null && point.completeness === "unknown"));
    const second = await collect(setEnv(source.id, { SYNTH_REVISION: "u2", SYNTH_SNAPSHOT: "unknown" }), NOW + HOUR);
    assert.equal(second.status, "ok", second.error ?? "");
    assert.equal(snapshotCount(source.id), 2);
  });

  it("reads the env file in the hub process and never stores or writes its values", async () => {
    const source = makeSource("Secretive", { SYNTH_LEAK: "SYNTH_SECRET", SYNTH_REVISION: "r1" }, { envFile });
    const run = await collect(source);
    assert.equal(run.status, "ok", run.error ?? "");
    const snapshot = collectStore.getSnapshot(run.snapshotId ?? "");
    assert.deepEqual(snapshot?.notes, ["debug [redacted]"]);
    const failed = await collect(setEnv(source.id, { SYNTH_LEAK: "SYNTH_SECRET", SYNTH_SNAPSHOT: "fail" }, { envFile }), NOW + HOUR);
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /\[redacted\]/);
    const rows = JSON.stringify([db.prepare(`SELECT * FROM ops_snapshots`).all(), db.prepare(`SELECT * FROM ops_collection_runs`).all(), db.prepare(`SELECT * FROM ops_sources`).all()]);
    assert.ok(!rows.includes(SECRET), "secret stored in the database");
    for (const file of filesUnder(box.dataDir)) assert.ok(!readFileSync(file).includes(SECRET), `secret written to ${file}`);
  });

  it("refuses workspace sources without touching snapshots", async () => {
    const workspaceSource = store.createSource({ name: "Wk", kind: "workspace", projects: [], config: { kind: "workspace", workspace: "pilot", mcpServers: [], excludePaths: [] }, mode: "collect" });
    const run = await collector.collectSource(workspaceSource, { now: NOW });
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /only mcp and folder sources/);
    assert.equal(collector.isCollectSource(workspaceSource), false);
    assert.equal(snapshotCount(workspaceSource.id), 0);
  });

  it("prunes collection runs older than 30 days on insert", () => {
    const source = makeSource("Old runs");
    const old = NOW - 31 * 24 * HOUR;
    collectStore.insertCollectionRun({ sourceId: source.id, startedAt: old, finishedAt: old + 10, status: "failed", snapshotId: null, error: "x", changes: null });
    collectStore.insertCollectionRun({ sourceId: source.id, startedAt: NOW, finishedAt: NOW + 5, status: "failed", snapshotId: null, error: "y", changes: null });
    const runs = collectStore.listCollectionRuns(source.id);
    assert.deepEqual(runs.map((item) => item.error), ["y"]);
    assert.equal(runs[0]?.durationMs, 5);
    assert.equal(collectStore.getCollectionRun("missing"), null);
    assert.equal(collectStore.getSnapshot("missing"), null);
    assert.equal(collectStore.latestSnapshot("missing"), null);
  });
});

describe("scheduled collection", () => {
  it("collects due sources on tick, at most 3 per tick, one at a time, oldest first", async () => {
    const now = Date.now();
    const trace = { SYNTH_TRACE: tracePath, SYNTH_SLOW_MS: "120", SYNTH_REVISION: "r1" };
    const ready = ["A", "B", "C", "D", "E"].map((name, index) => makeSource(`Due ${name}`, trace, { state: "ready", ...(index === 0 ? { lastCollectedAt: now - 48 * HOUR } : {}) }));
    makeSource("Untested", trace);
    makeSource("Investigation", trace, { mode: "investigation", state: "ready" });
    makeSource("Paused", trace, { state: "paused" });
    const recent = makeSource("Recent", trace, { state: "ready", lastCollectedAt: now - HOUR });
    const first = collector.runCollectionTick(now, { timeoutMs: 8000 });
    assert.equal(first.sourceIds.length, 3);
    assert.ok(!first.sourceIds.includes(ready[0]?.id ?? ""), "the source collected 48 h ago sorts after never-collected ones");
    assert.equal(collector.isCollecting(), true);
    assert.deepEqual(collector.runCollectionTick(now).sourceIds, []);
    const results = await first.done;
    assert.deepEqual(results.map((item) => item?.status), ["ok", "ok", "ok"]);
    assert.equal(collector.isCollecting(), false);
    const second = collector.runCollectionTick(now, { timeoutMs: 8000 });
    assert.equal(second.sourceIds.length, 2);
    assert.ok(second.sourceIds.includes(ready[0]?.id ?? ""));
    assert.ok(!second.sourceIds.includes(recent.id));
    await second.done;
    assert.deepEqual(collector.runCollectionTick(Date.now()).sourceIds, []);
    const lines = readFileSync(tracePath, "utf8").trim().split("\n");
    assert.equal(lines.length, 10);
    for (let index = 0; index < lines.length; index += 2) {
      const [kind, pid] = (lines[index] as string).split(" ");
      assert.equal(kind, "start");
      assert.equal(lines[index + 1], `end ${pid}`, "collections overlapped");
    }
    const later = collector.runCollectionTick(Date.now() + 25 * HOUR, { timeoutMs: 8000 });
    assert.equal(later.sourceIds.length, 3);
    await later.done;
  });

  it("deduplicates a source already queued and serialises manual requests", async () => {
    const source = makeSource("Queued", { SYNTH_SLOW_MS: "100", SYNTH_REVISION: "r1" });
    const other = makeSource("Other", { SYNTH_REVISION: "r1" });
    const a = collector.enqueueCollection(source.id, { timeoutMs: 8000 });
    const b = collector.enqueueCollection(source.id, { timeoutMs: 8000 });
    const c = collector.enqueueCollection(other.id, { timeoutMs: 8000 });
    assert.equal(a, b);
    const [ra, rc] = await Promise.all([a, c]);
    assert.equal(ra?.status, "ok");
    assert.equal(rc?.status, "ok");
    assert.ok((rc?.startedAt ?? 0) >= (ra?.finishedAt ?? Infinity), "the second collection started before the first finished");
    assert.equal(await collector.enqueueCollection("missing"), null);
  });

  it("stops on pause-all, plugin off, delegation off and preview mode", async () => {
    makeSource("Gated", { SYNTH_REVISION: "r1" }, { state: "ready" });
    store.setPaused(true);
    assert.deepEqual(collector.runCollectionTick(NOW).sourceIds, []);
    assert.equal(collector.collectionGate(), "Operations are paused");
    store.setPaused(false);
    delegation.updateSettings({ features: { operations: false } });
    assert.deepEqual(collector.runCollectionTick(NOW).sourceIds, []);
    assert.match(collector.collectionGate() ?? "", /plugin is off/);
    delegation.updateSettings({ features: { operations: true } });
    hubConfig.delegationEnabled = false;
    assert.deepEqual(collector.runCollectionTick(NOW).sourceIds, []);
    hubConfig.delegationEnabled = true;
    hubConfig.previewMode = true;
    try {
      assert.deepEqual(collector.runCollectionTick(NOW).sourceIds, []);
      process.env.HUB_ROUTINES_IN_PREVIEW = "1";
      const allowed = collector.runCollectionTick(NOW, { timeoutMs: 8000 });
      assert.equal(allowed.sourceIds.length, 1);
      await allowed.done;
    } finally {
      hubConfig.previewMode = false;
      delete process.env.HUB_ROUTINES_IN_PREVIEW;
    }
  });

  it("drops a queued collection when Operations are paused before it runs", async () => {
    const slow = makeSource("Slow", { SYNTH_SLOW_MS: "150", SYNTH_REVISION: "r1" });
    const waiting = makeSource("Waiting", { SYNTH_REVISION: "r1" });
    const first = collector.enqueueCollection(slow.id, { timeoutMs: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = collector.enqueueCollection(waiting.id, { timeoutMs: 8000 });
    store.setPaused(true);
    try {
      assert.equal((await first)?.status, "ok");
      assert.equal(await second, null);
      assert.equal(collectStore.listCollectionRuns(waiting.id).length, 0);
    } finally {
      store.setPaused(false);
    }
  });

  it("runs from the hub scheduler tick without a second timer", async () => {
    const source = makeSource("From scheduler", { SYNTH_REVISION: "r1" }, { state: "ready" });
    routines.runSchedulerTick(NOW);
    const run = await s2Until(() => collectStore.listCollectionRuns(source.id)[0], 15_000);
    assert.equal(run.status, "ok");
    await s2Until(() => !collector.isCollecting());
  });
});

describe("collection routes", () => {
  it("POST /sources/:id/collect answers 202 and the history and snapshots are listed", async () => {
    const source = makeSource("Route source", { SYNTH_REVISION: "r1", SYNTH_SLOW_MS: "100" });
    const started = await s1Request(web.base, "POST", `/ops/sources/${source.id}/collect`);
    assert.equal(started.status, 202, started.text);
    assert.deepEqual(started.json, { sourceId: source.id, status: "running" });
    const again = await s1Request(web.base, "POST", `/ops/sources/${source.id}/collect`);
    assert.deepEqual(again.json, { sourceId: source.id, status: "queued" });
    await s2Until(() => collectStore.listCollectionRuns(source.id)[0], 15_000);
    await s2Until(() => !collector.isCollecting());
    const history = await s1Request(web.base, "GET", `/ops/sources/${source.id}/collections?limit=5`);
    assert.equal(history.status, 200);
    assert.deepEqual((history.json as { status: string }[]).map((item) => item.status), ["ok"]);
    const snapshots = await s1Request(web.base, "GET", `/ops/snapshots?sourceId=${source.id}&limit=1`);
    const list = snapshots.json as { sourceId: string; series: { points: unknown[] }[] }[];
    assert.equal(list.length, 1);
    assert.equal(list[0]?.sourceId, source.id);
    assert.equal(list[0]?.series[0]?.points.length, 36);
    const all = await s1Request(web.base, "GET", `/ops/snapshots`);
    assert.equal((all.json as unknown[]).length, 1);
    const badLimit = await s1Request(web.base, "GET", `/ops/snapshots?limit=0`);
    assert.equal(badLimit.status, 400);
    assert.match(badLimit.text, /limit must be an integer/);
  });

  it("GET /snapshots/:id returns the stored record exactly as the list does and 404s otherwise", async () => {
    const source = makeSource("Readable", { SYNTH_REVISION: "r1" });
    const run = await collect(source);
    const listed = await s1Request(web.base, "GET", `/ops/snapshots?sourceId=${source.id}&limit=1`);
    const one = await s1Request(web.base, "GET", `/ops/snapshots/${run.snapshotId}`);
    assert.equal(one.status, 200, one.text);
    assert.deepEqual(one.json, (listed.json as unknown[])[0]);
    assert.deepEqual(one.json, collectStore.getSnapshot(run.snapshotId ?? ""));
    const missing = await s1Request(web.base, "GET", `/ops/snapshots/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.equal((missing.json as { error: string }).error, "snapshot not found");
  });

  it("refuses unknown, archived, non-collect and paused sources", async () => {
    const investigation = makeSource("Investigation", {}, { mode: "investigation" });
    const archived = makeSource("Archived");
    store.archiveSource(archived.id);
    const collectable = makeSource("Collectable");
    assert.equal((await s1Request(web.base, "POST", `/ops/sources/missing/collect`)).status, 404);
    assert.equal((await s1Request(web.base, "POST", `/ops/sources/${archived.id}/collect`)).status, 404);
    assert.equal((await s1Request(web.base, "GET", `/ops/sources/missing/collections`)).status, 404);
    const wrong = await s1Request(web.base, "POST", `/ops/sources/${investigation.id}/collect`);
    assert.equal(wrong.status, 400);
    assert.match(wrong.text, /collect mode/);
    store.setPaused(true);
    const paused = await s1Request(web.base, "POST", `/ops/sources/${collectable.id}/collect`);
    store.setPaused(false);
    assert.equal(paused.status, 409);
    assert.deepEqual(paused.json, { error: "Operations are paused", code: "blocked" });
    assert.equal(collectStore.listCollectionRuns(collectable.id).length, 0);
  });
});

describe("collection after a successful test", () => {
  const test = (id: string) => s1Request(web.base, "POST", `/ops/sources/${id}/test`, {});
  const runs = (id: string): number => collectStore.listCollectionRuns(id).length;

  it("collects once when the test passes and the last collection failed", async () => {
    const source = makeSource("Recovering", { SYNTH_REVISION: "r1", SYNTH_SNAPSHOT: "fail" });
    await collect(source);
    assert.equal(store.getSource(source.id)?.lastCollectionStatus, "failed");
    setEnv(source.id, { SYNTH_REVISION: "r1" });
    const res = await test(source.id);
    assert.equal(res.status, 200, res.text);
    assert.equal((res.json as { check: { ok: boolean } }).check.ok, true);
    await s2Until(() => runs(source.id) === 2, 15_000);
    await s2Until(() => !collector.isCollecting());
    assert.equal(store.getSource(source.id)?.lastCollectionStatus, "ok");
    assert.equal(runs(source.id), 2);
  });

  it("does not collect when the last collection was fine, the test failed or the source is not collect mode", async () => {
    const healthy = makeSource("Healthy", { SYNTH_REVISION: "r1" });
    await collect(healthy);
    assert.equal((await test(healthy.id)).status, 200);

    const unhealthy = makeSource("Unhealthy", { SYNTH_REVISION: "r1", SYNTH_SNAPSHOT: "fail" });
    await collect(unhealthy);
    setEnv(unhealthy.id, { SYNTH_REVISION: "r1", SYNTH_SNAPSHOT: "fail", SYNTH_HEALTH: "fail" });
    const failedCheck = await test(unhealthy.id);
    assert.equal((failedCheck.json as { check: { ok: boolean } }).check.ok, false);

    const investigation = makeSource("Investigation", { SYNTH_REVISION: "r1" }, { mode: "investigation" });
    store.recordSourceCollection(investigation.id, NOW, "failed");
    assert.equal((await test(investigation.id)).status, 200);

    assert.equal(collector.isCollecting(), false);
    assert.equal(runs(healthy.id), 1);
    assert.equal(runs(unhealthy.id), 1);
    assert.equal(runs(investigation.id), 0);
  });

  it("joins a collection already in progress instead of starting a second one", async () => {
    const source = makeSource("Busy", { SYNTH_REVISION: "r1", SYNTH_SNAPSHOT: "fail" });
    await collect(source);
    setEnv(source.id, { SYNTH_REVISION: "r1", SYNTH_SLOW_MS: "300" });
    const started = await s1Request(web.base, "POST", `/ops/sources/${source.id}/collect`);
    assert.equal(started.status, 202);
    const res = await test(source.id);
    assert.equal(res.status, 200, res.text);
    await s2Until(() => !collector.isCollecting(), 20_000);
    assert.equal(runs(source.id), 2);
  });

  it("does not collect while Operations are paused", async () => {
    const source = makeSource("Paused after test", { SYNTH_REVISION: "r1", SYNTH_SNAPSHOT: "fail" });
    await collect(source);
    setEnv(source.id, { SYNTH_REVISION: "r1" });
    store.setPaused(true);
    try {
      assert.equal((await test(source.id)).status, 200);
      await s2Until(() => !collector.isCollecting());
    } finally {
      store.setPaused(false);
    }
    assert.equal(runs(source.id), 1);
  });
});
