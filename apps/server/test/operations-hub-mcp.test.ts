import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-hub-mcp-", { HUB_DELEGATION: "1" });

type Json = Record<string, unknown>;
interface HubTool {
  name: string;
  description: string;
  inputSchema: Json;
  request: (args: Json) => { method: string; path: string; query?: Json; body?: Json };
}
interface HubConfig {
  url: string;
  token: string;
  level: "read" | "hub-actions";
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  write: (message: Json) => void;
  timeoutMs?: number;
}
interface HubServer {
  handle(message: unknown): Promise<void>;
  protocol(): string;
}
interface HubModule {
  MAX_TEXT_CHARS: number;
  READ_TOOLS: string[];
  ACTION_TOOLS: string[];
  TOOLS: HubTool[];
  toolsFor(level: string): HubTool[];
  buildUrl(base: string, path: string, query?: Json): string;
  callHub(config: HubConfig, tool: HubTool, args: Json): Promise<{ isError: boolean; text: string }>;
  createOpsHubServer(config: HubConfig): HubServer;
  serveStdio(input: NodeJS.ReadableStream & { setEncoding(encoding: string): void }, config: HubConfig, onDone?: () => void): HubServer;
  configFromEnv(env: Record<string, string | undefined>): HubConfig;
}

const hubPath = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "ops-hub-mcp.mjs");
const hub = (await import(pathToFileURL(hubPath).href)) as HubModule;
const hubTools = await import("../src/operations/hub-tools.js");
const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const token = await import("../src/operations/run-token.js");
const profile = await import("../src/operations/profile.js");
const { openMcpClient } = await import("../src/operations/mcp-client.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Answer questions",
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

interface Recorded {
  url: string;
  init: RequestInit;
}

function fakeConfig(reply: (url: string, init: RequestInit) => Promise<Response> | Response, level: "read" | "hub-actions" = "read"): { config: HubConfig; out: Json[]; calls: Recorded[] } {
  const out: Json[] = [];
  const calls: Recorded[] = [];
  return {
    out,
    calls,
    config: {
      url: "http://127.0.0.1:9/delegation/operations/agent-api/",
      token: "tok",
      level,
      fetch: async (url, init) => {
        calls.push({ url, init });
        return reply(url, init);
      },
      write: (message) => out.push(message),
    },
  };
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use("/delegation/operations", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_projects; DELETE FROM ops_investigations; DELETE FROM ops_messages; DELETE FROM ops_decisions;`);
  store.upsertProject("alpha", "Alpha");
});

describe("tool catalogue", () => {
  it("mirrors the Hub tool lists and hides action tools from read-level agents", () => {
    assert.deepEqual(hub.READ_TOOLS, [...hubTools.READ_HUB_TOOLS]);
    assert.deepEqual(hub.ACTION_TOOLS, [...hubTools.ACTION_HUB_TOOLS]);
    assert.deepEqual(hub.TOOLS.map((tool) => tool.name), [...hubTools.READ_HUB_TOOLS, ...hubTools.ACTION_HUB_TOOLS]);
    assert.deepEqual(hub.toolsFor("read").map((tool) => tool.name), [...hubTools.READ_HUB_TOOLS]);
    assert.deepEqual(hub.toolsFor("hub-actions").map((tool) => tool.name), hubTools.hubToolsFor("hub-actions"));
    assert.deepEqual(hubTools.hubToolsFor("read"), [...hubTools.READ_HUB_TOOLS]);
    assert.equal(hubTools.hubToolName("ops_ask"), "mcp__ops-hub__ops_ask");
  });

  it("tells the agent what to do with each kind of similar answer", () => {
    const text = hub.TOOLS.find((tool) => tool.name === "ops_create_decision")?.description ?? "";
    assert.match(text, /same decision and it is open, call again with its decisionId/);
    assert.match(text, /same decision and already resolved, there is nothing to do/);
    assert.match(text, /different decision, call again with distinct true/);
  });

  it("builds encoded URLs and maps every tool to its endpoint", () => {
    assert.equal(hub.buildUrl("http://h/api/", "/snapshots", { sourceId: "a b", metric: undefined, limit: 2, empty: "" }), "http://h/api/snapshots?sourceId=a+b&limit=2");
    const byName = new Map(hub.TOOLS.map((tool) => [tool.name, tool]));
    const req = (name: string, args: Json = {}) => byName.get(name)?.request(args);
    assert.deepEqual(req("ops_list_projects"), { method: "GET", path: "/projects", query: { limit: undefined, cursor: undefined } });
    assert.deepEqual(req("ops_unmatched_series", { sourceId: "s", limit: 5 }), { method: "GET", path: "/unmatched", query: { sourceId: "s", metric: undefined, limit: 5, cursor: undefined } });
    assert.deepEqual(req("ops_project_overview", { projectId: "a/../b" }), { method: "GET", path: "/projects/a%2F..%2Fb/overview", query: { sourceId: undefined, metric: undefined, limit: undefined, cursor: undefined } });
    assert.deepEqual(req("ops_list_agents"), { method: "GET", path: "/agents", query: { limit: undefined, cursor: undefined } });
    assert.equal(req("ops_latest_report", { agentId: "x" })?.path, "/reports/latest");
    assert.equal(req("ops_snapshots", { sourceId: "s" })?.path, "/snapshots");
    assert.deepEqual(req("ops_decisions", { status: "open" })?.query, { status: "open", limit: undefined, cursor: undefined });
    assert.deepEqual(req("ops_snapshots", { projectId: "alpha", metric: "visits", limit: 20, cursor: "20", full: true })?.query, { projectId: "alpha", sourceId: undefined, snapshotId: undefined, metric: "visits", limit: 20, cursor: "20", full: "true", pointsCursor: undefined, history: undefined });
    assert.equal(req("ops_snapshots", { full: false })?.query?.full, undefined);
    assert.deepEqual(req("ops_snapshots", { sourceId: "s", history: true, snapshotId: "snap-1", pointsCursor: "120" })?.query, { projectId: undefined, sourceId: "s", snapshotId: "snap-1", metric: undefined, limit: undefined, cursor: undefined, full: undefined, pointsCursor: "120", history: "true" });
    assert.deepEqual(req("ops_ask", { agentId: "b", question: "q" })?.body, { agentId: "b", question: "q", projectId: undefined, when: undefined });
    assert.equal(req("ops_ask", { agentId: "b", question: "q", when: "next-run" })?.body?.when, "next-run");
    assert.deepEqual(req("ops_create_decision", { question: "q", options: [], projects: [], topic: "renewal", decisionId: "d1", distinct: true })?.body, { question: "q", options: [], projects: [], owner: undefined, due: undefined, topic: "renewal", decisionId: "d1", distinct: true });
    assert.deepEqual(req("ops_files", { sourceId: "s", action: "search", query: "x", fileGlob: "*.md", depth: 3 }), { method: "GET", path: "/files", query: { sourceId: "s", action: "search", path: undefined, depth: 3, query: "x", fileGlob: "*.md", cursor: undefined } });
    assert.deepEqual(req("ops_memory"), { method: "GET", path: "/memory" });
    assert.deepEqual(req("ops_remember", { text: "t", kind: "caveat", replaces: "n1" }), { method: "POST", path: "/memory", body: { text: "t", kind: "caveat", replaces: "n1" } });
    assert.deepEqual(req("ops_confirm_note", { noteId: "a/b" }), { method: "POST", path: "/memory/a%2Fb/confirm", body: {} });
    assert.deepEqual(req("ops_forget", { noteId: "n1" }), { method: "DELETE", path: "/memory/n1" });
    assert.equal(req("ops_create_decision", { question: "q", options: [], projects: [] })?.path, "/decisions");
    assert.equal(req("ops_notify", { title: "t", body: "b" })?.path, "/notify");
    assert.equal(req("ops_open_investigation", { question: "q", agents: [] })?.path, "/investigations");
    assert.equal(req("ops_propose_delegation", { workspace: "w", title: "t", prompt: "p" })?.path, "/proposals");
  });

  it("reads its settings from the environment", () => {
    const fromEnv = hub.configFromEnv({ OPS_HUB_URL: "http://x", OPS_RUN_TOKEN: "t", OPS_HUB_TOOLS: "hub-actions" });
    assert.equal(fromEnv.url, "http://x");
    assert.equal(fromEnv.token, "t");
    assert.equal(fromEnv.level, "hub-actions");
    const empty = hub.configFromEnv({});
    assert.equal(empty.url, "");
    assert.equal(empty.level, "read");
  });
});

describe("JSON-RPC handling", () => {
  it("negotiates the protocol, lists tools and answers the housekeeping methods", async () => {
    const { config: cfg, out } = fakeConfig(() => json(200, {}));
    const server = hub.createOpsHubServer(cfg);
    await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    assert.equal(server.protocol(), "2025-03-26");
    await server.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    assert.equal(server.protocol(), "2025-11-25");
    await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    await server.handle({ jsonrpc: "2.0", id: 4, method: "ping" });
    await server.handle({ jsonrpc: "2.0", id: 5, method: "resources/list" });
    await server.handle({ jsonrpc: "2.0", id: 6, method: "prompts/list" });
    await server.handle({ jsonrpc: "2.0", id: 7, method: "nope" });
    await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    await server.handle("not an object");
    const byId = new Map(out.map((message) => [message.id, message]));
    assert.equal(((byId.get(1)?.result as Json).serverInfo as Json).name, "ops-hub");
    assert.deepEqual((((byId.get(3)?.result as Json).tools as Json[]) ?? []).map((tool) => tool.name), [...hubTools.READ_HUB_TOOLS]);
    assert.deepEqual(byId.get(4)?.result, {});
    assert.deepEqual(byId.get(5)?.result, { resources: [] });
    assert.deepEqual(byId.get(6)?.result, { prompts: [] });
    assert.equal((byId.get(7)?.error as Json).code, -32601);
    assert.equal((byId.get(null)?.error as Json).code, -32600);
    assert.equal(out.length, 8);
  });

  it("calls the Hub with the run token and reports refusals, network errors and plain text", async () => {
    const replies: (Response | Error)[] = [json(200, [{ id: "a" }]), json(403, { error: "not allowed" }), new Response("oops", { status: 500 }), new Error("connect refused"), new Response("plain", { status: 200 }), new Response("", { status: 200 })];
    const { config: cfg, out, calls } = fakeConfig(() => {
      const next = replies.shift() as Response | Error;
      if (next instanceof Error) throw next;
      return next;
    }, "hub-actions");
    const server = hub.createOpsHubServer(cfg);
    for (let id = 1; id <= 6; id += 1) await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name: id === 2 ? "ops_create_decision" : "ops_list_agents", arguments: id === 2 ? { question: "q", options: [], projects: [] } : {} } });
    await server.handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ops_unknown" } });
    await server.handle({ jsonrpc: "2.0", id: 8, method: "tools/call", params: {} });
    const results = out.map((message) => message.result as { content: { text: string }[]; isError: boolean } | undefined);
    assert.equal(results[0]?.isError, false);
    assert.match(results[0]?.content[0]?.text ?? "", /"id":"a"/);
    assert.equal(results[1]?.isError, true);
    assert.match(results[1]?.content[0]?.text ?? "", /refused the call \(403\): not allowed/);
    assert.match(results[2]?.content[0]?.text ?? "", /\(500\): HTTP 500/);
    assert.match(results[3]?.content[0]?.text ?? "", /could not be reached: connect refused/);
    assert.equal(results[4]?.content[0]?.text, "plain");
    assert.equal(results[5]?.content[0]?.text, "null");
    assert.equal((out[6]?.error as Json).code, -32602);
    assert.equal((out[7]?.error as Json).code, -32602);
    assert.equal(calls[0]?.url, "http://127.0.0.1:9/delegation/operations/agent-api/agents");
    assert.equal((calls[0]?.init.headers as Record<string, string>)["X-Ops-Run-Token"], "tok");
    assert.equal(calls[1]?.init.method, "POST");
    assert.equal((calls[1]?.init.headers as Record<string, string>)["content-type"], "application/json");
  });

  it("accepts only the tools of the run's level", async () => {
    const { config: cfg, out, calls } = fakeConfig(() => json(200, {}));
    const server = hub.createOpsHubServer(cfg);
    for (const [id, name] of hubTools.ACTION_HUB_TOOLS.entries()) {
      await server.handle({ jsonrpc: "2.0", id: id + 1, method: "tools/call", params: { name, arguments: { question: "q", options: [], projects: [], title: "t", body: "b", agents: ["a"], workspace: "w", prompt: "p" } } });
    }
    assert.equal(out.length, hubTools.ACTION_HUB_TOOLS.length);
    for (const message of out) {
      assert.equal((message.error as Json).code, -32602);
      assert.match((message.error as Json).message as string, /unknown tool: ops_/);
    }
    assert.equal(calls.length, 0);
  });

  it("validates ids with the operations id rule before building any path", async () => {
    const { config: cfg, out, calls } = fakeConfig(() => json(200, { ok: true }), "hub-actions");
    const server = hub.createOpsHubServer(cfg);
    const bad: [string, Json][] = [
      ["ops_project_overview", { projectId: ".." }],
      ["ops_project_overview", { projectId: "a/../b" }],
      ["ops_project_overview", { projectId: "." }],
      ["ops_latest_report", { agentId: "../x" }],
      ["ops_latest_report", { projectId: "a b" }],
      ["ops_snapshots", { sourceId: "x?y=1" }],
      ["ops_snapshots", { snapshotId: "../x" }],
      ["ops_ask", { agentId: "..", question: "q" }],
      ["ops_ask", { agentId: "helper", question: "q", projectId: "%2e%2e" }],
      ["ops_create_decision", { question: "q", options: [], projects: ["alpha", "../x"] }],
      ["ops_open_investigation", { question: "q", agents: ["ok", 7] }],
      ["ops_open_investigation", { question: "q", agents: "ok" }],
    ];
    for (const [index, [name, args]] of bad.entries()) await server.handle({ jsonrpc: "2.0", id: index + 1, method: "tools/call", params: { name, arguments: args } });
    assert.equal(calls.length, 0);
    for (const message of out) {
      const result = message.result as { isError: boolean; content: { text: string }[] };
      assert.equal(result.isError, true);
      assert.match(result.content[0]?.text ?? "", /^invalid arguments: .*must match/);
    }
    await server.handle({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "ops_project_overview", arguments: { projectId: "alpha.v2" } } });
    await server.handle({ jsonrpc: "2.0", id: 100, method: "tools/call", params: { name: "ops_latest_report", arguments: { agentId: "a-1", projectId: "alpha" } } });
    assert.deepEqual(
      calls.map((call) => call.url),
      ["http://127.0.0.1:9/delegation/operations/agent-api/projects/alpha.v2/overview", "http://127.0.0.1:9/delegation/operations/agent-api/reports/latest?agentId=a-1&projectId=alpha"],
    );
  });

  it("refuses a call that misses a required id without calling the Hub", async () => {
    const { config: cfg, out, calls } = fakeConfig(() => json(200, { ok: true }), "hub-actions");
    const server = hub.createOpsHubServer(cfg);
    const missing: [string, Json, RegExp][] = [
      ["ops_project_overview", {}, /projectId is required/],
      ["ops_project_overview", { projectId: null }, /projectId is required/],
      ["ops_project_overview", { projectId: "" }, /projectId is required/],
      ["ops_project_overview", { projectId: 7 }, /projectId must match/],
      ["ops_ask", { question: "q" }, /agentId is required/],
      ["ops_create_decision", { question: "q", options: [] }, /projects is required/],
      ["ops_open_investigation", { question: "q" }, /agents is required/],
    ];
    for (const [index, [name, args]] of missing.entries()) await server.handle({ jsonrpc: "2.0", id: index + 1, method: "tools/call", params: { name, arguments: args } });
    assert.equal(calls.length, 0);
    assert.equal(out.length, missing.length);
    for (const [index, message] of out.entries()) {
      const result = message.result as { isError: boolean; content: { text: string }[] };
      assert.equal(result.isError, true);
      assert.match(result.content[0]?.text ?? "", /^invalid arguments: /);
      assert.match(result.content[0]?.text ?? "", missing[index]?.[2] as RegExp);
    }
    await server.handle({ jsonrpc: "2.0", id: 50, method: "tools/call", params: { name: "ops_latest_report", arguments: {} } });
    await server.handle({ jsonrpc: "2.0", id: 51, method: "tools/call", params: { name: "ops_ask", arguments: { agentId: "helper", question: "q" } } });
    assert.deepEqual(
      calls.map((call) => call.url),
      ["http://127.0.0.1:9/delegation/operations/agent-api/reports/latest", "http://127.0.0.1:9/delegation/operations/agent-api/ask"],
    );
    assert.ok(calls.every((call) => !call.url.includes("undefined")));
  });

  it("refuses tool calls when started without a Hub address or token", async () => {
    const { config: cfg, out } = fakeConfig(() => json(200, {}));
    const server = hub.createOpsHubServer({ ...cfg, token: "" });
    await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ops_list_agents" } });
    const result = out[0]?.result as { isError: boolean; content: { text: string }[] };
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /without a Hub address or run token/);
  });

  it("truncates very long answers", async () => {
    const { config: cfg, out } = fakeConfig(() => new Response("x".repeat(90_000), { status: 200 }));
    await hub.createOpsHubServer(cfg).handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ops_list_agents" } });
    const text = (out[0]?.result as { content: { text: string }[] }).content[0]?.text ?? "";
    assert.match(text, /\(truncated at 45000 characters: narrow the call with projectId, sourceId or metric, or page with cursor\)$/);
    assert.equal(text.length, hub.MAX_TEXT_CHARS);
  });

  it("serves line-delimited JSON on a stream, reports parse errors and finishes after the input ends", async () => {
    const { config: cfg, out } = fakeConfig(() => {
      throw new Error("boom");
    });
    const input = new PassThrough();
    let done = false;
    hub.serveStdio(input, cfg, () => {
      done = true;
    });
    input.write(`{"jsonrpc":"2.0","id":1,"method":"ping"}\n\n{bad json}\n`);
    input.write(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"ops_list_agents"}}`);
    input.end();
    for (let tries = 0; tries < 100 && !done; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(done, true);
    assert.deepEqual(out[0], { jsonrpc: "2.0", id: 1, result: {} });
    assert.equal((out[1]?.error as Json).code, -32700);
    assert.match(((out[2]?.result as { content: { text: string }[] }).content[0]?.text ?? ""), /could not be reached: boom/);
  });
});

describe("stdio server against a running Hub", () => {
  const launch = (runToken: string, level: "read" | "hub-actions") =>
    openMcpClient({
      command: process.execPath,
      args: [hubPath],
      env: { OPS_HUB_URL: `${web.base}/delegation/operations/agent-api`, OPS_RUN_TOKEN: runToken, OPS_HUB_TOOLS: level },
      timeoutMs: 15_000,
    });

  it("answers reads, records asks and has its action calls refused for a read-level agent", async () => {
    const helper = store.createAgent("Helper", config());
    const agent = store.createAgent("Reader", config({ permissions: { level: "read", consults: [helper.id] } }));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const client = await launch(token.issueRunToken(run.id), "read");
    try {
      assert.deepEqual((await client.listTools()).map((tool) => tool.name), [...hubTools.READ_HUB_TOOLS]);
      const agents = (JSON.parse(await client.callTool("ops_list_agents")) as { agents: { id: string; consultable: boolean }[] }).agents;
      assert.deepEqual(agents.find((item) => item.id === helper.id)?.consultable, true);
      const projects = JSON.parse(await client.callTool("ops_list_projects")) as { total: number; nextCursor: string | null; projects: { id: string; slug: string; name: string; sourceIds: string[] }[] };
      assert.deepEqual(projects.projects, [{ id: "alpha", slug: "alpha", name: "Alpha", sourceIds: [] }]);
      assert.equal(projects.total, 1);
      assert.equal(projects.nextCursor, null);
      const asked = JSON.parse(await client.callTool("ops_ask", { agentId: helper.id, question: "How are visits?" })) as { status: string; requestId: string };
      assert.equal(asked.status, "queued");
      await assert.rejects(client.callTool("ops_create_decision", { question: "Renew?", options: ["yes"], projects: ["alpha"] }), /unknown tool: ops_create_decision/);
      await assert.rejects(client.callTool("ops_ask", { agentId: "stranger", question: "Q?" }), /refused the call \(403\)/);
    } finally {
      await client.close();
    }
  });

  it("lets a hub-actions agent create a decision and loses access once the run ends", async () => {
    const agent = store.createAgent("Chief", config({ permissions: { level: "hub-actions", consults: [] } }));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const client = await launch(token.issueRunToken(run.id), "hub-actions");
    try {
      assert.deepEqual((await client.listTools()).map((tool) => tool.name), hubTools.hubToolsFor("hub-actions"));
      const decision = JSON.parse(await client.callTool("ops_create_decision", { question: "Renew the plan?", options: ["yes", "no"], projects: ["alpha"] })) as { id: string; outcome: string };
      assert.equal(decision.outcome, "created");
      assert.equal((await import("../src/operations/decision-store.js")).getDecision(decision.id)?.status, "open");
      store.updateAgentRun(run.id, { status: "completed" });
      await assert.rejects(client.callTool("ops_list_agents"), /refused the call \(401\)/);
    } finally {
      await client.close();
    }
  });

  it("is the script the run config starts for the ops-hub server", () => {
    assert.equal(profile.opsHubScript(), hubPath);
    const entry = profile.opsHubServerEntry("t".repeat(43), "read") as { command: string; args: string[]; env: Record<string, string> };
    assert.equal(entry.command, process.execPath);
    assert.deepEqual(entry.args, [hubPath]);
    assert.match(entry.env.OPS_HUB_URL ?? "", /^http:\/\/127\.0\.0\.1:\d+\/delegation\/operations\/agent-api$/);
    assert.equal(entry.env.OPS_HUB_TOOLS, "read");
  });
});
