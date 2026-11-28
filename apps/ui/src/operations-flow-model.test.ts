import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  agentLines,
  agentStateLabel,
  agentView,
  attentionLines,
  chainNext,
  chainNextAts,
  chainRunLabel,
  formatElapsed,
  isRunningNow,
  memberships,
  sourceView,
  stageSummary,
  stepLabel,
  stepOf,
  stepTone,
  talkLabel,
  waitingForAnswers,
  WAITING_FOR_ANSWERS,
} from "./operations-flow-model";
import { chainRunFixture, flowAgent, flowChain, flowFixture, flowSource } from "./test-support/operations-flow-fixtures";
import { NOW } from "./test-support/operations-fixtures";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("formatElapsed", () => {
  test("seconds, minutes and hours", () => {
    expect(formatElapsed(-5)).toBe("0s");
    expect(formatElapsed(42_000)).toBe("42s");
    expect(formatElapsed(130_000)).toBe("2m 10s");
    expect(formatElapsed(3_900_000)).toBe("1h 05m");
  });
});

describe("isRunningNow", () => {
  test("is false without data and when nothing moves", () => {
    expect(isRunningNow(null)).toBe(false);
    expect(isRunningNow(flowFixture({ agents: [flowAgent()], chains: [flowChain({ activeRun: chainRunFixture({ status: "completed" }) })], conversations: [{ from: "a1", to: "a2", kind: "deferred", since: 1 }] }))).toBe(false);
  });

  test("is true for a running agent, a running chain or a live conversation", () => {
    expect(isRunningNow(flowFixture({ agents: [flowAgent({ running: { runId: "r1", status: "waiting", trigger: "manual", startedAt: NOW } })] }))).toBe(true);
    expect(isRunningNow(flowFixture({ chains: [flowChain({ activeRun: chainRunFixture() })] }))).toBe(true);
    expect(isRunningNow(flowFixture({ conversations: [{ from: "a1", to: "a2", kind: "asking", since: 1 }] }))).toBe(true);
  });
});

describe("agentView", () => {
  test("an analyzing agent shows its elapsed time and pulses", () => {
    const view = agentView(flowAgent({ running: { runId: "r1", status: "analyzing", trigger: "manual", startedAt: NOW - 130_000 } }), NOW);
    expect(view).toMatchObject({ live: "analyzing", tone: "pend", status: "Analyzing · 2m 10s", headline: "Finance · Active" });
  });

  test("a waiting agent says it is queued", () => {
    expect(agentView(flowAgent({ running: { runId: "r1", status: "waiting", trigger: "schedule", startedAt: NOW } }), NOW)).toMatchObject({ live: "waiting", status: "Queued, waiting its turn" });
  });

  test("an idle agent shows its last run, with when it finished", () => {
    const ok = agentView(flowAgent({ lastRun: { status: "completed", finishedAt: NOW - 3_600_000, trigger: "schedule" } }), NOW);
    expect(ok).toMatchObject({ live: null, tone: "go", status: "Last run: completed 1h ago" });
    expect(agentView(flowAgent({ lastRun: { status: "failed", finishedAt: null, trigger: "manual" } }), NOW)).toMatchObject({ tone: "hold", status: "Last run: failed" });
    expect(agentView(flowAgent(), NOW)).toMatchObject({ tone: "muted", status: "Has not run yet" });
  });

  test("paused and draft agents are muted and say what they wait for", () => {
    expect(agentView(flowAgent({ state: "paused", nextRunAt: NOW + 1000 }), NOW)).toMatchObject({ tone: "muted", next: "Paused" });
    expect(agentView(flowAgent({ state: "draft" }), NOW).next).toBe("Draft: runs only when you start it");
  });

  test("the next run, the memory notes and a missing area are worded plainly", () => {
    expect(agentView(flowAgent({ nextRunAt: NOW + 3_600_000 }), NOW).next).toBe("Next: Today 13:00");
    expect(agentView(flowAgent(), NOW).next).toBe("Not scheduled");
    expect(agentView(flowAgent({ memoryNotes: 1 }), NOW).notes).toBe("1 note remembered");
    expect(agentView(flowAgent({ memoryNotes: 3 }), NOW).notes).toBe("3 notes remembered");
    expect(agentView(flowAgent(), NOW).notes).toBeNull();
    expect(agentView(flowAgent({ area: null }), NOW).headline).toBe("Active");
    expect(agentView(flowAgent({ area: "  " }), NOW).headline).toBe("Active");
  });

  test("an unknown state is shown as written", () => {
    expect(agentStateLabel("active")).toBe("Active");
    expect(agentStateLabel("on-hold")).toBe("On hold");
  });
});

describe("agentLines", () => {
  test("line 2 is area, state and what the agent can do", () => {
    expect(agentLines(flowAgent(), NOW).second).toBe("Finance · Active · reads only");
    expect(agentLines(flowAgent({ area: null, level: "hub-actions", state: "paused" }), NOW).second).toBe("Paused · can act");
    expect(agentLines(flowAgent({ area: "  " }), NOW).second).toBe("Active · reads only");
  });

  test("line 3 is last and next, or says it never ran and is not scheduled", () => {
    expect(agentLines(flowAgent(), NOW).third).toBe("Never ran · Not scheduled");
    expect(agentLines(flowAgent({ lastRun: { status: "completed", finishedAt: NOW - 3_600_000, trigger: "schedule" }, nextRunAt: NOW + 3_600_000 }), NOW).third).toBe("Last: completed 1h ago · Next: Today 13:00");
    expect(agentLines(flowAgent({ lastRun: { status: "failed", finishedAt: null, trigger: "manual" } }), NOW).third).toBe("Last: failed · Not scheduled");
    expect(agentLines(flowAgent({ state: "paused" }), NOW).third).toBe("Never ran · Paused");
    expect(agentLines(flowAgent({ state: "draft" }), NOW).third).toBe("Never ran · Draft");
  });

  test("a running or waiting agent shows that instead", () => {
    expect(agentLines(flowAgent({ running: { runId: "r", status: "analyzing", trigger: "manual", startedAt: NOW - 65_000 } }), NOW).third).toBe("Analyzing · 1m 05s");
    expect(agentLines(flowAgent(), NOW, true).third).toBe("Waiting for answers");
  });
});

describe("chain next runs for an agent", () => {
  test("takes the earliest next run among the chains of each agent and skips archived chains and chains with none", () => {
    const found = chainNextAts({
      chains: [
        flowChain({ id: "c1", stages: [{ agents: ["a1", "a2"] }], nextRunAt: 500 }),
        flowChain({ id: "c2", stages: [{ agents: ["a1"] }, { agents: ["a3"] }], nextRunAt: 300 }),
        flowChain({ id: "c3", state: "archived", stages: [{ agents: ["a4"] }], nextRunAt: 100 }),
        flowChain({ id: "c4", stages: [{ agents: ["a5"] }], nextRunAt: null }),
      ],
    });
    expect([...found.entries()].sort()).toEqual([["a1", 300], ["a2", 500], ["a3", 300]]);
  });

  test("a next run through a chain is marked, an own one wins, and paused stays paused", () => {
    expect(agentLines(flowAgent(), NOW, false, NOW + 3_600_000).third).toBe("Never ran · Next: Today 13:00 (chain)");
    expect(agentLines(flowAgent({ nextRunAt: NOW + 7_200_000 }), NOW, false, NOW + 3_600_000).third).toBe("Never ran · Next: Today 14:00");
    expect(agentLines(flowAgent({ state: "paused" }), NOW, false, NOW + 3_600_000).third).toBe("Never ran · Paused");
    expect(agentLines(flowAgent({ state: "draft" }), NOW, false, NOW + 3_600_000).third).toBe("Never ran · Next: Today 13:00 (chain)");
    expect(agentView(flowAgent(), NOW, false, NOW + 3_600_000).next).toBe("Next: Today 13:00 (chain)");
    expect(agentView(flowAgent(), NOW).next).toBe("Not scheduled");
    expect(agentView(flowAgent({ state: "draft" }), NOW).next).toBe("Draft: runs only when you start it");
  });
});

describe("sourceView", () => {
  test("known kinds, modes and states use the screen words", () => {
    expect(sourceView(flowSource())).toEqual({ tone: "go", subtitle: "MCP server · Collect · Ready", state: "Ready", kind: "MCP server", mode: "Collect" });
    expect(sourceView(flowSource({ state: "degraded" })).tone).toBe("hold");
  });

  test("unknown ones are kept as the hub sent them", () => {
    expect(sourceView(flowSource({ kind: "feed", mode: "stream", state: "warming-up" }))).toMatchObject({ tone: "muted", kind: "feed", mode: "stream", state: "Warming up" });
  });
});

describe("memberships", () => {
  test("lists the chains of each agent with a stable colour and the stage number", () => {
    const found = memberships([flowChain({ id: "c1", name: "One", stages: [{ agents: ["a1", "a1"] }, { agents: ["a2"] }] }), flowChain({ id: "c2", name: "Two", stages: [{ agents: ["a2"] }] })]);
    expect(found.get("a1")).toEqual([{ chainId: "c1", chainName: "One", color: 0, stage: 1 }]);
    expect(found.get("a2")).toEqual([
      { chainId: "c1", chainName: "One", color: 0, stage: 2 },
      { chainId: "c2", chainName: "Two", color: 1, stage: 1 },
    ]);
    expect(found.get("a3")).toBeUndefined();
  });
});

describe("talkLabel", () => {
  test("combines what is live with what is waiting", () => {
    expect(talkLabel("asking", 0)).toBe("asking now");
    expect(talkLabel("answering", 2)).toBe("answering now \u00b7 2 questions for next run");
    expect(talkLabel(null, 1)).toBe("1 question for next run");
  });
});

describe("chain steps", () => {
  const run = chainRunFixture({ stage: 1, steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "completed", note: null }, { stage: 1, agentId: "a2", runId: null, status: "skipped", note: "paused" }] });

  test("finds a step and tones it", () => {
    expect(stepOf(run, 0, "a1")?.status).toBe("completed");
    expect(stepOf(run, 0, "a2")).toBeNull();
    expect(stepOf(null, 0, "a1")).toBeNull();
    expect(stepTone("completed")).toBe("go");
    expect(stepTone("failed")).toBe("hold");
    expect(stepTone("skipped")).toBe("muted");
    expect(stepTone("pending")).toBe("muted");
    expect(stepTone("running")).toBe("pend");
  });

  test("names the current stage only while the run is going", () => {
    expect(stageSummary(run)).toBe("Stage 2");
    expect(stageSummary(chainRunFixture({ status: "completed" }))).toBeNull();
    expect(stageSummary(null)).toBeNull();
    expect(chainRunLabel("partial")).toBe("Partial");
  });

  test("the next run of a chain", () => {
    expect(chainNext(flowChain({ state: "paused" }), NOW)).toBe("Paused");
    expect(chainNext(flowChain(), NOW)).toBe("Not scheduled");
    expect(chainNext(flowChain({ nextRunAt: NOW + 3_600_000 }), NOW)).toBe("Next: Today 13:00");
  });
});

describe("waiting for answers", () => {
  const run = chainRunFixture({ steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "running", note: null }, { stage: 1, agentId: "a2", runId: null, status: "pending", note: null }] });
  const flow = (overrides: Parameters<typeof flowFixture>[0] = {}) =>
    flowFixture({
      agents: [flowAgent({ id: "a1" }), flowAgent({ id: "a2", name: "Other" })],
      chains: [flowChain({ stages: [{ agents: ["a1"] }, { agents: ["a2"] }], activeRun: run })],
      conversations: [{ from: "a1", to: "a2", kind: "asking", since: NOW }],
      ...overrides,
    });

  test("an agent whose step is still running, that has no run of its own and has asked another agent, is waiting", () => {
    expect([...waitingForAnswers(flow())]).toEqual(["a1"]);
    expect([...waitingForAnswers(flow({ conversations: [{ from: "a1", to: "a2", kind: "answering", since: NOW }] }))]).toEqual(["a1"]);
  });

  test("it is not waiting while its own run is going, without a conversation, for a deferred question, or once the step is over", () => {
    expect(waitingForAnswers(flow({ agents: [flowAgent({ id: "a1", running: { runId: "r", status: "analyzing", trigger: "chain", startedAt: NOW } })] })).size).toBe(0);
    expect(waitingForAnswers(flow({ conversations: [] })).size).toBe(0);
    expect(waitingForAnswers(flow({ conversations: [{ from: "a1", to: "a2", kind: "deferred", since: NOW }] })).size).toBe(0);
    expect(waitingForAnswers(flow({ conversations: [{ from: "a2", to: "a1", kind: "asking", since: NOW }] })).size).toBe(0);
    expect(waitingForAnswers(flow({ chains: [flowChain({ activeRun: chainRunFixture({ steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "completed", note: null }] }) })] })).size).toBe(0);
    expect(waitingForAnswers(flow({ chains: [flowChain({ activeRun: chainRunFixture({ status: "completed", steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "running", note: null }] }) })] })).size).toBe(0);
    expect(waitingForAnswers(flow({ chains: [flowChain({ activeRun: null })] })).size).toBe(0);
  });

  test("only a running step is relabelled, and the agent reads as waiting instead of idle", () => {
    expect(stepLabel("running", true)).toBe(WAITING_FOR_ANSWERS);
    expect(stepLabel("running", false)).toBe("Running");
    expect(stepLabel("completed", true)).toBe("Done");
    const idle = flowAgent({ lastRun: { status: "completed", finishedAt: NOW - 60_000, trigger: "chain" } });
    expect(agentView(idle, NOW, true)).toMatchObject({ tone: "pend", live: null, status: WAITING_FOR_ANSWERS });
    expect(agentView(idle, NOW).status).toBe("Last run: completed 1m ago");
  });
});

describe("attentionLines", () => {
  test("says one or many in plain words", () => {
    expect(attentionLines({ openDecisions: 1, criticalAlerts: 0, pendingProposals: 2 })).toEqual([
      { label: "decision to make", count: 1 },
      { label: "critical alerts", count: 0 },
      { label: "proposals to review", count: 2 },
    ]);
    expect(attentionLines({ openDecisions: 2, criticalAlerts: 1, pendingProposals: 1 }).map((line) => line.label)).toEqual(["decisions to make", "critical alert", "proposal to review"]);
  });
});
