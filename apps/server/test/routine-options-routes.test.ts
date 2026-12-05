import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { serverDir } from "./helpers.js";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";
import type { AgentConfig } from "../src/operations/types.js";

const box = s2Sandbox("cch-routine-options-routes-", { HUB_DELEGATION: "1", FAKE_CLAUDE_DELAY_MS: "30" });

const { db } = await import("../src/db.js");
const launch = await import("../src/delegation-launch.js");
const routines = await import("../src/routines.js");
const routineStore = await import("../src/routine-store.js");
const store = await import("../src/operations/store.js");
const runner = await import("../src/operations/runner.js");
const chainStore = await import("../src/operations/chain-store.js");
const chainRunner = await import("../src/operations/chain-runner.js");

let hub: S2Hub;
const DAILY = { kind: "daily" as const, time: "09:00" };

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Watch the demo product",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: DAILY,
  instructions: "",
  ...extra,
});

interface RoutineJson {
  id: string;
  name: string;
  prompt: string;
  workspace: string | null;
  cwd: string | null;
  action: string;
  onlyIfActivity: boolean;
  waitFor: string[];
  waitLimitMinutes: number;
  running: boolean;
  waiting: boolean;
  schedule: { kind: string };
}

const errorOf = (json: unknown): string => (json as { error: string }).error;
const base = { name: "Nightly", prompt: "tidy up", schedule: DAILY, workspace: "pilot" };

async function createRoutine(extra: Record<string, unknown> = {}): Promise<RoutineJson> {
  const res = await hub.http("POST", "/delegation/routines", { ...base, ...extra });
  assert.equal(res.status, 201, res.text);
  return res.json as RoutineJson;
}

before(async () => {
  routines.ensureRoutineListener();
  hub = await s2StartHub(box);
  const settings = await hub.http("PUT", "/delegation/settings", { workspacesRoot: box.root, autonomy: "full", features: { delegated: true, operations: true } });
  assert.equal(settings.status, 200, settings.text);
});

after(async () => {
  launch.abortActiveRuns("test over");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await hub.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs;`);
  for (const routine of routineStore.listRoutines()) routineStore.deleteRoutine(routine.id);
});

describe("routine action and activity fields", () => {
  it("defaults the new fields and keeps existing routines unchanged", async () => {
    const routine = await createRoutine();
    assert.equal(routine.action, "default");
    assert.equal(routine.onlyIfActivity, false);
    assert.deepEqual(routine.waitFor, []);
    assert.equal(routine.waitLimitMinutes, 180);
    assert.equal(routine.waiting, false);
  });

  it("creates a daily routine without prompt or target and validates the action", async () => {
    const daily = await createRoutine({ name: "Daily note", action: "daily", prompt: undefined, workspace: undefined, onlyIfActivity: true });
    assert.equal(daily.action, "daily");
    assert.equal(daily.prompt, "");
    assert.equal(daily.workspace, null);
    assert.equal(daily.cwd, null);
    assert.equal(daily.onlyIfActivity, true);
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ action: "weekly" }, /action must be one of: default, daily/],
      [{ action: "daily", agentId: "a1" }, /daily action cannot be combined with an agent or chain/],
      [{ action: "daily", chainId: "c1" }, /daily action cannot be combined with an agent or chain/],
      [{ action: "default", prompt: "" }, /prompt must be 1-20000 characters/],
      [{ onlyIfActivity: "yes" }, /onlyIfActivity must be a boolean/],
    ];
    for (const [patch, message] of cases) {
      const res = await hub.http("POST", "/delegation/routines", { ...base, ...patch });
      assert.equal(res.status, 400, res.text);
      assert.match(errorOf(res.json), message);
    }
    const backToPrompt = await hub.http("PATCH", `/delegation/routines/${daily.id}`, { action: "default" });
    assert.equal(backToPrompt.status, 400);
    assert.match(errorOf(backToPrompt.json), /prompt must be 1-20000 characters/);
    const switched = await hub.http("PATCH", `/delegation/routines/${daily.id}`, { action: "default", prompt: "do it", workspace: "pilot" });
    assert.equal(switched.status, 200, switched.text);
    assert.equal((switched.json as RoutineJson).action, "default");
    assert.equal((switched.json as RoutineJson).onlyIfActivity, true);
  });
});

describe("routine dependency fields", () => {
  it("validates waitFor and waitLimitMinutes with precise messages", async () => {
    const first = await createRoutine({ name: "First" });
    const hourly = await createRoutine({ name: "Hourly", schedule: { kind: "interval", everyHours: 2 } });
    const second = await createRoutine({ name: "Second", waitFor: [first.id], waitLimitMinutes: 30 });
    assert.deepEqual(second.waitFor, [first.id]);
    assert.equal(second.waitLimitMinutes, 30);
    const createCases: [Record<string, unknown>, RegExp][] = [
      [{ waitFor: "x" }, /waitFor must be an array of routine ids/],
      [{ waitFor: [1] }, /waitFor must be an array of routine ids/],
      [{ waitFor: ["ghost"] }, /waitFor: routine not found: ghost/],
      [{ waitFor: [hourly.id] }, /"Hourly" runs on an interval schedule and cannot be waited for/],
      [{ waitLimitMinutes: 4 }, /waitLimitMinutes must be an integer between 5 and 1440/],
      [{ waitLimitMinutes: 1441 }, /waitLimitMinutes must be an integer between 5 and 1440/],
      [{ waitLimitMinutes: 7.5 }, /waitLimitMinutes must be an integer between 5 and 1440/],
    ];
    for (const [patch, message] of createCases) {
      const res = await hub.http("POST", "/delegation/routines", { ...base, ...patch });
      assert.equal(res.status, 400, res.text);
      assert.match(errorOf(res.json), message);
    }
    const self = await hub.http("PATCH", `/delegation/routines/${first.id}`, { waitFor: [first.id] });
    assert.equal(self.status, 400);
    assert.match(errorOf(self.json), /a routine cannot wait for itself/);
    const cycle = await hub.http("PATCH", `/delegation/routines/${first.id}`, { waitFor: [second.id] });
    assert.equal(cycle.status, 400);
    assert.match(errorOf(cycle.json), /waiting for "Second" would create a cycle/);
    const third = await createRoutine({ name: "Third", waitFor: [second.id] });
    const longCycle = await hub.http("PATCH", `/delegation/routines/${first.id}`, { waitFor: [third.id] });
    assert.equal(longCycle.status, 400);
    assert.match(errorOf(longCycle.json), /would create a cycle/);
    const toInterval = await hub.http("PATCH", `/delegation/routines/${first.id}`, { schedule: { kind: "interval", everyHours: 3 } });
    assert.equal(toInterval.status, 400);
    assert.match(errorOf(toInterval.json), /"Second" waits for this routine/);
    const cleared = await hub.http("PATCH", `/delegation/routines/${second.id}`, { waitFor: null });
    assert.equal(cleared.status, 200, cleared.text);
    assert.deepEqual((cleared.json as RoutineJson).waitFor, []);
  });

  it("drops a deleted routine from the lists that wait for it", async () => {
    const first = await createRoutine({ name: "First" });
    const second = await createRoutine({ name: "Second", waitFor: [first.id] });
    assert.equal((await hub.http("DELETE", `/delegation/routines/${first.id}`)).status, 200);
    assert.deepEqual(routineStore.getRoutine(second.id)?.waitFor, []);
  });

  it("shows a waiting run on the routine and lets the routine be deleted while it waits", async () => {
    const first = await createRoutine({ name: "First" });
    const second = await createRoutine({ name: "Second", waitFor: [first.id] });
    const now = Date.now();
    const waiting = routines.fireRoutine(routineStore.getRoutine(second.id) as import("../src/routine-store.js").RoutineRecord, { trigger: "schedule", dueAt: now, now });
    assert.equal(waiting.status, "waiting");
    const detail = (await hub.http("GET", `/delegation/routines/${second.id}`)).json as RoutineJson & { runs: { id: string; status: string; note: string | null }[] };
    assert.equal(detail.waiting, true);
    assert.equal(detail.running, false);
    assert.equal(detail.runs[0]?.status, "waiting");
    assert.match(detail.runs[0]?.note ?? "", /waiting for "First"/);
    const run = await hub.http("POST", `/delegation/routines/${second.id}/run`);
    assert.equal(run.status, 409);
    assert.match(errorOf(run.json), /waiting for other routines/);
    const inbox = (await hub.http("GET", "/delegation/routines/inbox?limit=10")).json as { items: { id: string; status: string }[] };
    assert.ok(inbox.items.some((item) => item.id === waiting.id && item.status === "waiting"));
    assert.equal((await hub.http("DELETE", `/delegation/routines/${second.id}`)).status, 200);
  });
});

describe("Operations-owned routines", () => {
  it("accept only dependency and activity edits on an agent routine and keep them across sync", async () => {
    const other = await createRoutine({ name: "Daily note", action: "daily", prompt: undefined, workspace: undefined });
    const agent = store.createAgent("Chief", config(), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const managed = routineStore.getRoutineByAgent(agent.id);
    assert.ok(managed);
    const refused = await hub.http("PATCH", `/delegation/routines/${managed.id}`, { name: "Renamed" });
    assert.equal(refused.status, 409);
    assert.match(errorOf(refused.json), /managed by Operations; change the agent or chain instead/);
    const mixed = await hub.http("PATCH", `/delegation/routines/${managed.id}`, { waitFor: [other.id], schedule: DAILY });
    assert.equal(mixed.status, 409);
    const badDeps = await hub.http("PATCH", `/delegation/routines/${managed.id}`, { waitFor: [managed.id] });
    assert.equal(badDeps.status, 400);
    const ok = await hub.http("PATCH", `/delegation/routines/${managed.id}`, { waitFor: [other.id], waitLimitMinutes: 60, onlyIfActivity: true });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual((ok.json as RoutineJson).waitFor, [other.id]);
    store.updateAgent(agent.id, { name: "Chief of staff", config: config({ schedule: { kind: "weekdays", days: [1, 2, 3, 4, 5], time: "08:30" } }) });
    runner.syncAgentRoutine(agent.id);
    const synced = routineStore.getRoutine(managed.id);
    assert.equal(synced?.name, "Chief of staff");
    assert.deepEqual(synced?.schedule, { kind: "weekdays", days: [1, 2, 3, 4, 5], time: "08:30" });
    assert.deepEqual(synced?.waitFor, [other.id]);
    assert.equal(synced?.waitLimitMinutes, 60);
    assert.equal(synced?.onlyIfActivity, true);
    assert.equal(synced?.action, "default");
  });

  it("accept dependency edits on a chain routine and keep them across sync", async () => {
    const other = await createRoutine({ name: "Daily note", action: "daily", prompt: undefined, workspace: undefined });
    const agent = store.createAgent("Member", config());
    const chain = chainStore.createChain("Morning chain", { description: null, stages: [{ agents: [agent.id] }], schedule: DAILY, onFailure: "continue" }, undefined, "active");
    chainRunner.syncChainRoutine(chain.id);
    const mirrored = routineStore.getRoutineByChain(chain.id);
    assert.ok(mirrored);
    const ok = await hub.http("PATCH", `/delegation/routines/${mirrored.id}`, { waitFor: [other.id] });
    assert.equal(ok.status, 200, ok.text);
    chainStore.updateChain(chain.id, { name: "Morning chain 2" });
    chainRunner.syncChainRoutine(chain.id);
    const synced = routineStore.getRoutine(mirrored.id);
    assert.equal(synced?.name, "Morning chain 2");
    assert.deepEqual(synced?.waitFor, [other.id]);
    const refused = await hub.http("PATCH", `/delegation/routines/${mirrored.id}`, { action: "daily" });
    assert.equal(refused.status, 409);
  });
});

describe("Operations save refuses an interval schedule while a routine waits for it", () => {
  const INTERVAL = { kind: "interval" as const, everyHours: 4 };
  const OPS = "/delegation/operations";

  async function waiter(name: string, waitFor: string[]): Promise<RoutineJson> {
    return createRoutine({ name, waitFor });
  }

  it("rejects the agent save over HTTP naming the waiting routines, keeps the schedule, and allows it once nobody waits", async () => {
    const agent = store.createAgent("Chief", config(), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const managed = routineStore.getRoutineByAgent(agent.id);
    assert.ok(managed);
    const first = await waiter("Report writer", [managed.id]);
    const second = await waiter("Archiver", [managed.id]);

    const refused = await hub.http("PUT", `${OPS}/agents/${agent.id}`, { config: config({ schedule: INTERVAL }) });
    assert.equal(refused.status, 400, refused.text);
    assert.match(errorOf(refused.json), /"Report writer", "Archiver" wait for the routine "Chief"/);
    assert.match(errorOf(refused.json), /interval/);
    assert.deepEqual(store.getAgent(agent.id)?.config.schedule, DAILY);
    assert.deepEqual(routineStore.getRoutine(managed.id)?.schedule, DAILY);

    const sameKind = await hub.http("PUT", `${OPS}/agents/${agent.id}`, { config: config({ schedule: { kind: "daily", time: "10:00" } }) });
    assert.equal(sameKind.status, 200, sameKind.text);

    await hub.http("PATCH", `/delegation/routines/${first.id}`, { waitFor: null });
    const stillOne = await hub.http("PUT", `${OPS}/agents/${agent.id}`, { config: config({ schedule: INTERVAL }) });
    assert.equal(stillOne.status, 400, stillOne.text);
    assert.match(errorOf(stillOne.json), /"Archiver" waits for the routine "Chief"/);

    await hub.http("PATCH", `/delegation/routines/${second.id}`, { waitFor: null });
    const allowed = await hub.http("PUT", `${OPS}/agents/${agent.id}`, { config: config({ schedule: INTERVAL }) });
    assert.equal(allowed.status, 200, allowed.text);
    assert.deepEqual(routineStore.getRoutine(managed.id)?.schedule, INTERVAL);
  });

  it("rejects the chain save over HTTP and the pack import, and leaves the chain schedule alone", async () => {
    const member = store.createAgent("Member", config({ schedule: null }));
    const chain = chainStore.createChain("Morning chain", { description: null, stages: [{ agents: [member.id] }], schedule: DAILY, onFailure: "continue" }, undefined, "active");
    chainRunner.syncChainRoutine(chain.id);
    const mirrored = routineStore.getRoutineByChain(chain.id);
    assert.ok(mirrored);
    await waiter("After the chain", [mirrored.id]);

    const refused = await hub.http("PUT", `${OPS}/chains/${chain.id}`, { config: { schedule: INTERVAL } });
    assert.equal(refused.status, 400, refused.text);
    assert.match(errorOf(refused.json), /"After the chain" waits for the routine "Morning chain"/);
    assert.deepEqual(chainStore.getChain(chain.id)?.config.schedule, DAILY);
    assert.deepEqual(routineStore.getRoutine(mirrored.id)?.schedule, DAILY);

    const exported = (await hub.http("GET", `${OPS}/pack/export`)).json as { chains: { id: string; config: { schedule: unknown } }[] };
    const entry = exported.chains.find((item) => item.id === chain.id);
    assert.ok(entry);
    entry.config.schedule = INTERVAL;
    const imported = await hub.http("POST", `${OPS}/pack/import`, { pack: exported, dryRun: false });
    assert.equal(imported.status, 400, imported.text);
    assert.match(errorOf(imported.json), /"After the chain" waits for the routine "Morning chain"/);
    assert.deepEqual(chainStore.getChain(chain.id)?.config.schedule, DAILY);
  });

  it("does not block an interval schedule on an agent nobody waits for", async () => {
    const agent = store.createAgent("Solo", config(), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const res = await hub.http("PUT", `${OPS}/agents/${agent.id}`, { config: config({ schedule: INTERVAL }) });
    assert.equal(res.status, 200, res.text);
  });
});

describe("interval guard on the agent pack import and the MCP save", () => {
  const INTERVAL = { kind: "interval" as const, everyHours: 4 };
  const OPS = "/delegation/operations";

  async function guarded() {
    const agent = store.createAgent("Chief", config(), undefined, "active");
    runner.syncAgentRoutine(agent.id);
    const managed = routineStore.getRoutineByAgent(agent.id);
    assert.ok(managed);
    await createRoutine({ name: "Report writer", waitFor: [managed.id] });
    return { agent, managed };
  }

  it("rejects an agent in a pack import with an interval schedule, as a plan and as an apply, and changes nothing", async () => {
    const { agent, managed } = await guarded();
    const exported = (await hub.http("GET", `${OPS}/pack/export`)).json as { agents: { id: string; config: { schedule: unknown } }[] };
    const entry = exported.agents.find((item) => item.id === agent.id);
    assert.ok(entry);
    entry.config.schedule = INTERVAL;
    for (const dryRun of [true, false]) {
      const imported = await hub.http("POST", `${OPS}/pack/import`, { pack: exported, dryRun });
      assert.equal(imported.status, 400, imported.text);
      assert.match(errorOf(imported.json), /"Report writer" waits for the routine "Chief"/);
    }
    assert.deepEqual(store.getAgent(agent.id)?.config.schedule, DAILY);
    assert.deepEqual(routineStore.getRoutine(managed.id)?.schedule, DAILY);
    entry.config.schedule = { kind: "daily", time: "11:00" };
    const allowed = await hub.http("POST", `${OPS}/pack/import`, { pack: exported, dryRun: false });
    assert.equal(allowed.status, 200, allowed.text);
    assert.deepEqual(store.getAgent(agent.id)?.config.schedule, { kind: "daily", time: "11:00" });
  });

  function mcpCall(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", join(serverDir, "src", "mcp.ts")], {
        cwd: serverDir,
        env: { ...process.env, HUB_URL: hub.web.base },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => (out += chunk));
      child.on("error", reject);
      child.on("close", () => {
        const reply = out
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as { id: number; result?: { content: { text: string }[]; isError: boolean } })
          .find((item) => item.id === 1);
        resolve({ text: reply?.result?.content[0]?.text ?? "", isError: reply?.result?.isError ?? true });
      });
      child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })}\n`);
    });
  }

  it("refuses ops_save_agent with an interval schedule while a routine waits for the agent, through the real hub", async () => {
    const { agent, managed } = await guarded();
    const refused = await mcpCall("ops_save_agent", { id: agent.id, config: config({ schedule: INTERVAL }) });
    assert.equal(refused.isError, true, refused.text);
    assert.match(refused.text, /"Report writer" waits for the routine "Chief"/);
    assert.deepEqual(store.getAgent(agent.id)?.config.schedule, DAILY);
    assert.deepEqual(routineStore.getRoutine(managed.id)?.schedule, DAILY);
  });
});
