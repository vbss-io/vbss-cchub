import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-finder-");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4398";

const { findDocs, searchTerms, FINDER_LIMITS } = await import("../src/meetings/doc-finder.js");
const { scanTree } = await import("../src/meetings/lane-guard.js");
const { db } = await import("../src/db.js");

const workspace = join(tmp.path, "ws");
const repo = join(workspace, "repo");

function put(path: string, text: string, ageDays = 1): string {
  const file = join(workspace, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  const when = new Date(Date.now() - ageDays * 86_400_000);
  utimesSync(file, when, when);
  return file;
}

const byPath = put("docs/billing/invoices-release.md", "Plain notes.");
const byContent = put("docs/notes.md", "The invoices release is blocked by the tax module. token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 end");
const newer = put("docs/newer.md", "Nothing related.", 1);
const older = put("docs/older.md", "Nothing related either.", 30);
const long = put("repo/long.md", `${"filler ".repeat(1500)}invoices are reconciled here ${"tail ".repeat(2000)}`);
put(".local/invoices.md", "invoices secret place");
put("cchub-operation/env/invoices.txt", "invoices secret value");
put("docs/invoices-secret.md", "invoices secret value");
put("node_modules/pkg/invoices.md", "invoices");
put("src/invoices.ts", "export const invoices = 1;");
put("data/hidden-invoices.md", "invoices");

const query = { title: "Invoices release", focus: "billing", history: [{ title: "Tax work", lines: ["user: the tax module", "assistant: tax module reviewed"] }] };
const hidden = (path: string): boolean => path.startsWith(join(workspace, "data"));

after(() => {
  db.close();
  tmp.remove();
});

describe("document finder", () => {
  it("weighs what the person typed above what the sessions talked about", () => {
    const terms = searchTerms(query);
    assert.deepEqual([terms.get("invoices"), terms.get("billing"), terms.get("tax"), terms.get("the")], [3, 3, 1, undefined]);
    assert.equal(searchTerms({ title: "CC Hub sync", focus: "", history: [] }).get("cchub"), 3);
  });

  it("ranks by path, then content, then recency, and only reads what the policy allows", async () => {
    const material = await findDocs(await scanTree([workspace, repo]), query, hidden);
    const paths = material.excerpts.map((excerpt) => excerpt.path);
    assert.deepEqual(paths.slice(0, 2), [byPath, byContent]);
    assert.equal(paths[2], long);
    assert.ok(paths.indexOf(newer) < paths.indexOf(older));
    assert.equal(paths.length, 5);
    assert.ok(!paths.some((path) => /\.local|cchub-operation|secret|node_modules|hidden|\.ts$/.test(path.slice(workspace.length))));
    const redacted = material.excerpts.find((excerpt) => excerpt.path === byContent)?.text ?? "";
    assert.ok(redacted.includes("[REDACTED]") && !redacted.includes("ghp_abc"));
    const cut = material.excerpts.find((excerpt) => excerpt.path === long)?.text ?? "";
    assert.equal(cut.length, FINDER_LIMITS.excerptChars);
    assert.ok(cut.includes("invoices are reconciled"));
    assert.deepEqual(material.paths, []);
  });

  it("lets the folder of the subject outrank generic file names that many projects share", async () => {
    const root = join(tmp.path, "many");
    for (const project of ["alpha", "beta", "gamma", "delta", "cchub"]) {
      mkdirSync(join(root, "projects", project), { recursive: true });
      writeFileSync(join(root, "projects", project, "status.md"), "notes");
    }
    const material = await findDocs(await scanTree([root]), { title: "CC Hub", focus: "status", history: [] }, () => false);
    assert.equal(material.excerpts[0]?.path, join(root, "projects", "cchub", "status.md"));
  });

  it("stays within its budgets and lists what did not fit", async () => {
    const material = await findDocs(await scanTree([workspace]), query, hidden, { ...FINDER_LIMITS, totalChars: 260, excerptChars: 100, extraPaths: 2 });
    assert.ok(material.excerpts.reduce((sum, excerpt) => sum + excerpt.text.length, 0) <= 260);
    assert.equal(material.paths.length, 2);
    assert.ok(material.paths.every((path) => !material.excerpts.some((excerpt) => excerpt.path === path)));
  });

  it("returns nothing for a tree it could not list completely", async () => {
    assert.deepEqual(await findDocs(await scanTree([workspace], 2), query, hidden), { excerpts: [], paths: [] });
    assert.deepEqual(await findDocs(await scanTree([join(tmp.path, "absent")]), query, hidden), { excerpts: [], paths: [] });
  });
});
