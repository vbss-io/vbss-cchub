import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";

const box = s1Sandbox("cch-ops-brief-mask-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const HOUR = 3_600_000;
const PASSWORD = "hunter2-db-secret";
const TOKEN = "tok-abcdef123456";
const MASK = { "x-cchub-mask-secrets": "1" };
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
  store.upsertProject("alpha", "Alpha");
});

const nullSeries = (metric: string): SnapshotSeries => ({ metric, unit: "count", dimensions: { project: "alpha" }, points: [{ from: "2026-03-01", to: "2026-03-31", value: null, completeness: "unknown" }] });

function makeSource(id: string, env: Record<string, string>, items: SnapshotSeries[], notes: string[], failure: string | null): void {
  store.createSource({ name: `Source ${id}`, kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "demo", command: "node", args: [], env, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, id);
  db.exec(`UPDATE ops_sources SET state = 'ready' WHERE id = '${id}'`);
  const at = Date.now() - HOUR;
  const snapshot: SourceSnapshot = { contractVersion: 1, revision: "r1", period: { from: "2026-01-01", to: "2026-03-31" }, generatedAt: "2026-04-01T00:00:00Z", series: items, rawRef: null, notes };
  const stored = collectStore.insertSnapshot(id, snapshot, at);
  collectStore.insertCollectionRun({ sourceId: id, startedAt: at, finishedAt: at + 1, status: failure === null ? "ok" : "failed", snapshotId: failure === null ? stored.id : null, error: failure, changes: null });
  store.recordSourceCollection(id, at, failure === null ? "ok" : "failed");
}

const get = async (path: string, masked: boolean): Promise<string> => (await s1Request(web.base, "GET", `/ops${path}`, undefined, masked ? MASK : {})).text;

describe("secret masking of the briefing and the project brief", () => {
  it("redacts an env value that the last collection error echoes, in the reasons of both routes", async () => {
    makeSource("db", { DB_PASSWORD: PASSWORD }, [nullSeries("rows")], [], `connect failed for user admin with password ${PASSWORD}`);
    for (const path of ["/briefing", "/projects/alpha/brief", "/projects/overview", "/projects/gaps"]) {
      assert.ok((await get(path, false)).includes(PASSWORD), `${path} unmasked carries the value`);
      const masked = await get(path, true);
      assert.ok(!masked.includes(PASSWORD), `${path} must not carry the value`);
      assert.ok(masked.includes("[redacted]"), path);
    }
    const body = JSON.parse(await get("/briefing", true)) as { sourcesNeedingAttention: { sourceId: string; reason: string }[] };
    assert.equal(body.sourcesNeedingAttention[0]?.sourceId, "db");
    assert.match(body.sourcesNeedingAttention[0]?.reason ?? "", /Last collection failed: connect failed for user admin with password \[redacted\]/);
  });

  it("redacts a snapshot note that echoes a token on a pinned series whose values are all unknown", async () => {
    makeSource("api", { API_TOKEN: TOKEN }, [nullSeries("visits")], [`visits: upstream refused the call with API_TOKEN=${TOKEN}`], null);
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "api", metric: "visits" }] });
    for (const path of ["/briefing", "/projects/alpha/brief"]) {
      assert.ok((await get(path, false)).includes(TOKEN), `${path} unmasked carries the value`);
      const masked = await get(path, true);
      assert.ok(!masked.includes(TOKEN), `${path} must not carry the value`);
    }
    const brief = JSON.parse(await get("/projects/alpha/brief", true)) as { pinned: { unknown: string }[] };
    assert.match(brief.pinned[0]?.unknown ?? "", /\[redacted\]/);
    const briefing = JSON.parse(await get("/briefing", true)) as { projects: { keyMetrics: { unknown: string }[] }[] };
    assert.match(briefing.projects[0]?.keyMetrics[0]?.unknown ?? "", /\[redacted\]/);
  });

  it("redacts an env value that a snapshot note echoes in the digest and keeps the answer valid JSON", async () => {
    makeSource("api", { API_TOKEN: TOKEN }, [nullSeries("visits")], [`visits: upstream refused the call with API_TOKEN=${TOKEN}`], null);
    assert.ok((await get("/digest", false)).includes(TOKEN), "unmasked carries the value");
    const masked = await get("/digest", true);
    assert.ok(!masked.includes(TOKEN));
    const body = JSON.parse(masked) as { sources: { sourceId: string; notes: string[] }[] };
    assert.match(body.sources[0]?.notes[0] ?? "", /\[redacted\]/);
  });

  it("does not redact the values of another source", async () => {
    makeSource("one", { DB_PASSWORD: PASSWORD }, [nullSeries("rows")], [], "plain failure");
    makeSource("two", {}, [nullSeries("other")], [], `failure mentioning ${PASSWORD} by accident`);
    const masked = await get("/briefing", true);
    assert.ok(masked.includes(PASSWORD));
  });
});
