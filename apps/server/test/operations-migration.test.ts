import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Database from "better-sqlite3";
import { serverDir } from "./helpers.js";
import { s1Sandbox } from "./helpers/s1-env.js";

const box = s1Sandbox("cch-ops-migration-", { HUB_DELEGATION: "1" });

let dbHandle: Database.Database;
let names: string[] = [];

const tableNames = (conn: Database.Database): string[] =>
  (conn.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[]).map((row) => row.name);

const SEED = `
  const { db } = await import("./src/db.js");
  const { setSetting } = await import("./src/delegation-store.js");
  db.prepare("INSERT INTO sessions (session_id, status, started_at, updated_at) VALUES ('legacy-1', 'idle', 1, 1)").run();
  setSetting("ownerName", "alex");
  db.close();
`;

before(async () => {
  mkdirSync(box.dataDir, { recursive: true });
  const seeded = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", SEED], { cwd: serverDir, env: process.env, encoding: "utf8" });
  assert.equal(seeded.status, 0, seeded.stderr);
  const legacy = new Database(join(box.dataDir, "hub.db"));
  legacy.exec(`CREATE TABLE ops_unrelated_marker (id INTEGER)`);
  names = tableNames(legacy);
  assert.equal(names.some((name) => name.startsWith("ops_") && name !== "ops_unrelated_marker"), false);
  legacy.close();
  ({ db: dbHandle } = await import("../src/db.js"));
  await import("../src/operations/store.js");
});

after(() => {
  dbHandle?.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("opening a database that predates the operations tables", () => {
  it("adds the ops_ tables and keeps every other table and row", () => {
    const after = tableNames(dbHandle);
    for (const name of names) assert.ok(after.includes(name), `${name} survived`);
    for (const name of ["ops_agent_revisions", "ops_agent_runs", "ops_agents", "ops_projects", "ops_reports", "ops_settings", "ops_sources"]) {
      assert.ok(after.includes(name), `${name} created`);
    }
    const session = dbHandle.prepare(`SELECT session_id, status FROM sessions WHERE session_id = 'legacy-1'`).get();
    assert.deepEqual(session, { session_id: "legacy-1", status: "idle" });
    assert.equal((dbHandle.prepare(`SELECT value FROM hub_settings WHERE key = 'ownerName'`).get() as { value: string }).value, "alex");
  });

  it("is repeatable: creating the tables again changes nothing", () => {
    dbHandle.exec(`INSERT INTO ops_projects (id, name, created_at, updated_at) VALUES ('p1', 'Acme', 1, 1)`);
    dbHandle.exec(`CREATE TABLE IF NOT EXISTS ops_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    assert.equal((dbHandle.prepare(`SELECT COUNT(*) AS total FROM ops_projects`).get() as { total: number }).total, 1);
  });

  it("leaves the operations flag off for an existing hub", async () => {
    const store = await import("../src/delegation-store.js");
    store.migratePluginFlags();
    assert.equal(store.getSettings().features.operations, false);
    assert.equal(store.getSettings().features.reports, true);
  });
});
