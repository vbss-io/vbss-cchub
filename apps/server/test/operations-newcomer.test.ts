import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures, serverDir } from "./helpers.js";
import { s1Listen, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { Briefing } from "../src/operations/briefing.js";
import type { ResolvedAllocation } from "../src/operations/dashboard-allocation.js";
import type { RenderResult } from "../src/operations/dashboard.js";
import type { NeedsView } from "../src/operations/dashboard-needs.js";
import type { ResolvedValue } from "../src/operations/dashboard-series.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-newcomer-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const actions = await import("../src/operations/hub-actions.js");
const store = await import("../src/operations/store.js");
const runner = await import("../src/operations/runner.js");
const profile = await import("../src/operations/profile.js");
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
  app.use("/delegation/operations", operationsRouter());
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
  store.setTimezone("UTC");
});

interface RpcReply {
  id: number;
  result?: { content: { text: string }[]; isError: boolean };
}

function rpc(messages: Record<string, unknown>[]): Promise<RpcReply[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(serverDir, "src", "mcp.ts")], {
      cwd: serverDir,
      env: { ...process.env, HUB_URL: web.base, HUB_MCP_COLLECT_WAIT_MS: "15000" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.on("error", reject);
    child.on("close", () =>
      resolve(
        out
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as RpcReply)
          .sort((a, b) => a.id - b.id),
      ),
    );
    child.stdin.end(messages.map((message, index) => JSON.stringify({ jsonrpc: "2.0", id: index + 1, ...message })).join("\n") + "\n");
  });
}

interface Answer {
  text: string;
  isError: boolean;
}

async function tool(name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  const [reply] = await rpc([{ method: "tools/call", params: { name, arguments: args } }]);
  return { text: reply?.result?.content[0]?.text ?? "", isError: reply?.result?.isError ?? true };
}

async function json<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await tool(name, args);
  assert.equal(answer.isError, false, `${name}: ${answer.text}`);
  assert.ok(answer.text.length <= 45_000, `${name} answered ${answer.text.length} characters`);
  return JSON.parse(answer.text) as T;
}

const previousMonth = (): string => {
  const date = new Date();
  const month = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
  return month.toISOString().slice(0, 7);
};

describe("a newcomer builds an operation with the cchub tools only", () => {
  it("creates projects, a folder source with a metrics file, collects, reads the catalog, saves a layout, adds a limit and gets a breach in needs", async () => {
    const guide = await tool("ops_setup_guide");
    assert.match(guide.text, /^# CC Hub Operations setup guide[\s\S]*## Build an operation in 6 steps/);

    const alpha = await json<{ id: string; slug: string }>("ops_save_project", { name: "Alpha" });
    const beta = await json<{ id: string }>("ops_save_project", { name: "Beta" });

    const month = previousMonth();
    const folder = join(box.tmp, "numbers");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "costs.metrics.csv"),
      [
        "metric,value,from,unit,project,category",
        `hosting_cost,120,${month},USD,Alpha,`,
        `hosting_cost,80,${month},USD,beta,`,
        `ai_cost,60,${month},USD,alpha,`,
        `ai_cost,40,${month},USD,Beta,`,
        `domains,45,${month},USD,,renewals`,
        `work_tool,30,${month},USD,,`,
        `signups,15,${month},count,alpha,`,
      ].join("\n"),
    );

    const source = await json<{ id: string }>("ops_save_source", { name: "Cost files", mode: "collect", projects: [alpha.id, beta.id], config: { kind: "path", path: folder } });
    const tested = await json<{ state: string; check: { summary: string } }>("ops_source_test", { id: source.id });
    assert.equal(tested.state, "ready");
    assert.match(tested.check.summary, /1 table file/);

    const collected = await json<{ state: string; collection: { status: string; error: string | null } }>("ops_source_collect", { id: source.id });
    assert.equal(collected.state, "finished");
    assert.equal(collected.collection.status, "ok", collected.collection.error ?? "");
    const data = await json<{ snapshot: { seriesCount: number; notes: string[] } }>("ops_source_data", { id: source.id });
    assert.equal(data.snapshot.seriesCount, 7);
    assert.deepEqual(data.snapshot.notes, ["costs.metrics.csv: 7 rows, 7 series"]);

    const catalog = await json<{ projects: { id: string | null; sources: { sourceId: string; metrics: { metric: string; label: string; unit: string }[] }[] }[] }>("ops_dashboard_catalog", { sourceId: source.id });
    const metrics = catalog.projects.flatMap((project) => project.sources.flatMap((entry) => entry.metrics));
    assert.ok(metrics.some((metric) => metric.metric === "hosting_cost" && metric.label === "Hosting cost" && metric.unit === "USD"));
    assert.ok(metrics.some((metric) => metric.metric === "domains"));

    const layout = {
      version: 1,
      pages: [
        {
          id: "overview",
          title: "Overview",
          sections: [
            { title: "Needs you", widgets: [{ type: "needs", scope: "all" }] },
            { title: "Key numbers", columns: 2, widgets: [{ type: "kpi", label: "Sign-ups", metric: { sourceId: source.id, metric: "signups" } }, { type: "kpi", label: "Hosting", metric: { sourceId: source.id, metric: "hosting_cost", projectId: alpha.id } }] },
            {
              title: "Cost by project",
              widgets: [
                {
                  type: "allocation",
                  title: "Cost by project",
                  direct: [{ label: "AI usage", metric: { sourceId: source.id, metric: "ai_cost" } }],
                  shared: [{ label: "Domains", metric: { sourceId: source.id, metric: "domains" }, by: { sourceId: source.id, metric: "hosting_cost" } }],
                  general: [{ label: "Work tool", metric: { sourceId: source.id, metric: "work_tool" } }],
                },
              ],
            },
          ],
        },
      ],
    };
    const saved = await json<{ saved: boolean; source: string; pages: { id: string }[]; warnings: unknown[] }>("ops_save_dashboard", { layout, note: "Built by a session" });
    assert.deepEqual([saved.saved, saved.source, saved.pages.map((page) => page.id), saved.warnings], [true, "custom", ["overview"], []]);

    await json("ops_save_project", { id: alpha.id, keyMetrics: [{ sourceId: source.id, metric: "hosting_cost", label: "Hosting", limits: { max: 100 }, watch: { changePct: 50, direction: "up" } }] });

    const dashboard = await json<RenderResult>("ops_dashboard");
    const widgets = dashboard.page.sections.flatMap((section) => section.widgets);
    const needs = widgets.find((widget) => widget.type === "needs")?.resolved as NeedsView;
    const breach = needs.items.find((item) => item.kind === "breach");
    assert.ok(breach, JSON.stringify(needs.items));
    assert.match(breach.title, /Hosting/);
    assert.equal(breach.severity, "warning");
    assert.deepEqual([breach.link.kind, breach.link.id], ["project", alpha.id]);
    const kpis = widgets.filter((widget) => widget.type === "kpi").map((widget) => widget.resolved as ResolvedValue);
    assert.deepEqual(kpis.map((value) => value.value), [15, 120]);
    const allocation = widgets.find((widget) => widget.type === "allocation")?.resolved as ResolvedAllocation;
    assert.deepEqual(allocation.rows.map((row) => [row.name, row.direct, row.shared]), [["Alpha", 60, 27], ["Beta", 40, 18]]);
    assert.deepEqual(allocation.totals, { direct: 100, shared: 45, split: 145, general: 30, grand: 175 });
    assert.equal(dashboard.freshness.sources.length, 1);
    assert.equal(dashboard.freshness.sources[0]?.status, "ok");
    assert.equal(dashboard.freshness.lastAgentRunAt, null);

    const briefing = await json<Briefing>("ops_briefing");
    assert.equal(briefing.counts.breaches.warning, 1);
    assert.equal(briefing.allocation?.rows[0]?.name, "Alpha");
    assert.equal(briefing.freshness?.sources.length, 1);
    assert.ok(briefing.dashboard.some((kpi) => kpi.label === "Sign-ups" && kpi.value === 15));

    const versions = await json<{ versions: { id: string; note: string | null }[] }>("ops_dashboard_versions");
    assert.equal(versions.versions[0]?.note, "Built by a session");
    const reverted = await json<{ source: string }>("ops_dashboard_revert", { versionId: versions.versions[0]?.id });
    assert.equal(reverted.source, "custom");
  });
});

describe("a third-party MCP server with tools nobody knows about", () => {
  const orchard = join(fixtures, "operations", "orchard-mcp.mjs");

  it("is saved in tools-only mode, tested, attached to an agent and offered in its run prompt, and nothing is collected", async () => {
    const alpha = await json<{ id: string }>("ops_save_project", { name: "Alpha" });
    const source = await json<{ id: string; mode: string; config: { serverName: string } }>("ops_save_source", {
      name: "Orchard",
      mode: "investigation",
      projects: [alpha.id],
      config: { kind: "mcp", serverName: "orchard", command: process.execPath, args: [orchard], env: {}, envFile: null },
    });
    assert.equal(source.mode, "investigation");

    const tested = await json<{ state: string; check: { tools: string[] } }>("ops_source_test", { id: source.id });
    assert.equal(tested.state, "ready");
    assert.deepEqual([...tested.check.tools].sort(), ["count_trees", "list_harvests"]);

    const refused = await tool("ops_source_collect", { id: source.id });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /only mcp and folder sources in collect mode can be collected/);
    const data = await json<{ snapshot: unknown }>("ops_source_data", { id: source.id });
    assert.equal(data.snapshot, null);

    const agent = await json<{ id: string; config: AgentConfig }>("ops_save_agent", { name: "Counter", config: { objective: "Count the trees and say how many there are", projects: [alpha.id], sources: [source.id] } });
    const record = store.getAgent(agent.id);
    assert.ok(record);
    const plan = profile.planSources(record.config);
    assert.deepEqual(plan.sources.map((item) => item.id), [source.id]);
    assert.deepEqual(plan.serverSources, { orchard: source.id });
    const mcp = profile.buildMcpConfig(plan);
    assert.deepEqual(Object.keys(mcp.mcpServers), ["orchard"]);
    assert.deepEqual(mcp.unavailable, []);
    const prompt = runner.buildAgentPrompt(record, record.config, plan, Date.now(), [], { access: runner.promptAccess(plan) });
    assert.ok(prompt.includes(`- ${source.id} ("Orchard", mcp, investigation): MCP tools mcp__orchard__*`), prompt);
    assert.ok(prompt.includes("Count the trees and say how many there are"));

    const dashboard = await json<RenderResult>("ops_dashboard");
    assert.equal(dashboard.freshness.sources.length, 0);
  });

  it("accepts a remote server through a stdio bridge command with its URL as an argument", async () => {
    const saved = await json<{ id: string; config: { command: string; args: string[] } }>("ops_save_source", {
      name: "Remote",
      mode: "investigation",
      config: { kind: "mcp", serverName: "remote-one", command: "npx", args: ["-y", "mcp-remote", "https://example.com/mcp"], env: {}, envFile: null },
    });
    assert.deepEqual(saved.config.args, ["-y", "mcp-remote", "https://example.com/mcp"]);
    const refusedSecret = await tool("ops_save_source", { name: "Leaky", mode: "investigation", config: { kind: "mcp", serverName: "leaky", command: "npx", args: ["-y", "mcp-remote", "https://user:hunter2pass@example.com/mcp"], env: {}, envFile: null } });
    assert.equal(refusedSecret.isError, true);
  });
});
