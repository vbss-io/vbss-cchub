import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Database from "better-sqlite3";
import { s1Sandbox } from "./helpers/s1-env.js";

const box = s1Sandbox("cch-ops-slug-migration-", { HUB_DELEGATION: "1" });

let dbHandle: Database.Database;
let store: typeof import("../src/operations/store.js");

before(async () => {
  mkdirSync(box.dataDir, { recursive: true });
  const legacy = new Database(join(box.dataDir, "hub.db"));
  legacy.exec(`CREATE TABLE ops_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  const insert = legacy.prepare(`INSERT INTO ops_projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`);
  insert.run("c", "Acme Shop", 300, 300);
  insert.run("a", "Acme Shop", 100, 100);
  insert.run("d", "Ação", 400, 400);
  insert.run("b", "Acme  shop", 200, 200);
  insert.run("e", "!!!", 500, 500);
  legacy.close();
  ({ db: dbHandle } = await import("../src/db.js"));
  store = await import("../src/operations/store.js");
});

after(() => {
  dbHandle?.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("opening a database whose projects predate slugs", () => {
  it("adds the slug column and backfills every row deterministically by creation order", () => {
    const columns = (dbHandle.prepare(`PRAGMA table_info(ops_projects)`).all() as { name: string }[]).map((column) => column.name);
    assert.ok(columns.includes("slug"));
    const slugs = Object.fromEntries(store.listProjects().map((project) => [project.id, project.slug]));
    assert.deepEqual(slugs, { a: "acme-shop", b: "acme-shop-2", c: "acme-shop-3", d: "acao", e: "project" });
  });

  it("keeps the slugs stable on the next start and enforces uniqueness in the database", () => {
    store.backfillProjectSlugs();
    assert.equal(store.getProject("b")?.slug, "acme-shop-2");
    assert.throws(() => dbHandle.prepare(`UPDATE ops_projects SET slug = 'acme-shop' WHERE id = 'b'`).run(), /UNIQUE/);
    assert.equal(store.createProject("Acme Shop").slug, "acme-shop-4");
  });
});
