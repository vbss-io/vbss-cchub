import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { Briefing } from "../src/operations/briefing.js";
import type { ResolvedAllocation } from "../src/operations/dashboard-allocation.js";
import type { Layout } from "../src/operations/dashboard-layout.js";
import type { RenderResult } from "../src/operations/dashboard.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-dash9-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const runner = await import("../src/operations/runner.js");
const actions = await import("../src/operations/hub-actions.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const HOUR = 3_600_000;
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
    `DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_notifications; DELETE FROM ops_pin_states; DELETE FROM ops_decisions; DELETE FROM ops_dashboard_versions; DELETE FROM ops_dashboard_proposals; DELETE FROM hub_routines;`,
  );
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
});

const get = (path: string) => s1Request(web.base, "GET", `/ops${path}`);
const put = (path: string, body: unknown) => s1Request(web.base, "PUT", `/ops${path}`, body);

const month = (index: number, value: number | null): SnapshotPoint => ({
  from: `2026-${String(index + 1).padStart(2, "0")}-01`,
  to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10),
  value,
  completeness: value === null ? "unknown" : "complete",
});

const series = (metric: string, dimensions: Record<string, string>, points: SnapshotPoint[], unit = "USD"): SnapshotSeries => ({ metric, unit, dimensions, points });

const snapshot = (items: SnapshotSeries[]): SourceSnapshot => ({ contractVersion: 1, revision: `r${Math.random()}`, period: { from: "2026-01-01", to: "2026-12-31" }, generatedAt: "2026-12-01T00:00:00Z", series: items, rawRef: null, notes: [] });

const mcp: SourceConfig = { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } };

function collected(id: string, items: SnapshotSeries[], at: number): void {
  store.createSource({ name: `Name ${id}`, kind: "mcp", projects: ["alpha", "beta"], config: mcp, mode: "collect" }, id);
  const stored = collectStore.insertSnapshot(id, snapshot(items), at);
  collectStore.insertCollectionRun({ sourceId: id, startedAt: at, finishedAt: at + 1, status: "ok", snapshotId: stored.id, error: null, changes: null });
  store.recordSourceCollection(id, at, "ok");
}

function seed(at = Date.now() - HOUR): void {
  collected(
    "billing",
    [series("ai_cost", { project: "alpha" }, [month(9, 50), month(10, 60)]), series("ai_cost", { project: "beta" }, [month(9, 30), month(10, 40)]), series("vm_cost", {}, [month(9, 80), month(10, 100)]), series("tool_cost", {}, [month(10, 25)])],
    at,
  );
  collected("web", [series("orders", { project: "alpha" }, [month(10, 30)], "count"), series("orders", { project: "beta" }, [month(10, 10)], "count")], at - 50 * HOUR);
}

const allocationLayout = (): Layout => ({
  version: 1,
  pages: [
    {
      id: "costs",
      title: "Costs",
      sections: [
        {
          title: "Cost by project",
          widgets: [
            {
              type: "allocation",
              title: "Cost by project",
              direct: [{ label: "AI", metric: { sourceId: "billing", metric: "ai_cost" } }],
              shared: [{ label: "VM", metric: { sourceId: "billing", metric: "vm_cost" }, by: { sourceId: "web", metric: "orders" } }],
              general: [{ label: "Tool", metric: { sourceId: "billing", metric: "tool_cost" } }],
            },
          ],
        },
      ],
    },
  ],
});

describe("allocation widget over the API", () => {
  it("renders the allocation with rows, totals and lines, and is part of ops_dashboard output", async () => {
    seed();
    assert.equal((await put("/dashboard", { layout: allocationLayout() })).status, 200);
    const rendered = (await get("/dashboard/render?page=costs")).json as RenderResult;
    const widget = rendered.page.sections[0]?.widgets[0];
    const resolved = widget?.resolved as ResolvedAllocation;
    assert.equal(resolved.state, "ok");
    assert.equal(resolved.period?.label, "Nov 2026");
    assert.deepEqual(resolved.rows.map((row) => [row.projectId, row.direct, row.shared, row.total]), [["alpha", 60, 75, 135], ["beta", 40, 25, 65]]);
    assert.deepEqual(resolved.totals, { direct: 100, shared: 100, split: 200, general: 25, grand: 225 });
    assert.deepEqual(resolved.lines.map((line) => line.rule), ["added up from the series that carry a project", "split by orders", "not split"]);
  });

  it("warns about an allocation line whose source does not exist", async () => {
    seed();
    const layout = allocationLayout();
    const widget = layout.pages[0]?.sections[0]?.widgets[0];
    if (widget?.type === "allocation") widget.direct = [{ label: "X", metric: { sourceId: "ghost", metric: "m" } }];
    const saved = (await put("/dashboard", { layout })).json as { warnings: { path: string }[] };
    assert.deepEqual(saved.warnings.map((warning) => warning.path), ["pages[0].sections[0].widgets[0].direct[0].metric.sourceId"]);
    const rendered = (await get("/dashboard/render?page=costs")).json as RenderResult;
    assert.equal((rendered.page.sections[0]?.widgets[0]?.resolved as ResolvedAllocation).lines[0]?.status, "no-series");
  });

  it("puts one Cost by project widget in the default Overview when costs exist with and without a project", async () => {
    seed();
    const view = (await get("/dashboard")).json as { layout: Layout; source: string };
    assert.equal(view.source, "default");
    const sections = view.layout.pages[0]?.sections.map((section) => section.title);
    assert.ok(sections?.includes("Cost by project"));
    const widget = view.layout.pages[0]?.sections.find((section) => section.title === "Cost by project")?.widgets[0];
    assert.deepEqual(widget, {
      type: "allocation",
      title: "Cost by project",
      direct: [{ label: "AI cost", metric: { sourceId: "billing", metric: "ai_cost" } }],
      shared: [
        { label: "Tool cost", metric: { sourceId: "billing", metric: "tool_cost" }, by: "equal" },
        { label: "VM cost", metric: { sourceId: "billing", metric: "vm_cost" }, by: "equal" },
      ],
    });
    const rendered = (await get("/dashboard/render")).json as RenderResult;
    const allocation = rendered.page.sections.flatMap((section) => section.widgets).find((item) => item.type === "allocation");
    assert.equal((allocation?.resolved as ResolvedAllocation).state, "ok");
  });

  it("splits the untagged costs of a source linked to one project and keeps the tagged one direct", async () => {
    const at = Date.now() - HOUR;
    store.createSource({ name: "Cloud bill", kind: "mcp", projects: ["alpha"], config: mcp, mode: "collect" }, "cloud");
    const items = [
      series("cost", { service: "compute" }, [month(10, 50)]),
      series("cost", { service: "storage" }, [month(10, 30)]),
      series("cost", { service: "dns" }, [month(10, 20)]),
      series("cost", { service: "ai", project: "beta" }, [month(10, 8)]),
    ];
    const stored = collectStore.insertSnapshot("cloud", snapshot(items), at);
    collectStore.insertCollectionRun({ sourceId: "cloud", startedAt: at, finishedAt: at + 1, status: "ok", snapshotId: stored.id, error: null, changes: null });
    store.recordSourceCollection("cloud", at, "ok");
    const layout: Layout = {
      version: 1,
      pages: [{ id: "costs", title: "Costs", sections: [{ title: "S", widgets: [{ type: "allocation", title: "Cost by project", direct: [{ label: "Tagged", metric: { sourceId: "cloud", metric: "cost" } }], shared: [{ label: "Platform", metric: { sourceId: "cloud", metric: "cost" }, by: "equal" }], projects: ["alpha", "beta"] }] }] }],
    };
    await put("/dashboard", { layout });
    const resolved = (await get("/dashboard/render?page=costs")).json as RenderResult;
    const allocation = resolved.page.sections[0]?.widgets[0]?.resolved as ResolvedAllocation;
    assert.deepEqual(allocation.rows.map((row) => [row.projectId, row.direct, row.shared]), [["beta", 8, 50], ["alpha", 0, 50]]);
    assert.deepEqual(allocation.lines.map((line) => line.total), [8, 100]);
    assert.match(allocation.lines[0]?.note ?? "", /3 series without a project were left out/);
    await s1Request(web.base, "DELETE", "/ops/dashboard");
    const fresh = (await get("/dashboard")).json as { layout: Layout; source: string };
    assert.equal(fresh.source, "default");
    const widget = fresh.layout.pages[0]?.sections.find((section) => section.title === "Cost by project")?.widgets[0];
    assert.deepEqual(widget, { type: "allocation", title: "Cost by project", direct: [{ label: "Cost", metric: { sourceId: "cloud", metric: "cost" } }], shared: [{ label: "Cost", metric: { sourceId: "cloud", metric: "cost" }, by: "equal" }] });
  });

  it("adds no allocation to the default Overview without shared costs", async () => {
    collected("billing", [series("ai_cost", { project: "alpha" }, [month(10, 60)])], Date.now() - HOUR);
    const view = (await get("/dashboard")).json as { layout: Layout };
    assert.equal(view.layout.pages[0]?.sections.some((section) => section.title === "Cost by project"), false);
  });

  it("carries the allocation and the freshness in the briefing", async () => {
    seed();
    const body = (await get("/briefing")).json as Briefing;
    assert.equal(body.allocation?.title, "Cost by project");
    assert.equal(body.allocation?.period, "Nov 2026");
    assert.equal(body.allocation?.unit, "USD");
    assert.deepEqual(body.allocation?.rows.map((row) => row.name), ["Alpha", "Beta"]);
    assert.ok(body.allocation?.lines.length === 3);
    assert.equal(body.freshness?.sources.length, 1);
    assert.equal(typeof body.freshness?.newest, "number");
  });

  it("answers a briefing without allocation or freshness data when there is nothing to show", async () => {
    const body = (await get("/briefing")).json as Briefing;
    assert.equal(body.allocation, null);
    assert.deepEqual(body.freshness?.sources, []);
  });
});

describe("freshness of a page", () => {
  const agentConfig = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
    objective: "Watch",
    expectedOutcomes: [],
    projects: [],
    sources: [],
    model: null,
    limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
    audience: null,
    outputFormat: "markdown",
    stopConditions: [],
    schedule: null,
    instructions: "",
    permissions: { level: "read", consults: [] },
    ...extra,
  });

  const renderOf = async (page = "costs"): Promise<RenderResult> => (await get(`/dashboard/render?page=${page}`)).json as RenderResult;

  it("lists the sources the page uses with their collection time and status, newest and oldest", async () => {
    const at = Date.now() - HOUR;
    seed(at);
    await put("/dashboard", { layout: allocationLayout() });
    const { freshness } = await renderOf();
    assert.deepEqual(freshness.sources.map((source) => [source.id, source.name, source.status]).sort(), [["billing", "Name billing", "ok"], ["web", "Name web", "ok"]]);
    assert.equal(freshness.newest, at);
    assert.equal(freshness.oldest, at - 50 * HOUR);
    assert.deepEqual(freshness.period, { label: "Nov 2026", current: null });
  });

  it("uses the newest successful collection even when it changed nothing, and ignores a source that is gone", async () => {
    const at = Date.now() - 60 * HOUR;
    seed(at);
    collectStore.insertCollectionRun({ sourceId: "billing", startedAt: at + 50 * HOUR, finishedAt: at + 50 * HOUR + 1, status: "unchanged", snapshotId: null, error: null, changes: null });
    const layout = allocationLayout();
    const widget = layout.pages[0]?.sections[0]?.widgets[0];
    if (widget?.type === "allocation") widget.general = [{ label: "G", metric: { sourceId: "gone", metric: "m" } }];
    await put("/dashboard", { layout });
    const { freshness } = await renderOf();
    assert.equal(freshness.sources.find((source) => source.id === "billing")?.collectedAt, at + 50 * HOUR);
    assert.equal(freshness.sources.some((source) => source.id === "gone"), false);
  });

  it("is empty for a page that shows no collected number", async () => {
    await put("/dashboard", { layout: { version: 1, pages: [{ id: "notes", title: "Notes", sections: [{ title: "N", widgets: [{ type: "text", markdown: "hi" }] }] }] } });
    const { freshness } = await renderOf("notes");
    assert.deepEqual([freshness.sources, freshness.newest, freshness.oldest, freshness.period], [[], null, null, { label: null, current: null }]);
  });

  it("reports the open period as current and the most common headline period", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T10:00:00Z") });
    try {
      const open: SnapshotPoint = { from: "2026-12-01", to: "2026-12-15", value: 5, completeness: "partial" };
      collected("billing", [series("vm_cost", {}, [month(9, 80), month(10, 90), open]), series("tool_cost", {}, [month(9, 3), month(10, 4), { ...open, value: 1 }])], Date.now() - HOUR);
      await put("/dashboard", {
        layout: {
          version: 1,
          pages: [
            {
              id: "costs",
              title: "Costs",
              sections: [{ title: "S", widgets: [{ type: "kpi", label: "VM", metric: { sourceId: "billing", metric: "vm_cost" } }, { type: "kpi", label: "Tool", metric: { sourceId: "billing", metric: "tool_cost" } }] }],
            },
          ],
        },
      });
      assert.deepEqual((await renderOf()).freshness.period, { label: "Nov 2026", current: "Dec 2026" });
    } finally {
      mock.timers.reset();
    }
  });

  it("reports when the assistants last ran and when they run next", async () => {
    seed();
    await put("/dashboard", { layout: allocationLayout() });
    assert.deepEqual([(await renderOf()).freshness.lastAgentRunAt, (await renderOf()).freshness.nextAgentRunAt], [null, null]);
    store.createAgent("Weekly", agentConfig({ schedule: { kind: "interval", everyHours: 6 } }), "weekly", "active");
    runner.syncAgentRoutine("weekly");
    const ran = Date.now() - 3 * HOUR;
    store.createAgentRun({ agentId: "weekly", revision: 1, trigger: "manual", status: "completed", startedAt: ran });
    store.createAgentRun({ agentId: "weekly", revision: 1, trigger: "manual", status: "cancelled", startedAt: Date.now() });
    store.createAgentRun({ agentId: "weekly", revision: 1, trigger: "manual", status: "waiting", startedAt: Date.now() });
    const { freshness } = await renderOf();
    assert.equal(freshness.lastAgentRunAt, ran);
    assert.ok((freshness.nextAgentRunAt ?? 0) > Date.now());
  });
});
