import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-finder-");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4398";

const { findDocs, markupText, searchTerms, FINDER_LIMITS } = await import("../src/meetings/doc-finder.js");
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

  it("reads drawings and infrastructure files, without scripts, secrets or generated files", async () => {
    const root = join(tmp.path, "infra");
    const write = (path: string, text: string): string => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
      return join(root, path);
    };
    const drawing = write("docs/edge.html", `<html><head><style>.gateway{color:red}${"x".repeat(50_000)}</style><script>var gateway = "SCRIPT-ONLY";</script></head><body><!-- HIDDEN --><h1>Gateway &amp; balancer</h1><svg><text>internal gateway &#65;</text></svg></body></html>`);
    const chart = write("k8/gateway.yaml", "kind: Ingress\nname: gateway-internal\nenv:\n  - name: DB_PASSWORD\n    value: hunter2hunter2\n");
    const module = write("tf/gateway.tf", 'resource "gateway" "main" { password = "abcd1234efgh" }');
    const diagram = write("docs/gateway.drawio", "<mxfile>gateway COMPRESSED</mxfile>");
    write("k8/gateway-vault.yaml", "apiVersion: v1\nkind: Secret\ndata:\n  gateway: c2VjcmV0\n");
    write("pnpm-lock.yaml", "gateway");
    write("coverage/gateway.html", "gateway");
    write("k8/gateway-secret.yaml", "gateway");
    const material = await findDocs(await scanTree([root]), { title: "Gateway", focus: "", history: [] }, () => false);
    const textOf = (path: string): string => material.excerpts.find((excerpt) => excerpt.path === path)?.text ?? "";
    assert.ok(textOf(drawing).includes("Gateway & balancer") && textOf(drawing).includes("internal gateway A"));
    for (const hidden of ["SCRIPT-ONLY", "color:red", "HIDDEN", "<"]) assert.ok(!textOf(drawing).includes(hidden), hidden);
    assert.ok(textOf(chart).includes("gateway-internal") && !textOf(chart).includes("hunter2"));
    assert.ok(textOf(module).includes("resource") && !textOf(module).includes("abcd1234"));
    assert.ok(material.paths.includes(diagram));
    const everything = [...material.excerpts.map((excerpt) => excerpt.path), ...material.paths];
    assert.ok(!everything.some((path) => /pnpm-lock|coverage|gateway-secret/.test(path)));
    assert.ok(!material.excerpts.some((excerpt) => excerpt.text.includes("c2VjcmV0")));
    assert.equal(markupText("<p>a</p><script>never closed"), "a");
    assert.equal(markupText("<div>cut <span"), "cut");
  });

  it("prefers files the sessions named and puts archived folders last", async () => {
    const root = join(tmp.path, "ranked");
    for (const path of ["archive/rollout-plan.md", "arquivo/rollout-notes.md", "docs/rollout-plan.md", "docs/zeta-map.md"]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), "rollout rollout");
    }
    const history = [{ title: "s", lines: ["assistant: I wrote docs/zeta-map.md yesterday"] }];
    const material = await findDocs(await scanTree([root]), { title: "Rollout", focus: "", history }, () => false);
    const paths = material.excerpts.map((excerpt) => excerpt.path);
    assert.equal(paths[0], join(root, "docs", "zeta-map.md"));
    assert.equal(paths[1], join(root, "docs", "rollout-plan.md"));
    assert.ok(paths.slice(2).every((path) => /archive|arquivo/.test(path)));
  });

  it("centres an excerpt on the densest match rather than the first one", async () => {
    const root = join(tmp.path, "centred");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "a.md"), `quorum ${"filler ".repeat(700)}quorum replica failover BEST-SPOT ${"tail ".repeat(700)}`);
    const material = await findDocs(await scanTree([root]), { title: "quorum replica failover", focus: "", history: [] }, () => false, { ...FINDER_LIMITS, excerptChars: 1000 });
    assert.ok(material.excerpts[0]?.text.includes("BEST-SPOT"), material.excerpts[0]?.text.slice(0, 80));
    assert.equal(material.excerpts[0]?.text.length, 1000);
  });

  it("returns nothing for a tree it could not list completely", async () => {
    assert.deepEqual(await findDocs(await scanTree([workspace], 2), query, hidden), { excerpts: [], paths: [] });
    assert.deepEqual(await findDocs(await scanTree([join(tmp.path, "absent")]), query, hidden), { excerpts: [], paths: [] });
  });
});
