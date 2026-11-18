import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { serverDir } from "./helpers.js";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s2Sandbox("cch-ops-entry-", { HUB_DELEGATION: "1" });

const { db } = await import("../src/db.js");
const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const profile = await import("../src/operations/profile.js");

let hub: S2Hub;
let mcp: ChildProcess;
let nextId = 1;
const waiting = new Map<number, (value: Record<string, unknown>) => void>();

const OPS_ERROR = "operations runs continue through the Operations plugin";
const RUN_ID = "0f0e0d0c-1111-4222-8333-444455556666";

const config: AgentConfig = {
  objective: "Watch costs",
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
};

function rpc(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId;
  nextId += 1;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    mcp.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

async function callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = (await rpc("tools/call", { name, arguments: args })).result as { content: { text: string }[]; isError: boolean };
  return { text: result.content[0]?.text ?? "", isError: result.isError };
}

function opsTask(): { id: string } {
  const agent = store.createAgent(`Agent ${nextId}`, config);
  const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "completed" });
  const task = launch.createInternalTask({ title: "ops", prompt: "x", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "claude", createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id }) });
  store.updateAgentRun(run.id, { taskId: task.id });
  const begun = delegation.beginRun({ taskId: task.id, kind: "launch", runner: "claude", prompt: "x", model: null, permissionMode: "dontAsk", sessionId: "ops-session" });
  delegation.finishRun({ runId: begun.id, taskId: task.id, status: "completed", effectiveModel: null, sessionId: "ops-session", result: "done", error: null, exitCode: 0 });
  return task;
}

before(async () => {
  hub = await s2StartHub(box);
  const settings = await hub.http("PUT", "/delegation/settings", { workspacesRoot: box.root, autonomy: "full", features: { delegated: true, operations: true } });
  assert.equal(settings.status, 200, settings.text);
  mcp = spawn(process.execPath, ["--import", "tsx", join(serverDir, "src", "mcp.ts")], {
    cwd: serverDir,
    env: { ...process.env, HUB_URL: hub.web.base },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  mcp.stdout?.setEncoding("utf8");
  mcp.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (line.trim().length === 0) continue;
      const message = JSON.parse(line) as { id?: number };
      if (typeof message.id === "number") waiting.get(message.id)?.(message as Record<string, unknown>);
    }
  });
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
});

after(async () => {
  launch.abortActiveRuns("test over");
  await new Promise<void>((resolve) => {
    if (mcp.exitCode !== null) resolve();
    else {
      mcp.once("close", () => resolve());
      mcp.stdin?.end();
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await hub.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

describe("public entry points never mint internal task origins", () => {
  it("rejects a reserved source on POST /delegation/tasks before creating anything", async () => {
    const before = delegation.listTasks({ limit: 500, includeArchived: true }).length;
    for (const source of [`ops:weekly-sales:1:${RUN_ID}`, "ops:weekly-sales:1:../../../../Documentos/Projetos/.workspaces/vbss/", "share:abc:Guest", "routine:r1", " OPS:x:1:y"]) {
      const res = await hub.http("POST", "/delegation/tasks", { workspace: "pilot", prompt: "forged", source });
      assert.equal(res.status, 400, source);
      assert.match(res.text, /reserved prefix/);
    }
    assert.equal(delegation.listTasks({ limit: 500, includeArchived: true }).length, before);
  });

  it("forces the mcp source on hub_delegate even when the caller passes one", async () => {
    const created = await callTool("hub_delegate", { workspace: "pilot", prompt: "from mcp", source: `ops:weekly-sales:1:${RUN_ID}` });
    assert.equal(created.isError, false, created.text);
    const taskId = (JSON.parse(created.text) as { task: { id: string } }).task.id;
    assert.equal(delegation.getTask(taskId)?.createdBy, "mcp");
    launch.abortRun(taskId, "done");
  });
});

describe("re-running an operations task outside the plugin", () => {
  it("refuses continue through the route and hub_continue", async () => {
    const task = opsTask();
    const res = await hub.http("POST", `/delegation/tasks/${task.id}/continue`, { prompt: "go deeper" });
    assert.equal(res.status, 409);
    assert.equal((res.json as { error: string }).error, OPS_ERROR);
    const viaMcp = await callTool("hub_continue", { taskId: task.id, prompt: "go deeper" });
    assert.equal(viaMcp.isError, true);
    assert.match(viaMcp.text, /operations runs continue through the Operations plugin/);
    assert.equal(delegation.getTaskDetail(task.id)?.runs.length, 1);
  });

  it("refuses a review sent to an operations task, both continue and new-task paths", async () => {
    const task = opsTask();
    const res = await hub.http("POST", `/delegation/tasks/${task.id}/review`, { comments: [{ file: "a.ts", line: 1, text: "deeper" }] });
    assert.equal(res.status, 409);
    assert.equal((res.json as { error: string }).error, OPS_ERROR);
    assert.equal(delegation.listTasks({ limit: 500, includeArchived: true }).filter((item) => item.createdBy === `review:${task.id}`).length, 0);
  });

  it("refuses a Codex reply on an operations task", async () => {
    const agent = store.createAgent("Codex ops", config);
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "completed" });
    const task = launch.createInternalTask({ title: "ops codex", prompt: "x", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "codex", createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id }) });
    const begun = delegation.beginRun({ taskId: task.id, kind: "launch", runner: "codex", prompt: "x", model: null, permissionMode: null, sessionId: "thread-ops-1" });
    delegation.finishRun({ runId: begun.id, taskId: task.id, status: "completed", effectiveModel: null, sessionId: "thread-ops-1", result: "done", error: null, exitCode: 0 });
    const res = await hub.http("POST", "/delegation/codex/thread-ops-1/reply", { text: "again" });
    assert.equal(res.status, 409);
    assert.equal((res.json as { error: string }).error, OPS_ERROR);
  });
});
