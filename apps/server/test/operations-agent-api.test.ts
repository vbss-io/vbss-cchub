import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { AgentConfig, AgentRunRecord, NotificationRecord, ProposalRecord, SourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-agent-api-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collect = await import("../src/operations/collect-store.js");
const collab = await import("../src/operations/collab-store.js");
const actions = await import("../src/operations/hub-actions.js");
const decisions = await import("../src/operations/decision-store.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const API = "/ops/agent-api";
let web: S1Listening;
const shown: { title: string; body: string }[] = [];
let toastStatus = { supported: true, appId: "test", toastsEnabled: true as boolean | null, appEnabled: true as boolean | null, registered: true, error: null };
let showResult: { ok: boolean; via: "windows-toast" | null; reason: string | null } | Error = { ok: true, via: "windows-toast", reason: null };

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the alpha numbers and keep a short role summary for other agents to read",
  expectedOutcomes: [],
  projects: ["alpha"],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  ...extra,
});

const mcpSource = (name: string, projects: string[]): string =>
  store.createSource({ name, kind: "mcp", projects, config: { kind: "mcp", serverName: name.toLowerCase(), command: "node", args: ["x.js"], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } as SourceConfig, mode: "collect" }).id;

function analyzing(agentId: string, extra: { trigger?: AgentRunRecord["trigger"]; investigationId?: string | null } = {}): { run: AgentRunRecord; token: string } {
  const agent = store.getAgent(agentId);
  const run = store.createAgentRun({ agentId, revision: agent?.currentRevision ?? 1, trigger: extra.trigger ?? "manual", status: "analyzing", investigationId: extra.investigationId ?? null });
  return { run, token: token.issueRunToken(run.id) };
}

const call = (method: string, path: string, runToken: string | null, body?: unknown, headers: Record<string, string> = {}) =>
  s1Request(web.base, method, `${API}${path}`, body, runToken === null ? headers : { "X-Ops-Run-Token": runToken, ...headers });

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => toastStatus,
    show: async (title, body) => {
      if (showResult instanceof Error) throw showResult;
      shown.push({ title, body });
      return showResult;
    },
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
  db.exec(
    `DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_sources; DELETE FROM ops_projects; DELETE FROM ops_settings; DELETE FROM ops_decisions; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_investigations; DELETE FROM ops_messages; DELETE FROM ops_queue; DELETE FROM ops_notifications; DELETE FROM ops_proposals;`,
  );
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
  shown.length = 0;
  toastStatus = { supported: true, appId: "test", toastsEnabled: true, appEnabled: true, registered: true, error: null };
  showResult = { ok: true, via: "windows-toast", reason: null };
});

describe("run token", () => {
  it("is random per run, stored only as a sha256 hash and valid only while the run is analyzing", async () => {
    const agent = store.createAgent("Reader", config());
    const first = analyzing(agent.id);
    const second = analyzing(agent.id);
    assert.notEqual(first.token, second.token);
    assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
    const row = db.prepare(`SELECT token_hash FROM ops_agent_runs WHERE id = ?`).get(first.run.id) as { token_hash: string };
    assert.equal(row.token_hash, token.hashRunToken(first.token));
    assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ops_agent_runs`).all()).includes(first.token));
    assert.equal((await call("GET", "/agents", first.token)).status, 200);
    store.updateAgentRun(first.run.id, { status: "completed" });
    assert.equal((await call("GET", "/agents", first.token)).status, 401);
    token.revokeRunToken(second.run.id);
    assert.equal((await call("GET", "/agents", second.token)).status, 401);
  });

  it("rejects missing, malformed and unknown tokens and ignores the Origin header", async () => {
    const agent = store.createAgent("Reader", config());
    const { token: valid } = analyzing(agent.id);
    assert.equal((await call("GET", "/agents", null)).status, 401);
    assert.equal((await call("GET", "/agents", "short")).status, 401);
    assert.equal((await call("GET", "/agents", "A".repeat(43))).status, 401);
    assert.equal((await s1Request(web.base, "GET", `${API}/agents?token=${valid}`)).status, 401);
    assert.equal((await call("GET", "/agents", null, undefined, { Origin: "http://127.0.0.1:1420" })).status, 401);
    assert.equal((await call("GET", "/agents", valid, undefined, { Origin: "https://elsewhere.example" })).status, 200);
    assert.equal((await call("GET", "/nope", valid)).status, 404);
    assert.equal(token.runOfToken(undefined), null);
  });

  it("is never accepted by the normal Operations routes", async () => {
    const agent = store.createAgent("Reader", config());
    const { token: valid } = analyzing(agent.id);
    const ui = await s1Request(web.base, "GET", "/ops/agents", undefined, { "X-Ops-Run-Token": valid });
    assert.equal(ui.status, 403);
    assert.match(ui.text, /only accepted by the agent api/);
    assert.equal((await s1Request(web.base, "GET", "/ops/agents")).status, 200);
  });
});

describe("read endpoints", () => {
  it("scope projects, overviews and snapshots to the agent's projects and sources", async () => {
    const own = mcpSource("Own", ["alpha"]);
    const other = mcpSource("Other", ["alpha"]);
    for (const sourceId of [own, other]) {
      collect.insertSnapshot(sourceId, { contractVersion: 1, generatedAt: "2026-11-01T00:00:00Z", rawRef: null, revision: `r-${sourceId}`, period: { from: "2026-10-01", to: "2026-10-31" }, series: [{ metric: "visits", unit: "count", dimensions: {}, points: [{ from: "2026-10-01", to: "2026-10-31", value: 7, completeness: "complete" }] }, { metric: "sales", unit: "count", dimensions: {}, points: [] }], notes: [] }, Date.now());
    }
    const agent = store.createAgent("Reader", config({ sources: [own] }));
    const { token: valid } = analyzing(agent.id);
    const projects = await call("GET", "/projects", valid);
    assert.deepEqual((projects.json as { projects: unknown[] }).projects, [{ id: "alpha", slug: "alpha", name: "Alpha", sourceIds: [own] }]);
    const detail = await call("GET", "/projects/alpha/overview", valid);
    assert.equal(detail.status, 200);
    const body = detail.json as { project: { id: string }; sources: { id: string }[]; metrics: { sourceId: string }[]; shared: { sourceId: string; metrics: { metric: string; completeDelta: { kind: string } }[] }[]; snapshots: { sourceId: string; seriesCount: number; series?: unknown }[] };
    assert.equal(body.project.id, "alpha");
    assert.deepEqual(body.sources.map((source) => source.id), [own]);
    assert.ok(body.metrics.every((metric) => metric.sourceId === own));
    assert.deepEqual(body.shared.map((group) => group.sourceId), [own]);
    assert.deepEqual(body.shared[0]?.metrics.map((metric) => metric.metric), ["visits", "sales"]);
    assert.equal(body.shared[0]?.metrics[0]?.completeDelta.kind, "unknown");
    assert.deepEqual(body.snapshots.map((snapshot) => [snapshot.sourceId, snapshot.seriesCount, snapshot.series]), [[own, 2, undefined]]);
    assert.equal((await call("GET", "/projects/beta/overview", valid)).status, 403);
    const snapshots = await call("GET", `/snapshots?metric=visits`, valid);
    const rows = snapshots.json as { sources: { sourceId: string }[]; series: { sourceId: string; metric: string }[] };
    assert.deepEqual(rows.sources.map((row) => row.sourceId), [own]);
    assert.deepEqual(rows.series.map((series) => [series.sourceId, series.metric]), [[own, "visits"]]);
    assert.equal((await call("GET", `/snapshots?sourceId=${own}&limit=1`, valid)).status, 200);
    assert.equal((await call("GET", `/snapshots?sourceId=${other}`, valid)).status, 403);
    assert.equal((await call("GET", `/snapshots?limit=0`, valid)).status, 400);
  });

  it("lists agents with a role summary and shows reports only of itself and consulted agents", async () => {
    const helper = store.createAgent("Helper", config());
    const stranger = store.createAgent("Stranger", config({ projects: ["beta"] }));
    const agent = store.createAgent("Chief", config({ permissions: { level: "read", consults: [helper.id] } }));
    const { token: valid } = analyzing(agent.id);
    const agents = ((await call("GET", "/agents", valid)).json as { agents: { id: string; name: string; role?: string; projects?: string[]; state?: string; self: boolean; consultable: boolean }[] }).agents;
    assert.deepEqual(
      agents.map((item) => [item.id, item.self, item.consultable]).sort(),
      [
        [agent.id, true, false],
        [helper.id, false, true],
        [stranger.id, false, false],
      ].sort(),
    );
    for (const visible of agents.filter((item) => item.id !== stranger.id)) {
      assert.ok((visible.role ?? "").length > 0, visible.id);
      assert.deepEqual(visible.projects, ["alpha"]);
    }
    assert.deepEqual(agents.find((item) => item.id === stranger.id), { id: stranger.id, name: "Stranger", self: false, consultable: false });
    assert.doesNotMatch(JSON.stringify(agents), /beta/);
    store.createReport({ agentId: helper.id, title: "Helper weekly", body: "helper body" });
    store.createReport({ agentId: stranger.id, title: "Stranger weekly", body: "secret body" });
    const latest = (await call("GET", `/reports/latest?agentId=${helper.id}`, valid)).json as { reports: { title: string }[] };
    assert.deepEqual(latest.reports.map((report) => report.title), ["Helper weekly"]);
    assert.equal((await call("GET", `/reports/latest?agentId=${stranger.id}`, valid)).status, 403);
    const all = (await call("GET", `/reports/latest?limit=5&projectId=alpha`, valid)).json as { reports: { title: string }[] };
    assert.deepEqual(all.reports.map((report) => report.title), ["Helper weekly"]);
    assert.equal((await call("GET", `/reports/latest?projectId=beta`, valid)).status, 403);
  });

  it("returns decisions of visible agents or of the agent's projects", async () => {
    const stranger = store.createAgent("Stranger", config({ projects: ["beta"] }));
    const agent = store.createAgent("Reader", config());
    const run = analyzing(agent.id);
    actions.createAgentDecision({ agentId: stranger.id, runId: "r1", question: "Beta only?", options: [], projects: ["beta"], owner: null, due: null });
    actions.createAgentDecision({ agentId: stranger.id, runId: "r2", question: "Alpha too?", options: [], projects: ["alpha"], owner: null, due: null });
    const visible = (await call("GET", "/decisions?status=open", run.token)).json as { decisions: { question: string }[] };
    assert.deepEqual(visible.decisions.map((decision) => decision.question), ["Alpha too?"]);
    assert.equal((await call("GET", "/decisions?status=nope", run.token)).status, 400);
  });
});

describe("hub actions", () => {
  it("are refused for read-level agents", async () => {
    const agent = store.createAgent("Reader", config());
    const { token: valid } = analyzing(agent.id);
    for (const [path, body] of [
      ["/decisions", { question: "Renew?", options: ["yes"], projects: ["alpha"] }],
      ["/notify", { title: "Hi", body: "there" }],
      ["/investigations", { question: "Why?", agents: ["x"] }],
      ["/proposals", { workspace: "pilot", title: "T", prompt: "P" }],
    ] as const) {
      const res = await call("POST", path, valid, body);
      assert.equal(res.status, 403, path);
      assert.match(res.text, /hub-actions/);
    }
    assert.equal(decisions.listDecisions().length, 0);
    assert.equal(actions.listNotifications().length, 0);
    assert.equal(actions.listProposals().length, 0);
  });

  it("create decisions inside the agent's projects, cap them per run and link them to the run report", async () => {
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [] } }));
    const { run, token: valid } = analyzing(agent.id);
    assert.equal((await call("POST", "/decisions", valid, { question: "Beta?", options: [], projects: ["beta"] })).status, 403);
    assert.equal((await call("POST", "/decisions", valid, { question: "?!", options: [], projects: ["alpha"] })).status, 400);
    assert.equal((await call("POST", "/decisions", valid, { question: "Q", options: Array.from({ length: 11 }, (_, i) => `o${i}`), projects: [] })).status, 400);
    const created = await call("POST", "/decisions", valid, { question: "Renew the plan?", options: ["yes", "no"], projects: ["alpha"], owner: "ana", due: "2026-12-01" });
    assert.equal(created.status, 201);
    const createdBody = created.json as { id: string; outcome: string };
    assert.equal(createdBody.outcome, "created");
    const decision = decisions.getDecision(createdBody.id) as { id: string; reportId: string; owner: string; projects: string[] };
    assert.equal(decision.reportId, run.id);
    assert.equal(decision.owner, "ana");
    assert.deepEqual(decision.projects, ["alpha"]);
    for (let index = 1; index < 5; index += 1) assert.equal((await call("POST", "/decisions", valid, { question: `Other ${index}?`, options: [], projects: [] })).status, 201);
    const capped = await call("POST", "/decisions", valid, { question: "Sixth?", options: [], projects: [] });
    assert.equal(capped.status, 429);
    assert.equal(actions.relinkRunDecisions(run.id, "report-1"), 5);
    assert.equal(decisions.getDecision(decision.id)?.reportId, "report-1");
  });

  it("notify stores an inbox item and sends a desktop toast only when the settings allow it", async () => {
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [] } }));
    const { run, token: valid } = analyzing(agent.id);
    assert.equal((await call("POST", "/notify", valid, { title: "Costs", body: "Up", severity: "loud" })).status, 400);
    const sent = await call("POST", "/notify", valid, { title: "Costs up", body: "Spend grew 20%", severity: "warning" });
    assert.equal(sent.status, 201);
    const first = sent.json as NotificationRecord;
    assert.equal(first.severity, "warning");
    assert.equal(first.runId, run.id);
    const delivered = await s2Until(() => (actions.getNotification(first.id)?.desktop === "sent" ? actions.getNotification(first.id) : null), 5000);
    assert.equal(delivered.desktopReason, null);
    assert.deepEqual(shown, [{ title: "Costs up", body: "Spend grew 20%" }]);
    toastStatus = { ...toastStatus, toastsEnabled: false };
    const quiet = (await call("POST", "/notify", valid, { title: "Quiet", body: "No toast" })).json as NotificationRecord;
    const skipped = await s2Until(() => (actions.getNotification(quiet.id)?.desktop === "skipped" ? actions.getNotification(quiet.id) : null), 5000);
    assert.equal(quiet.severity, "info");
    assert.match(skipped.desktopReason ?? "", /turned off/);
    assert.equal(shown.length, 1);
    toastStatus = { ...toastStatus, toastsEnabled: true };
    showResult = new Error("toast exploded");
    const broken = (await call("POST", "/notify", valid, { title: "Broken", body: "toast" })).json as NotificationRecord;
    const failed = await s2Until(() => (actions.getNotification(broken.id)?.desktop === "failed" ? actions.getNotification(broken.id) : null), 5000);
    assert.equal(failed.desktopReason, "toast exploded");
    assert.equal((await call("POST", "/notify", valid, { title: "Fourth", body: "capped" })).status, 429);
    const inbox = await s1Request(web.base, "GET", "/ops/notifications?unread=1");
    assert.deepEqual((inbox.json as NotificationRecord[]).map((item) => item.title), ["Broken", "Quiet", "Costs up"]);
    const read = await s1Request(web.base, "POST", `/ops/notifications/${first.id}/read`);
    assert.notEqual((read.json as NotificationRecord).readAt, null);
    assert.equal(((await s1Request(web.base, "GET", "/ops/notifications?unread=1")).json as NotificationRecord[]).length, 2);
    assert.equal((await s1Request(web.base, "POST", `/ops/notifications/missing/read`)).status, 404);
  });

  it("maps desktop status to the reason a toast was skipped", () => {
    const base = { supported: true, appId: "x", toastsEnabled: true, appEnabled: true, registered: true, error: null };
    assert.equal(actions.desktopBlock(base), null);
    assert.match(actions.desktopBlock({ ...base, supported: false }) ?? "", /not supported/);
    assert.match(actions.desktopBlock({ ...base, appEnabled: false }) ?? "", /hub app/);
  });

  it("records a failed toast result with its reason", async () => {
    showResult = { ok: false, via: null, reason: "no shell" };
    const { record, delivery } = actions.createNotification({ agentId: "a", runId: null, title: "T", body: "B", severity: "critical" });
    assert.equal(record.desktop, "pending");
    const done = await delivery;
    assert.equal(done.desktop, "failed");
    assert.equal(done.desktopReason, "no shell");
  });
});

describe("proposals", () => {
  it("are created by hub-actions agents for a known workspace and capped per run", async () => {
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [] } }));
    const { run, token: valid } = analyzing(agent.id);
    assert.equal((await call("POST", "/proposals", valid, { workspace: "ghost", title: "T", prompt: "P" })).status, 400);
    assert.equal((await call("POST", "/proposals", valid, { workspace: "pilot", repo: "ghost", title: "T", prompt: "P" })).status, 400);
    const created = await call("POST", "/proposals", valid, { workspace: "pilot", repo: "REPO-A", title: "Fix the report", prompt: "Fix it" });
    assert.equal(created.status, 201);
    const proposal = created.json as ProposalRecord;
    assert.equal(proposal.status, "pending");
    assert.equal(proposal.repo, "repo-a");
    assert.equal(proposal.runId, run.id);
    assert.equal(proposal.taskId, null);
    for (let index = 0; index < 2; index += 1) assert.equal((await call("POST", "/proposals", valid, { workspace: "pilot", title: `T${index}`, prompt: "P" })).status, 201);
    assert.equal((await call("POST", "/proposals", valid, { workspace: "pilot", title: "T4", prompt: "P" })).status, 429);
    assert.equal(((await s1Request(web.base, "GET", "/ops/proposals?status=pending")).json as ProposalRecord[]).length, 3);
    assert.equal((await s1Request(web.base, "GET", "/ops/proposals?status=nope")).status, 400);
  });

  it("are never approved without a human and approval starts a normal delegated task", async () => {
    const pending = actions.createProposal({ agentId: "chief", runId: null, workspace: "pilot", repo: null, title: "Tidy the notes", prompt: "Tidy the notes folder" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(actions.getProposal(pending.id)?.status, "pending");
    assert.equal(delegation.listTasks({ limit: 50 }).length, 0);
    const approved = await s1Request(web.base, "POST", `/ops/proposals/${pending.id}/approve`, {});
    assert.equal(approved.status, 200);
    const record = approved.json as ProposalRecord;
    assert.equal(record.status, "approved");
    assert.notEqual(record.taskId, null);
    const task = delegation.getTask(record.taskId as string);
    assert.equal(task?.createdBy, `ops-proposal:${pending.id}`);
    assert.equal(task?.workspace, "pilot");
    assert.equal(task?.isolation, "shared");
    assert.equal((await s1Request(web.base, "POST", `/ops/proposals/${pending.id}/approve`, {})).status, 409);
    assert.equal((await s1Request(web.base, "POST", `/ops/proposals/${pending.id}/reject`, {})).status, 409);
    assert.equal((await s1Request(web.base, "GET", `/ops/proposals/${pending.id}`)).status, 200);
    assert.equal((await s1Request(web.base, "GET", `/ops/proposals/missing`)).status, 404);
    await s2Until(() => (delegation.getTask(record.taskId as string)?.status !== "running" ? true : null), 10_000);
  });

  it("requests a worktree when a repo is given and stays pending when it cannot be created", async () => {
    const pending = actions.createProposal({ agentId: "chief", runId: null, workspace: "pilot", repo: null, title: "Repo task", prompt: "Do it" });
    const res = await s1Request(web.base, "POST", `/ops/proposals/${pending.id}/approve`, { repo: "repo-a" });
    assert.ok(res.status >= 400, res.text);
    assert.equal(actions.getProposal(pending.id)?.status, "pending");
    assert.equal((await s1Request(web.base, "POST", `/ops/proposals/${pending.id}/approve`, { repo: "" })).status, 400);
    const rejected = await s1Request(web.base, "POST", `/ops/proposals/${pending.id}/reject`, {});
    assert.equal((rejected.json as ProposalRecord).status, "rejected");
    assert.notEqual((rejected.json as ProposalRecord).decidedAt, null);
    assert.equal((await s1Request(web.base, "POST", `/ops/proposals/missing/reject`, {})).status, 404);
  });
});

describe("permissions read on every call", () => {
  it("applies the agent's current level and consults instead of the run's revision", async () => {
    const helper = store.createAgent("Helper", config());
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [helper.id] } }));
    const { token: valid } = analyzing(agent.id);
    assert.equal((await call("POST", "/notify", valid, { title: "Before", body: "allowed" })).status, 201);
    store.updateAgent(agent.id, { config: config({ permissions: { level: "read", consults: [] } }) });
    assert.equal(store.getAgent(agent.id)?.currentRevision, 2);
    const refused = await call("POST", "/notify", valid, { title: "After", body: "refused" });
    assert.equal(refused.status, 403);
    assert.match(refused.text, /hub-actions/);
    assert.equal((await call("POST", "/ask", valid, { agentId: helper.id, question: "Still?" })).status, 403);
    const agents = ((await call("GET", "/agents", valid)).json as { agents: { id: string; consultable: boolean; role?: string }[] }).agents;
    assert.deepEqual(agents.find((item) => item.id === helper.id), { id: helper.id, name: "Helper", self: false, consultable: false });
    assert.equal((await call("GET", `/reports/latest?agentId=${helper.id}`, valid)).status, 403);
    store.setAgentState(agent.id, "archived");
    assert.equal((await call("GET", "/agents", valid)).status, 200);
    db.prepare(`DELETE FROM ops_agents WHERE id = ?`).run(agent.id);
    assert.equal((await call("GET", "/agents", valid)).status, 401);
  });

  it("keeps request runs read-only even for a hub-actions agent", async () => {
    const asker = store.createAgent("Asker", config());
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [asker.id] } }));
    const { token: valid } = analyzing(agent.id, { trigger: "request" });
    for (const [path, body] of [
      ["/decisions", { question: "Renew?", options: ["yes"], projects: ["alpha"] }],
      ["/notify", { title: "Hi", body: "there" }],
      ["/investigations", { question: "Why?", agents: [asker.id] }],
      ["/proposals", { workspace: "pilot", title: "T", prompt: "P" }],
    ] as const) {
      const res = await call("POST", path, valid, body);
      assert.equal(res.status, 403, path);
      assert.match(res.text, /answers another agent/);
    }
    assert.equal((await call("GET", "/agents", valid)).status, 200);
    assert.equal((await call("GET", "/projects", valid)).status, 200);
    assert.equal(decisions.listDecisions().length, 0);
    assert.equal(actions.listNotifications().length, 0);
    assert.equal(actions.listProposals().length, 0);
    assert.equal(collab.listOpenInvestigations().length, 0);
  });
});

describe("daily notification cap", () => {
  it("allows at most 10 notifications per agent per local day across runs", async () => {
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [] } }));
    const other = store.createAgent("Other", config({ permissions: { level: "hub-actions", consults: [] } }));
    const yesterday = new Date();
    yesterday.setHours(0, 0, 0, 0);
    await actions.createNotification({ agentId: agent.id, runId: "old", title: "Yesterday", body: "b", severity: "info", now: yesterday.getTime() - 1 }).delivery;
    await actions.createNotification({ agentId: agent.id, runId: null, reportId: "r1", offBudget: true, title: "Report not published to git: X", body: "b", severity: "warning", now: yesterday.getTime() + 1000 }).delivery;
    for (let index = 0; index < 3; index += 1) {
      const { token: valid } = analyzing(agent.id);
      for (let sent = 0; sent < 3; sent += 1) assert.equal((await call("POST", "/notify", valid, { title: `N${index}-${sent}`, body: "b" })).status, 201);
    }
    const tenth = analyzing(agent.id);
    assert.equal((await call("POST", "/notify", tenth.token, { title: "Tenth", body: "b" })).status, 201);
    const eleventh = await call("POST", "/notify", tenth.token, { title: "Eleventh", body: "b" });
    assert.equal(eleventh.status, 429);
    assert.match(eleventh.text, /already sent 10 notifications today/);
    assert.equal((await call("POST", "/notify", analyzing(agent.id).token, { title: "Fresh run", body: "b" })).status, 429);
    assert.equal((await call("POST", "/notify", analyzing(other.id).token, { title: "Other agent", body: "b" })).status, 201);
    assert.equal(actions.countAgentNotificationsSince(agent.id, yesterday.getTime()), 10);
    await s2Until(() => (actions.listNotifications({ limit: 50 }).every((item) => item.desktop !== "pending") ? true : null), 5000);
  });
});

describe("ask and investigations", () => {
  it("records a request only for consulted, runnable agents and keeps the investigation limits", async () => {
    const helper = store.createAgent("Helper", config());
    const second = store.createAgent("Second", config());
    const third = store.createAgent("Third", config());
    const paused = store.createAgent("Paused", config());
    store.setAgentState(paused.id, "paused");
    const agent = store.createAgent("Chief", config({ permissions: { level: "read", consults: [helper.id, second.id, third.id, paused.id] } }));
    const { run, token: valid } = analyzing(agent.id);
    assert.equal((await call("POST", "/ask", valid, { agentId: "stranger", question: "Q?" })).status, 403);
    assert.equal((await call("POST", "/ask", valid, { agentId: paused.id, question: "Q?" })).status, 409);
    assert.equal((await call("POST", "/ask", valid, { agentId: helper.id, question: "Q?", projectId: "ghost" })).status, 403);
    const outside = await call("POST", "/ask", valid, { agentId: helper.id, question: "Q?", projectId: "beta" });
    assert.equal(outside.status, 403);
    assert.match((outside.json as { error: string }).error, /project "beta" is not one of this agent.s projects/);
    assert.equal(collab.listOpenInvestigations().length, 0);
    assert.equal((await call("POST", "/ask", valid, { agentId: helper.id, question: "Q?", projectId: "" })).status, 400);
    const asked = await call("POST", "/ask", valid, { agentId: helper.id, question: "How many visits?", projectId: "alpha" });
    assert.equal(asked.status, 202);
    const result = asked.json as { requestId: string; investigationId: string; status: string };
    assert.equal(result.status, "queued");
    const investigation = collab.getInvestigation(result.investigationId);
    assert.equal(investigation?.rootRunId, run.id);
    assert.equal(investigation?.requests, 1);
    assert.equal(investigation?.depth, 1);
    assert.equal(store.getAgentRun(run.id)?.investigationId, result.investigationId);
    assert.equal(collab.getMessage(result.requestId)?.status, "pending");
    assert.equal(collab.getMessage(result.requestId)?.projectId, "alpha");
    assert.equal((await call("POST", "/ask", valid, { agentId: helper.id, question: "Again?" })).status, 409);
    assert.equal((await call("POST", "/ask", valid, { agentId: second.id, question: "Second?" })).status, 202);
    const third3 = await call("POST", "/ask", valid, { agentId: third.id, question: "Third?" });
    assert.equal(third3.status, 409);
    assert.match(third3.text, /already has 2 requests/);
    assert.equal((await call("POST", "/investigations", valid, { question: "Q", agents: [third.id] })).status, 403);
  });

  it("refuses asks from answer runs, beyond the depth limit, on closed investigations and while paused", async () => {
    const helper = store.createAgent("Helper", config());
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [helper.id] } }));
    const continuation = analyzing(agent.id, { trigger: "answers" });
    assert.equal((await call("POST", "/ask", continuation.token, { agentId: helper.id, question: "Q?" })).status, 409);
    const deep = analyzing(agent.id, { trigger: "request" });
    const investigation = collab.createInvestigation({ rootRunId: "root", agentId: "root-agent", question: "Root?" });
    store.setRunInvestigation(deep.run.id, investigation.id);
    collab.updateQueueItem(collab.enqueue({ investigationId: investigation.id, kind: "request", agentId: agent.id, answersMessageId: null, depth: 2 }).id, { status: "started", runId: deep.run.id });
    const tooDeep = await call("POST", "/ask", deep.token, { agentId: helper.id, question: "Deeper?" });
    assert.equal(tooDeep.status, 409);
    assert.match(tooDeep.text, /maximum depth/);
    const closed = analyzing(agent.id);
    const done = collab.createInvestigation({ rootRunId: closed.run.id, agentId: agent.id, question: "Done?" });
    collab.closeInvestigation(done.id, "answered", null);
    store.setRunInvestigation(closed.run.id, done.id);
    assert.equal((await call("POST", "/ask", closed.token, { agentId: helper.id, question: "More?" })).status, 409);
    assert.equal((await call("POST", "/investigations", closed.token, { question: "More?", agents: [helper.id] })).status, 409);
    const fresh = analyzing(agent.id);
    store.setPaused(true);
    assert.equal((await call("POST", "/ask", fresh.token, { agentId: helper.id, question: "Paused?" })).status, 409);
    store.setPaused(false);
  });

  it("opens an investigation with up to two consulted agents", async () => {
    const helper = store.createAgent("Helper", config());
    const second = store.createAgent("Second", config());
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [helper.id, second.id] } }));
    const { run, token: valid } = analyzing(agent.id);
    assert.equal((await call("POST", "/investigations", valid, { question: "Why?", agents: [] })).status, 400);
    assert.equal((await call("POST", "/investigations", valid, { question: "Why?", agents: [helper.id, second.id, "x"] })).status, 400);
    const opened = await call("POST", "/investigations", valid, { question: "Why did visits drop?", agents: [helper.id, second.id, helper.id] });
    assert.equal(opened.status, 202);
    const result = opened.json as { investigationId: string; requestIds: string[] };
    assert.equal(result.requestIds.length, 2);
    const investigation = collab.getInvestigation(result.investigationId);
    assert.equal(investigation?.question, "Why did visits drop?");
    assert.equal(investigation?.requests, 2);
    assert.equal(store.getAgentRun(run.id)?.investigationId, result.investigationId);
    assert.equal((await call("POST", "/investigations", valid, { question: "Again?", agents: [helper.id] })).status, 409);
    const detail = await s1Request(web.base, "GET", `/ops/investigations/${result.investigationId}`);
    assert.deepEqual((detail.json as { messages: { toAgent: string }[] }).messages.map((message) => message.toAgent), [helper.id, second.id]);
    assert.equal((await s1Request(web.base, "GET", `/ops/investigations/missing`)).status, 404);
    const listed = (await s1Request(web.base, "GET", `/ops/investigations?status=open&agentId=${helper.id}`)).json as { id: string }[];
    assert.deepEqual(listed.map((item) => item.id), [result.investigationId]);
    assert.equal((await s1Request(web.base, "GET", `/ops/investigations?status=nope`)).status, 400);
    const message = await call("POST", "/notify", valid, { title: "In investigation", body: "noted" });
    assert.equal(message.status, 201);
    const kinds = collab.listMessages(result.investigationId).map((item) => item.kind);
    assert.deepEqual(kinds, ["request", "request", "notify"]);
  });
});

describe("unmatched series", () => {
  it("lists the series of the agent's own sources that belong to no project, and none of other sources", async () => {
    const own = mcpSource("OwnU", ["alpha"]);
    const other = mcpSource("OtherU", ["alpha"]);
    const series = (metric: string, project: string) => ({ metric, unit: "count", dimensions: { project } as Record<string, string>, points: [{ from: "2026-10-01", to: "2026-10-31", value: 3, completeness: "complete" as const }] });
    for (const sourceId of [own, other]) {
      collect.insertSnapshot(sourceId, { contractVersion: 1, generatedAt: "2026-11-01T00:00:00Z", rawRef: null, revision: `u-${sourceId}`, period: { from: "2026-10-01", to: "2026-10-31" }, series: [series("ghosted", "ghost"), series("matched", "alpha")], notes: [] }, Date.now());
    }
    const agent = store.createAgent("Reader", config({ sources: [own] }));
    const { token: valid } = analyzing(agent.id);
    const res = await call("GET", "/unmatched", valid);
    assert.equal(res.status, 200, res.text);
    const rows = (res.json as { unmatched: { sourceId: string; project: string | null; sourceState: string; metric: { metric: string } }[] }).unmatched;
    assert.deepEqual(rows.map((row) => [row.sourceId, row.project, row.metric.metric]), [[own, "ghost", "ghosted"]]);
    assert.equal(rows[0]?.sourceState, "not-configured");
    assert.equal((await call("GET", "/unmatched", null)).status, 401);
  });
});
