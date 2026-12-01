import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures, freePort } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2InitRepo, s2Until } from "./helpers/s2-env.js";
import type { TaskRecord } from "../src/delegation-types.js";
import type { AgentConfig, DecisionActionRun, DecisionRecord, NotificationRecord } from "../src/operations/types.js";

const port = await freePort();
const box = s1Sandbox("cch-ops-decision-result-", {
  HUB_DELEGATION: "1",
  HUB_PORT: String(port),
  HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([join(fixtures, "operations", "fake-collab-claude.mjs")]),
});

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const decisions = await import("../src/operations/decision-store.js");
const runs = await import("../src/operations/decision-actions.js");
const summary = await import("../src/operations/decision-summary.js");
const hubActions = await import("../src/operations/hub-actions.js");
const token = await import("../src/operations/run-token.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;
let restoreNotifier: () => void = () => undefined;
const OPS = "/ops";

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Look into the alpha numbers",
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

const idle = (): Promise<boolean> =>
  s2Until(() => {
    const busy = delegation.listTasks({ limit: 500, includeArchived: true }).some((task) => task.status === "running" || task.status === "pending");
    return !busy && store.listActiveAgentRuns().length === 0 ? true : null;
  }, 30_000);

const actionDone = (id: string): Promise<DecisionRecord> =>
  s2Until(() => {
    const decision = decisions.getDecision(id);
    return decision?.actionRun && decision.actionRun.status !== "running" ? decision : null;
  }, 30_000);

const enclosingRepoState = (): string | null => {
  try {
    const git = (...args: string[]): string => execFileSync("git", ["-C", box.tmp, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return `${git("rev-parse", "--show-toplevel")}|${git("worktree", "list", "--porcelain")}|${git("branch", "--list", "hub/*")}`;
  } catch {
    return null;
  }
};
const enclosingBefore = enclosingRepoState();

before(async () => {
  restoreNotifier = hubActions.useOpsNotifier({
    status: async () => ({ supported: false, appId: "test", toastsEnabled: null, appEnabled: null, registered: null, error: null }),
    show: async () => ({ ok: true, via: null, reason: null }),
  });
  s2InitRepo(box.repoA);
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use(OPS, operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await idle().catch(() => true);
  restoreNotifier();
  assert.equal(enclosingRepoState(), enclosingBefore, "a worktree or branch appeared in the repository that encloses the test folder");
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

let cast: { author: { id: string }; target: { id: string }; idle: { id: string } };
let serial = 0;
const SUBJECTS = ["95.7% drop in signups", "certificate expiring on the staging host", "refund backlog growing", "nightly export failing", "unusual spend on storage", "queue latency creeping up"];

beforeEach(async () => {
  await idle();
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_projects; DELETE FROM ops_settings; DELETE FROM ops_decisions; DELETE FROM ops_messages; DELETE FROM ops_investigations; DELETE FROM ops_queue; DELETE FROM ops_notifications; DELETE FROM ops_sources;`);
  store.upsertProject("alpha", "Alpha");
  const target = store.createAgent("Target", config(), undefined, "active");
  const spare = store.createAgent("Spare", config(), undefined, "active");
  const author = store.createAgent("Author", config({ permissions: { level: "read", consults: [target.id] } }), undefined, "active");
  cast = { author, target, idle: spare };
});

function open(question?: string): DecisionRecord {
  const subject = SUBJECTS[serial % SUBJECTS.length];
  serial += 1;
  const result = decisions.raiseDecision({ reportId: "r1", agentId: cast.author.id, projects: ["alpha"], question: question ?? `Investigate the ${subject} now or wait one more week?`, options: ["Wait", "Investigate"], owner: null, due: null });
  assert.ok(result);
  return result.decision;
}

const post = (id: string, payload: unknown) => s1Request(web.base, "POST", `${OPS}/decisions/${id}/act`, payload);
const investigation = (extra: Record<string, unknown> = {}) => ({ kind: "investigate", agentId: cast.target.id, question: "Which dimension of the drop is behind it?", ...extra });
const get = (id: string): DecisionRecord => decisions.getDecision(id) as DecisionRecord;
const notificationsOf = (decisionId: string): NotificationRecord[] => hubActions.listNotifications({ limit: 100 }).filter((item) => item.decisionId === decisionId);

const running = (decision: DecisionRecord, kind: "investigate" | "delegate", ids: { agentRunId?: string; taskId?: string; agentId?: string }): DecisionRecord => {
  const run: DecisionActionRun = { option: null, origin: "owner", kind, status: "running", startedAt: Date.now() - 1000, finishedAt: null, agentRunId: ids.agentRunId ?? null, agentId: ids.agentId ?? null, reportId: null, taskId: ids.taskId ?? null, summary: null, error: null };
  decisions.storeActionRun(decision.id, run, Date.now());
  return get(decision.id);
};

describe("the summary of a report", () => {
  const cases: [string, string, string | null][] = [
    ["a Direct answer heading", "# Report\n\nIntro text.\n\n## Direct answer\n\nThe drop comes from the checkout in one region.\nIt began on Monday.\n\n## Details\n\nMore.", "The drop comes from the checkout in one region. It began on Monday."],
    ["a bold Resposta direta marker on its own line", "Resumo\n\n**Resposta direta**\n\nA queda vem do checkout.\n\nOutro paragrafo.", "A queda vem do checkout."],
    ["a marker with the text on the same line and emphasis around it", "**Direct answer:** The *cause* is the **new** release.\nSecond line.\n\nLater paragraph.", "The cause is the new release. Second line."],
    ["an Answer marker with a colon", "Answer: yes, it is real.\n\nMore.", "Yes, it is real."],
    ["a marker in lower case under a heading", "### direct answer\n\nIt is a tracking problem.", "It is a tracking problem."],
    ["no marker: the first paragraph after the headings", "# Title\n## Subtitle\n\n---\n\nThe first real paragraph says\nthe data is fine.\n\nSecond paragraph.", "The first real paragraph says the data is fine."],
    ["a body with Windows line ends", "# T\r\n\r\nFirst paragraph here.\r\n\r\nSecond.", "First paragraph here."],
    ["a word that only starts like the marker", "Answers to every question are below.\n\nMore.", "Answers to every question are below."],
    ["a marker with nothing after it", "## Direct answer\n\n## Next\n\nNothing before.", "Nothing before."],
    ["only headings", "# One\n## Two\n---", null],
    ["an empty body", "", null],
  ];
  for (const [name, body, expected] of cases) {
    it(`extracts ${name}`, () => {
      assert.equal(summary.extractReportSummary(body), expected);
    });
  }

  it("cuts a long paragraph to 600 characters and strips markdown emphasis", () => {
    const text = summary.extractReportSummary(`## Direct answer\n\n**${"word ".repeat(300)}**`) as string;
    assert.equal(text.length <= 600, true);
    assert.equal(text.endsWith("..."), true);
    assert.equal(text.includes("**"), false);
    assert.equal(summary.extractReportSummary(`Short ${"x".repeat(600)}`)?.length, 600);
    assert.equal(summary.extractReportSummary("**Direct answer:** the data does not justify waiting."), "The data does not justify waiting.");
  });

  it("takes the first 600 characters of the final message of a task", () => {
    assert.equal(summary.taskSummary(null), null);
    assert.equal(summary.taskSummary("   \n"), null);
    assert.equal(summary.taskSummary("  Done. Nothing was left.  "), "Done. Nothing was left.");
    assert.equal((summary.taskSummary("y".repeat(2000)) as string).length, 600);
  });
});

describe("announcing the result of an action", () => {
  it("creates one linked notification when an investigation finishes, with the summary of its report", async () => {
    const decision = open();
    const res = await post(decision.id, investigation());
    assert.equal(res.status, 200, res.text);
    const done = await actionDone(decision.id);
    assert.equal(done.actionRun?.status, "completed");
    const report = store.getReport(done.actionRun?.reportId as string);
    assert.ok(report);
    assert.equal(done.actionRun?.summary, summary.extractReportSummary(report.body));
    assert.ok((done.actionRun?.summary ?? "").length <= 600);
    const items = notificationsOf(decision.id);
    assert.equal(items.length, 1);
    const note = items[0] as NotificationRecord;
    assert.equal(note.severity, "info");
    assert.equal(note.title, `Investigation finished: ${decision.question}`);
    assert.equal(note.body, done.actionRun?.summary ?? "The result is ready.");
    assert.equal(note.reportId, report.id);
    assert.equal(note.agentId, cast.target.id);
    assert.equal(note.projectId, "alpha");
    assert.equal(note.readAt, null);
    const listed = (await s1Request(web.base, "GET", `${OPS}/notifications`)).json as NotificationRecord[];
    assert.deepEqual(listed.filter((item) => item.decisionId === decision.id).map((item) => [item.decisionId, item.reportId]), [[decision.id, report.id]]);
  });

  it("settling the same run again creates nothing more", async () => {
    const decision = open();
    await post(decision.id, investigation());
    const done = await actionDone(decision.id);
    const run = store.getAgentRun(done.actionRun?.agentRunId as string) as NonNullable<ReturnType<typeof store.getAgentRun>>;
    assert.equal(runs.settleAgentRun(run), 0);
    assert.equal(runs.recoverDecisionActions(), 0);
    assert.equal(notificationsOf(decision.id).length, 1);
  });

  it("cuts the question at 80 characters in the title", () => {
    const decision = open(`Why is ${"the nightly export of every region ".repeat(5)}failing again and again?`);
    const created = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "ask", status: "analyzing" });
    running(decision, "investigate", { agentRunId: created.id, agentId: cast.target.id });
    const finished = store.updateAgentRun(created.id, { status: "completed", reportId: null, finishedAt: Date.now() });
    runs.settleAgentRun(finished);
    const note = notificationsOf(decision.id)[0] as NotificationRecord;
    assert.match(note.title, /^Investigation finished: .{80}\.\.\.$/);
    assert.equal(note.body, "The result is ready.");
  });

  it("warns when an investigation fails or is cancelled, with the error as the body", () => {
    for (const [status, verb] of [["failed", "failed"], ["cancelled", "cancelled"]] as const) {
      const decision = open();
      const created = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "ask", status: "analyzing" });
      running(decision, "investigate", { agentRunId: created.id, agentId: cast.target.id });
      const finished = store.updateAgentRun(created.id, { status, error: `the run ${status}`, finishedAt: Date.now() });
      runs.settleAgentRun(finished);
      const note = notificationsOf(decision.id);
      assert.equal(note.length, 1);
      assert.equal(note[0]?.severity, "warning");
      assert.equal(note[0]?.title, `Investigation ${verb}: ${decision.question}`);
      assert.equal(note[0]?.body, `the run ${status}`);
      assert.equal(note[0]?.reportId, null);
    }
  });

  it("announces a finished task with the start of its final message, and a failed one with its error", () => {
    const decision = open();
    running(decision, "delegate", { taskId: "task-1" });
    const info = { task: { id: "task-1", createdBy: `ops-decision:${decision.id}` } as TaskRecord, status: "completed" as never, error: null, result: `${"Reissued the certificate. ".repeat(40)}` };
    assert.equal(runs.settleTask(info), true);
    const settled = get(decision.id);
    assert.equal(settled.actionRun?.status, "completed");
    assert.equal((settled.actionRun?.summary ?? "").length, 600);
    const [note] = notificationsOf(decision.id);
    assert.equal(note?.severity, "info");
    assert.equal(note?.title, `Task finished: ${decision.question}`);
    assert.equal(note?.body, settled.actionRun?.summary);
    assert.equal(note?.agentId, cast.author.id);
    const second = open();
    running(second, "delegate", { taskId: "task-2" });
    runs.settleTask({ task: { id: "task-2", createdBy: `ops-decision:${second.id}` } as TaskRecord, status: "failed" as never, error: "no access", result: "ignored" });
    const [failed] = notificationsOf(second.id);
    assert.equal(failed?.severity, "warning");
    assert.equal(failed?.title, `Task failed: ${second.question}`);
    assert.equal(failed?.body, "no access");
    assert.equal(get(second.id).actionRun?.summary, null);
    const third = open();
    running(third, "delegate", { taskId: "task-3" });
    runs.settleTask({ task: { id: "task-3", createdBy: `ops-decision:${third.id}` } as TaskRecord, status: "completed" as never, error: null });
    assert.equal(get(third.id).actionRun?.summary, null);
    assert.equal(notificationsOf(third.id)[0]?.body, "The result is ready.");
  });

  it("redacts the env values of a source from the summary", () => {
    store.createSource({ name: "Echo", kind: "mcp", projects: [], mode: "investigation", config: { kind: "mcp", serverName: "echo", command: "node", args: [], env: { API_KEY: "hunter2-hunter2-hunter2" } } as never });
    const decision = open();
    const created = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "ask", status: "analyzing" });
    running(decision, "investigate", { agentRunId: created.id, agentId: cast.target.id });
    const report = store.createReport({ agentId: cast.target.id, runId: created.id, title: "T", body: "## Direct answer\n\nThe key hunter2-hunter2-hunter2 was in the log." });
    const finished = store.updateAgentRun(created.id, { status: "completed", reportId: report.id, finishedAt: Date.now() });
    runs.settleAgentRun(finished);
    assert.equal(get(decision.id).actionRun?.summary, "The key [redacted] was in the log.");
    assert.doesNotMatch(notificationsOf(decision.id)[0]?.body ?? "", /hunter2/);
  });

  it("shows the summary in the list, the single answer and the briefing", async () => {
    const decision = open();
    const created = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "ask", status: "analyzing" });
    running(decision, "investigate", { agentRunId: created.id, agentId: cast.target.id });
    const report = store.createReport({ agentId: cast.target.id, runId: created.id, title: "T", body: "Direct answer: it is the checkout." });
    runs.settleAgentRun(store.updateAgentRun(created.id, { status: "completed", reportId: report.id, finishedAt: Date.now() }));
    const listed = (await s1Request(web.base, "GET", `${OPS}/decisions`)).json as DecisionRecord[];
    assert.equal(listed.find((item) => item.id === decision.id)?.actionRun?.summary, "It is the checkout.");
    const one = (await s1Request(web.base, "GET", `${OPS}/decisions/${decision.id}`)).json as DecisionRecord;
    assert.equal(one.actionRun?.summary, "It is the checkout.");
    const brief = (await s1Request(web.base, "GET", `${OPS}/briefing`)).json as { decisions: { id: string; actionRun: DecisionActionRun | null }[] };
    assert.equal(brief.decisions.find((item) => item.id === decision.id)?.actionRun?.summary, "It is the checkout.");
  });

  it("gives the agent api the result of an action and still hides the run itself", async () => {
    const decision = open();
    const created = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "ask", status: "analyzing" });
    running(decision, "investigate", { agentRunId: created.id, agentId: cast.target.id });
    const report = store.createReport({ agentId: cast.target.id, runId: created.id, title: "T", body: "Direct answer: it is the checkout." });
    runs.settleAgentRun(store.updateAgentRun(created.id, { status: "completed", reportId: report.id, finishedAt: Date.now() }));
    const reader = store.createAgentRun({ agentId: cast.author.id, revision: 1, trigger: "manual", status: "analyzing" });
    const listed = await s1Request(web.base, "GET", `${OPS}/agent-api/decisions`, undefined, { "X-Ops-Run-Token": token.issueRunToken(reader.id) });
    assert.equal(listed.status, 200, listed.text);
    const row = (listed.json as { decisions: Record<string, unknown>[] }).decisions.find((item) => item.id === decision.id);
    assert.deepEqual(row?.actionResult, { kind: "investigate", status: "completed", summary: "It is the checkout." });
    assert.equal("actionRun" in (row ?? {}), false);
    store.updateAgentRun(reader.id, { status: "completed", finishedAt: Date.now() });
  });
});

describe("the title of the report of an investigation", () => {
  it("is Investigation: plus the decision question, with no id, while the prompt keeps the decision line", async () => {
    const decision = open();
    const res = await post(decision.id, investigation());
    assert.equal(res.status, 200, res.text);
    const done = await actionDone(decision.id);
    const report = store.getReport(done.actionRun?.reportId as string);
    assert.equal(report?.title, `Investigation: ${decision.question}`);
    assert.doesNotMatch(report?.title ?? "", new RegExp(decision.id));
    assert.doesNotMatch(report?.title ?? "", /From decision/);
    const run = store.getAgentRun(done.actionRun?.agentRunId as string);
    assert.equal(run?.question, "Which dimension of the drop is behind it?");
    const task = delegation.getTask(run?.taskId as string) as TaskRecord;
    assert.ok(task.prompt.includes(`From decision ${decision.id}: ${decision.question}`));
  });

  it("cuts a long question at 120 characters", async () => {
    const decision = open(`Why is ${"the nightly export of every region ".repeat(8)}failing again and again?`);
    await post(decision.id, investigation());
    const done = await actionDone(decision.id);
    const title = store.getReport(done.actionRun?.reportId as string)?.title ?? "";
    assert.match(title, /^Investigation: .{120}\.\.\.$/);
  });

  it("keeps the old title for a question asked without a decision", async () => {
    const asked = await s1Request(web.base, "POST", `${OPS}/agents/${cast.target.id}/ask`, { question: "How is the weather in the numbers?" });
    assert.equal(asked.status < 300, true, asked.text);
    await idle();
    const report = store.listReports({ agentId: cast.target.id })[0];
    assert.match(report?.title ?? "", /^How is the weather in the numbers\?/);
  });
});

describe("a busy assistant", () => {
  it("is flagged in act-options while it has an active run, and nobody else is", async () => {
    const decision = open();
    const created = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "manual", status: "analyzing" });
    const options = (await s1Request(web.base, "GET", `${OPS}/decisions/${decision.id}/act-options`)).json as { agents: { name: string; busy: boolean }[] };
    assert.deepEqual(Object.fromEntries(options.agents.map((agent) => [agent.name, agent.busy])), { Author: false, Spare: false, Target: true });
    store.updateAgentRun(created.id, { status: "completed", finishedAt: Date.now() });
    const after = (await s1Request(web.base, "GET", `${OPS}/decisions/${decision.id}/act-options`)).json as { agents: { busy: boolean }[] };
    assert.ok(after.agents.every((agent) => !agent.busy));
  });
});
