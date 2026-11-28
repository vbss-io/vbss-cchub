import { describe, expect, test } from "vitest";
import {
  addAgentToStage,
  addStage,
  agentsInChain,
  buildChainPayload,
  chainAgentCount,
  chainNextAt,
  chainProblem,
  chainRunStatusLabel,
  chainRunTone,
  CHAIN_AGENTS_PER_STAGE_MAX,
  CHAIN_STAGES_MAX,
  durationText,
  emptyChainForm,
  formFromChain,
  isChainRunning,
  moveStage,
  ownScheduleConflicts,
  removeAgentFromStage,
  removeStage,
  sortChains,
} from "./operations-chains";
import { agent, agentConfig, NOW } from "./test-support/operations-fixtures";
import { chainFixture, chainRunFixture } from "./test-support/operations-flow-fixtures";

const agents = [agent({ id: "a1", name: "First" }), agent({ id: "a2", name: "Second" }), agent({ id: "a3", name: "Gone", state: "archived" })];

const form = (overrides: Partial<ReturnType<typeof emptyChainForm>> = {}) => ({ ...emptyChainForm(), name: "Weekly review", stages: [["a1"], ["a2"]], ...overrides });

describe("stage editing", () => {
  test("a new form starts with one empty stage and stops on failure", () => {
    expect(emptyChainForm()).toMatchObject({ stages: [[]], onFailure: "stop", scheduled: false });
  });

  test("stages are added up to the limit and removed down to one empty stage", () => {
    expect(addStage([["a1"]])).toEqual([["a1"], []]);
    const full = Array.from({ length: CHAIN_STAGES_MAX }, () => ["x"]);
    expect(addStage(full)).toHaveLength(CHAIN_STAGES_MAX);
    expect(removeStage([["a1"], ["a2"]], 0)).toEqual([["a2"]]);
    expect(removeStage([["a1"]], 0)).toEqual([[]]);
  });

  test("a stage moves earlier or later, and not past the ends", () => {
    expect(moveStage([["a1"], ["a2"], ["a3"]], 1, -1)).toEqual([["a2"], ["a1"], ["a3"]]);
    expect(moveStage([["a1"], ["a2"]], 0, 1)).toEqual([["a2"], ["a1"]]);
    expect(moveStage([["a1"], ["a2"]], 0, -1)).toEqual([["a1"], ["a2"]]);
    expect(moveStage([["a1"], ["a2"]], 1, 1)).toEqual([["a1"], ["a2"]]);
  });

  test("adding an agent moves it from any other stage and respects the per-stage limit", () => {
    expect(addAgentToStage([["a1"], []], 1, "a1")).toEqual([[], ["a1"]]);
    expect(addAgentToStage([[], []], 5, "a1")).toEqual([[], []]);
    const crowded = [Array.from({ length: CHAIN_AGENTS_PER_STAGE_MAX }, (_, index) => `x${index}`)];
    expect(addAgentToStage(crowded, 0, "late")).toEqual(crowded);
    expect(removeAgentFromStage([["a1", "a2"], ["a3"]], 0, "a1")).toEqual([["a2"], ["a3"]]);
    expect(agentsInChain([["a1"], ["a2", "a3"]])).toEqual(["a1", "a2", "a3"]);
  });
});

describe("chainProblem and buildChainPayload", () => {
  test("a valid chain builds the payload the hub takes", () => {
    expect(buildChainPayload(form({ description: "  Look at the week  ", onFailure: "continue" }), agents)).toEqual({
      name: "Weekly review",
      config: { description: "Look at the week", stages: [{ agents: ["a1"] }, { agents: ["a2"] }], schedule: null, onFailure: "continue" },
    });
  });

  test("a blank description becomes null and a schedule is read from the form", () => {
    const built = buildChainPayload(form({ scheduled: true, scheduleKind: "interval", everyHours: "12" }), agents);
    expect(built).toMatchObject({ config: { description: null, schedule: { kind: "interval", everyHours: 12 } } });
  });

  test("a bad schedule comes back as a message", () => {
    expect(buildChainPayload(form({ scheduled: true, scheduleKind: "interval", everyHours: "0" }), agents)).toBe("Hours must be a whole number from 1 to 168.");
  });

  test("each rule has its own message", () => {
    expect(chainProblem(form({ name: "  " }), agents)).toBe("Give the chain a name.");
    expect(chainProblem(form({ name: "x".repeat(81) }), agents)).toBe("The name can have up to 80 characters.");
    expect(chainProblem(form({ stages: Array.from({ length: 11 }, () => ["a1"]) }), agents)).toBe("A chain can have up to 10 stages.");
    expect(chainProblem(form({ description: "x".repeat(2001) }), agents)).toBe("The description can have up to 2000 characters.");
    expect(chainProblem(form({ description: "x".repeat(2000) }), agents)).toBeNull();
    expect(chainProblem(form({ stages: [["a1"], []] }), agents)).toBe("Stage 2 has no agents. Add one or remove the stage.");
    expect(chainProblem(form({ stages: [Array.from({ length: 11 }, (_, index) => `x${index}`)] }), agents)).toBe("Stage 1 can have up to 10 agents.");
    expect(chainProblem(form({ stages: [["a1"], ["a1"]] }), agents)).toBe("An agent can appear only once in a chain.");
    expect(chainProblem(form({ stages: [["missing"]] }), agents)).toBe("One of the agents in this chain no longer exists. Remove it.");
    expect(chainProblem(form({ stages: [["a3"]] }), agents)).toBe("Gone is archived. Remove it from the chain.");
    expect(chainProblem(form(), agents)).toBeNull();
  });
});

describe("formFromChain", () => {
  test("reads every field back, including a weekday schedule", () => {
    const chain = chainFixture({ config: { description: "Notes", stages: [{ agents: ["a1"] }, { agents: ["a2"] }], schedule: { kind: "weekdays", days: [1, 3], time: "08:30" }, onFailure: "continue" } });
    expect(formFromChain(chain)).toMatchObject({ name: "Weekly review", description: "Notes", stages: [["a1"], ["a2"]], scheduled: true, scheduleKind: "weekdays", time: "08:30", days: [1, 3], onFailure: "continue" });
  });

  test("an interval schedule, no schedule and no stages", () => {
    expect(formFromChain(chainFixture({ config: { description: null, stages: [], schedule: { kind: "interval", everyHours: 4 }, onFailure: "stop" } }))).toMatchObject({ scheduled: true, scheduleKind: "interval", everyHours: "4", stages: [[]], description: "" });
    expect(formFromChain(chainFixture())).toMatchObject({ scheduled: false, scheduleKind: "daily", time: "09:00" });
    expect(formFromChain(chainFixture({ config: { description: null, stages: [{ agents: ["a1"] }], schedule: { kind: "daily", time: "07:00" }, onFailure: "stop" } })).time).toBe("07:00");
  });
});

describe("ownScheduleConflicts", () => {
  const scheduled = [agent({ id: "a1", name: "First", config: agentConfig({ schedule: { kind: "daily", time: "09:00" } }) }), agent({ id: "a2", name: "Second" }), agent({ id: "a3", name: "Old", state: "archived", config: agentConfig({ schedule: { kind: "daily", time: "09:00" } }) })];

  test("lists agents in a scheduled chain that also have a schedule, never blocking", () => {
    expect(ownScheduleConflicts(["a1", "a2", "a3"], true, scheduled)).toEqual(["First"]);
  });

  test("nothing to warn about when the chain has no schedule", () => {
    expect(ownScheduleConflicts(["a1"], false, scheduled)).toEqual([]);
  });
});

describe("chainNextAt", () => {
  const nextRuns = [{ kind: "chain" as const, chainId: "c1", chainName: "Weekly review", routineId: "r", nextFireAt: 5000 }];

  test("the field on the chain wins, including null for nothing scheduled", () => {
    expect(chainNextAt({ id: "c1", nextRunAt: 9000 }, nextRuns)).toBe(9000);
    expect(chainNextAt({ id: "c1", nextRunAt: null }, nextRuns)).toBeNull();
  });

  test("without the field it falls back to the overview next runs", () => {
    expect(chainNextAt({ id: "c1" }, nextRuns)).toBe(5000);
    expect(chainNextAt({ id: "c2" }, nextRuns)).toBeNull();
    expect(chainNextAt({ id: "c1" }, undefined)).toBeNull();
  });
});

describe("small helpers", () => {
  test("counts agents, sorts chains and names the run state", () => {
    expect(chainAgentCount(chainFixture({ config: { description: null, stages: [{ agents: ["a1", "a2"] }, { agents: ["a3"] }], schedule: null, onFailure: "stop" } }))).toBe(3);
    expect(sortChains([chainFixture({ id: "c3", name: "Z", state: "archived" }), chainFixture({ id: "c2", name: "B", state: "paused" }), chainFixture({ id: "c1", name: "A" }), chainFixture({ id: "c4", name: "C" })]).map((chain) => chain.id)).toEqual(["c1", "c4", "c2", "c3"]);
    expect(chainRunStatusLabel("failed")).toBe("Failed");
    expect(chainRunTone("failed")).toBe("hold");
    expect(isChainRunning([chainRunFixture({ status: "completed" })])).toBe(false);
    expect(isChainRunning([chainRunFixture()])).toBe(true);
  });

  test("a run lasts until it finishes, or until now while it runs", () => {
    expect(durationText(chainRunFixture({ startedAt: NOW - 90_000, finishedAt: NOW - 30_000 }), NOW)).toBe("1m 00s");
    expect(durationText(chainRunFixture({ startedAt: NOW - 20_000, finishedAt: null }), NOW)).toBe("20s");
  });
});
