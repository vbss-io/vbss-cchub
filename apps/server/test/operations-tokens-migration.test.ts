import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Database from "better-sqlite3";
import { s1Sandbox } from "./helpers/s1-env.js";

const box = s1Sandbox("cch-ops-tokens-migration-", { HUB_DELEGATION: "1" });

type Store = typeof import("../src/operations/store.js");
let store: Store;
let dbHandle: Database.Database;

before(async () => {
  mkdirSync(box.dataDir, { recursive: true });
  const legacy = new Database(join(box.dataDir, "hub.db"));
  legacy.exec(`CREATE TABLE ops_agent_runs (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, revision INTEGER NOT NULL, task_id TEXT, routine_run_id TEXT,
    trigger TEXT NOT NULL, status TEXT NOT NULL, stop_reason TEXT, started_at INTEGER NOT NULL, finished_at INTEGER, report_id TEXT, error TEXT
  )`);
  legacy.exec(`INSERT INTO ops_agent_runs (id, agent_id, revision, task_id, trigger, status, started_at, finished_at) VALUES ('legacy-run', 'a1', 1, 't1', 'manual', 'completed', 10, 20)`);
  legacy.close();
  ({ db: dbHandle } = await import("../src/db.js"));
  store = await import("../src/operations/store.js");
});

after(() => {
  dbHandle?.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("opening a database whose runs predate counted tokens", () => {
  it("adds counted_tokens, keeps old runs as unknown and counts them as zero", () => {
    const columns = (dbHandle.prepare(`PRAGMA table_info(ops_agent_runs)`).all() as { name: string }[]).map((column) => column.name);
    assert.ok(columns.includes("counted_tokens"));
    assert.equal(store.getAgentRun("legacy-run")?.countedTokens, null);
    assert.equal(store.tokensUsedSince(0), 0);
    store.updateAgentRun("legacy-run", { countedTokens: 75 });
    assert.equal(store.tokensUsedSince(0), 75);
    assert.equal(store.tokensUsedSince(0, "other-agent"), 0);
    assert.equal(store.tokensUsedSince(30), 0);
  });
});
