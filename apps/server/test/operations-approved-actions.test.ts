import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, DecisionRecord, NotificationRecord, NotifySeverity, RunTrigger } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-approved-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const validation = await import("../src/operations/validation.js");
const decisions = await import("../src/operations/decision-store.js");
const actions = await import("../src/operations/hub-actions.js");
const profile = await import("../src/operations/profile.js");
const runner = await import("../src/operations/runner.js");
const hubTools = await import("../src/operations/hub-tools.js");
const approved = await import("../src/operations/approved-actions.js");
const setupGuide = await import("../src/operations/setup-guide.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const hubPath = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "ops-hub-mcp.mjs");
const opsHub = (await import(pathToFileURL(hubPath).href)) as { TOOLS: { name: string }[]; toolsFor(level: string): { name: string }[] };

const DAY = 86_400_000;
const APPROVED = ["ops_decision_resolve", "ops_decision_outcome", "ops_alerts_mark_read"];
let web: S1Listening;

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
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
  db.exec(`DELETE FROM ops_decisions; DELETE FROM ops_notifications; DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_settings;`);
  store.upsertProject("alpha", "Alpha");
});

let serial = 0;
const raise = (): DecisionRecord => {
  const result = decisions.raiseDecision({ reportId: "r1", agentId: "a1", projects: ["alpha"], question: `Raise the budget number ${(serial += 1)}?`, options: ["Raise it", "Keep it"], owner: null, due: null });
  assert.ok(result);
  return result.decision;
};

const patch = (id: string, body: unknown) => s1Request(web.base, "PATCH", `/ops/decisions/${id}`, body);
const readAlert = (id: string, body?: unknown) => s1Request(web.base, "POST", `/ops/notifications/${id}/read`, body);
const get = (id: string): DecisionRecord => decisions.getDecision(id) as DecisionRecord;
const resolveApproval = { text: "Yes, resolve the budget decision with Raise it", tool: "ops_decision_resolve" };
const outcomeApproval = { text: "Record that the budget held", tool: "ops_decision_outcome" };
const alertApproval = { text: "Archive the cost alert", tool: "ops_alerts_mark_read" };

const resolvedDue = async (): Promise<DecisionRecord> => {
  const decision = raise();
  assert.equal((await patch(decision.id, { status: "resolved", chosenOption: "Raise it", followUpInDays: 1 })).status, 200);
  db.prepare(`UPDATE ops_decisions SET follow_up_at = ? WHERE id = ?`).run(Date.now() - DAY, decision.id);
  return get(decision.id);
};

describe("approved decision changes", () => {
  it("resolves with the chosen option and keeps the approval with the decision", async () => {
    const decision = raise();
    const res = await patch(decision.id, { status: "resolved", chosenOption: "Raise it", resolution: "Chosen: Raise it. Cash allows it", approval: resolveApproval });
    assert.equal(res.status, 200, res.text);
    const stored = get(decision.id);
    assert.equal(stored.status, "resolved");
    assert.equal(stored.chosenOption, "Raise it");
    assert.equal(stored.resolution, "Chosen: Raise it. Cash allows it");
    assert.equal(stored.approvals.length, 1);
    assert.deepEqual({ ...stored.approvals[0], at: 0 }, { at: 0, tool: "ops_decision_resolve", text: resolveApproval.text, status: "resolved", chosenOption: "Raise it", outcome: null, done: false });
    assert.deepEqual((res.json as DecisionRecord).approvals, stored.approvals);
  });

  it("refuses an option that is not one of the decision's options and records nothing", async () => {
    const decision = raise();
    const res = await patch(decision.id, { status: "resolved", chosenOption: "Raise it a lot", approval: resolveApproval });
    assert.equal(res.status, 400);
    assert.match(res.text, /chosenOption must be one of the options of the decision/);
    assert.equal(get(decision.id).status, "open");
    assert.deepEqual(get(decision.id).approvals, []);
  });

  it("refuses an empty approval, an unknown tool and the alert tool on a decision", async () => {
    const decision = raise();
    for (const approval of [{ text: "   ", tool: "ops_decision_resolve" }, { text: "ok", tool: "ops_save_project" }, { text: "ok", tool: "ops_alerts_mark_read" }, "yes", { text: "x".repeat(1001), tool: "ops_decision_resolve" }]) {
      const res = await patch(decision.id, { status: "acknowledged", approval });
      assert.equal(res.status, 400, JSON.stringify(approval));
    }
    assert.equal(get(decision.id).status, "open");
    assert.deepEqual(get(decision.id).approvals, []);
  });

  it("never starts an action, moves projects or changes a decision without a status", async () => {
    const decision = raise();
    const run = await patch(decision.id, { status: "resolved", chosenOption: "Raise it", runAction: true, actionOption: "Raise it", expectedUpdatedAt: decision.updatedAt, actionDigest: "d", approval: resolveApproval });
    assert.equal(run.status, 400);
    assert.match(run.text, /actions start only from the Hub app/);
    assert.equal((await patch(decision.id, { status: "acknowledged", projects: [], approval: resolveApproval })).status, 400);
    assert.equal((await patch(decision.id, { worked: true, approval: outcomeApproval })).status, 400);
    assert.equal(get(decision.id).status, "open");
    assert.equal(get(decision.id).actionRun, null);
  });

  it("acknowledges, snoozes and reopens with one approval entry per change, newest first", async () => {
    const decision = raise();
    assert.equal((await patch(decision.id, { status: "acknowledged", approval: { ...resolveApproval, text: "ack it" } })).status, 200);
    assert.equal((await patch(decision.id, { status: "snoozed", snoozedUntil: Date.now() + DAY, approval: { ...resolveApproval, text: "snooze it" } })).status, 200);
    assert.equal((await patch(decision.id, { status: "open", approval: { ...resolveApproval, text: "reopen it" } })).status, 200);
    const stored = get(decision.id);
    assert.equal(stored.status, "open");
    assert.deepEqual(stored.approvals.map((entry) => [entry.text, entry.status]), [["reopen it", "open"], ["snooze it", "snoozed"], ["ack it", "acknowledged"]]);
  });

  it("keeps the last approvals only", async () => {
    const decision = raise();
    for (let index = 0; index < approved.APPROVALS_KEPT + 2; index += 1) {
      assert.equal((await patch(decision.id, { status: index % 2 === 0 ? "acknowledged" : "open", approval: { ...resolveApproval, text: `change ${index}` } })).status, 200);
    }
    const stored = get(decision.id);
    assert.equal(stored.approvals.length, approved.APPROVALS_KEPT);
    assert.equal(stored.approvals[0]?.text, `change ${approved.APPROVALS_KEPT + 1}`);
  });

  it("leaves the app's own changes without an approval entry", async () => {
    const decision = raise();
    assert.equal((await patch(decision.id, { status: "acknowledged" })).status, 200);
    assert.deepEqual(get(decision.id).approvals, []);
  });
});

describe("approved outcomes of due follow-ups", () => {
  it("records a result that worked and marks the decision done", async () => {
    const decision = await resolvedDue();
    const res = await patch(decision.id, { status: "resolved", outcome: "The budget held", worked: true, approval: outcomeApproval });
    assert.equal(res.status, 200, res.text);
    const stored = get(decision.id);
    assert.equal(stored.outcome, "The budget held");
    assert.equal(stored.done, true);
    assert.equal(stored.followUpAt, null);
    assert.deepEqual([stored.approvals[0]?.tool, stored.approvals[0]?.outcome, stored.approvals[0]?.done], ["ops_decision_outcome", "The budget held", true]);
  });

  it("reopens a decision that did not work and keeps the try in attempts", async () => {
    const decision = await resolvedDue();
    assert.equal((await patch(decision.id, { status: "resolved", outcome: "Costs went up", worked: false, approval: outcomeApproval })).status, 200);
    const stored = get(decision.id);
    assert.equal(stored.status, "open");
    assert.equal(stored.attempts[0]?.outcome, "Costs went up");
    assert.equal(stored.approvals[0]?.status, "open");
  });

  it("only writes the result when done is left out and never replaces a recorded one", async () => {
    const decision = await resolvedDue();
    assert.equal((await patch(decision.id, { status: "resolved", outcome: "Too early to say", approval: outcomeApproval })).status, 200);
    const stored = get(decision.id);
    assert.equal(stored.outcome, "Too early to say");
    assert.equal(stored.done, false);
    assert.equal(stored.chosenOption, "Raise it");
    const again = await patch(decision.id, { status: "resolved", outcome: "Changed my mind", approval: outcomeApproval });
    assert.equal(again.status, 409);
    assert.equal(get(decision.id).outcome, "Too early to say");
    assert.equal(get(decision.id).approvals.length, 1);
    assert.equal((await patch(decision.id, { status: "resolved", outcome: "Worked after all", worked: true, approval: outcomeApproval })).status, 409);
  });
});

describe("approved alert reads", () => {
  const notify = (title: string, severity: NotifySeverity, extra: { pinKey?: string; projectId?: string } = {}): NotificationRecord =>
    actions.createNotification({ agentId: null, runId: null, title, body: "body", severity, ...extra }).record;

  it("marks the alert read with the approval, like the app, including earlier alerts of the same pin", async () => {
    const older = notify("Cost above limit", "warning", { pinKey: "cost", projectId: "alpha" });
    const latest = notify("Cost critical", "critical", { pinKey: "cost", projectId: "alpha" });
    const other = notify("Other", "critical");
    const res = await readAlert(latest.id, { approval: alertApproval });
    assert.equal(res.status, 200, res.text);
    for (const id of [older.id, latest.id]) {
      const stored = actions.getNotification(id) as NotificationRecord;
      assert.notEqual(stored.readAt, null);
      assert.deepEqual([stored.readApproval?.tool, stored.readApproval?.text], ["ops_alerts_mark_read", alertApproval.text]);
    }
    assert.equal(actions.getNotification(other.id)?.readAt, null);
  });

  it("keeps the first read and its audit, and the app read has no approval", async () => {
    const alert = notify("Cost critical", "critical");
    assert.equal((await readAlert(alert.id)).status, 200);
    assert.equal(actions.getNotification(alert.id)?.readApproval, null);
    assert.equal((await readAlert(alert.id, { approval: alertApproval })).status, 200);
    assert.equal(actions.getNotification(alert.id)?.readApproval, null);
  });

  it("refuses an empty approval or a decision tool and leaves the alert unread", async () => {
    const alert = notify("Cost critical", "critical");
    for (const approval of [{ text: "", tool: "ops_alerts_mark_read" }, { text: "ok", tool: "ops_decision_resolve" }]) assert.equal((await readAlert(alert.id, { approval })).status, 400);
    assert.equal(actions.getNotification(alert.id)?.readAt, null);
  });
});

describe("Operations agents never receive the approved actions", () => {
  const rawConfig = (extra: Record<string, unknown> = {}): AgentConfig => validation.parseAgentConfig({ objective: "Watch", projects: [], sources: [], ...extra });
  const isApproved = (tool: string): boolean => APPROVED.some((name) => tool === name || tool.endsWith(`__${name}`) || tool.endsWith(`__${name}*`));

  const build = (agentConfig: AgentConfig, trigger: RunTrigger) => {
    const agent = store.createAgent("Agent", agentConfig);
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger, status: "analyzing" });
    return { agent, built: profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: run.id }, `task-${run.id}`) };
  };

  it("lists the three tools in one place and in the Operations plugin", () => {
    assert.deepEqual([...approved.APPROVED_ACTION_TOOLS], APPROVED);
    for (const tool of APPROVED) assert.ok((setupGuide.OPERATIONS_MCP_TOOLS as readonly string[]).includes(tool), tool);
  });

  it("keeps them out of the ops-hub catalogue at every level", () => {
    for (const level of ["read", "hub-actions"] as const) {
      assert.deepEqual(hubTools.hubToolsFor(level).filter(isApproved), [], level);
      assert.deepEqual(opsHub.toolsFor(level).map((tool) => tool.name).filter(isApproved), [], level);
    }
    assert.deepEqual(opsHub.TOOLS.map((tool) => tool.name).filter(isApproved), []);
  });

  it("allows none of them and blocks them by name for the chief, the sentinel, observers and request runs", () => {
    const source = store.createSource({ name: "Hub itself", kind: "mcp", projects: [], config: { kind: "mcp", serverName: "cchub", command: "node", args: ["mcp.js"], env: {}, envFile: null }, mode: "investigation" }).id;
    const cases: { label: string; config: AgentConfig; trigger: RunTrigger }[] = [
      { label: "chief", config: rawConfig({ permissions: { level: "hub-actions", consults: [] } }), trigger: "schedule" },
      { label: "sentinel", config: rawConfig({ permissions: { level: "hub-actions", consults: [] }, sources: [source] }), trigger: "manual" },
      { label: "observer", config: rawConfig({ sources: [source] }), trigger: "schedule" },
      { label: "request", config: rawConfig({ permissions: { level: "hub-actions", consults: [] }, sources: [source] }), trigger: "request" },
    ];
    for (const item of cases) {
      const { agent, built } = build(item.config, item.trigger);
      try {
        assert.deepEqual((built.allowedTools ?? []).filter(isApproved), [], item.label);
        assert.deepEqual((built.tools ?? []).filter(isApproved), [], item.label);
        for (const server of ["cchub", hubTools.OPS_HUB_SERVER]) for (const tool of APPROVED) assert.ok(built.disallowedTools?.includes(`mcp__${server}__${tool}`), `${item.label} ${server} ${tool}`);
        const written = JSON.parse(readFileSync(built.mcpConfigPath ?? "", "utf8")) as { mcpServers: Record<string, unknown> };
        assert.doesNotMatch(JSON.stringify(written), /ops_decision_resolve|ops_decision_outcome|ops_alerts_mark_read/, item.label);
        const prompt = runner.buildAgentPrompt(agent, agent.config, profile.planSources(agent.config), Date.now(), [], { hub: runner.hubAccess(agent.config, item.trigger) });
        assert.doesNotMatch(`${prompt}\n${built.systemContext}`, /ops_decision_resolve|ops_decision_outcome|ops_alerts_mark_read/, item.label);
      } finally {
        built.cleanup();
      }
    }
  });

  it("blocks them on every MCP server a run can reach", () => {
    assert.deepEqual(approved.approvedActionRules(["a", "a", "b"]), APPROVED.flatMap((tool) => [`mcp__a__${tool}`]).concat(APPROVED.map((tool) => `mcp__b__${tool}`)));
  });
});
