import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";

const box = s1Sandbox("cch-ops-leak-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const collector = await import("../src/operations/collector.js");
const actions = await import("../src/operations/hub-actions.js");
await import("../src/operations/pin-monitor.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const PASSWORD = "Sup3r-secret-pg-9981";
const MASK = { "x-cchub-mask-secrets": "1" };
let web: S1Listening;
let envFile = "";

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
  });
  envFile = join(box.tmp, "leak.env");
  writeFileSync(envFile, `PGPASSWORD=${PASSWORD}\n`);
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
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_notifications; DELETE FROM ops_pin_states;`);
  store.upsertProject("alpha", "Alpha");
});

describe("an env-file password that the source echoes", () => {
  it("never reaches a monitor alert, the stored snapshot, masked notifications or the digest", async () => {
    const config = (scale: string, revision: string) => ({ kind: "mcp" as const, serverName: "demo-store", command: process.execPath, args: [SYNTH], env: { SYNTH_REVISION: revision, SYNTH_VALUE_SCALE: scale, SYNTH_LEAK: "PGPASSWORD" }, envFile });
    const source = store.createSource({ name: "Demo store", kind: "mcp", projects: ["alpha"], config: config("1", "r1"), mode: "collect" }, "demo");
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "demo", metric: "orders", dimensions: { store: "demo-store" }, label: "Orders", limits: { max: 100 } }] });
    assert.equal((await collector.collectSource(source, { timeoutMs: 8000 })).status, "ok");
    db.prepare(`UPDATE ops_sources SET config = ? WHERE id = 'demo'`).run(JSON.stringify(config("10", "r2")));
    assert.equal((await collector.collectSource(store.getSource("demo") ?? source, { timeoutMs: 8000 })).status, "ok");
    const notifications = actions.listNotifications({ limit: 50 });
    assert.equal(notifications.length, 1);
    assert.ok(!JSON.stringify(notifications).includes(PASSWORD));
    const snapshot = collectStore.latestSnapshot("demo");
    assert.ok(snapshot !== null && snapshot.notes.length > 0);
    assert.ok(!JSON.stringify(snapshot).includes(PASSWORD));
    for (const path of ["/notifications", "/digest", "/briefing", "/alerts"]) {
      const text = (await s1Request(web.base, "GET", `/ops${path}`, undefined, MASK)).text;
      assert.ok(!text.includes(PASSWORD), path);
    }
  });

  it("keeps the other secret-like names that used to pass out of the snapshot, the digest and the notifications", async () => {
    for (const key of ["keyVaultSecret", "standbyPassword", "commonKey", "AUTHORISATION"]) {
      db.exec(`DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_notifications; DELETE FROM ops_pin_states;`);
      const secret = `Zx-${key}-value-7731`;
      const file = join(box.tmp, `${key}.env`);
      writeFileSync(file, `${key}=${secret}\n`);
      const config = (scale: string, revision: string) => ({ kind: "mcp" as const, serverName: "demo-store", command: process.execPath, args: [SYNTH], env: { SYNTH_REVISION: revision, SYNTH_VALUE_SCALE: scale, SYNTH_LEAK: key }, envFile: file });
      const source = store.createSource({ name: "Demo store", kind: "mcp", projects: ["alpha"], config: config("1", "r1"), mode: "collect" }, "demo");
      store.updateProject("alpha", { keyMetrics: [{ sourceId: "demo", metric: "orders", dimensions: { store: "demo-store" }, label: "Orders", limits: { max: 100 } }] });
      assert.equal((await collector.collectSource(source, { timeoutMs: 8000 })).status, "ok");
      db.prepare(`UPDATE ops_sources SET config = ? WHERE id = 'demo'`).run(JSON.stringify(config("10", "r2")));
      assert.equal((await collector.collectSource(store.getSource("demo") ?? source, { timeoutMs: 8000 })).status, "ok");
      assert.ok(actions.listNotifications({ limit: 50 }).length >= 1, key);
      assert.ok(!JSON.stringify(actions.listNotifications({ limit: 50 })).includes(secret), key);
      const snapshot = collectStore.latestSnapshot("demo");
      assert.ok(snapshot !== null && snapshot.notes.length > 0, key);
      assert.ok(!JSON.stringify(snapshot).includes(secret), key);
      for (const headers of [MASK, {}]) {
        for (const path of ["/digest", "/notifications", "/briefing"]) assert.ok(!(await s1Request(web.base, "GET", `/ops${path}`, undefined, headers)).text.includes(secret), `${key} ${path}`);
      }
      store.archiveSource("demo");
    }
  });

  it("refuses an inline PGPASSWORD in a source and the other secret-like names that used to pass", async () => {
    for (const key of ["PGPASSWORD", "TS_AUTHKEY", "AUTHORIZATION", "NPM_AUTHTOKEN", "GITHUBTOKEN", "AZURE_STORAGE_KEY1", "keyVaultSecret", "standbyPassword", "commonKey", "AUTHORISATION"]) {
      const res = await s1Request(web.base, "POST", "/ops/sources", { name: `S ${key}`, mode: "investigation", projects: [], config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: { [key]: "a-plain-looking-value" }, envFile: null } });
      assert.equal(res.status, 400, `${key}: ${res.text}`);
    }
  });
});
