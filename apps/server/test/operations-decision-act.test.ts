import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures, freePort } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import { s2InitRepo, s2Until } from "./helpers/s2-env.js";
import type { TaskRecord } from "../src/delegation-types.js";
import type { ActOptions } from "../src/operations/decision-act.js";
import type { AgentConfig, AgentRunRecord, DecisionActionRun, DecisionRecord } from "../src/operations/types.js";

const port = await freePort();
const box = s1Sandbox("cch-ops-decision-act-", {
  HUB_DELEGATION: "1",
  HUB_PORT: String(port),
  HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([join(fixtures, "operations", "fake-collab-claude.mjs")]),
});

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const decisions = await import("../src/operations/decision-store.js");
const runs = await import("../src/operations/decision-actions.js");
const token = await import("../src/operations/run-token.js");
const sse = await import("../src/sse.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;
const OPS = "/ops";
const DAY = 86_400_000;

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
  (await import("../src/operations/hub-actions.js")).useOpsNotifier({ status: async () => ({ supported: false, appId: "test", toastsEnabled: null, appEnabled: null, registered: null, error: null }), show: async () => ({ ok: true, via: null, reason: null }) });
  s2InitRepo(box.repoA);
  writeFileSync(join(box.root, "ghost.code-workspace"), '{ "folders": [{ "name": "gone", "path": "../no-such-folder" }] }');
  mkdirSync(join(box.repoA, "sub"), { recursive: true });
  writeFileSync(join(box.root, "nested.code-workspace"), '{ "folders": [{ "name": "sub", "path": "../repo-a/sub" }] }');
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use(OPS, operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await idle().catch(() => true);
  assert.equal(enclosingRepoState(), enclosingBefore, "a worktree or branch appeared in the repository that encloses the test folder");
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

interface Cast {
  author: { id: string };
  target: { id: string };
  other: { id: string };
  draft: { id: string };
  archived: { id: string };
}

let cast: Cast;

const OPTIONS = ["Wait one more week", "Investigate now", "Apply the fix"];
const SUBJECTS = ["95.7% drop in signups", "certificate expiring on the staging host", "refund backlog growing", "nightly export failing", "unusual spend on storage", "queue latency creeping up", "invoice totals not matching", "trial conversion falling"];
let serial = 0;

beforeEach(async () => {
  await idle();
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_projects; DELETE FROM ops_settings; DELETE FROM ops_decisions; DELETE FROM ops_messages; DELETE FROM ops_investigations; DELETE FROM ops_queue;`);
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
  const target = store.createAgent("Target", config(), undefined, "active");
  const other = store.createAgent("Other", config({ projects: ["beta"], area: "Finance" }), undefined, "active");
  const draft = store.createAgent("Draft", config(), undefined, "draft");
  const archived = store.createAgent("Archived", config(), undefined, "archived");
  const author = store.createAgent("Author", config({ permissions: { level: "read", consults: [target.id, other.id, archived.id] } }), undefined, "active");
  cast = { author, target, other, draft, archived };
});

function open(extra: Partial<Parameters<typeof decisions.raiseDecision>[0]> = {}): DecisionRecord {
  const subject = SUBJECTS[serial % SUBJECTS.length];
  serial += 1;
  const result = decisions.raiseDecision({ reportId: "r1", agentId: cast.author.id, projects: ["alpha"], question: `Investigate the ${subject} now or wait one more week?`, options: OPTIONS, owner: null, due: null, ...extra });
  assert.ok(result);
  return result.decision;
}

const investigation = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "investigate", agentId: cast.target.id, question: "Which dimension of the drop is behind it?", ...extra });
const delegation_ = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "delegate", workspace: "pilot", title: "Reissue the certificate", prompt: "Reissue the certificate for the staging host and report the new expiry date.", ...extra });
const post = (id: string, payload: unknown, headers: Record<string, string> = {}) => s1Request(web.base, "POST", `${OPS}/decisions/${id}/act`, payload, headers);
const patch = (id: string, payload: unknown) => s1Request(web.base, "PATCH", `${OPS}/decisions/${id}`, payload);
const get = (id: string): DecisionRecord => decisions.getDecision(id) as DecisionRecord;
const counts = (): number => store.listAgentRuns(cast.target.id).length + delegation.listTasks({ limit: 100, includeArchived: true }).length;
const snapshot = (id: string): string => JSON.stringify(get(id));
const code = (res: { json: unknown }): string => (res.json as { code: string }).code;

describe("validation of the body", () => {
  const refused: [string, Record<string, unknown> | (() => Record<string, unknown>), RegExp][] = [
    ["no kind", () => investigation({ kind: undefined }), /kind must be one of/],
    ["an unknown kind", () => investigation({ kind: "run" }), /kind must be one of/],
    ["no agentId", () => investigation({ agentId: undefined }), /is not an Operations agent/],
    ["an unknown agent", () => investigation({ agentId: "nobody" }), /is not an Operations agent/],
    ["an archived agent", () => investigation({ agentId: cast.archived.id }), /is archived/],
    ["no question", () => investigation({ question: undefined }), /question is required/],
    ["a blank question", () => investigation({ question: "   " }), /question is required/],
    ["a question that is not text", () => investigation({ question: 5 }), /question is required/],
    ["a question over 1000 characters", () => investigation({ question: "q".repeat(1001) }), /at most 1000 characters/],
    ["a question with a zero-width character", () => investigation({ question: "Read the​ numbers" }), /invisible, bidi or control character/],
    ["a question with a bidi override", () => investigation({ question: "Read ‮evil" }), /invisible, bidi or control character/],
    ["a credential in the question", () => investigation({ question: "Use token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 to read" }), /a credential never goes into an action/],
    ["a workspace that does not exist", () => delegation_({ workspace: "nowhere" }), /workspace "nowhere" not found/],
    ["no workspace", () => delegation_({ workspace: undefined }), /workspace "" not found/],
    ["a repo that is not in the workspace", () => delegation_({ repo: "repo-z" }), /repo "repo-z" is not in workspace "pilot"/],
    ["a repo that is not a git root", () => delegation_({ workspace: "nested", repo: "sub" }), /not a git repository root/],
    ["a repo that is not text", () => delegation_({ repo: 3 }), /repo must be a string/],
    ["no title", () => delegation_({ title: undefined }), /title is required/],
    ["a title over 120 characters", () => delegation_({ title: "t".repeat(121) }), /title must be at most 120/],
    ["a title with an invisible character", () => delegation_({ title: "Reissue⁠ it" }), /invisible, bidi or control character/],
    ["no prompt", () => delegation_({ prompt: undefined }), /prompt is required/],
    ["a prompt over 20000 characters", () => delegation_({ prompt: "p".repeat(20_001) }), /at most 20000 characters/],
    ["a prompt with a control character", () => delegation_({ prompt: "Do it\u0007 now" }), /invisible, bidi or control character/],
    ["a credential in the prompt", () => delegation_({ prompt: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456" }), /a credential never goes into an action/],
    ["a private key in the prompt", () => delegation_({ prompt: "-----BEGIN RSA PRIVATE KEY-----\nabc" }), /private key/],
    ["a resolve that is not a boolean", () => investigation({ resolve: "yes" }), /resolve must be a boolean/],
    ["a chosenOption that is not text", () => investigation({ chosenOption: 4 }), /chosenOption must be a string/],
    ["a chosenOption that is not one of the options", () => investigation({ resolve: true, chosenOption: "Do nothing at all" }), /chosenOption must be one of the options/],
    ["a chosenOption without resolve", () => investigation({ chosenOption: "Wait one more week" }), /only apply together with resolve: true/],
    ["a resolution without resolve", () => investigation({ resolution: "chose it" }), /only apply together with resolve: true/],
    ["a follow-up without resolve", () => investigation({ followUpInDays: 3 }), /only apply together with resolve: true/],
    ["a fractional follow-up", () => investigation({ resolve: true, followUpInDays: 1.5 }), /followUpInDays must be an integer/],
    ["a follow-up of zero days", () => investigation({ resolve: true, followUpInDays: 0 }), /followUpInDays must be an integer between 1 and 365/],
    ["a resolution over 2000 characters", () => investigation({ resolve: true, resolution: "r".repeat(2001) }), /resolution must be at most 2000/],
  ];
  for (const [name, build, message] of refused) {
    it(`refuses ${name} with a 400, starts nothing and leaves the decision as it was`, async () => {
      const decision = open();
      const before = counts();
      const shot = snapshot(decision.id);
      const res = await post(decision.id, typeof build === "function" ? build() : build);
      assert.equal(res.status, 400, res.text);
      assert.match((res.json as { error: string }).error, message);
      assert.equal(snapshot(decision.id), shot);
      assert.equal(counts(), before);
    });
  }

  it("refuses a body that is not an object, a missing decision and a merged duplicate", async () => {
    const decision = open();
    assert.equal((await post(decision.id, [1, 2])).status, 400);
    assert.equal((await post("missing", investigation())).status, 404);
    const first = open();
    const second = open();
    decisions.mergeDecision(second.id, first.id);
    const before = counts();
    const res = await post(second.id, investigation());
    assert.equal(res.status, 409, res.text);
    assert.equal(code(res), "invalid-transition");
    assert.equal(counts(), before);
  });

  it("accepts a draft agent, an agent the author never consults and any option of the decision", async () => {
    const draft = open();
    assert.equal((await post(draft.id, investigation({ agentId: cast.draft.id }))).status, 200);
    await idle();
    const stranger = open();
    assert.equal((await post(stranger.id, investigation({ agentId: cast.other.id }))).status, 200);
    await idle();
  });
});

describe("investigating from a decision with no action on its options", () => {
  it("starts exactly one ask run, keeps the decision open and records the run as started by the owner", async () => {
    const decision = open();
    assert.deepEqual(decision.actions, []);
    const before = counts();
    const res = await post(decision.id, investigation({ question: "  Which dimension of the drop is behind it?  " }));
    assert.equal(res.status, 200, res.text);
    const answer = res.json as DecisionRecord;
    assert.equal(answer.status, "open");
    assert.equal(answer.resolution, null);
    assert.equal(answer.chosenOption, null);
    assert.equal(answer.followUpAt, null);
    assert.equal(answer.actionRun?.kind, "investigate");
    assert.equal(answer.actionRun?.origin, "owner");
    assert.equal(answer.actionRun?.option, null);
    assert.equal(answer.actionRun?.status, "running");
    assert.deepEqual(answer.actionHistory, []);
    assert.equal(answer.actionRun?.agentId, cast.target.id);
    assert.equal(answer.actionRun?.summary, null);
    assert.deepEqual(answer.actions, []);
    assert.ok(answer.updatedAt > decision.updatedAt);
    const started = store.listAgentRuns(cast.target.id);
    assert.equal(started.length, 1);
    assert.equal(counts(), before + 2, "one ops run and its internal task, nothing else");
    const run = started[0] as AgentRunRecord;
    assert.equal(run.trigger, "ask");
    assert.equal(answer.actionRun?.agentRunId, run.id);
    assert.equal(run.question, "Which dimension of the drop is behind it?");
    await actionDone(decision.id);
  });

  it("moves updatedAt, broadcasts the operations event and keeps the decision open when the run finishes", async () => {
    const decision = open();
    const events: string[] = [];
    const off = sse.onBroadcast((event) => events.push(event));
    try {
      const started = (await post(decision.id, investigation())).json as DecisionRecord;
      const before = events.filter((event) => event === "operations").length;
      assert.ok(before >= 1);
      const done = await actionDone(decision.id);
      assert.equal(done.status, "open");
      assert.equal(done.actionRun?.status, "completed");
      assert.equal(done.actionRun?.origin, "owner");
      assert.ok(done.actionRun?.reportId);
      assert.ok(done.updatedAt > started.updatedAt);
      assert.equal(done.followUpAt, null);
      assert.ok(events.filter((event) => event === "operations").length > before);
      assert.deepEqual(done.actionHistory, []);
    } finally {
      off();
    }
  });

  it("resolves the decision in the same step when asked and makes the follow-up due when the run finishes", async () => {
    const decision = open();
    const res = await post(decision.id, investigation({ resolve: true, chosenOption: "Investigate now", resolution: "Looking into it", followUpInDays: 3 }));
    assert.equal(res.status, 200, res.text);
    const answer = res.json as DecisionRecord;
    assert.equal(answer.status, "resolved");
    assert.equal(answer.chosenOption, "Investigate now");
    assert.equal(answer.resolution, "Looking into it");
    assert.ok(answer.followUpAt !== null && answer.followUpAt > Date.now() + 2 * DAY);
    assert.equal(answer.actionRun?.option, "Investigate now");
    assert.equal(answer.actionRun?.origin, "owner");
    const done = await actionDone(decision.id);
    assert.equal(done.actionRun?.status, "completed");
    assert.ok(done.followUpAt !== null && done.followUpAt > Date.now() + 2 * DAY, "the owner's follow-up is kept when the run finishes");
    assert.equal(decisions.isFollowUpDue(done, Date.now()), false);
  });

  it("resolves without a chosen option and records no option on a run that does not resolve", async () => {
    const plain = open();
    const resolved = (await post(plain.id, investigation({ resolve: true }))).json as DecisionRecord;
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.chosenOption, null);
    assert.equal(resolved.actionRun?.option, null);
    await actionDone(plain.id);
    const other = open();
    const kept = (await post(other.id, investigation())).json as DecisionRecord;
    assert.equal(kept.status, "open");
    assert.equal(kept.chosenOption, null);
    assert.equal(kept.actionRun?.option, null);
    await actionDone(other.id);
  });

  it("works on an acknowledged and on a snoozed decision, with or without resolving", async () => {
    const acknowledged = open();
    assert.equal((await patch(acknowledged.id, { status: "acknowledged" })).status, 200);
    const first = await post(acknowledged.id, investigation());
    assert.equal(first.status, 200, first.text);
    assert.equal(get(acknowledged.id).status, "acknowledged");
    await actionDone(acknowledged.id);
    await idle();
    const second = await post(acknowledged.id, investigation({ resolve: true, followUpInDays: 2 }));
    assert.equal(second.status, 200, second.text);
    assert.equal(get(acknowledged.id).status, "resolved");
    await actionDone(acknowledged.id);
    await idle();
    const snoozed = open();
    assert.equal((await patch(snoozed.id, { status: "snoozed", snoozedUntil: Date.now() + DAY })).status, 200);
    const third = await post(snoozed.id, investigation({ resolve: true }));
    assert.equal(third.status, 200, third.text);
    assert.equal(get(snoozed.id).status, "resolved");
    await actionDone(snoozed.id);
  });

  it("works on a resolved decision without changing it and gives the follow-up back when it has no outcome", async () => {
    const decision = open();
    assert.equal((await patch(decision.id, { status: "resolved", resolution: "waiting", chosenOption: "Wait one more week" })).status, 200);
    const res = await post(decision.id, investigation());
    assert.equal(res.status, 200, res.text);
    const answer = res.json as DecisionRecord;
    assert.equal(answer.status, "resolved");
    assert.equal(answer.resolution, "waiting");
    assert.equal(answer.chosenOption, "Wait one more week");
    assert.equal(answer.followUpAt, null);
    const done = await actionDone(decision.id);
    assert.ok(done.followUpAt !== null && done.followUpAt <= Date.now());
    await idle();
    assert.equal((await patch(decision.id, { outcome: "It was the checkout" })).status, 200);
    const withOutcome = await post(decision.id, investigation());
    assert.equal(withOutcome.status, 200, withOutcome.text);
    const again = await actionDone(decision.id);
    assert.equal(again.followUpAt, null);
    assert.equal(again.outcome, "It was the checkout");
  });

  it("refuses to resolve a resolved decision with a 409 and leaves it untouched", async () => {
    const decision = open();
    assert.equal((await patch(decision.id, { status: "resolved", resolution: "done", chosenOption: "Wait one more week" })).status, 200);
    const shot = snapshot(decision.id);
    const before = counts();
    const res = await post(decision.id, investigation({ resolve: true }));
    assert.equal(res.status, 409, res.text);
    assert.equal(code(res), "invalid-transition");
    assert.equal(snapshot(decision.id), shot);
    assert.equal(counts(), before);
  });
});

describe("delegating from a decision with no action on its options", () => {
  it("starts one delegated task with the Hub preamble and the ops-decision source and keeps the decision open", async () => {
    const decision = open();
    const before = counts();
    const res = await post(decision.id, delegation_());
    assert.equal(res.status, 200, res.text);
    const answer = res.json as DecisionRecord;
    assert.equal(answer.status, "open");
    assert.equal(answer.actionRun?.kind, "delegate");
    assert.equal(answer.actionRun?.origin, "owner");
    assert.equal(answer.actionRun?.option, null);
    assert.equal(answer.actionRun?.agentRunId, null);
    const task = delegation.getTask(answer.actionRun?.taskId as string) as TaskRecord;
    assert.equal(task.createdBy, `ops-decision:${decision.id}`);
    assert.equal(task.title, "Reissue the certificate");
    assert.equal(task.workspace, "pilot");
    assert.equal(task.prompt, `${runs.DELEGATE_PREAMBLE}\n\nReissue the certificate for the staging host and report the new expiry date.`);
    assert.equal(counts(), before + 1);
    assert.equal(store.listAgentRuns(cast.target.id).length, 0);
    const done = await actionDone(decision.id);
    assert.equal(done.status, "open");
    assert.equal(done.actionRun?.status, "completed");
    assert.equal(done.actionRun?.taskId, task.id);
  });

  it("works in a worktree when a repo is named and can resolve the decision in the same step", async () => {
    const decision = open();
    const res = await post(decision.id, delegation_({ repo: "repo-a", resolve: true, chosenOption: "Apply the fix", resolution: "Fixing it", followUpInDays: 5 }));
    assert.equal(res.status, 200, res.text);
    const answer = res.json as DecisionRecord;
    assert.equal(answer.status, "resolved");
    assert.equal(answer.chosenOption, "Apply the fix");
    const task = delegation.getTask(answer.actionRun?.taskId as string) as TaskRecord;
    assert.equal(task.isolation, "worktree");
    assert.equal(task.repo, "repo-a");
    const done = await actionDone(decision.id);
    assert.equal(done.actionRun?.status, "completed");
    assert.ok(done.followUpAt !== null && done.followUpAt > Date.now() + 4 * DAY);
  });

  it("resolves without a follow-up and gets one due now when the task finishes", async () => {
    const decision = open();
    const res = await post(decision.id, delegation_({ resolve: true }));
    assert.equal(res.status, 200, res.text);
    assert.equal((res.json as DecisionRecord).followUpAt, null);
    const done = await actionDone(decision.id);
    assert.ok(done.followUpAt !== null && done.followUpAt <= Date.now());
  });

  it("runs the owner text and never the stored actions of the options", async () => {
    const decision = open({ actions: [{ option: "Apply the fix", kind: "delegate", workspace: "pilot", title: "Stored", prompt: "Stored prompt of the option" }] });
    const res = await post(decision.id, delegation_({ prompt: "Owner prompt, reviewed by the owner" }));
    assert.equal(res.status, 200, res.text);
    const task = delegation.getTask((res.json as DecisionRecord).actionRun?.taskId as string) as TaskRecord;
    assert.match(task.prompt, /Owner prompt, reviewed by the owner$/);
    assert.doesNotMatch(task.prompt, /Stored prompt/);
    assert.equal(get(decision.id).actions.length, 1);
    await actionDone(decision.id);
  });
});

describe("gates that refuse with a 409 and leave everything untouched", () => {
  const refuses = async (expected: string, decision: DecisionRecord, payload: Record<string, unknown> = investigation()): Promise<void> => {
    const before = counts();
    const shot = snapshot(decision.id);
    for (const extra of [{}, { resolve: true, chosenOption: "Apply the fix", followUpInDays: 2 }]) {
      const res = await post(decision.id, { ...payload, ...extra });
      assert.equal(res.status, 409, res.text);
      assert.equal(code(res), expected, res.text);
      assert.equal(snapshot(decision.id), shot);
      assert.equal(counts(), before);
    }
  };

  it("paused", async () => {
    store.setPaused(true);
    try {
      await refuses("paused", open());
      await refuses("paused", open(), delegation_());
    } finally {
      store.setPaused(false);
    }
  });

  it("start-failed when the delegated task cannot be started", async () => {
    await refuses("start-failed", open(), delegation_({ repo: "repo-b" }));
  });

  it("agent-unavailable when the agent is paused or already running", async () => {
    const decision = open();
    store.updateAgent(cast.target.id, { state: "paused" });
    await refuses("agent-unavailable", decision);
    store.updateAgent(cast.target.id, { state: "active" });
    const busy = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "manual", status: "analyzing" });
    await refuses("agent-unavailable", decision);
    store.updateAgentRun(busy.id, { status: "completed", finishedAt: Date.now() });
  });

  it("run-limit when the agent reached its runs per day", async () => {
    store.updateAgent(cast.target.id, { config: config({ limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } }) });
    const used = store.createAgentRun({ agentId: cast.target.id, revision: 1, trigger: "manual", status: "waiting" });
    store.updateAgentRun(used.id, { status: "analyzing" });
    store.updateAgentRun(used.id, { status: "completed", finishedAt: Date.now() });
    const decision = open();
    const before = store.listAgentRuns(cast.target.id).length;
    await refuses("run-limit", decision);
    assert.equal(store.listAgentRuns(cast.target.id).length, before);
  });

  it("workspace-missing and start-failed when the workspace or the repo changes after the text was checked", () => {
    const decision = open();
    const shot = snapshot(decision.id);
    const gone = { kind: "delegate", workspace: "removed", title: "t", prompt: "p" } as const;
    assert.throws(() => runs.actOnDecision({ id: decision.id, action: gone, resolve: false, chosenOption: null, patch: null }), (error: unknown) => error instanceof runs.DecisionActionRefused && error.code === "workspace-missing");
    const repoGone = { ...gone, workspace: "pilot", repo: "removed-repo" };
    assert.throws(() => runs.actOnDecision({ id: decision.id, action: repoGone, resolve: true, chosenOption: null, patch: { status: "resolved" } }), (error: unknown) => error instanceof runs.DecisionActionRefused && error.code === "workspace-missing");
    const notRoot = { ...gone, workspace: "pilot", repo: "repo-b" };
    assert.throws(() => runs.actOnDecision({ id: decision.id, action: notRoot, resolve: false, chosenOption: null, patch: null }), (error: unknown) => error instanceof runs.DecisionActionRefused && error.code === "start-failed");
    assert.equal(snapshot(decision.id), shot);
  });

  it("agent-unavailable when the agent was archived after the text was checked", () => {
    const decision = open();
    const shot = snapshot(decision.id);
    const archived = { kind: "investigate", agentId: cast.archived.id, question: "q" } as const;
    assert.throws(() => runs.actOnDecision({ id: decision.id, action: archived, resolve: false, chosenOption: null, patch: null }), (error: unknown) => error instanceof runs.DecisionActionRefused && error.code === "agent-unavailable");
    const missing = { kind: "investigate", agentId: "vanished", question: "q" } as const;
    assert.throws(() => runs.actOnDecision({ id: decision.id, action: missing, resolve: false, chosenOption: null, patch: null }), (error: unknown) => error instanceof runs.DecisionActionRefused && error.code === "agent-unavailable");
    assert.equal(snapshot(decision.id), shot);
  });

  it("already-ran while an action of the decision is still running, for both kinds", async () => {
    const decision = open();
    const first = await post(decision.id, delegation_());
    assert.equal(first.status, 200, first.text);
    const running = get(decision.id);
    assert.equal(running.actionRun?.status, "running");
    const tasksBefore = delegation.listTasks({ limit: 50, includeArchived: true }).length;
    for (const payload of [investigation(), delegation_(), investigation({ resolve: true })]) {
      const res = await post(decision.id, payload);
      assert.equal(res.status, 409, res.text);
      assert.equal(code(res), "already-ran");
    }
    assert.equal(delegation.listTasks({ limit: 50, includeArchived: true }).length, tasksBefore);
    assert.equal(get(decision.id).status, "open");
    assert.deepEqual(get(decision.id).actionHistory, []);
    await actionDone(decision.id);
  });
});

describe("the latest run and the history", () => {
  it("keeps only the last five EARLIER runs, newest first, with the origin of each, and never the current one", async () => {
    const decision = open({ actions: [{ option: "Investigate now", kind: "investigate", agentId: cast.target.id, question: "From the option" }] });
    const finishedRun = (index: number, origin: "owner" | "option"): DecisionActionRun => ({ option: origin === "owner" ? null : "Investigate now", origin, kind: "investigate", status: "completed", startedAt: 1_000 + index, finishedAt: 2_000 + index, agentRunId: `run-${index}`, agentId: null, reportId: `rep-${index}`, taskId: null, summary: null, error: null });
    for (let index = 0; index < 4; index += 1) decisions.storeActionRun(decision.id, finishedRun(index, index % 2 === 0 ? "owner" : "option"), Date.now());
    assert.equal(get(decision.id).actionRun?.agentRunId, "run-3");
    assert.deepEqual(get(decision.id).actionHistory.map((item) => item.agentRunId), ["run-2", "run-1", "run-0"]);
    const res = await post(decision.id, investigation());
    assert.equal(res.status, 200, res.text);
    const fifth = res.json as DecisionRecord;
    assert.deepEqual(fifth.actionHistory.map((item) => item.agentRunId), ["run-3", "run-2", "run-1", "run-0"]);
    assert.ok(fifth.actionHistory.every((item) => item.agentRunId !== fifth.actionRun?.agentRunId));
    await actionDone(decision.id);
    await idle();
    const sixth = await post(decision.id, delegation_());
    assert.equal(sixth.status, 200, sixth.text);
    const history = (sixth.json as DecisionRecord).actionHistory;
    assert.equal(history.length, 5);
    assert.equal(history[0]?.kind, "investigate");
    assert.equal(history[0]?.origin, "owner");
    assert.deepEqual(history.slice(1).map((item) => item.agentRunId), ["run-3", "run-2", "run-1", "run-0"]);
    assert.deepEqual(history.map((item) => item.origin), ["owner", "option", "owner", "option", "owner"]);
    assert.equal((sixth.json as DecisionRecord).actionRun?.kind, "delegate");
    await actionDone(decision.id);
    await idle();
    const seventh = await post(decision.id, investigation());
    assert.equal(seventh.status, 200, seventh.text);
    assert.equal((seventh.json as DecisionRecord).actionHistory.length, 5);
    assert.deepEqual((seventh.json as DecisionRecord).actionHistory.map((item) => item.kind), ["delegate", "investigate", "investigate", "investigate", "investigate"]);
    await actionDone(decision.id);
  });

  it("leaves the history alone when the run settles instead of adding a copy of the current run", async () => {
    const decision = open();
    await post(decision.id, investigation());
    assert.deepEqual(get(decision.id).actionHistory, []);
    await actionDone(decision.id);
    assert.deepEqual(get(decision.id).actionHistory, []);
    assert.equal(get(decision.id).actionRun?.status, "completed");
  });

  it("records a run of an option as option and keeps the earlier run started by the owner behind it", async () => {
    const decision = open({ actions: [{ option: "Investigate now", kind: "investigate", agentId: cast.target.id, question: "Which part?" }] });
    const first = await post(decision.id, investigation());
    assert.equal(first.status, 200, first.text);
    await actionDone(decision.id);
    await idle();
    const fresh = get(decision.id);
    const body = { status: "resolved", resolution: "go", chosenOption: "Investigate now", actionOption: "Investigate now", runAction: true, expectedUpdatedAt: fresh.updatedAt, actionDigest: (await import("../src/operations/decision-action-parse.js")).actionDigest(fresh.actions[0] as never, fresh.question) };
    const started = await patch(decision.id, body);
    assert.equal(started.status, 200, started.text);
    assert.equal((started.json as DecisionRecord).actionRun?.origin, "option");
    assert.equal((started.json as DecisionRecord).actionRun?.option, "Investigate now");
    assert.deepEqual((started.json as DecisionRecord).actionHistory.map((item) => item.origin), ["owner"]);
    await actionDone(decision.id);
  });

  it("reads rows stored before this feature as started by an option, with no summary and no copy of the run in the history", () => {
    const decision = open();
    const legacy = { option: "Apply the fix", kind: "delegate", status: "completed", startedAt: 10, finishedAt: 20, agentRunId: null, reportId: null, taskId: "t-1", error: null };
    db.prepare(`UPDATE ops_decisions SET action_run = ?, action_history = '[]' WHERE id = ?`).run(JSON.stringify(legacy), decision.id);
    const read = get(decision.id);
    assert.equal(read.actionRun?.origin, "option");
    assert.equal(read.actionRun?.summary, null);
    assert.equal(read.actionRun?.agentId, null);
    assert.deepEqual(read.actionHistory, []);
    const stale = JSON.stringify([{ ...legacy, origin: "option" }, { ...legacy, startedAt: 5, taskId: "t-0" }]);
    db.prepare(`UPDATE ops_decisions SET action_history = ? WHERE id = ?`).run(stale, decision.id);
    assert.deepEqual(get(decision.id).actionHistory.map((item) => item.taskId), ["t-0"]);
    db.prepare(`UPDATE ops_decisions SET action_run = NULL, action_history = '[]' WHERE id = ?`).run(decision.id);
    assert.deepEqual(get(decision.id).actionHistory, []);
    db.prepare(`UPDATE ops_decisions SET action_history = 'not json' WHERE id = ?`).run(decision.id);
    assert.deepEqual(get(decision.id).actionHistory, []);
  });

  it("shows the history in the list and in the single answer", async () => {
    const decision = open();
    await post(decision.id, investigation());
    await actionDone(decision.id);
    const listed = (await s1Request(web.base, "GET", `${OPS}/decisions`)).json as DecisionRecord[];
    assert.deepEqual(listed.find((item) => item.id === decision.id)?.actionHistory, []);
    const one = (await s1Request(web.base, "GET", `${OPS}/decisions/${decision.id}`)).json as DecisionRecord;
    assert.equal(one.actionRun?.origin, "owner");
    assert.deepEqual(one.actionHistory, []);
  });
});

describe("who can reach the route", () => {
  it("refuses a run token with a 403 and starts nothing", async () => {
    const decision = open();
    const created = store.createAgentRun({ agentId: cast.author.id, revision: 1, trigger: "manual", status: "analyzing" });
    const runToken = token.issueRunToken(created.id);
    const before = counts();
    const res = await post(decision.id, investigation(), { "X-Ops-Run-Token": runToken });
    assert.equal(res.status, 403, res.text);
    const options = await s1Request(web.base, "GET", `${OPS}/decisions/${decision.id}/act-options`, undefined, { "X-Ops-Run-Token": runToken });
    assert.equal(options.status, 403);
    assert.equal(counts(), before);
    assert.equal(get(decision.id).actionRun, null);
    store.updateAgentRun(created.id, { status: "completed", finishedAt: Date.now() });
  });

  it("is not part of the agent api", async () => {
    const decision = open();
    const created = store.createAgentRun({ agentId: cast.author.id, revision: 1, trigger: "manual", status: "analyzing" });
    const runToken = token.issueRunToken(created.id);
    const before = counts();
    for (const path of [`/agent-api/decisions/${decision.id}/act`, `/agent-api/decisions/${decision.id}/act-options`]) {
      const res = await s1Request(web.base, path.endsWith("options") ? "GET" : "POST", `${OPS}${path}`, path.endsWith("options") ? undefined : investigation(), { "X-Ops-Run-Token": runToken });
      assert.equal(res.status, 404, res.text);
    }
    assert.equal(counts(), before);
    assert.equal(get(decision.id).actionRun, null);
    store.updateAgentRun(created.id, { status: "completed", finishedAt: Date.now() });
  });

  it("is not reachable from any MCP tool or from the ops-hub MCP of the agents", () => {
    const sources = ["../src/mcp.ts", "../hooks/ops-hub-mcp.mjs"].map((file) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8"));
    for (const source of sources) assert.doesNotMatch(source, /\/act(?:-options)?[`"'/]/);
  });

  it("answers 404 for both routes while the operations plugin is off", async () => {
    const decision = open();
    delegation.updateSettings({ features: { operations: false, delegated: true } });
    try {
      assert.equal((await post(decision.id, investigation())).status, 404);
      assert.equal((await s1Request(web.base, "GET", `${OPS}/decisions/${decision.id}/act-options`)).status, 404);
    } finally {
      delegation.updateSettings({ features: { operations: true, delegated: true } });
    }
    assert.equal(get(decision.id).actionRun, null);
  });
});

describe("act-options", () => {
  const options = async (id: string) => s1Request(web.base, "GET", `${OPS}/decisions/${id}/act-options`);

  it("lists the assistants that are not archived with the suggested ones, the workspaces with their repos and the text templates", async () => {
    const decision = open();
    const res = await options(decision.id);
    assert.equal(res.status, 200, res.text);
    const body = res.json as ActOptions;
    assert.deepEqual(body.agents.map((agent) => agent.name).sort(), ["Author", "Draft", "Other", "Target"]);
    const byName = Object.fromEntries(body.agents.map((agent) => [agent.name, agent]));
    assert.deepEqual(byName.Other, { id: cast.other.id, name: "Other", area: "Finance", state: "active", suggested: false, busy: false });
    assert.deepEqual(byName.Draft, { id: cast.draft.id, name: "Draft", area: null, state: "draft", suggested: false, busy: false });
    assert.deepEqual(body.agents.filter((agent) => agent.suggested).map((agent) => agent.name), ["Target"]);
    const pilot = body.workspaces.find((workspace) => workspace.name === "pilot");
    assert.deepEqual(pilot?.repos.sort(), ["repo-a", "repo-b"]);
    assert.deepEqual(body.workspaces.find((workspace) => workspace.name === "nested")?.repos, [], "a folder inside a repository is not a git root");
    assert.deepEqual(body.workspaces.find((workspace) => workspace.name === "ghost")?.repos, [], "a missing folder is not listed");
    assert.equal(body.suggestedQuestion, decision.question);
    assert.equal(body.suggestedTitle, decision.question.slice(0, 100));
    assert.equal(body.suggestedPrompt, `Context: an Operations decision.\nQuestion: ${decision.question}\nOptions: ${OPTIONS.join("; ")}\nChosen: not chosen yet\n\nTask: <describe what to do>\n\nReport back what you changed and what you could not do.`);
  });

  it("suggests the author itself when none of its consults covers the decision, and the chosen option once there is one", async () => {
    const decision = open({ projects: ["beta"], question: "A question about the beta numbers and their meaning?" });
    const body = (await options(decision.id)).json as ActOptions;
    assert.deepEqual(body.agents.filter((agent) => agent.suggested).map((agent) => agent.name), ["Other"]);
    const none = open({ projects: [], question: "A decision that belongs to no project at all?" });
    assert.deepEqual(((await options(none.id)).json as ActOptions).agents.filter((agent) => agent.suggested).map((agent) => agent.name), ["Author"]);
    assert.equal((await patch(none.id, { status: "resolved", resolution: "x", chosenOption: "Apply the fix" })).status, 200);
    assert.match(((await options(none.id)).json as ActOptions).suggestedPrompt, /\nChosen: Apply the fix\n/);
    store.updateAgent(cast.author.id, { state: "archived" });
    assert.deepEqual(((await options(none.id)).json as ActOptions).agents.filter((agent) => agent.suggested), []);
    assert.equal((await options("missing")).status, 404);
  });

  it("cuts the suggested title at 100 characters", async () => {
    const decision = open({ question: `Why is ${"the nightly export of every region ".repeat(6)}failing again?` });
    const body = (await options(decision.id)).json as ActOptions;
    assert.equal(body.suggestedTitle.length, 100);
    assert.equal(body.suggestedTitle, decision.question.slice(0, 100));
  });
});
