import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures, freePort } from "./helpers.js";
import { s1Request, s1Sandbox } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { Server } from "node:http";
import type { ProposalRecord } from "../src/operations/types.js";
import type { TaskRecord } from "../src/delegation-types.js";

const port = await freePort();
const box = s1Sandbox("cch-ops-provenance-", {
  HUB_DELEGATION: "1",
  HUB_PORT: String(port),
  HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([join(fixtures, "fake-claude.mjs")]),
});
const capturePath = join(box.tmp, "claude-capture.json");
process.env.FAKE_CLAUDE_CAPTURE = capturePath;

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const actions = await import("../src/operations/hub-actions.js");
const executor = await import("../src/executor.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { reportsRouter } = await import("../src/reports-routes.js");
const { tasksRouter } = await import("../src/tasks-routes.js");
const { localDate } = await import("../src/second-brain.js");
const { db } = await import("../src/db.js");

const base = `http://127.0.0.1:${port}`;
let server: Server;

interface Capture {
  argv: string[];
  env: { HUB_TASK_ID: string | null; HUB_RUN_ID: string | null };
}

function brainFiles(dir: string = box.brain): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) Object.assign(out, brainFiles(full));
    else out[relative(box.brain, full)] = readFileSync(full, "utf8");
  }
  return out;
}

const hubSource = (): string => join(box.brain, "fontes", "hub", `${localDate()}.md`);

const taskDone = (id: string): Promise<boolean> => s2Until(() => (!launch.isTaskActive(id) && delegation.getTask(id)?.status !== "pending" ? true : null), 30_000);

const idle = (): Promise<boolean> =>
  s2Until(() => (delegation.listTasks({ limit: 500, includeArchived: true }).some((task) => task.status === "running" || task.status === "pending") ? null : true), 30_000);

const capture = (): Capture => JSON.parse(readFileSync(capturePath, "utf8")) as Capture;

const disallowed = (argv: string[]): string[] => {
  const start = argv.indexOf("--disallowedTools");
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < argv.length && !(argv[i] as string).startsWith("--"); i += 1) out.push(argv[i] as string);
  return out;
};

async function runTask(createdTask: () => Promise<TaskRecord>): Promise<{ task: TaskRecord; capture: Capture | null }> {
  rmSync(capturePath, { force: true });
  const task = await createdTask();
  await taskDone(task.id);
  return { task: delegation.getTask(task.id) as TaskRecord, capture: existsSync(capturePath) ? capture() : null };
}

async function approved(prompt: string): Promise<{ task: TaskRecord; capture: Capture | null; proposal: ProposalRecord }> {
  const pending = actions.createProposal({ agentId: "chief", runId: null, workspace: "pilot", repo: null, title: prompt, prompt });
  let proposal: ProposalRecord | null = null;
  const ran = await runTask(async () => {
    const response = await s1Request(base, "POST", `/delegation/operations/proposals/${pending.id}/approve`, {});
    assert.equal(response.status, 200, response.text);
    proposal = response.json as ProposalRecord;
    return delegation.getTask(proposal.taskId as string) as TaskRecord;
  });
  return { ...ran, proposal: proposal as unknown as ProposalRecord };
}

async function delegateViaApi(body: Record<string, unknown>): Promise<{ task: TaskRecord; capture: Capture | null }> {
  return runTask(async () => {
    const response = await s1Request(base, "POST", "/delegation/tasks", { workspace: "pilot", source: "mcp", ...body });
    assert.equal(response.status, 201, response.text);
    return (response.json as { task: TaskRecord }).task;
  });
}

before(async () => {
  actions.useOpsNotifier({ status: async () => ({ supported: false, appId: "test", toastsEnabled: null, appEnabled: null, registered: null, error: null }), show: async () => ({ ok: true, via: null, reason: null }) });
  delegation.updateSettings({ workspacesRoot: box.root, secondBrainRoot: box.brain, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use("/delegation/operations", operationsRouter());
  app.use("/delegation", reportsRouter());
  app.use("/delegation", tasksRouter());
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(port, "127.0.0.1", () => resolve(listening));
  });
});

after(async () => {
  await idle().catch(() => true);
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(async () => {
  await idle();
  db.exec(`DELETE FROM ops_proposals;`);
  rmSync(join(box.brain, "fontes", "hub"), { recursive: true, force: true });
});

describe("tasks started by an approved Operations proposal", () => {
  it("run without the hub MCP tools while a normal delegated task keeps them", async () => {
    const proposal = await approved("Tidy the notes");
    assert.ok(proposal.capture);
    assert.deepEqual(disallowed(proposal.capture.argv), [...executor.HUB_MCP_DENY_RULES]);
    assert.ok(executor.HUB_MCP_DENY_RULES.includes("mcp__cchub"));
    assert.equal(proposal.capture.env.HUB_TASK_ID, proposal.task.id);
    const normal = await delegateViaApi({ prompt: "plain work" });
    assert.ok(normal.capture);
    assert.equal(normal.capture.argv.includes("--disallowedTools"), false);
  });

  it("does not expect the hub MCP at startup when the run goes without it", () => {
    const configPath = join(box.home, ".claude.json");
    writeFileSync(configPath, JSON.stringify({ mcpServers: { cchub: { type: "stdio", command: "node", args: ["mcp.js"] } } }));
    try {
      const options = { cwd: box.contextDir, env: { HUB_TRACK_SDK: "1" }, hooksViaSettings: false };
      assert.equal(executor.startupExpectations(options).hubMcp, true);
      assert.equal(executor.startupExpectations({ ...options, withoutHubMcp: true }).hubMcp, false);
    } finally {
      rmSync(configPath, { force: true });
    }
  });

  it("tags a task delegated with the ids of a proposal run, transitively, and the vault stays byte-identical", async () => {
    const before = brainFiles();
    const proposal = await approved("Tidy the notes folder");
    assert.ok(proposal.capture?.env.HUB_RUN_ID);
    const marker = `ops-proposal:${proposal.proposal.id}:child`;
    const child = await delegateViaApi({ prompt: "child delegated by the proposal task", parentTaskId: proposal.capture.env.HUB_TASK_ID, parentRunId: proposal.capture.env.HUB_RUN_ID });
    assert.equal(child.task.createdBy, marker);
    assert.ok(child.capture);
    assert.deepEqual(disallowed(child.capture.argv), [...executor.HUB_MCP_DENY_RULES]);
    const report = await s1Request(base, "POST", "/delegation/reports", { taskId: child.task.id, text: "child report", kind: "result" });
    assert.equal(report.status, 201);
    const grandchild = await delegateViaApi({ prompt: "grandchild", parentTaskId: child.capture.env.HUB_TASK_ID, parentRunId: child.capture.env.HUB_RUN_ID });
    assert.equal(grandchild.task.createdBy, marker);
    const parentSession = delegation.getTaskDetail(proposal.task.id)?.runs[0]?.sessionId;
    assert.ok(parentSession);
    const bySession = await delegateViaApi({ prompt: "child known by its session", originEnvSessionId: parentSession });
    assert.equal(bySession.task.createdBy, marker);
    await idle();
    assert.deepEqual(brainFiles(), before);
    assert.equal(existsSync(hubSource()), false);
  });

  it("refuses a Codex child of an Operations task", async () => {
    const proposal = await approved("Codex child");
    const response = await s1Request(base, "POST", "/delegation/tasks", { workspace: "pilot", prompt: "codex child", runner: "codex", source: "mcp", parentTaskId: proposal.task.id, parentRunId: proposal.capture?.env.HUB_RUN_ID });
    assert.equal(response.status, 400);
    assert.match(response.text, /Operations/);
  });

  it("tags the child of an operations run so it never runs nor writes to the vault", async () => {
    const before = brainFiles();
    const opsMarker = `ops:watcher:1:${randomUUID()}`;
    const parent = launch.createInternalTask({ title: "Operations: Watcher", prompt: "watch", workspace: "pilot", cwd: box.contextDir, addDirs: [], runner: "claude", createdBy: opsMarker });
    launch.failRunAtStart(parent, "launch", "watch", null, "parent run over");
    const parentRunId = delegation.getTaskDetail(parent.id)?.runs[0]?.id;
    assert.ok(parentRunId);
    const child = await delegateViaApi({ prompt: "child of an ops run", parentTaskId: parent.id, parentRunId });
    assert.equal(child.task.createdBy, `${opsMarker}:child`);
    assert.equal(child.capture, null);
    assert.equal(child.task.status, "failed");
    assert.match(delegation.getTaskDetail(child.task.id)?.runs[0]?.error ?? "", /not an operations run/);
    await idle();
    assert.deepEqual(brainFiles(), before);
  });

  it("ignores run ids that do not belong to the given task", async () => {
    const proposal = await approved("Mismatch");
    const plain = await delegateViaApi({ prompt: "plain parent" });
    const child = await delegateViaApi({ prompt: "child with a foreign run id", parentTaskId: proposal.task.id, parentRunId: plain.capture?.env.HUB_RUN_ID });
    assert.equal(child.task.createdBy, "mcp");
  });

  it("keeps normal delegated tasks and their children writing to the hub source", async () => {
    const parent = await delegateViaApi({ prompt: "normal parent", title: "Normal parent" });
    assert.equal(parent.task.createdBy, "mcp");
    const child = await delegateViaApi({ prompt: "normal child", title: "Normal child", parentTaskId: parent.capture?.env.HUB_TASK_ID, parentRunId: parent.capture?.env.HUB_RUN_ID });
    assert.equal(child.task.createdBy, "mcp");
    assert.ok(child.capture);
    assert.equal(child.capture.argv.includes("--disallowedTools"), false);
    const report = await s1Request(base, "POST", "/delegation/reports", { taskId: child.task.id, text: "normal child report", kind: "note" });
    assert.equal(report.status, 201);
    const text = await s2Until(() => {
      const content = existsSync(hubSource()) ? readFileSync(hubSource(), "utf8") : "";
      return /Normal child \(claude, via mcp\)/.test(content) && /report note — normal child report/.test(content) ? content : null;
    }, 10_000);
    assert.match(text, /task delegated · pilot · Normal parent \(claude, via mcp\)/);
  });
});
