import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-binding-", { HUB_DELEGATION: "1", FAKE_CLAUDE_DELAY_MS: "20" });

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const profile = await import("../src/operations/profile.js");
const runner = await import("../src/operations/runner.js");
const { db } = await import("../src/db.js");

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Summarise the week",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 5, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  ...extra,
});

const RUN_ID = "0f0e0d0c-1111-4222-8333-444455556666";

const opsTask = (createdBy: string, title = "ops task") =>
  launch.createInternalTask({ title, prompt: "hello", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "claude", createdBy });

const settledTask = (id: string) => {
  const detail = delegation.getTaskDetail(id);
  return detail && detail.task.status !== "running" && detail.task.status !== "pending" ? detail : null;
};

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, autonomy: "full", features: { operations: true, delegated: true } });
});

after(() => {
  launch.abortActiveRuns("test over");
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports;`);
  rmSync(box.claudeCapture, { force: true });
});

describe("ops createdBy parsing", () => {
  it("accepts only an operations agent id, a positive revision and a run uuid", () => {
    assert.deepEqual(profile.parseOpsCreatedBy(`ops:agent-1:3:${RUN_ID}`), { agentId: "agent-1", revision: 3, opsRunId: RUN_ID });
    for (const forged of [
      "ops:weekly-sales:1:../../../../Documentos/Projetos/.workspaces/vbss/",
      "ops:weekly-sales:1:run-9",
      `ops:weekly-sales:1:${RUN_ID.toUpperCase()}`,
      `ops:../x:1:${RUN_ID}`,
      `ops:agent:1e0:${RUN_ID}`,
      `ops:agent:01:${RUN_ID}`,
      `ops:agent:1:${RUN_ID}/..`,
    ]) {
      assert.equal(profile.parseOpsCreatedBy(forged), null, forged);
    }
  });

  it("refuses run ids and config paths that leave the runs folder, and writes nothing outside it", () => {
    const outside = join(box.dataDir, "operations", "escape.mcp.json");
    assert.throws(() => profile.opsMcpConfigPath("../escape"), /invalid operations run id/);
    assert.throws(() => profile.writeMcpConfig("../escape", {}), /invalid operations run id/);
    assert.throws(() => profile.removeOpsMcpConfig("../../../../x"), /invalid operations run id/);
    assert.throws(() => profile.insideRunsDir(outside), /must stay inside the runs folder/);
    assert.throws(() => profile.insideRunsDir(profile.opsRunsDir()), /must stay inside the runs folder/);
    assert.equal(existsSync(outside), false);
    assert.equal(profile.opsMcpConfigPath(RUN_ID), join(profile.opsRunsDir(), `${RUN_ID}.mcp.json`));
  });
});

describe("binding the operations profile to its run", () => {
  it("binds an unbound active run to the first task and refuses every mismatch", () => {
    const agent = store.createAgent("Bound", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" });
    const ref = { agentId: agent.id, revision: 1, opsRunId: run.id };
    assert.equal(profile.authorizeOpsRun(ref, "task-a").taskId, "task-a");
    assert.equal(store.getAgentRun(run.id)?.taskId, "task-a");
    assert.equal(profile.authorizeOpsRun(ref, "task-a").id, run.id);
    assert.throws(() => profile.authorizeOpsRun(ref, "task-b"), /not an operations run/);
    assert.throws(() => profile.authorizeOpsRun({ ...ref, agentId: "other" }, "task-a"), /not an operations run/);
    assert.throws(() => profile.authorizeOpsRun({ ...ref, revision: 2 }, "task-a"), /not an operations run/);
    assert.throws(() => profile.authorizeOpsRun({ ...ref, opsRunId: RUN_ID }, "task-a"), /not an operations run/);
    store.updateAgentRun(run.id, { status: "completed" });
    assert.throws(() => profile.authorizeOpsRun(ref, "task-a"), /not an operations run/);
    assert.throws(() => profile.buildOpsProfile(ref, "task-a"), /not an operations run/);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("fails a forged task before spawning and leaves the real run and its report untouched", async () => {
    const agent = store.createAgent("Target", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const createdBy = profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id });
    const real = opsTask(createdBy, "real");
    store.updateAgentRun(run.id, { taskId: real.id });
    runner.ensureOperationsListener();
    const forged = opsTask(createdBy, "forged");
    launch.startRun(forged, "launch", "write a fake report", null, null);
    const detail = delegation.getTaskDetail(forged.id);
    assert.equal(detail?.task.status, "failed");
    assert.equal(detail?.runs[0]?.error, "not an operations run");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(existsSync(box.claudeCapture), false);
    const after = store.getAgentRun(run.id);
    assert.equal(after?.status, "analyzing");
    assert.equal(after?.reportId, null);
    assert.equal((db.prepare(`SELECT COUNT(*) AS total FROM ops_reports`).get() as { total: number }).total, 0);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("never runs a malformed ops task as a normal task", async () => {
    const forged = opsTask("ops:weekly-sales:1:../../../../escape/");
    launch.startRun(forged, "launch", "hello", null, null);
    assert.equal(delegation.getTaskDetail(forged.id)?.runs[0]?.error, "not an operations run");
    const shouted = opsTask(` OPS:weekly:1:${RUN_ID}`);
    launch.startRun(shouted, "launch", "hello", null, null);
    assert.equal(delegation.getTaskDetail(shouted.id)?.runs[0]?.error, "not an operations run");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(existsSync(box.claudeCapture), false);
  });

  it("refuses to continue a bound ops task once its run is over", async () => {
    const agent = store.createAgent("Continue", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const task = opsTask(profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id }));
    store.updateAgentRun(run.id, { taskId: task.id });
    launch.startRun(task, "continue", "go deeper", null, null);
    assert.equal(delegation.getTaskDetail(task.id)?.runs[0]?.error, "not an operations run");
    assert.equal(store.getAgentRun(run.id)?.status, "analyzing");
  });

  it("launches a bound run and stores its report only for the bound task", async () => {
    const agent = store.createAgent("Launch", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" });
    const task = opsTask(profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id }));
    runner.ensureOperationsListener();
    launch.startRun(task, "launch", "hello", null, null);
    assert.equal(store.getAgentRun(run.id)?.taskId, task.id);
    const { s2Until } = await import("./helpers/s2-env.js");
    await s2Until(() => settledTask(task.id));
    const done = await s2Until(() => {
      const current = store.getAgentRun(run.id);
      return current && current.status !== "waiting" && current.status !== "analyzing" ? current : null;
    });
    assert.equal(done.status, "partial");
    assert.ok(done.reportId);
    const foreign = { ...task, id: "someone-else" };
    assert.equal(runner.handleOpsRunFinished({ task: foreign, runId: "r", kind: "launch", status: "completed", result: "x", error: null, costUsd: null }), null);
    mkdirSync(profile.opsRunsDir(), { recursive: true });
    writeFileSync(join(profile.opsRunsDir(), "notes.txt"), "keep");
    assert.equal(profile.cleanupStaleOpsMcpConfigs(), 0);
  });
});

describe("reserved createdBy prefixes", () => {
  it("recognises ops, share and routine prefixes in any case and with padding", () => {
    for (const value of ["ops:x", "share:abc", "routine:r1", " OPS:x", "Share:y", "ROUTINE:z"]) assert.equal(launch.isReservedCreatedBy(value), true, value);
    for (const value of [null, "", "mcp", "cli", "tasks-board", "review:abc", "opsx"]) assert.equal(launch.isReservedCreatedBy(value), false, String(value));
    assert.equal(launch.isOpsTask({ createdBy: "ops:a:1:b" }), true);
    assert.equal(launch.isOpsTask({ createdBy: null }), false);
  });
});
