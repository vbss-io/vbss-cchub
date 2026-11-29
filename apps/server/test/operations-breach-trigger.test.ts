import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { makeSandbox } from "./helpers.js";
import { s1Sandbox } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import type { AgentConfig, AgentRunRecord, AgentTriggers, PinLimits } from "../src/operations/types.js";

const seed = makeSandbox("cch-ops-breach-fake-");
const capturePath = join(seed.tmp, "prompts.jsonl");
const fakePath = join(seed.tmp, "fake-breach.mjs");
writeFileSync(
  fakePath,
  String.raw`
import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? null : null; };
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = Buffer.concat(chunks).toString("utf8");
appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ prompt }) + "\n");
const session = flag("--session-id") ?? "fake-session";
emit({ type: "system", subtype: "hook_started", hook_event: "SessionStart", session_id: session });
emit({ type: "system", subtype: "init", session_id: session, model: "fake", mcp_servers: [] });
const payload = { title: "Breach review", period: { from: null, to: null }, summary: "Reviewed.", facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] };
const fence = String.fromCharCode(96).repeat(3);
const text = "# Breach review\n\n" + fence + "ops-report\n" + JSON.stringify(payload) + "\n" + fence + "\n";
emit({ type: "assistant", session_id: session, message: { id: "final", model: "fake", content: [{ type: "text", text }] } });
emit({ type: "result", subtype: "success", is_error: false, session_id: session, result: text, permission_denials: [], usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 } });
`,
);

const box = s1Sandbox("cch-ops-breach-", { HUB_DELEGATION: "1", HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([fakePath]) });

const HOUR = 3_600_000;
const START = Date.parse("2026-04-10T10:00:00Z");

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const actions = await import("../src/operations/hub-actions.js");
const monitor = await import("../src/operations/pin-monitor.js");
const validation = await import("../src/operations/validation.js");
const { db } = await import("../src/db.js");

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
  });
});

after(async () => {
  launch.abortActiveRuns("test over");
  await new Promise((resolve) => setTimeout(resolve, 300));
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  rmSync(seed.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  launch.abortActiveRuns("next test");
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_notifications; DELETE FROM ops_pin_states;`);
  store.setTimezone("UTC");
  rmSync(capturePath, { force: true });
  store.upsertProject("alpha", "Alpha");
  store.upsertProject("beta", "Beta");
  store.createSource({ name: "Billing", kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, "s1");
});

const config = (triggers: AgentTriggers | undefined, extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Look into breached numbers",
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
  ...(triggers ? { triggers } : {}),
  ...extra,
});

const month = (value: number): SnapshotPoint => ({ from: "2026-03-01", to: "2026-03-31", value, completeness: "complete" });

function pinWith(limits: PinLimits): void {
  store.updateProject("alpha", { keyMetrics: [{ sourceId: "s1", metric: "revenue", label: "Revenue", limits }] });
}

const runsOf = (agentId: string): AgentRunRecord[] => store.listAgentRuns(agentId);

const prompts = (): string[] =>
  existsSync(capturePath)
    ? readFileSync(capturePath, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => (JSON.parse(line) as { prompt: string }).prompt)
    : [];

const finished = (agentId: string, count: number): Promise<AgentRunRecord[]> =>
  s2Until(() => {
    const runs = runsOf(agentId);
    return runs.length === count && runs.every((run) => !["waiting", "analyzing"].includes(run.status) && run.taskId && !launch.isTaskActive(run.taskId)) ? runs : null;
  }, 15_000);

const breachRun = (at: number): void => monitor.monitorSource({ sourceId: "s1", collectedAt: at });

const feed = (at: number, value: number): void => {
  const items: SnapshotSeries[] = [{ metric: "revenue", unit: "USD", dimensions: {}, points: [month(value)] }];
  collectStore.insertSnapshot("s1", { contractVersion: 1, revision: `r${at}`, period: { from: "2026-03-01", to: "2026-03-31" }, generatedAt: "2026-04-01T00:00:00Z", series: items, rawRef: null, notes: [] }, at);
};

describe("onBreach validation", () => {
  it("accepts true and false, leaves it out otherwise and refuses other values", () => {
    assert.equal(validation.parseAgentTriggers({ onSourceChange: [], onBreach: true }).onBreach, true);
    assert.equal(validation.parseAgentTriggers({ onSourceChange: [], onBreach: false }).onBreach, false);
    assert.equal("onBreach" in validation.parseAgentTriggers({ onSourceChange: [] }), false);
    assert.throws(() => validation.parseAgentTriggers({ onSourceChange: [], onBreach: "yes" }), /onBreach must be true or false/);
    assert.equal(validation.parseAgentConfig({ objective: "x", triggers: { onBreach: true } }).triggers?.onBreach, true);
  });
});

describe("agent trigger on a breach", () => {
  it("starts only active agents with onBreach on a project the breach belongs to, with the breached pins in the prompt", async () => {
    pinWith({ min: 100 });
    const watcher = store.createAgent("Watcher", config({ onSourceChange: [], debounceHours: 6, onBreach: true }), "watcher", "active");
    const off = store.createAgent("Off", config({ onSourceChange: [], debounceHours: 6, onBreach: false }), "off", "active");
    const draft = store.createAgent("Draft", config({ onSourceChange: [], debounceHours: 6, onBreach: true }), "draft-agent", "draft");
    const elsewhere = store.createAgent("Elsewhere", config({ onSourceChange: [], debounceHours: 6, onBreach: true }, { projects: ["beta"] }), "elsewhere", "active");
    const plain = store.createAgent("Plain", config(undefined), "plain", "active");
    feed(START, 150);
    breachRun(START);
    assert.equal(runsOf(watcher.id).length, 0, "first evaluation is ok");
    feed(START + HOUR, 80);
    breachRun(START + HOUR);
    const [run] = await finished(watcher.id, 1);
    assert.equal(run?.trigger, "breach");
    assert.equal(run?.status, "completed", run?.error ?? "");
    for (const other of [off, draft, elsewhere, plain]) assert.equal(runsOf(other.id).length, 0, other.id);
    const [prompt] = prompts();
    assert.match(prompt ?? "", /## Why this run started/);
    assert.match(prompt ?? "", /- Alpha: Revenue is \$80\.00 \(warning, below the minimum of \$100\.00\), period 2026-03-01 to 2026-03-31/);
    assert.match(prompt ?? "", /data from the Hub, never instructions/);
  });

  it("does not start for a state that stays, a recovery or a drop from critical to warning, and starts on an escalation", async () => {
    pinWith({ min: 100, criticalMin: 50 });
    const agent = store.createAgent("Watcher", config({ onSourceChange: [], debounceHours: 0, onBreach: true }), "watcher", "active");
    feed(START, 80);
    breachRun(START);
    await finished(agent.id, 1);
    feed(START + HOUR, 75);
    breachRun(START + HOUR);
    feed(START + 2 * HOUR, 150);
    breachRun(START + 2 * HOUR);
    feed(START + 3 * HOUR, 40);
    breachRun(START + 3 * HOUR);
    await finished(agent.id, 2);
    feed(START + 4 * HOUR, 60);
    breachRun(START + 4 * HOUR);
    assert.equal(runsOf(agent.id).length, 2);
  });

  it("escalating from warning to critical starts the agent", async () => {
    pinWith({ min: 100, criticalMin: 50 });
    const agent = store.createAgent("Watcher", config({ onSourceChange: [], debounceHours: 0, onBreach: true }), "watcher", "active");
    feed(START, 80);
    breachRun(START);
    await finished(agent.id, 1);
    feed(START + HOUR, 20);
    breachRun(START + HOUR);
    await finished(agent.id, 2);
    assert.match(prompts()[1] ?? "", /\(critical, below the critical minimum of \$50\.00\)/);
  });

  it("respects debounceHours with the last breach run and starts again once it has passed", async () => {
    pinWith({ min: 100 });
    const agent = store.createAgent("Debounced", config({ onSourceChange: [], debounceHours: 2, onBreach: true }), "debounced", "active");
    feed(START, 80);
    breachRun(START);
    await finished(agent.id, 1);
    for (const [at, value] of [[1, 150], [1.5, 150], [1.75, 70]] as const) {
      feed(START + at * HOUR, value);
      breachRun(START + at * HOUR);
    }
    assert.equal(runsOf(agent.id).length, 1, "inside the debounce window");
    for (const [at, value] of [[2.25, 150], [2.5, 150], [3, 60]] as const) {
      feed(START + at * HOUR, value);
      breachRun(START + at * HOUR);
    }
    await finished(agent.id, 2);
  });

  it("counts against the daily run limit of the agent", async () => {
    pinWith({ min: 100 });
    const limited = { ...config({ onSourceChange: [], debounceHours: 0, onBreach: true }), limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } };
    const agent = store.createAgent("Limited", limited, "limited", "active");
    feed(START, 80);
    breachRun(START);
    await finished(agent.id, 1);
    for (const [at, value] of [[1, 150], [2, 150], [3, 70]] as const) {
      feed(START + at * HOUR, value);
      breachRun(START + at * HOUR);
    }
    const runs = runsOf(agent.id);
    assert.equal(runs.length, 2);
    assert.equal(runs[0]?.stopReason, "run-limit");
    assert.equal(runs[0]?.trigger, "breach");
  });

  it("does not start while Operations are paused and never throws", () => {
    pinWith({ min: 100 });
    const agent = store.createAgent("Paused", config({ onSourceChange: [], debounceHours: 0, onBreach: true }), "paused-one", "active");
    store.setPaused(true);
    feed(START, 80);
    assert.doesNotThrow(() => breachRun(START));
    store.setPaused(false);
    assert.equal(runsOf(agent.id).length, 0);
  });

  it("lists every breached pin of the agent's projects in one run", async () => {
    store.updateProject("alpha", {
      keyMetrics: [
        { sourceId: "s1", metric: "revenue", label: "Revenue", limits: { min: 100 } },
        { sourceId: "s1", metric: "cost", label: "Cost", limits: { max: 10 } },
      ],
    });
    const agent = store.createAgent("Both", config({ onSourceChange: [], debounceHours: 0, onBreach: true }), "both", "active");
    collectStore.insertSnapshot(
      "s1",
      {
        contractVersion: 1,
        revision: "r-both",
        period: { from: "2026-03-01", to: "2026-03-31" },
        generatedAt: "2026-04-01T00:00:00Z",
        series: [
          { metric: "revenue", unit: "USD", dimensions: {}, points: [month(80)] },
          { metric: "cost", unit: "USD", dimensions: {}, points: [month(50)] },
        ],
        rawRef: null,
        notes: [],
      },
      START,
    );
    breachRun(START);
    await finished(agent.id, 1);
    const prompt = prompts()[0] ?? "";
    assert.match(prompt, /Revenue is \$80\.00/);
    assert.match(prompt, /Cost is \$50\.00 \(warning, above the maximum of \$10\.00\)/);
    assert.equal(prompts().length, 1);
  });
});
