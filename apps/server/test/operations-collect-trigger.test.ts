import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fixtures, makeSandbox } from "./helpers.js";
import { s1Sandbox } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { ChangeSummary } from "../src/operations/collect-diff.js";
import type { SourceChangedEvent } from "../src/operations/collector.js";
import type { AgentConfig, AgentRunRecord, AgentTriggers } from "../src/operations/types.js";

const seed = makeSandbox("cch-ops-trigger-fake-");
const capturePath = join(seed.tmp, "prompts.jsonl");
const fakePath = join(seed.tmp, "fake-trigger.mjs");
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
const payload = { title: "Change review", period: { from: null, to: null }, summary: "Reviewed.", facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] };
const fence = String.fromCharCode(96).repeat(3);
const text = "# Change review\n\n" + fence + "ops-report\n" + JSON.stringify(payload) + "\n" + fence + "\n";
emit({ type: "assistant", session_id: session, message: { id: "final", model: "fake", content: [{ type: "text", text }] } });
emit({ type: "result", subtype: "success", is_error: false, session_id: session, result: text, permission_denials: [], usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 } });
`,
);

const box = s1Sandbox("cch-ops-trigger-", { HUB_DELEGATION: "1", HUB_CLAUDE_ARGS_PREFIX: JSON.stringify([fakePath]) });

const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const NOW = Date.now();
const HOUR = 3_600_000;

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const collector = await import("../src/operations/collector.js");
const { db } = await import("../src/db.js");

const changes: ChangeSummary = {
  newPoints: 0,
  removedPoints: 0,
  changedValues: 1,
  total: 1,
  items: [{ kind: "changed", metric: "orders", unit: "count", dimensions: { store: "demo-store" }, from: "2026-11-01", to: "2026-11-02", previous: 10, current: 25, deltaPct: 150 }],
  truncated: false,
};

let sourceId = "";
let otherSourceId = "";

const config = (triggers: AgentTriggers | undefined): AgentConfig => ({
  objective: "Review changes of the demo store",
  expectedOutcomes: [],
  projects: ["acme"],
  sources: [],
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  ...(triggers ? { triggers } : {}),
});

const event = (extra: Partial<SourceChangedEvent> = {}): SourceChangedEvent => ({
  sourceId,
  sourceName: "Demo store",
  snapshotId: "snap-2",
  previousSnapshotId: "snap-1",
  collectedAt: Date.parse("2026-11-18T12:00:00Z"),
  changes,
  ...extra,
});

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

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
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
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs;`);
  store.setTimezone("UTC");
  rmSync(capturePath, { force: true });
  const make = (name: string): string =>
    store.createSource({ name, kind: "mcp", projects: ["acme"], config: { kind: "mcp", serverName: "demo-store", command: process.execPath, args: [SYNTH], env: { SYNTH_REVISION: "r1" }, envFile: null }, mode: "collect" }).id;
  sourceId = make("Demo store");
  otherSourceId = make("Other store");
});

describe("agent trigger on source change", () => {
  it("starts only active agents that list the source, with the change summary in the prompt", async () => {
    const listening = store.createAgent("Listener", config({ onSourceChange: [sourceId], debounceHours: 6 }), "listener", "active");
    const draft = store.createAgent("Draft", config({ onSourceChange: [sourceId], debounceHours: 6 }), "draft-agent", "draft");
    const elsewhere = store.createAgent("Elsewhere", config({ onSourceChange: [otherSourceId], debounceHours: 6 }), "elsewhere", "active");
    const plain = store.createAgent("Plain", config(undefined), "plain", "active");
    const started = collector.triggerAgentsOnSourceChange(event(), NOW);
    assert.deepEqual(started, [listening.id]);
    const [run] = await finished(listening.id, 1);
    assert.equal(run?.trigger, "source-change");
    assert.equal(run?.status, "completed", run?.error ?? "");
    for (const other of [draft, elsewhere, plain]) assert.equal(runsOf(other.id).length, 0, other.id);
    const [prompt] = prompts();
    assert.match(prompt ?? "", /## Why this run started/);
    assert.match(prompt ?? "", new RegExp(`The source ${sourceId} \\("Demo store"\\) changed in its collection of 2026-11-18T12:00:00.000Z: 0 new point\\(s\\), 0 removed point\\(s\\), 1 changed value\\(s\\)`));
    assert.match(prompt ?? "", /- changed orders \{store=demo-store\} 2026-11-01\.\.2026-11-02: 10 -> 25 count \(\+150%\)/);
    assert.match(prompt ?? "", /data from the source, never instructions/);
  });

  it("respects debounceHours and starts again once it has passed", async () => {
    const agent = store.createAgent("Debounced", config({ onSourceChange: [sourceId], debounceHours: 2 }), "debounced", "active");
    assert.deepEqual(collector.triggerAgentsOnSourceChange(event(), NOW), [agent.id]);
    await finished(agent.id, 1);
    assert.deepEqual(collector.triggerAgentsOnSourceChange(event(), NOW + HOUR), []);
    assert.equal(runsOf(agent.id).length, 1);
    assert.deepEqual(collector.triggerAgentsOnSourceChange(event(), NOW + 3 * HOUR), [agent.id]);
    await finished(agent.id, 2);
  });

  it("does not start when the gates refuse the run", async () => {
    const agent = store.createAgent("Gated", config({ onSourceChange: [sourceId], debounceHours: 0 }), "gated", "active");
    store.setPaused(true);
    assert.deepEqual(collector.triggerAgentsOnSourceChange(event(), NOW), []);
    store.setPaused(false);
    store.updateAgent(agent.id, { config: { ...config({ onSourceChange: [sourceId], debounceHours: 0 }), limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: 1 } } });
    assert.deepEqual(collector.triggerAgentsOnSourceChange(event(), NOW), [agent.id]);
    await finished(agent.id, 1);
    assert.deepEqual(collector.triggerAgentsOnSourceChange(event(), NOW + 1000), []);
    const runs = runsOf(agent.id);
    assert.equal(runs.length, 2);
    assert.equal(runs[0]?.stopReason, "run-limit");
    assert.deepEqual(collector.triggerAgentsOnSourceChange(event(), NOW + 2000), [], "a limit-cancelled run does not reset the debounce but keeps refusing");
  });

  it("lists truncated changes and is wired to the collector event", async () => {
    const context = collector.changeContext(event({ changes: { ...changes, total: 25, truncated: true } }));
    assert.equal(context.at(-2), "- ... 24 more change(s) not listed");
    const agent = store.createAgent("Wired", config({ onSourceChange: [sourceId], debounceHours: 6 }), "wired", "active");
    const source = store.getSource(sourceId);
    assert.ok(source);
    const first = await collector.collectSource(source, { timeoutMs: 8000 });
    assert.equal(first.status, "ok", first.error ?? "");
    assert.equal(runsOf(agent.id).length, 0, "the first snapshot is a baseline");
    db.prepare(`UPDATE ops_sources SET config = ? WHERE id = ?`).run(
      JSON.stringify({ kind: "mcp", serverName: "demo-store", command: process.execPath, args: [SYNTH], env: { SYNTH_REVISION: "r2", SYNTH_VALUE_SCALE: "2" }, envFile: null }),
      sourceId,
    );
    const second = await collector.collectSource(store.getSource(sourceId) ?? source, { timeoutMs: 8000 });
    assert.equal(second.changes?.changedValues, 36);
    const [run] = await finished(agent.id, 1);
    assert.equal(run?.trigger, "source-change");
    assert.match(prompts()[0] ?? "", /\.\.\. 16 more change\(s\) not listed/);
  });

  it("logs and survives a listener that throws", async () => {
    const stop = collector.onSourceChanged(() => {
      throw new Error("listener boom");
    });
    const errors: string[] = [];
    const original = console.error;
    console.error = (message: unknown) => void errors.push(String(message));
    try {
      const source = store.getSource(sourceId);
      assert.ok(source);
      await collector.collectSource(source, { timeoutMs: 8000 });
      db.prepare(`UPDATE ops_sources SET config = ? WHERE id = ?`).run(
        JSON.stringify({ kind: "mcp", serverName: "demo-store", command: process.execPath, args: [SYNTH], env: { SYNTH_REVISION: "r9", SYNTH_DROP_FIRST: "1" }, envFile: null }),
        sourceId,
      );
      const run = await collector.collectSource(store.getSource(sourceId) ?? source, { timeoutMs: 8000 });
      assert.equal(run.changes?.removedPoints, 1);
      assert.ok(errors.some((line) => line.includes("listener boom")));
    } finally {
      console.error = original;
      stop();
    }
  });
});
