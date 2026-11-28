import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { NotificationRecord, NotifySeverity } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-alerts-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const actions = await import("../src/operations/hub-actions.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

const notify = (title: string, severity: NotifySeverity, now: number): NotificationRecord =>
  actions.createNotification({ agentId: "agent-1", runId: null, title, body: "body", severity, now }).record;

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
  db.exec(`DELETE FROM ops_notifications;`);
  delegation.updateSettings({ features: { operations: true, delegated: true } });
});

const alerts = async (): Promise<NotificationRecord[]> => ((await s1Request(web.base, "GET", "/ops/alerts")).json as { critical: NotificationRecord[] }).critical;

describe("critical alerts", () => {
  it("lists only unread critical notifications, newest first", async () => {
    const old = notify("Old critical", "critical", 1000);
    notify("Just a warning", "warning", 2000);
    notify("Plain info", "info", 3000);
    const fresh = notify("Fresh critical", "critical", 4000);
    const read = notify("Read critical", "critical", 5000);
    actions.markNotificationRead(read.id, 6000);
    assert.deepEqual((await alerts()).map((item) => item.id), [fresh.id, old.id]);
    const marked = await s1Request(web.base, "POST", `/ops/notifications/${fresh.id}/read`);
    assert.equal(marked.status, 200);
    assert.deepEqual((await alerts()).map((item) => item.id), [old.id]);
  });

  it("returns at most 20 alerts", async () => {
    for (let index = 0; index < 25; index += 1) notify(`Critical ${index}`, "critical", 1000 + index);
    const list = await alerts();
    assert.equal(list.length, 20);
    assert.equal(list[0]?.title, "Critical 24");
  });

  it("answers an empty list while the plugin is off and refuses run tokens", async () => {
    notify("Critical", "critical", 1000);
    delegation.updateSettings({ features: { operations: false, delegated: true } });
    const off = await s1Request(web.base, "GET", "/ops/alerts");
    assert.deepEqual([off.status, off.json], [200, { critical: [] }]);
    assert.equal((await s1Request(web.base, "GET", "/ops/agents")).status, 404);
    delegation.updateSettings({ features: { operations: true, delegated: true } });
    assert.equal((await alerts()).length, 1);
    const token = await s1Request(web.base, "GET", "/ops/alerts", undefined, { "X-Ops-Run-Token": "A".repeat(43) });
    assert.equal(token.status, 403);
  });
});
