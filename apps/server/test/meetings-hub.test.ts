import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Database from "better-sqlite3";
import { freePort, makeSandbox, startServer, type RunningServer } from "./helpers.js";
import { pause, until } from "./fixtures/meetings-kit.js";

const box = makeSandbox("cch-meet-hub-");
let hub: RunningServer;

const json = async <T>(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> => {
  const res = await fetch(`${hub.base}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, body: (text.startsWith("{") ? JSON.parse(text) : text) as T };
};

const listen = async (headers: Record<string, string>) => {
  const abort = new AbortController();
  const res = await fetch(`${hub.base}/api/events`, { headers, signal: abort.signal });
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let received = "";
  void (async () => {
    for (;;) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) return;
      received += decoder.decode(chunk.value);
    }
  })().catch(() => undefined);
  return { text: () => received, close: () => abort.abort() };
};

const stop = async (): Promise<void> => {
  const exited = new Promise<void>((resolve) => (hub.child.exitCode !== null ? resolve() : hub.child.once("exit", () => resolve())));
  hub.child.kill();
  await exited;
};

before(async () => {
  const env = { HUB_DELEGATION: "1", HUB_WORKSPACES_ROOT: box.root, HUB_SHARE_PORT: String(await freePort()) };
  hub = await startServer(box, env);
  await stop();
  mkdirSync(box.dataDir, { recursive: true });
  const db = new Database(join(box.dataDir, "hub.db"));
  db.prepare(`DELETE FROM hub_settings WHERE key = 'plugins.migrated'`).run();
  db.prepare(`INSERT INTO sessions (session_id, status, started_at, updated_at) VALUES ('older', 'idle', 1, 1)`).run();
  db.prepare(
    `INSERT INTO meetings_meetings (id, title, workspace, session_ids, focus, listen_me, listen_others, state, prep, started_at, cost_usd)
     VALUES ('left-open', 'left open', 'pilot', '[]', '', 1, 1, 'listening', 'ready', 1, 0)`,
  ).run();
  db.close();
  hub = await startServer(box, env);
});

after(async () => {
  await stop();
  await pause(300);
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("meetings inside the Hub", () => {
  it("is off by default, also on a hub migrated with older data", async () => {
    const settings = await json<{ features: Record<string, boolean> }>("/delegation/settings");
    assert.equal(settings.body.features.meetings, false);
    assert.equal(settings.body.features.share, true);
    for (const path of ["/delegation/meetings", "/delegation/meetings/status"]) assert.equal((await json(path)).status, 404, path);
    const plugins = await json<string>("/delegation/plugins");
    assert.match(String(plugins.body), /"id":"meetings","name":"Meetings","enabled":false,"tools":\[\]/);
  });

  it("serves status, recovers interrupted meetings and refuses to start without assets", async () => {
    assert.equal((await json("/delegation/settings", "PUT", { features: { meetings: "yes" } })).status, 400);
    assert.equal((await json("/delegation/settings", "PUT", { features: { meetings: true } })).status, 200);
    const status = await json<{ ready: boolean; assets: { id: string; state: string }[] }>("/delegation/meetings/status");
    assert.equal(status.status, 200);
    assert.equal(status.body.ready, false);
    assert.deepEqual(status.body.assets.map((asset) => [asset.id, asset.state]), [["engine", "missing"], ["speech", "missing"], ["vad", "missing"], ["voice-runtime", "missing"], ["voice-model", "missing"]]);
    const list = await json<{ meetings: { id: string; state: string; error: string }[] }>("/delegation/meetings");
    assert.deepEqual(list.body.meetings.map((meeting) => [meeting.id, meeting.state, meeting.error]), [["left-open", "failed", "interrupted"]]);
    const started = await json("/delegation/meetings", "POST", { workspace: "pilot", listenMe: true, listenOthers: true });
    assert.equal(started.status, 412);
    assert.equal((await json("/delegation/meetings/assets/install", "POST", { confirm: false })).status, 400);
    assert.equal((await json("/delegation/meetings/assets/cancel", "POST")).status, 200);
    assert.equal((await json("/delegation/meetings/status", "GET", undefined, { origin: "http://evil.example" })).status, 403);
  });

  it("withholds meeting events from untrusted event listeners", async () => {
    const trusted = await listen({});
    const foreign = await listen({ origin: "http://evil.example" });
    await until(() => trusted.text().includes("event: ready") && foreign.text().includes("event: ready"), "both streams");
    assert.equal((await json("/delegation/meetings/left-open", "DELETE")).status, 204);
    assert.equal((await json("/delegation/settings", "PUT", { features: { meetings: false } })).status, 200);
    await until(() => trusted.text().includes("event: settings") && foreign.text().includes("event: settings"), "settings on both");
    assert.match(trusted.text(), /event: meetings\ndata: \{"kind":"deleted","meetingId":"left-open"\}/);
    assert.ok(!foreign.text().includes("event: meetings"));
    trusted.close();
    foreign.close();
  });
});
