import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, AgentNote } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-memory-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const memory = await import("../src/operations/agent-memory.js");
const token = await import("../src/operations/run-token.js");
const runner = await import("../src/operations/runner.js");
const profile = await import("../src/operations/profile.js");
const validation = await import("../src/operations/validation.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const API = "/ops/agent-api";
const DAY = 86_400_000;
let web: S1Listening;

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the numbers",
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

const withMemory = (extra: Partial<AgentConfig> = {}): AgentConfig => config({ memory: { mode: "notes", maxNotes: 20, ttlDays: 30 }, ...extra });

function session(agentId: string): { runId: string; call: (method: string, path: string, body?: unknown) => ReturnType<typeof s1Request> } {
  const agent = store.getAgent(agentId);
  const run = store.createAgentRun({ agentId, revision: agent?.currentRevision ?? 1, trigger: "manual", status: "analyzing" });
  const runToken = token.issueRunToken(run.id);
  return { runId: run.id, call: (method, path, body) => s1Request(web.base, method, `${API}${path}`, body, { "X-Ops-Run-Token": runToken }) };
}

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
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
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_agent_notes; DELETE FROM ops_note_writes; DELETE FROM ops_projects;`);
  store.upsertProject("alpha", "Alpha");
});

describe("area and memory configuration", () => {
  it("keeps agents without the new fields exactly as they were and applies the documented defaults", () => {
    const plain = validation.parseAgentConfig(config());
    assert.equal("area" in plain, false);
    assert.equal("memory" in plain, false);
    assert.deepEqual(validation.memoryOf(plain), { mode: "off", maxNotes: 20, ttlDays: 30 });
    const partial = validation.parseAgentConfig({ ...config(), area: "  Finance  ", memory: { mode: "notes" } });
    assert.equal(partial.area, "Finance");
    assert.deepEqual(partial.memory, { mode: "notes", maxNotes: 20, ttlDays: 30 });
    assert.deepEqual(validation.parseAgentConfig({ ...config(), memory: {} }).memory, { mode: "off", maxNotes: 20, ttlDays: 30 });
    assert.equal(validation.parseAgentConfig({ ...config(), area: null }).area, null);
    assert.equal(validation.parseAgentConfig({ ...config(), area: "   " }).area, null);
  });

  it("rejects an area over 40 characters, a non-text area and memory values out of range", () => {
    assert.throws(() => validation.parseAgentConfig({ ...config(), area: "x".repeat(41) }), /at most 40/);
    assert.throws(() => validation.parseAgentConfig({ ...config(), area: 4 }), /string or null/);
    assert.equal(validation.parseAgentConfig({ ...config(), area: "x".repeat(40) }).area?.length, 40);
    assert.throws(() => validation.parseAgentConfig({ ...config(), memory: { mode: "all" } }), /mode must be one of/);
    assert.throws(() => validation.parseAgentConfig({ ...config(), memory: { maxNotes: 0 } }), /between 1 and 50/);
    assert.throws(() => validation.parseAgentConfig({ ...config(), memory: { maxNotes: 51 } }), /between 1 and 50/);
    assert.throws(() => validation.parseAgentConfig({ ...config(), memory: { ttlDays: 366 } }), /between 1 and 365/);
    assert.throws(() => validation.parseAgentConfig({ ...config(), memory: { ttlDays: 1.5 } }), /between 1 and 365/);
    assert.equal(validation.parseAgentConfig({ ...config(), memory: { maxNotes: 50, ttlDays: 365 } }).memory?.maxNotes, 50);
  });

  it("stores area and memory through the agent routes", async () => {
    const created = await s1Request(web.base, "POST", "/ops/agents", { name: "Finance watcher", config: { ...config(), area: "Finance", memory: { mode: "notes", maxNotes: 5, ttlDays: 7 } } });
    assert.equal(created.status, 201);
    const agent = created.json as { id: string; config: AgentConfig };
    assert.equal(agent.config.area, "Finance");
    assert.deepEqual(agent.config.memory, { mode: "notes", maxNotes: 5, ttlDays: 7 });
    assert.equal(store.getAgent(agent.id)?.config.area, "Finance");
  });
});

describe("note store", () => {
  const settings = { maxNotes: 3, ttlDays: 10 };

  it("expires notes lazily from the last confirmation and recomputes with the current ttl", () => {
    const agent = store.createAgent("A", withMemory());
    const first = memory.rememberNote(agent.id, "r1", { text: "Source A lags one day", kind: "learning" }, settings, 1000);
    assert.equal(first.expiresAt, 1000 + 10 * DAY);
    assert.equal(memory.listActiveNotes(agent.id, settings, 1000 + 10 * DAY - 1).length, 1);
    assert.equal(memory.listActiveNotes(agent.id, { maxNotes: 3, ttlDays: 20 }, 1000 + 15 * DAY)[0]?.expiresAt, 1000 + 20 * DAY);
    assert.equal(memory.listActiveNotes(agent.id, settings, 1000 + 15 * DAY).length, 0);
    assert.equal((db.prepare(`SELECT COUNT(*) AS total FROM ops_agent_notes`).get() as { total: number }).total, 0);
  });

  it("confirming a note moves its expiry and evicting removes the least recently confirmed over maxNotes", () => {
    const agent = store.createAgent("A", withMemory());
    const a = memory.rememberNote(agent.id, "r1", { text: "note a", kind: "learning" }, settings, 1000);
    const b = memory.rememberNote(agent.id, "r1", { text: "note b", kind: "baseline" }, settings, 2000);
    memory.rememberNote(agent.id, "r1", { text: "note c", kind: "caveat" }, settings, 3000);
    const confirmed = memory.confirmNote(agent.id, a.id, settings, 4000);
    assert.equal(confirmed.confirmedAt, 4000);
    assert.equal(confirmed.expiresAt, 4000 + 10 * DAY);
    memory.rememberNote(agent.id, "r2", { text: "note d", kind: "learning" }, settings, 5000);
    const left = memory.listActiveNotes(agent.id, settings, 5000).map((note) => note.text);
    assert.deepEqual(left, ["note d", "note a", "note c"]);
    assert.throws(() => memory.confirmNote(agent.id, b.id, settings, 5000), /note not found/);
    assert.equal(memory.listActiveNotes(agent.id, { maxNotes: 1, ttlDays: 10 }, 5000).length, 1);
  });

  it("replaces a note in place, refreshes an identical one and never evicts the notes of the run that is writing", () => {
    const agent = store.createAgent("A", withMemory());
    const one = memory.rememberNote(agent.id, "r1", { text: "old text", kind: "learning" }, settings, 1000);
    const replaced = memory.rememberNote(agent.id, "r2", { text: "new text", kind: "caveat", replaces: one.id }, settings, 2000);
    assert.equal(replaced.id, one.id);
    assert.equal(replaced.text, "new text");
    assert.equal(replaced.kind, "caveat");
    assert.equal(replaced.createdAt, 1000);
    assert.equal(replaced.confirmedAt, 2000);
    const again = memory.rememberNote(agent.id, "r3", { text: "NEW text", kind: "learning" }, settings, 3000);
    assert.equal(again.id, one.id);
    assert.equal(again.confirmedAt, 3000);
    assert.equal(memory.listActiveNotes(agent.id, settings, 3000).length, 1);
    const tight = { maxNotes: 1, ttlDays: 10 };
    memory.rememberNote(agent.id, "r4", { text: "from run four", kind: "learning" }, tight, 4000);
    assert.throws(() => memory.rememberNote(agent.id, "r4", { text: "another from run four", kind: "learning" }, tight, 4001), /already wrote that many/);
    assert.deepEqual(memory.listActiveNotes(agent.id, tight, 4001).map((note) => note.text), ["from run four"]);
  });

  it("validates kind, text length and refuses text that looks like a secret", () => {
    const agent = store.createAgent("A", withMemory());
    assert.throws(() => memory.rememberNote(agent.id, "r", { text: "x", kind: "idea" }, settings), /kind must be one of/);
    assert.throws(() => memory.rememberNote(agent.id, "r", { text: "", kind: "learning" }, settings), /text is required/);
    assert.throws(() => memory.rememberNote(agent.id, "r", { text: "x".repeat(601), kind: "learning" }, settings), /at most 600/);
    assert.throws(() => memory.rememberNote(agent.id, "r", { text: "the key is ghp_abcdefghijklmnopqrstuvwxyz0123456789", kind: "learning" }, settings), /must never hold secrets/);
    assert.equal(memory.rememberNote(agent.id, "r", { text: "x".repeat(600), kind: "learning" }, settings).text.length, 600);
  });

  it("only ever reaches the notes of its own agent", () => {
    const one = store.createAgent("One", withMemory());
    const two = store.createAgent("Two", withMemory());
    const note = memory.rememberNote(one.id, "r1", { text: "private to one", kind: "learning" }, settings, 1000);
    assert.deepEqual(memory.listActiveNotes(two.id, settings, 1000), []);
    assert.throws(() => memory.confirmNote(two.id, note.id, settings, 1000), /note not found/);
    assert.throws(() => memory.forgetNote(two.id, note.id), /note not found/);
    assert.throws(() => memory.rememberNote(two.id, "r2", { text: "x", kind: "learning", replaces: note.id }, settings, 1000), /note not found/);
    assert.equal(memory.clearNotes(two.id), 0);
    assert.equal(memory.clearNotes(one.id), 1);
  });
});

describe("agent tools", () => {
  it("refuse every memory call with a clear message while memory is off", async () => {
    const agent = store.createAgent("Off", config());
    const { call } = session(agent.id);
    for (const [method, path, body] of [
      ["GET", "/memory", undefined],
      ["POST", "/memory", { text: "x", kind: "learning" }],
      ["POST", "/memory/n1/confirm", {}],
      ["DELETE", "/memory/n1", undefined],
    ] as const) {
      const res = await call(method, path, body);
      assert.equal(res.status, 403, `${method} ${path}`);
      assert.match(res.text, /memory is off for this agent/);
    }
  });

  it("remembers, lists, confirms and forgets notes of the run's own agent at read level", async () => {
    const agent = store.createAgent("On", withMemory({ permissions: { level: "read", consults: [] } }));
    const { call } = session(agent.id);
    const saved = await call("POST", "/memory", { text: "The export lags by a day", kind: "learning" });
    assert.equal(saved.status, 200);
    const note = saved.json as AgentNote;
    assert.equal(note.agentId, agent.id);
    const listed = (await call("GET", "/memory")).json as { maxNotes: number; ttlDays: number; notes: AgentNote[] };
    assert.deepEqual([listed.maxNotes, listed.ttlDays, listed.notes.map((item) => item.id)], [20, 30, [note.id]]);
    const rewritten = await call("POST", "/memory", { text: "The export lags by two days", kind: "caveat", replaces: note.id });
    assert.equal((rewritten.json as AgentNote).id, note.id);
    assert.equal((await call("POST", `/memory/${note.id}/confirm`, {})).status, 200);
    assert.equal((await call("POST", "/memory/missing/confirm", {})).status, 404);
    assert.equal((await call("DELETE", "/memory/missing")).status, 404);
    assert.equal((await call("DELETE", `/memory/${note.id}`)).status, 200);
    assert.deepEqual(((await call("GET", "/memory")).json as { notes: unknown[] }).notes, []);
  });

  it("caps notes per run at five and keeps another agent's notes out of reach", async () => {
    const agent = store.createAgent("On", withMemory());
    const other = store.createAgent("Other", withMemory());
    const foreign = memory.rememberNote(other.id, "x", { text: "belongs to other", kind: "baseline" }, { maxNotes: 20, ttlDays: 30 });
    const { call } = session(agent.id);
    for (let index = 0; index < 5; index += 1) assert.equal((await call("POST", "/memory", { text: `note ${index}`, kind: "learning" })).status, 200);
    const sixth = await call("POST", "/memory", { text: "note 5", kind: "learning" });
    assert.equal(sixth.status, 429);
    assert.match(sixth.text, /already created 5 notes/);
    assert.equal((await call("POST", `/memory/${foreign.id}/confirm`, {})).status, 404);
    assert.equal((await call("DELETE", `/memory/${foreign.id}`)).status, 404);
    assert.equal(((await call("GET", "/memory")).json as { notes: unknown[] }).notes.length, 5);
    assert.equal(memory.listActiveNotes(other.id, { maxNotes: 20, ttlDays: 30 }).length, 1);
  });

  it("counts every write of the run, so forgetting a note does not give a new allowance", async () => {
    const agent = store.createAgent("On", withMemory());
    const { call } = session(agent.id);
    for (let index = 0; index < 5; index += 1) {
      const saved = (await call("POST", "/memory", { text: `note ${index}`, kind: "learning" })).json as AgentNote;
      assert.equal((await call("DELETE", `/memory/${saved.id}`)).status, 200);
    }
    assert.equal(memory.countRunNoteWrites(session(agent.id).runId), 0);
    const sixth = await call("POST", "/memory", { text: "note 5", kind: "learning" });
    assert.equal(sixth.status, 429);
    const replaced = session(agent.id);
    const first = (await replaced.call("POST", "/memory", { text: "keep me", kind: "learning" })).json as AgentNote;
    for (let index = 0; index < 4; index += 1) assert.equal((await replaced.call("POST", "/memory", { text: `rewrite ${index}`, kind: "caveat", replaces: first.id })).status, 200);
    assert.equal((await replaced.call("POST", "/memory", { text: "rewrite 4", kind: "caveat", replaces: first.id })).status, 429);
    assert.equal(memory.countRunNoteWrites(replaced.runId), 5);
  });

  it("returns a bad request for invalid notes", async () => {
    const agent = store.createAgent("On", withMemory());
    const { call } = session(agent.id);
    assert.equal((await call("POST", "/memory", { text: "x", kind: "idea" })).status, 400);
    assert.equal((await call("POST", "/memory", { kind: "learning" })).status, 400);
    assert.equal((await call("POST", "/memory", { text: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789", kind: "learning" })).status, 400);
  });
});

describe("human routes", () => {
  it("list, delete one note and clear all notes of an agent", async () => {
    const agent = store.createAgent("On", withMemory());
    const a = memory.rememberNote(agent.id, "r", { text: "one", kind: "learning" }, { maxNotes: 20, ttlDays: 30 });
    memory.rememberNote(agent.id, "r", { text: "two", kind: "baseline" }, { maxNotes: 20, ttlDays: 30 });
    const listed = await s1Request(web.base, "GET", `/ops/agents/${agent.id}/memory`);
    assert.equal(listed.status, 200);
    assert.equal((listed.json as { notes: unknown[] }).notes.length, 2);
    assert.equal((await s1Request(web.base, "DELETE", `/ops/agents/${agent.id}/memory/${a.id}`)).status, 200);
    assert.equal((await s1Request(web.base, "DELETE", `/ops/agents/${agent.id}/memory/${a.id}`)).status, 404);
    const cleared = await s1Request(web.base, "DELETE", `/ops/agents/${agent.id}/memory`);
    assert.deepEqual(cleared.json, { ok: true, cleared: 1 });
    assert.equal((await s1Request(web.base, "GET", "/ops/agents/missing/memory")).status, 404);
    assert.equal((await s1Request(web.base, "DELETE", "/ops/agents/missing/memory")).status, 404);
  });
});

describe("prompt", () => {
  const promptFor = (agentId: string, notes: AgentNote[] | undefined): string => {
    const agent = store.getAgent(agentId) ?? assert.fail("agent missing");
    return runner.buildAgentPrompt(agent, agent.config, profile.planSources(agent.config), Date.UTC(2026, 10, 28), [], { notes, hub: runner.hubAccess(agent.config) });
  };

  it("lists notes as possibly outdated data with their dates and says how to treat them", () => {
    const agent = store.createAgent("On", withMemory());
    const note = memory.rememberNote(agent.id, "r", { text: "Source A lags one day", kind: "learning" }, { maxNotes: 20, ttlDays: 30 }, Date.UTC(2026, 10, 1));
    const prompt = promptFor(agent.id, memory.listActiveNotes(agent.id, { maxNotes: 20, ttlDays: 30 }, Date.UTC(2026, 10, 2)));
    assert.match(prompt, /## Memory/);
    assert.match(prompt, /may be outdated\. Check each one against current data before relying on it/);
    assert.match(prompt, /never state a note as a current fact without checking/);
    assert.ok(prompt.includes(`- [${note.id}] (learning) Source A lags one day (saved 2026-11-01, last confirmed 2026-11-01)`));
    assert.match(prompt, /save up to 5 short notes/);
    assert.match(prompt, /never raw numbers that will change and never secrets/);
  });

  it("offers saving notes even with none stored and omits the block when memory is off", () => {
    const on = store.createAgent("On", withMemory());
    const empty = promptFor(on.id, []);
    assert.match(empty, /You have no notes yet/);
    assert.match(empty, /save up to 5 short notes/);
    const off = store.createAgent("Off", config());
    assert.doesNotMatch(promptFor(off.id, undefined), /## Memory/);
  });
});
