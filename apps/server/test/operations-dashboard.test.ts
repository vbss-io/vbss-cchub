import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { AgentConfig, AgentRunRecord, SourceConfig } from "../src/operations/types.js";
import type { Catalog } from "../src/operations/dashboard-catalog.js";
import type { Layout } from "../src/operations/dashboard-layout.js";

const box = s1Sandbox("cch-ops-dashboard-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const actions = await import("../src/operations/hub-actions.js");
const tokens = await import("../src/operations/run-token.js");
const layoutLib = await import("../src/operations/dashboard-layout.js");
const defaults = await import("../src/operations/dashboard-default.js");
const catalogLib = await import("../src/operations/dashboard-catalog.js");
const seriesLib = await import("../src/operations/dashboard-series.js");
const dashboardStore = await import("../src/operations/dashboard-store.js");
const briefing = await import("../src/operations/briefing.js");
const pack = await import("../src/operations/pack.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
  });
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/ops", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(
    `DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_notifications; DELETE FROM ops_pin_states; DELETE FROM ops_decisions; DELETE FROM ops_dashboard_versions; DELETE FROM ops_dashboard_proposals;`,
  );
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
});

const get = (path: string) => s1Request(web.base, "GET", `/ops${path}`);
const send = (method: string, path: string, body?: unknown) => s1Request(web.base, method, `/ops${path}`, body);

const month = (index: number, value: number | null, completeness: SnapshotPoint["completeness"] = "complete"): SnapshotPoint => ({
  from: `2026-${String(index + 1).padStart(2, "0")}-01`,
  to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10),
  value,
  completeness: value === null ? "unknown" : completeness,
});

const series = (metric: string, dimensions: Record<string, string>, points: SnapshotPoint[], unit = "USD"): SnapshotSeries => ({ metric, unit, dimensions, points });

const snapshot = (items: SnapshotSeries[]): SourceSnapshot => ({ contractVersion: 1, revision: `r${Math.random()}`, period: { from: "2026-01-01", to: "2026-12-31" }, generatedAt: "2026-12-01T00:00:00Z", series: items, rawRef: null, notes: [] });

function makeSource(id: string, projects: string[] = ["alpha", "beta"]): string {
  store.createSource({ name: `Name ${id}`, kind: "mcp", projects, config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } as SourceConfig, mode: "collect" }, id);
  return id;
}

function seed(): void {
  makeSource("billing");
  makeSource("web");
  collectStore.insertSnapshot(
    "billing",
    snapshot([
      series("cost", { project: "alpha" }, [month(9, 60), month(10, 90)]),
      series("cost", { project: "beta" }, [month(9, 40), month(10, 60)]),
      series("cost", { project: "alpha", service: "compute" }, [month(9, 50), month(10, 70)]),
      series("cost", { project: "alpha", service: "storage" }, [month(9, 10), month(10, 20)]),
      series("margin", { project: "alpha" }, [month(10, 20)], "%"),
    ]),
    Date.now(),
  );
  collectStore.insertSnapshot("web", snapshot([series("orders", { project: "alpha" }, [month(9, 10), month(10, 15)], "count"), series("orders", { project: "beta" }, [month(10, 5)], "count")]), Date.now());
}

const layout = (extra: Partial<Layout["pages"][number]> = {}): Layout => ({ version: 1, pages: [{ id: "home", title: "Home", sections: [{ title: "Numbers", widgets: [{ type: "kpi", label: "Cost", metric: { sourceId: "billing", metric: "cost" } }] }], ...extra }] });

describe("layout validation", () => {
  const parse = (raw: unknown) => layoutLib.parseLayout(raw);
  const widget = (extra: Record<string, unknown>) => ({ version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", widgets: [extra] }] }] });
  const kpi = { type: "kpi", label: "L", metric: { sourceId: "s", metric: "m" } };

  const refused: [string, unknown, RegExp][] = [
    ["a non object", [], /layout must be an object/],
    ["another version", { version: 2, pages: [] }, /layout\.version must be 1/],
    ["no pages", { version: 1, pages: [] }, /at least one page/],
    ["an unknown layout field", { version: 1, pages: [], extra: 1 }, /layout\.extra is not a known field/],
    ["pages that are not an array", { version: 1, pages: {} }, /layout\.pages must be an array/],
    ["a page without a slug id", { version: 1, pages: [{ id: "Bad Id", title: "P", sections: [] }] }, /pages\[0\]\.id must be 1-40 lowercase/],
    ["a page without a title", { version: 1, pages: [{ id: "p", sections: [] }] }, /pages\[0\]\.title must be a non-empty string/],
    ["a duplicate page id", { version: 1, pages: [{ id: "p", title: "A", sections: [] }, { id: "p", title: "B", sections: [] }] }, /pages\[1\]\.id "p" is used by another page/],
    ["a section that is not an object", { version: 1, pages: [{ id: "p", title: "P", sections: ["x"] }] }, /pages\[0\]\.sections\[0\] must be an object/],
    ["bad columns", { version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", columns: 5, widgets: [] }] }] }, /sections\[0\]\.columns must be 1, 2, 3 or 4/],
    ["an unknown widget type", widget({ type: "html", markup: "<b>x</b>" }), /widgets\[0\]\.type must be one of: kpi, table, share, trend, needs, text/],
    ["a widget field that is not allowed", widget({ ...kpi, script: "x" }), /widgets\[0\]\.script is not a known field/],
    ["a kpi without a label", widget({ type: "kpi", metric: { sourceId: "s", metric: "m" } }), /widgets\[0\]\.label must be a non-empty string/],
    ["a selector without a metric", widget({ type: "kpi", label: "L", metric: { sourceId: "s" } }), /widgets\[0\]\.metric\.metric must be a non-empty string/],
    ["a bad aggregate", widget({ type: "kpi", label: "L", metric: { sourceId: "s", metric: "m", aggregate: "median" } }), /metric\.aggregate must be one of: sum, avg, min, max/],
    ["a bad format", widget({ type: "kpi", label: "L", metric: { sourceId: "s", metric: "m", format: "hex" } }), /metric\.format must be one of/],
    ["a where that is not strings", widget({ type: "kpi", label: "L", metric: { sourceId: "s", metric: "m", where: { a: 1 } } }), /metric\.where\.a must be a string/],
    ["a forbidden where key", widget({ type: "kpi", label: "L", metric: { sourceId: "s", metric: "m", where: JSON.parse('{"__proto__": "x"}') } }), /metric\.where has an invalid key/],
    ["a table with a bad row", widget({ type: "table", rows: [{ label: "L" }] }), /rows\[0\]\.metric must be an object/],
    ["a bad direction of good", widget({ type: "kpi", label: "L", metric: { sourceId: "s", metric: "m", better: "sideways" } }), /metric\.better must be one of: up, down, neutral/],
    ["a table with too many rows", widget({ type: "table", rows: Array.from({ length: 41 }, () => ({ label: "L", metric: { sourceId: "s", metric: "m" } })) }), /widgets\[0\]\.rows must have at most 40 items/],
    ["a share with a bad by", widget({ type: "share", title: "T", metric: { sourceId: "s", metric: "m" }, by: "region" }), /by must be "project" or \{ "dimension": string \}/],
    ["a share with a bad top", widget({ type: "share", title: "T", metric: { sourceId: "s", metric: "m" }, by: "project", top: 0 }), /top must be an integer between 1 and 50/],
    ["a needs with a bad scope", widget({ type: "needs", scope: "mine" }), /scope must be "all" or "project"/],
    ["a long markdown", widget({ type: "text", markdown: "x".repeat(2001) }), /markdown must be at most 2000 characters/],
    ["too many widgets", { version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", widgets: Array.from({ length: 25 }, () => ({ type: "text", markdown: "x" })) }] }] }, /sections\[0\]\.widgets must have at most 24 items/],
    ["too many sections", { version: 1, pages: [{ id: "p", title: "P", sections: Array.from({ length: 13 }, () => ({ title: "S", widgets: [] })) }] }, /pages\[0\]\.sections must have at most 12 items/],
    ["too many pages", { version: 1, pages: Array.from({ length: 25 }, (_, index) => ({ id: `p${index}`, title: "P", sections: [] })) }, /layout\.pages must have at most 24 items/],
  ];
  for (const [name, raw, expected] of refused) it(`refuses ${name} with the exact path`, () => assert.throws(() => parse(raw), expected));

  it("refuses a layout over 200 KB", () => {
    const big = { version: 1, pages: Array.from({ length: 24 }, (_, index) => ({ id: `p${index}`, title: "P", sections: Array.from({ length: 12 }, () => ({ title: "S", widgets: Array.from({ length: 24 }, () => ({ type: "text", markdown: "x".repeat(900) })) })) })) };
    assert.throws(() => parse(big), /at most 200 KB/);
  });

  it("accepts every widget type and keeps optional fields", () => {
    const full: Layout = {
      version: 1,
      pages: [
        {
          id: "main",
          title: "Main",
          projectId: null,
          sections: [
            {
              title: "All",
              note: "n",
              columns: 3,
              widgets: [
                { type: "kpi", label: "K", metric: { sourceId: "s", metric: "m", projectId: "alpha", where: { a: "b" }, aggregate: "avg", format: "percent" }, note: "q" },
                { type: "table", title: "T", rows: [{ label: "R", metric: { sourceId: "s", metric: "m" }, breakdownBy: "region" }] },
                { type: "share", title: "S", metric: { sourceId: "s", metric: "m" }, by: { dimension: "region" }, top: 3 },
                { type: "trend", title: "Tr", metric: { sourceId: "s", metric: "m" } },
                { type: "needs", title: "N", scope: "project" },
                { type: "text", title: "X", markdown: "**hi**" },
              ],
            },
          ],
        },
      ],
    };
    assert.deepEqual(parse(full).layout, full);
  });

  it("accepts unknown sources, metrics and projects with a warning that names the path", async () => {
    seed();
    const bad = layout({ projectId: "ghost", sections: [{ title: "S", widgets: [{ type: "kpi", label: "A", metric: { sourceId: "ghost", metric: "x" } }, { type: "kpi", label: "B", metric: { sourceId: "billing", metric: "nope", projectId: "ghost-two" } }, { type: "table", rows: [{ label: "C", metric: { sourceId: "billing", metric: "cost" } }] }] }] });
    const res = await send("PUT", "/dashboard", { layout: bad });
    assert.equal(res.status, 200, res.text);
    const warnings = (res.json as { warnings: { path: string; reason: string }[] }).warnings;
    assert.deepEqual(warnings.map((item) => item.path), [
      "pages[0].projectId",
      "pages[0].sections[0].widgets[0].metric.sourceId",
      "pages[0].sections[0].widgets[1].metric.metric",
      "pages[0].sections[0].widgets[1].metric.projectId",
    ]);
    assert.match(warnings[1]?.reason ?? "", /source "ghost" does not exist/);
    const archived = makeSource("old");
    store.archiveSource(archived);
    const again = await send("PUT", "/dashboard", { layout: layout({ sections: [{ title: "S", widgets: [{ type: "kpi", label: "A", metric: { sourceId: "old", metric: "x" } }] }] }) });
    assert.match((again.json as { warnings: { reason: string }[] }).warnings[0]?.reason ?? "", /archived/);
  });

  it("answers 400 with the path through the route", async () => {
    const res = await send("PUT", "/dashboard", { layout: { version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", widgets: [{ type: "kpi", label: "L", metric: { sourceId: "s" } }] }] }] } });
    assert.equal(res.status, 400);
    assert.match((res.json as { error: string }).error, /pages\[0\]\.sections\[0\]\.widgets\[0\]\.metric\.metric must be a non-empty string/);
  });
});

describe("default layout", () => {
  const metric = (name: string, unit: string, dimensions: { key: string; total: number }[] = [], series = 1): Catalog["projects"][number]["sources"][number]["metrics"][number] => ({
    metric: name,
    label: name,
    unit,
    granularity: "month",
    lastPeriod: { from: "2026-11-01", to: "2026-11-30" },
    series,
    dimensions: dimensions.map((item) => ({ key: item.key, total: item.total, values: [] })),
  });

  const projects = [
    { id: "a", name: "Zeta", slug: "zeta", keyMetrics: [{ sourceId: "s1", metric: "revenue", label: "Revenue" }, { sourceId: "s1", metric: "users", showOnHome: false }] },
    { id: "b", name: "Alpha", slug: "overview", keyMetrics: [{ sourceId: "s1", metric: "revenue" }, { sourceId: "s2", metric: "errors", dimensions: { kind: "http" } }] },
    { id: "c", name: "Gamma", slug: "gamma", keyMetrics: [] },
  ];

  const catalog: Catalog = {
    collectedAt: 1,
    truncated: [],
    note: null,
    projects: [
      { id: "a", name: "Zeta", sources: [{ sourceId: "s1", sourceName: "Billing", metrics: [metric("revenue", "USD", [{ key: "plan", total: 3 }, { key: "region", total: 2 }]), metric("cloud_cost", "USD", [{ key: "service", total: 20 }, { key: "region", total: 2 }], 5), metric("users", "count")] }] },
      { id: "b", name: "Alpha", sources: [{ sourceId: "s1", sourceName: "Billing", metrics: [metric("revenue", "USD")] }, { sourceId: "s2", sourceName: "Monitoring", metrics: [metric("errors", "count")] }] },
    ],
  };

  const layout = defaults.defaultLayout({ projects, catalog });

  it("is valid under the layout rules", () => {
    assert.doesNotThrow(() => layoutLib.parseLayout(layout));
  });

  it("starts with Overview: needs, then a KPI row of the Home pins summed across projects", () => {
    const [overview] = layout.pages;
    assert.deepEqual([overview?.id, overview?.title, overview?.projectId], ["overview", "Overview", null]);
    assert.deepEqual(overview?.sections[0], { title: "Needs you", widgets: [{ type: "needs", scope: "all" }] });
    const key = overview?.sections.find((item) => item.title === "Key numbers");
    assert.equal(key?.columns, 4);
    assert.deepEqual(key?.widgets, [
      { type: "kpi", label: "Revenue", metric: { sourceId: "s1", metric: "revenue", projectId: null } },
      { type: "kpi", label: "Errors", metric: { sourceId: "s2", metric: "errors", projectId: "b", where: { kind: "http" } } },
    ]);
  });

  it("adds a share by project only for a metric pinned in at least two projects", () => {
    const shared = layout.pages[0]?.sections.find((item) => item.title === "Shared across projects");
    assert.deepEqual(shared?.widgets, [{ type: "share", title: "Revenue by project", metric: { sourceId: "s1", metric: "revenue" }, by: "project" }]);
  });

  it("adds a costs section with a table per source and a share by the most common dimension", () => {
    const costs = layout.pages[0]?.sections.find((item) => item.title === "Costs");
    assert.deepEqual(costs?.widgets[0], { type: "table", title: "Billing", rows: [{ label: "Revenue", metric: { sourceId: "s1", metric: "revenue" } }, { label: "Cloud cost", metric: { sourceId: "s1", metric: "cloud_cost" } }] });
    assert.deepEqual(costs?.widgets[1], { type: "share", title: "Cloud cost by region", metric: { sourceId: "s1", metric: "cloud_cost" }, by: { dimension: "region" } });
  });

  it("makes one page per project, sorted by name, with unique slug ids", () => {
    assert.deepEqual(layout.pages.map((page) => [page.id, page.title, page.projectId]), [["overview", "Overview", null], ["overview-2", "Alpha", "b"], ["gamma", "Gamma", "c"], ["zeta", "Zeta", "a"]]);
  });

  it("puts a project's pins as KPIs, one table per source with its metrics, and its own needs", () => {
    const zeta = layout.pages.find((page) => page.id === "zeta");
    assert.deepEqual(zeta?.sections.map((item) => item.title), ["Key numbers", "Billing", "Needs you"]);
    assert.deepEqual(zeta?.sections[0]?.widgets, [
      { type: "kpi", label: "Revenue", metric: { sourceId: "s1", metric: "revenue" } },
      { type: "kpi", label: "Users", metric: { sourceId: "s1", metric: "users" } },
    ]);
    const table = zeta?.sections[1]?.widgets[0];
    assert.equal(table?.type, "table");
    assert.deepEqual(table?.type === "table" ? table.rows.map((row) => [row.label, row.breakdownBy ?? null]) : null, [["Revenue", "plan"], ["Cloud cost", "region"], ["Users", null]]);
    assert.deepEqual(zeta?.sections[2]?.widgets, [{ type: "needs", scope: "project" }]);
  });

  it("caps the rows of a project table at 12 and a project with nothing still gets its page", () => {
    const many: Catalog = { collectedAt: null, truncated: [], note: null, projects: [{ id: "a", name: "Zeta", sources: [{ sourceId: "s1", sourceName: "Billing", metrics: Array.from({ length: 30 }, (_, index) => metric(`m${index}`, "count")) }] }] };
    const page = defaults.defaultLayout({ projects, catalog: many }).pages.find((item) => item.id === "zeta");
    const table = page?.sections[1]?.widgets[0];
    assert.equal(table?.type === "table" ? table.rows.length : 0, 12);
    assert.deepEqual(layout.pages.find((item) => item.id === "gamma")?.sections.map((item) => item.title), ["Needs you"]);
  });

  it("says nothing is collected when there are no pins and no data", () => {
    const empty = defaults.defaultLayout({ projects: [], catalog: { collectedAt: null, truncated: [], note: null, projects: [] } });
    assert.equal(empty.pages.length, 1);
    assert.equal(empty.pages[0]?.sections[1]?.widgets[0]?.type, "text");
  });

  it("is generated on the fly by GET /dashboard until a custom one exists", async () => {
    seed();
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "billing", metric: "cost", label: "Cost" }] });
    store.updateProject("beta", { keyMetrics: [{ sourceId: "billing", metric: "cost" }] });
    const res = await get("/dashboard");
    const body = res.json as { source: string; layout: Layout; versions: unknown[]; proposals: unknown[] };
    assert.equal(body.source, "default");
    assert.deepEqual(body.layout.pages.map((page) => page.id), ["overview", "alpha", "beta"]);
    assert.deepEqual(body.versions, []);
    assert.equal(body.layout.pages[0]?.sections.some((item) => item.title === "Costs"), true);
  });
});

describe("storage, versions, revert and reset", () => {
  it("keeps the last 10 versions and marks which ones are custom", async () => {
    for (let index = 0; index < 12; index += 1) {
      const res = await send("PUT", "/dashboard", { layout: layout({ title: `Version ${index}` }), note: `n${index}` });
      assert.equal(res.status, 200, res.text);
    }
    const body = (await get("/dashboard")).json as { source: string; updatedAt: number; layout: Layout; versions: { id: string; note: string; custom: boolean }[] };
    assert.equal(body.source, "custom");
    assert.equal(body.layout.pages[0]?.title, "Version 11");
    assert.equal(body.versions.length, 10);
    assert.deepEqual(body.versions.map((item) => item.note).slice(0, 2), ["n11", "n10"]);
    assert.ok(body.versions.every((item) => item.custom));
    assert.equal((db.prepare(`SELECT COUNT(*) AS total FROM ops_dashboard_versions`).get() as { total: number }).total, 10);
  });

  it("reverts to an older version as a new version and can go back to the default", async () => {
    await send("PUT", "/dashboard", { layout: layout({ title: "First" }) });
    await send("PUT", "/dashboard", { layout: layout({ title: "Second" }) });
    const versions = ((await get("/dashboard")).json as { versions: { id: string }[] }).versions;
    const reverted = await send("POST", "/dashboard/revert", { versionId: versions[1]?.id });
    assert.equal(reverted.status, 200, reverted.text);
    const view = reverted.json as { layout: Layout; versions: { note: string }[] };
    assert.equal(view.layout.pages[0]?.title, "First");
    assert.equal(view.versions.length, 3);
    assert.match(view.versions[0]?.note ?? "", /^Reverted to the version of/);
    assert.equal((await send("POST", "/dashboard/revert", { versionId: "missing" })).status, 404);
    assert.equal((await send("POST", "/dashboard/revert", {})).status, 400);
    const reset = await send("DELETE", "/dashboard");
    assert.equal((reset.json as { source: string }).source, "default");
    const afterReset = (await get("/dashboard")).json as { versions: { custom: boolean; note: string }[] };
    assert.deepEqual([afterReset.versions[0]?.custom, afterReset.versions[0]?.note], [false, "Back to the default"]);
    const back = await send("POST", "/dashboard/revert", { versionId: versions[0]?.id });
    assert.equal((back.json as { layout: Layout }).layout.pages[0]?.title, "Second");
    const toDefault = await send("POST", "/dashboard/revert", { versionId: afterReset.versions[0] && (db.prepare(`SELECT id FROM ops_dashboard_versions WHERE layout IS NULL`).get() as { id: string }).id });
    assert.equal((toDefault.json as { source: string }).source, "default");
  });

  it("refuses run tokens and broadcasts a change", async () => {
    const agent = store.createAgent("Reader", { objective: "Watch", expectedOutcomes: [], projects: [], sources: [], model: null, limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null }, audience: null, outputFormat: "markdown", stopConditions: [], schedule: null, instructions: "" });
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const token = tokens.issueRunToken(run.id);
    const res = await s1Request(web.base, "PUT", "/ops/dashboard", { layout: layout() }, { "X-Ops-Run-Token": token });
    assert.equal(res.status, 403);
    assert.equal(dashboardStore.currentLayout().layout, null);
  });
});

describe("render", () => {
  const find = (page: { sections: { widgets: { type: string; resolved: unknown }[] }[] }, type: string, at = 0) => page.sections.flatMap((section) => section.widgets).filter((widget) => widget.type === type)[at]?.resolved as Record<string, unknown>;

  it("resolves every widget of a page, with the page project as default", async () => {
    seed();
    const custom: Layout = {
      version: 1,
      pages: [
        {
          id: "alpha",
          title: "Alpha",
          projectId: "alpha",
          sections: [
            {
              title: "S",
              widgets: [
                { type: "kpi", label: "Cost", metric: { sourceId: "billing", metric: "cost" } },
                { type: "table", rows: [{ label: "Cost", metric: { sourceId: "billing", metric: "cost" }, breakdownBy: "service" }, { label: "Ghost", metric: { sourceId: "ghost", metric: "x" } }] },
                { type: "share", title: "By project", metric: { sourceId: "billing", metric: "cost" }, by: "project" },
                { type: "trend", title: "Orders", metric: { sourceId: "web", metric: "orders" } },
                { type: "needs" },
                { type: "text", markdown: "hello" },
              ],
            },
          ],
        },
        { id: "other", title: "Other", sections: [] },
      ],
    };
    assert.equal((await send("PUT", "/dashboard", { layout: custom })).status, 200);
    const res = await get("/dashboard/render?page=alpha");
    assert.equal(res.status, 200, res.text);
    const body = res.json as { page: { sections: { widgets: { type: string; resolved: unknown }[] }[] }; pages: { id: string; needs: number }[]; source: string; collectedAt: number; generatedAt: number };
    assert.equal(body.source, "custom");
    assert.deepEqual(body.pages.map((page) => page.id), ["alpha", "other"]);
    assert.equal(typeof body.collectedAt, "number");
    const kpi = find(body.page, "kpi") as { value: number; matched: number; state: string };
    assert.deepEqual([kpi.state, kpi.value, kpi.matched], ["ok", 90, 1]);
    const table = find(body.page, "table") as { rows: { value: { state: string; value: number }; breakdown: { items: { value: string; amount: number; share: number }[] } | null }[] };
    assert.equal(table.rows[0]?.value.value, 90);
    assert.deepEqual(table.rows[0]?.breakdown?.items.map((item) => [item.value, item.amount, item.share]), [["compute", 70, 77.77777777777779], ["storage", 20, 22.22222222222222]]);
    assert.equal(table.rows[1]?.value.state, "no-series");
    const share = find(body.page, "share") as { rows: { key: string; value: number; pct: number }[]; total: number };
    assert.deepEqual([share.total, ...share.rows.map((row) => [row.key, row.value, row.pct])], [150, ["alpha", 90, 60], ["beta", 60, 40]]);
    const trend = find(body.page, "trend") as { points: { value: number }[] };
    assert.deepEqual(trend.points.map((point) => point.value), [10, 15]);
    assert.deepEqual(Object.keys(find(body.page, "needs")), ["items", "total", "more", "counts"]);
    assert.equal(find(body.page, "text"), null);
    assert.equal((await get("/dashboard/render?page=missing")).status, 404);
    assert.equal(((await get("/dashboard/render")).json as { page: { id: string } }).page.id, "alpha");
  });

  it("renders the default layout and every page of it without an error", async () => {
    seed();
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "billing", metric: "cost", label: "Cost" }] });
    const first = (await get("/dashboard/render")).json as { page: { id: string }; pages: { id: string }[]; source: string };
    assert.equal(first.source, "default");
    for (const page of first.pages) assert.equal((await get(`/dashboard/render?page=${page.id}`)).status, 200);
  });

  it("previews a proposal without making it live", async () => {
    seed();
    const proposal = dashboardStore.createProposal({ layout: layout({ id: "preview" }), agentId: null });
    const res = await get(`/dashboard/render?proposal=${proposal.id}`);
    const body = res.json as { source: string; proposalId: string; page: { id: string } };
    assert.deepEqual([body.source, body.proposalId, body.page.id], ["proposal", proposal.id, "preview"]);
    assert.equal(((await get("/dashboard")).json as { source: string }).source, "default");
    assert.equal((await get("/dashboard/render?proposal=ghost")).status, 404);
  });
});

describe("the flag of a period follows the newest snapshot", () => {
  const cost = (to: string, completeness: SnapshotPoint["completeness"], value = 10): SnapshotSeries[] => [series("cost", { project: "alpha" }, [month(9, 5), { from: "2026-11-01", to, value, completeness }])];
  const kpiLayout = { version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", widgets: [{ type: "kpi", label: "Cost", metric: { sourceId: "billing", metric: "cost" } }] }] }] };
  const read = async () => {
    const res = await get("/dashboard/render?page=p");
    return (res.json as { page: { sections: { widgets: { resolved: { value: number; period: { label: string; partial: boolean }; previous: { period: { partial: boolean } } | null; current: { value: number; period: { partial: boolean } } | null } }[] }[] } }).page.sections[0]?.widgets[0]?.resolved as { value: number; period: { label: string; partial: boolean }; previous: { period: { partial: boolean } } | null; current: { value: number; period: { partial: boolean } } | null };
  };

  it("replaces a partial point by the complete one of a later snapshot, with nothing carried over", async () => {
    makeSource("billing");
    await send("PUT", "/dashboard", { layout: kpiLayout });
    collectStore.insertSnapshot("billing", { ...snapshot(cost("2026-11-30", "partial", 7)), revision: "r1" }, Date.parse("2026-11-20T10:00:00Z"));
    const first = await read();
    assert.deepEqual([first.value, first.period.label, first.period.partial], [5, "Oct 2026", false]);
    assert.deepEqual([first.current?.value, first.current?.period.partial], [7, true]);
    collectStore.insertSnapshot("billing", { ...snapshot(cost("2026-11-30", "complete", 12)), revision: "r2" }, Date.now());
    const second = await read();
    assert.deepEqual([second.value, second.period.label, second.period.partial, second.current], [12, "Nov 2026", false, null]);
  });

  it("treats a period that ended before the day of the collection as complete, unless the source says unknown", async () => {
    makeSource("billing");
    await send("PUT", "/dashboard", { layout: kpiLayout });
    collectStore.insertSnapshot("billing", snapshot(cost("2026-11-30", "partial", 12)), Date.parse("2026-12-01T09:00:00Z"));
    const settled = await read();
    assert.deepEqual([settled.value, settled.period.partial, settled.current], [12, false, null]);
    collectStore.insertSnapshot("billing", snapshot(cost("2026-12-01", "partial", 3)), Date.parse("2026-12-01T10:00:00Z"));
    const stillOpen = await read();
    assert.deepEqual([stillOpen.value, stillOpen.period.partial], [5, false]);
  });
});

describe("needs", () => {
  const needs = async (page = "overview"): Promise<{ kind: string; id: string; title: string; severity: string; overdue: boolean; action: { label: string; target: { area: string; id: string } } }[]> => {
    await send("PUT", "/dashboard", { layout: { version: 1, pages: [{ id: "overview", title: "Overview", sections: [{ title: "N", widgets: [{ type: "needs", scope: "all" }] }] }, { id: "alpha", title: "Alpha", projectId: "alpha", sections: [{ title: "N", widgets: [{ type: "needs" }] }] }] } });
    const body = (await get(`/dashboard/render?page=${page}`)).json as { page: { sections: { widgets: { resolved: { items: never[] } }[] }[] } };
    return body.page.sections[0]?.widgets[0]?.resolved.items ?? [];
  };

  it("lists critical alerts, breaches, results ready, open decisions (overdue first) and follow-ups due, in that order", async () => {
    seed();
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "billing", metric: "cost", label: "Cost", limits: { max: 50 } }] });
    actions.createNotification({ agentId: null, runId: null, projectId: "alpha", title: "Disk is full", body: "details", severity: "critical" });
    actions.createNotification({ agentId: null, runId: null, projectId: null, title: "Just info", body: "x", severity: "info" });
    const decide = (question: string, due: string | null, projects: string[]) => actions.createAgentDecision({ agentId: "agent-x", runId: "r1", question, options: ["yes", "no"], projects, owner: null, due });
    decide("Later decision?", "2099-01-01", ["beta"]);
    decide("Overdue decision?", "2020-01-01", ["alpha"]);
    decide("Undated decision?", null, []);
    const items = await needs();
    assert.deepEqual(items.map((item) => item.kind), ["alert", "breach", "decision", "decision", "decision"]);
    assert.deepEqual(items.slice(2).map((item) => [item.title, item.overdue]), [["Overdue decision?", true], ["Later decision?", false], ["Undated decision?", false]]);
    assert.deepEqual(items.map((item) => item.action.label), ["Review", "Open number", "Decide", "Decide", "Decide"]);
    assert.equal(items[1]?.severity, "warning");
    assert.equal(items[1]?.title, "Cost: $90.00");
    assert.equal((items[1] as unknown as { detail: string }).detail, "above the maximum of $50.00 · Alpha · Name billing · Nov 2026");
    assert.deepEqual(items.map((item) => item.action.target.area), ["needs", "projects", "needs", "needs", "needs"]);
    const own = await needs("alpha");
    assert.deepEqual(own.map((item) => item.kind), ["alert", "breach", "decision"]);
    const summary = ((await get("/dashboard/render")).json as { pages: { id: string; needs: number }[] }).pages;
    assert.deepEqual(summary.map((page) => [page.id, page.needs]), [["overview", 5], ["alpha", 3]]);
  });

  it("shows one row per fact: a breach absorbs its monitor notifications and carries the read state", async () => {
    seed();
    const pin = { sourceId: "billing", metric: "cost", label: "Cost", limits: { max: 50 } };
    store.updateProject("alpha", { keyMetrics: [pin] });
    const key = (await import("../src/operations/key-metrics.js")).pinKeyOf(pin);
    const first = actions.createNotification({ agentId: null, runId: null, projectId: "alpha", pinKey: key, title: "Alpha: Cost is $90.00 (above the maximum of $50.00)", body: "long text", severity: "critical" }).record;
    const second = actions.createNotification({ agentId: null, runId: null, projectId: "alpha", pinKey: key, title: "Alpha: Cost is $91.00", body: "again", severity: "critical" }).record;
    actions.createNotification({ agentId: null, runId: null, projectId: "beta", pinKey: "other-pin", title: "Beta thing", body: "x", severity: "critical" });
    actions.createNotification({ agentId: null, runId: null, projectId: "beta", pinKey: "other-pin", title: "Beta thing again", body: "x", severity: "critical" });
    const items = (await needs()) as unknown as { kind: string; notificationId: string | null; read: boolean; title: string }[];
    assert.deepEqual(items.map((item) => item.kind), ["alert", "breach"]);
    assert.deepEqual([items[1]?.notificationId, items[1]?.read], [second.id, false]);
    assert.equal(items[0]?.title, "Beta thing again");
    const alerts = (await get("/alerts")).json as { critical: { id: string }[] };
    assert.equal(alerts.critical.length, 2);
    const marked = await send("POST", `/notifications/${first.id}/read`);
    assert.equal(marked.status, 200);
    assert.ok(actions.listNotifications({ unread: true }).every((record) => record.pinKey !== key));
    const after = (await needs()) as unknown as { kind: string; read: boolean }[];
    assert.deepEqual(after.filter((item) => item.kind === "breach").map((item) => item.read), [true]);
    assert.equal(briefing.buildBriefing().counts.criticalAlerts, 1);
  });

  it("puts a finished action result before the open decisions and a due follow-up last", async () => {
    const first = actions.createAgentDecision({ agentId: "agent-x", runId: "r1", question: "Plain?", options: ["a", "b"], projects: [], owner: null, due: null });
    const second = actions.createAgentDecision({ agentId: "agent-x", runId: "r1", question: "With result?", options: ["a", "b"], projects: [], owner: null, due: null });
    assert.ok(first && second && "decision" in first && "decision" in second);
    const resultId = (second as { decision: { id: string } }).decision.id;
    const finishedAt = Date.now();
    const run = JSON.stringify({ option: null, origin: "owner", kind: "investigate", status: "completed", startedAt: finishedAt - 10, finishedAt, agentRunId: null, agentId: null, reportId: null, taskId: null, summary: "Found it", error: null });
    db.prepare(`UPDATE ops_decisions SET action_run = ?, updated_at = ? WHERE id = ?`).run(run, finishedAt, resultId);
    const followed = actions.createAgentDecision({ agentId: "agent-x", runId: "r1", question: "Settled?", options: ["a", "b"], projects: [], owner: null, due: null }) as { decision: { id: string } };
    db.prepare(`UPDATE ops_decisions SET status = 'resolved', resolution = 'done', follow_up_at = ?, resolved_at = ? WHERE id = ?`).run(Date.now() - 1000, Date.now() - 5000, followed.decision.id);
    const items = await needs();
    assert.deepEqual(items.map((item) => [item.kind, item.title]), [["result", "With result?"], ["decision", "Plain?"], ["follow-up", "Settled?"]]);
    assert.equal(items[0]?.action.label, "See result");
    assert.equal(items[2]?.action.label, "Review result");
  });

  it("caps the list and says how many more there are", async () => {
    for (let index = 0; index < 15; index += 1) actions.createAgentDecision({ agentId: "agent-x", runId: "r1", question: `Distinct question number ${index} about topic${index}x?`, options: ["a", "b"], projects: [], owner: null, due: null });
    await needs();
    const body = (await get("/dashboard/render?page=overview")).json as { page: { sections: { widgets: { resolved: { items: unknown[]; total: number; more: number } }[] }[] } };
    const view = body.page.sections[0]?.widgets[0]?.resolved;
    assert.deepEqual([view?.items.length, view?.total, view?.more], [12, 15, 3]);
  });
});

describe("catalog", () => {
  it("lists the metrics per project and source with unit, granularity, last period and dimension keys", async () => {
    seed();
    const res = await get("/dashboard/catalog?projectId=alpha");
    const catalog = res.json as Catalog;
    assert.deepEqual(catalog.projects.map((project) => project.id), ["alpha"]);
    const billing = catalog.projects[0]?.sources.find((source) => source.sourceId === "billing");
    const cost = billing?.metrics.find((item) => item.metric === "cost");
    assert.deepEqual([cost?.unit, cost?.granularity, cost?.series, cost?.lastPeriod], ["USD", "month", 3, { from: "2026-11-01", to: "2026-11-30" }]);
    assert.deepEqual(cost?.dimensions, [{ key: "service", values: ["compute", "storage"], total: 2 }]);
    assert.equal(catalog.truncated.length, 0);
    const filtered = (await get("/dashboard/catalog?metric=ORD")).json as Catalog;
    assert.deepEqual(filtered.projects.flatMap((project) => project.sources.flatMap((source) => source.metrics.map((item) => item.metric))), ["orders", "orders"]);
    assert.equal(((await get("/dashboard/catalog?sourceId=ghost")).status), 404);
  });

  it("is cut to fit one answer and says how to narrow it", () => {
    const entries = Array.from({ length: 1200 }, (_, index) => ({
      sourceId: `s${index % 4}`,
      sourceName: `Source ${index % 4}`,
      series: { metric: `metric_${index}`, unit: "count", dimensions: { project: "alpha", region: `region-with-a-long-name-${index}`, tier: `tier-${index % 30}` }, points: [month(10, 1)] },
      points: [month(10, 1)],
      projects: ["alpha"],
      explicit: true,
    }));
    const catalog = catalogLib.buildCatalog(seriesLib.indexOf(entries, [{ id: "alpha", name: "Alpha", slug: "alpha", keyMetrics: [], createdAt: 0, updatedAt: 0 }], Date.now()), {}, 20_000);
    assert.ok(JSON.stringify(catalog).length <= 20_000);
    assert.ok(catalog.truncated.length > 0);
    assert.match(catalog.note ?? "", /cut to fit one answer/);
    assert.match(catalog.truncated.map((item) => item.fetch).join(" "), /narrow the call with projectId, sourceId or metric/);
  });
});

describe("catalog limits", () => {
  it("answers with a note instead of a catalog that cannot fit at all", () => {
    const entries = [{ sourceId: "s", sourceName: "S", series: { metric: "m", unit: "count", dimensions: {}, points: [month(10, 1)] }, points: [month(10, 1)], projects: ["alpha"], explicit: false }];
    const catalog = catalogLib.buildCatalog(seriesLib.indexOf(entries, [{ id: "alpha", name: "Alpha", slug: "alpha", keyMetrics: [], createdAt: 0, updatedAt: 0 }], Date.now()), {}, 20);
    assert.deepEqual(catalog.projects, []);
    assert.match(catalog.note ?? "", /too large to return even when cut/);
  });

  it("lists series that belong to no known project under their own heading", () => {
    const entries = [{ sourceId: "s", sourceName: "S", series: { metric: "m", unit: "count", dimensions: {}, points: [month(10, 1)] }, points: [month(10, 1)], projects: ["ghost"], explicit: false }];
    const catalog = catalogLib.buildCatalog(seriesLib.indexOf(entries, [], Date.now()), {});
    assert.deepEqual(catalog.projects.map((project) => [project.id, project.name]), [[null, "Not tied to a project"]]);
  });
});

describe("agent api", () => {
  const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({ objective: "Watch the alpha numbers", expectedOutcomes: [], projects: ["alpha"], sources: ["billing"], model: null, limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null }, audience: null, outputFormat: "markdown", stopConditions: [], schedule: null, instructions: "", ...extra });

  function analyzing(level: "read" | "hub-actions", trigger: AgentRunRecord["trigger"] = "dashboard", extra: Partial<AgentConfig> = {}): { run: AgentRunRecord; token: string } {
    const agent = store.createAgent(`Agent ${Math.random()}`, config({ permissions: { level, consults: [] }, ...extra }));
    const run = store.createAgentRun({ agentId: agent.id, revision: agent.currentRevision, trigger, status: "analyzing" });
    return { run, token: tokens.issueRunToken(run.id) };
  }

  const call = (method: string, path: string, token: string, body?: unknown) => s1Request(web.base, method, `/ops/agent-api${path}`, body, { "X-Ops-Run-Token": token });

  it("lets a hub-actions agent propose a layout that is stored as a proposal and never goes live", async () => {
    seed();
    const { run, token } = analyzing("hub-actions");
    const res = await call("POST", "/dashboard/propose", token, { layout: layout(), note: "Simpler" });
    assert.equal(res.status, 201, res.text);
    const body = res.json as { proposalId: string; status: string; pages: number; warnings: unknown[] };
    assert.deepEqual([body.status, body.pages, body.warnings], ["pending", 1, []]);
    const [stored] = dashboardStore.pendingProposals();
    assert.deepEqual([stored?.id, stored?.agentId, stored?.runId, stored?.note], [body.proposalId, run.agentId, run.id, "Simpler"]);
    assert.equal(dashboardStore.currentLayout().layout, null);
    assert.equal((await get("/dashboard")).status, 200);
    const view = (await get("/dashboard")).json as { source: string; proposals: { id: string; agentName: string; pages: number }[] };
    assert.equal(view.source, "default");
    assert.equal(view.proposals[0]?.id, body.proposalId);
    assert.match(view.proposals[0]?.agentName ?? "", /^Agent /);
  });

  it("refuses read agents, request runs and invalid layouts, and caps proposals per run", async () => {
    const reader = analyzing("read");
    assert.equal((await call("POST", "/dashboard/propose", reader.token, { layout: layout() })).status, 403);
    const answering = analyzing("hub-actions", "request");
    assert.equal((await call("POST", "/dashboard/propose", answering.token, { layout: layout() })).status, 403);
    const writer = analyzing("hub-actions");
    const invalid = await call("POST", "/dashboard/propose", writer.token, { layout: { version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", widgets: [{ type: "html" }] }] }] } });
    assert.equal(invalid.status, 400);
    assert.match((invalid.json as { error: string }).error, /pages\[0\]\.sections\[0\]\.widgets\[0\]\.type must be one of/);
    for (let index = 0; index < 3; index += 1) assert.equal((await call("POST", "/dashboard/propose", writer.token, { layout: layout() })).status, 201);
    const fourth = await call("POST", "/dashboard/propose", writer.token, { layout: layout() });
    assert.equal(fourth.status, 429);
    assert.match((fourth.json as { error: string }).error, /already created 3 layout proposals/);
    assert.equal(dashboardStore.pendingProposals().length, 3);
  });

  it("keeps at most 5 proposals pending, discarding the oldest", () => {
    for (let index = 0; index < 7; index += 1) dashboardStore.createProposal({ layout: layout({ title: `P${index}` }) }, 1000 + index);
    assert.deepEqual(dashboardStore.pendingProposals().map((item) => item.layout.pages[0]?.title), ["P6", "P5", "P4", "P3", "P2"]);
  });

  it("sends one page at a time when the whole layout is too large for one answer", async () => {
    seed();
    const widgets = Array.from({ length: 24 }, () => ({ type: "text", markdown: "x".repeat(1100) }));
    const bigPages = Array.from({ length: 2 }, (_, index) => ({ id: `big${index}`, title: "Big", sections: [{ title: "A", widgets }, { title: "B", widgets }] }));
    assert.equal((await send("PUT", "/dashboard", { layout: { version: 1, pages: bigPages } })).status, 200);
    const { token } = analyzing("read", "manual");
    const got = (await call("GET", "/dashboard", token)).json as { layout?: unknown; layoutOmitted?: string; pages: { id: string }[] };
    assert.equal(got.layout, undefined);
    assert.match(got.layoutOmitted ?? "", /one page at a time/);
    assert.deepEqual(got.pages.map((page) => page.id), ["big0", "big1"]);
  });

  it("reads the catalog of its own sources and the layout, whole or one page", async () => {
    seed();
    const { token } = analyzing("read", "manual");
    const catalog = (await call("GET", "/dashboard/catalog", token)).json as Catalog;
    assert.deepEqual([...new Set(catalog.projects.flatMap((project) => project.sources.map((source) => source.sourceId)))], ["billing"]);
    assert.equal((await call("GET", "/dashboard/catalog?sourceId=web", token)).status, 403);
    assert.equal((await call("GET", "/dashboard/catalog?projectId=beta", token)).status, 403);
    const got = (await call("GET", "/dashboard", token)).json as { source: string; pages: { id: string }[]; layout?: Layout };
    assert.equal(got.source, "default");
    assert.ok(got.layout);
    const page = (await call("GET", `/dashboard?page=${got.pages[0]?.id}`, token)).json as { page: { id: string } };
    assert.equal(page.page.id, got.pages[0]?.id);
    assert.equal((await call("GET", "/dashboard?page=ghost", token)).status, 404);
  });
});

describe("proposals", () => {
  it("applies a proposal as a new version and discards another", async () => {
    const agent = store.createAgent("Assistant", { objective: "Watch", expectedOutcomes: [], projects: [], sources: [], model: null, limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null }, audience: null, outputFormat: "markdown", stopConditions: [], schedule: null, instructions: "" });
    const one = dashboardStore.createProposal({ layout: layout({ title: "Applied" }), agentId: agent.id });
    const two = dashboardStore.createProposal({ layout: layout({ title: "Dropped" }) });
    const applied = await send("POST", `/dashboard/proposals/${one.id}/apply`);
    const view = applied.json as { source: string; layout: Layout; proposals: { id: string }[]; versions: { note: string }[] };
    assert.deepEqual([view.source, view.layout.pages[0]?.title, view.proposals.map((item) => item.id)], ["custom", "Applied", [two.id]]);
    assert.equal(view.versions[0]?.note, "Proposed by Assistant");
    const discarded = await send("POST", `/dashboard/proposals/${two.id}/discard`);
    assert.deepEqual((discarded.json as { proposals: unknown[] }).proposals, []);
    assert.equal(((await send("POST", `/dashboard/proposals/${two.id}/apply`)).json as { layout: Layout }).layout.pages[0]?.title, "Applied");
    assert.equal((await send("POST", "/dashboard/proposals/ghost/apply")).status, 404);
    assert.equal((await send("POST", "/dashboard/proposals/ghost/discard")).status, 404);
  });
});

describe("briefing and pack", () => {
  it("adds the Overview numbers to the briefing", () => {
    seed();
    store.updateProject("alpha", { keyMetrics: [{ sourceId: "billing", metric: "cost", label: "Cost" }] });
    const result = briefing.buildBriefing();
    assert.deepEqual(result.dashboard, [{ label: "Cost", value: 90, unit: "USD", period: "Nov 2026", partial: false, changePct: 50, current: null, better: "down", state: "ok" }]);
  });

  it("carries a custom layout in the pack and applies it on import, unchanged when equal", () => {
    assert.equal("layout" in pack.exportPack(), false);
    dashboardStore.saveLayout(layout({ title: "Packed" }));
    const exported = pack.exportPack();
    assert.equal(exported.layout?.pages[0]?.title, "Packed");
    dashboardStore.resetLayout();
    const dry = pack.importPack(JSON.parse(JSON.stringify(exported)), { dryRun: true });
    assert.deepEqual(dry.plan.dashboard, { create: ["layout"], update: [], unchanged: [] });
    assert.equal(dashboardStore.currentLayout().layout, null);
    pack.importPack(JSON.parse(JSON.stringify(exported)), { dryRun: false });
    assert.equal(dashboardStore.currentLayout().layout?.pages[0]?.title, "Packed");
    assert.deepEqual(pack.importPack(JSON.parse(JSON.stringify(exported)), { dryRun: true }).plan.dashboard, { create: [], update: [], unchanged: ["layout"] });
    dashboardStore.saveLayout(layout({ title: "Changed" }));
    assert.deepEqual(pack.importPack(JSON.parse(JSON.stringify(exported)), { dryRun: true }).plan.dashboard.update, ["layout"]);
    assert.throws(() => pack.importPack({ ...exported, layout: { version: 1, pages: [{ id: "BAD", title: "x", sections: [] }] } }, { dryRun: true }), /layout: pages\[0\]\.id/);
    assert.deepEqual(pack.importPack({ ...exported, layout: undefined }, { dryRun: true }).plan.dashboard, { create: [], update: [], unchanged: [] });
  });
});

describe("rendering speed", () => {
  it("renders a page of 60 selectors over 2,000 stored series quickly", async () => {
    makeSource("big");
    const items: SnapshotSeries[] = [];
    for (let metric = 0; metric < 40; metric += 1) for (let slice = 0; slice < 50; slice += 1) items.push(series(`metric-${metric}`, { project: slice % 2 === 0 ? "alpha" : "beta", slice: `s${slice}` }, [month(9, slice), month(10, slice + 1)], "count"));
    collectStore.insertSnapshot("big", snapshot(items), Date.now());
    const widgets = Array.from({ length: 60 }, (_, index) => ({ type: "kpi", label: `M${index}`, metric: { sourceId: "big", metric: `metric-${index % 40}`, where: { slice: `s${index % 50}` } } }));
    const saved = await send("PUT", "/dashboard", { layout: { version: 1, pages: [{ id: "big", title: "Big", sections: [{ title: "A", widgets: widgets.slice(0, 24) }, { title: "B", widgets: widgets.slice(24, 48) }, { title: "C", widgets: widgets.slice(48) }] }] } });
    assert.equal(saved.status, 200, saved.text);
    await get("/dashboard/render?page=big");
    const started = performance.now();
    const res = await get("/dashboard/render?page=big");
    const elapsed = performance.now() - started;
    assert.equal(res.status, 200);
    assert.ok(elapsed < 300, `rendered in ${Math.round(elapsed)} ms`);
    process.stderr.write(`dashboard render of 60 selectors over 2000 series: ${Math.round(elapsed)} ms\n`);
  });
});
