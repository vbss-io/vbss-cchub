import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { abandonSteps, advance, applyStart, closeSteps, lastStageOf, observeAll, type Observe, type ObservedRun } from "../src/operations/chain-machine.js";
import type { ChainStep, RunStatus } from "../src/operations/types.js";

const step = (stage: number, agentId: string, extra: Partial<ChainStep> = {}): ChainStep => ({ stage, agentId, runId: null, status: "pending", note: null, ...extra });

const runs = (table: Record<string, RunStatus | [RunStatus, string]>): Observe => (runId) => {
  const entry = table[runId];
  if (entry === undefined) return null;
  const [status, error] = Array.isArray(entry) ? entry : [entry, null];
  return { status, error } satisfies ObservedRun;
};

const statuses = (steps: ChainStep[]): string[] => steps.map((item) => item.status);

describe("chain state machine", () => {
  const plan = [step(0, "a"), step(0, "b"), step(1, "c"), step(2, "d")];

  it("asks to start every pending step of the first stage and nothing of later stages", () => {
    const result = advance({ stage: 0, steps: plan }, "continue", runs({}));
    assert.deepEqual(result.toStart, [0, 1]);
    assert.equal(result.stage, 0);
    assert.equal(result.status, "running");
    assert.equal(lastStageOf(plan), 2);
  });

  it("holds the next stage until every step of the stage has settled", () => {
    let steps = applyStart(plan, 0, { kind: "started", runId: "ra", runStatus: "analyzing", attachedTo: null });
    steps = applyStart(steps, 1, { kind: "started", runId: "rb", runStatus: "waiting", attachedTo: null });
    const midway = advance({ stage: 0, steps }, "continue", runs({ ra: "completed", rb: "waiting" }));
    assert.equal(midway.stage, 0);
    assert.deepEqual(midway.toStart, []);
    assert.deepEqual(statuses(midway.steps), ["completed", "waiting", "pending", "pending"]);
    const done = advance({ stage: 0, steps: midway.steps }, "continue", runs({ ra: "completed", rb: "analyzing" }));
    assert.deepEqual(statuses(done.steps).slice(0, 2), ["completed", "running"]);
    assert.deepEqual(done.toStart, []);
    const settled = advance({ stage: 0, steps: done.steps }, "continue", runs({ ra: "completed", rb: "completed" }));
    assert.equal(settled.stage, 1);
    assert.deepEqual(settled.toStart, [2]);
  });

  it("is idempotent: evaluating twice never starts a step twice or advances a stage twice", () => {
    let steps = applyStart(plan, 0, { kind: "started", runId: "ra", runStatus: "analyzing", attachedTo: null });
    steps = applyStart(steps, 1, { kind: "started", runId: "rb", runStatus: "analyzing", attachedTo: null });
    const observe = runs({ ra: "completed", rb: "completed" });
    const first = advance({ stage: 0, steps }, "continue", observe);
    const second = advance({ stage: first.stage, steps: first.steps }, "continue", observe);
    assert.deepEqual(first.toStart, [2]);
    assert.deepEqual(second.toStart, [2]);
    assert.equal(second.stage, 1);
    assert.equal(second.changed, false);
    assert.deepEqual(second.steps, first.steps);
  });

  it("notices a run that already finished the moment its step is recorded", () => {
    const steps = applyStart([step(0, "a"), step(1, "b")], 0, { kind: "started", runId: "ra", runStatus: "analyzing", attachedTo: null });
    const result = advance({ stage: 0, steps }, "stop", runs({ ra: "completed" }));
    assert.equal(result.stage, 1);
    assert.deepEqual(result.toStart, [1]);
  });

  it("ends completed only when every step completed", () => {
    const steps = [step(0, "a", { runId: "ra", status: "running" }), step(1, "b", { runId: "rb", status: "running" })];
    const first = advance({ stage: 0, steps }, "continue", runs({ ra: "completed", rb: "completed" }));
    assert.equal(first.status, "completed");
    assert.deepEqual(statuses(first.steps), ["completed", "completed"]);
  });

  it("counts a partial agent run as settled and makes the chain partial", () => {
    const steps = [step(0, "a", { runId: "ra", status: "running" }), step(1, "b", { runId: "rb", status: "running" })];
    const result = advance({ stage: 0, steps }, "stop", runs({ ra: ["partial", "no report block"], rb: "completed" }));
    assert.equal(result.status, "partial");
    assert.equal(result.steps[0]?.status, "partial");
    assert.equal(result.steps[0]?.note, "no report block");
  });

  it("onFailure stop ends the chain failed and skips what is left", () => {
    const steps = [step(0, "a", { runId: "ra", status: "running" }), step(1, "b"), step(2, "c")];
    const result = advance({ stage: 0, steps }, "stop", runs({ ra: ["failed", "boom"] }));
    assert.equal(result.status, "failed");
    assert.deepEqual(statuses(result.steps), ["failed", "skipped", "skipped"]);
    assert.equal(result.steps[0]?.note, "boom");
    assert.match(result.steps[1]?.note ?? "", /earlier step failed/);
    assert.deepEqual(result.toStart, []);
  });

  it("onFailure stop treats a cancelled agent run as a failure", () => {
    const steps = [step(0, "a", { runId: "ra", status: "waiting" }), step(1, "b")];
    const result = advance({ stage: 0, steps }, "stop", runs({ ra: "cancelled" }));
    assert.equal(result.status, "failed");
    assert.equal(result.steps[0]?.status, "cancelled");
    assert.equal(result.steps[1]?.status, "skipped");
  });

  it("onFailure continue goes on to the next stage and ends partial", () => {
    const steps = [step(0, "a", { runId: "ra", status: "running" }), step(0, "b", { runId: "rb", status: "running" }), step(1, "c")];
    const middle = advance({ stage: 0, steps }, "continue", runs({ ra: "failed", rb: "completed" }));
    assert.equal(middle.status, "running");
    assert.equal(middle.stage, 1);
    assert.deepEqual(middle.toStart, [2]);
    const end = advance({ stage: 1, steps: applyStart(middle.steps, 2, { kind: "started", runId: "rc", runStatus: "analyzing", attachedTo: null }) }, "continue", runs({ ra: "failed", rb: "completed", rc: "completed" }));
    assert.equal(end.status, "partial");
  });

  it("does not treat a skipped step as a failure under stop but does not call the chain completed", () => {
    const steps = [step(0, "a", { status: "skipped", note: "the agent is paused" }), step(1, "b")];
    const result = advance({ stage: 0, steps }, "stop", runs({}));
    assert.equal(result.stage, 1);
    assert.deepEqual(result.toStart, [1]);
    const end = advance({ stage: 1, steps: [steps[0] as ChainStep, step(1, "b", { runId: "rb", status: "running" })] }, "stop", runs({ rb: "completed" }));
    assert.equal(end.status, "partial");
  });

  it("fails a step whose run record disappeared", () => {
    const result = advance({ stage: 0, steps: [step(0, "a", { runId: "gone", status: "running" })] }, "continue", runs({}));
    assert.equal(result.steps[0]?.status, "failed");
    assert.match(result.steps[0]?.note ?? "", /lost/);
  });

  it("records how each start resolved", () => {
    const base = [step(0, "a"), step(0, "b"), step(0, "c")];
    let steps = applyStart(base, 0, { kind: "started", runId: "r1", runStatus: "analyzing", attachedTo: "schedule" });
    steps = applyStart(steps, 1, { kind: "skipped", note: "the agent is paused" });
    steps = applyStart(steps, 2, { kind: "failed", note: "limit reached", runId: "r3" });
    assert.deepEqual(steps[0], { stage: 0, agentId: "a", runId: "r1", status: "running", note: "attached to the run already in progress (schedule)" });
    assert.deepEqual(steps[1], { stage: 0, agentId: "b", runId: null, status: "skipped", note: "the agent is paused" });
    assert.deepEqual(steps[2], { stage: 0, agentId: "c", runId: "r3", status: "failed", note: "limit reached" });
    assert.equal(applyStart(base, 0, { kind: "started", runId: "r1", runStatus: "waiting", attachedTo: null })[0]?.status, "waiting");
  });

  it("keeps the attach note next to the final outcome of an attached run", () => {
    const attached = applyStart([step(0, "a")], 0, { kind: "started", runId: "r1", runStatus: "analyzing", attachedTo: "manual" });
    const result = advance({ stage: 0, steps: attached }, "continue", runs({ r1: ["failed", "boom"] }));
    assert.equal(result.steps[0]?.note, "attached to the run already in progress (manual); boom");
  });

  it("returns the same array when nothing changed", () => {
    const steps = [step(0, "a", { runId: "ra", status: "running" })];
    assert.equal(observeAll(steps, runs({ ra: "analyzing" })), steps);
  });

  it("closes a run: pending steps are skipped, in-progress ones are left to their agent runs", () => {
    const steps = [step(0, "a", { runId: "ra", status: "running" }), step(0, "b", { runId: "rb", status: "running" }), step(1, "c"), step(1, "d", { status: "completed", runId: "rd" })];
    const closed = closeSteps(steps, runs({ ra: "analyzing", rb: "completed" }), "the chain was cancelled");
    assert.deepEqual(statuses(closed), ["cancelled", "completed", "skipped", "completed"]);
    assert.match(closed[0]?.note ?? "", /the chain was cancelled; its agent run was not stopped by the chain/);
    assert.equal(closed[2]?.note, "the chain was cancelled");
  });

  it("abandons a run after a restart", () => {
    const steps = [step(0, "a", { runId: "ra", status: "running" }), step(0, "b", { runId: "rb", status: "completed" }), step(1, "c")];
    const abandoned = abandonSteps(steps, "the hub restarted while the chain was running");
    assert.deepEqual(statuses(abandoned), ["failed", "completed", "skipped"]);
  });
});
