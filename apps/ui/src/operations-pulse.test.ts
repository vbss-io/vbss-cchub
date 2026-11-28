import { beforeEach, expect, test, vi } from "vitest";
import { latestChainRun, loadPulse, nextRunOf, runningCounts } from "./operations-pulse";
import type { OpsChain, OpsChainRun } from "./operations-types";
import { NOW } from "./test-support/operations-fixtures";

const api = vi.hoisted(() => ({
  fetchOpsFlowSummary: vi.fn<() => Promise<unknown>>(),
  fetchOpsChains: vi.fn<() => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
}));

vi.mock("./operations-api", () => api);

const chain = (overrides: Partial<OpsChain> = {}): OpsChain => ({ id: "c1", name: "Weekly review", state: "active", config: { description: null, stages: [{ agents: ["a1"] }], schedule: null, onFailure: "stop" }, createdAt: NOW, updatedAt: NOW, ...overrides });

const chainRun = (overrides: Partial<OpsChainRun> = {}): OpsChainRun => ({ id: "cr1", chainId: "c1", trigger: "manual", status: "completed", stage: 0, steps: [], startedAt: NOW - 1000, finishedAt: NOW, ...overrides });

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsFlowSummary.mockResolvedValue(null);
  api.fetchOpsChains.mockResolvedValue([]);
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

test("running counts split the live agents into analyzing and queued, and are unknown without a flow", () => {
  expect(runningCounts(null)).toBeNull();
  expect(runningCounts({ agents: [] })).toEqual({ analyzing: 0, queued: 0 });
  const live = (status: "analyzing" | "waiting") => ({ runId: "r", status, trigger: "manual", startedAt: NOW });
  expect(runningCounts({ agents: [{ id: "a", running: live("analyzing") }, { id: "b", running: live("waiting") }, { id: "c", running: null }, { id: "d", running: live("analyzing") }] })).toEqual({ analyzing: 2, queued: 1 });
  expect(runningCounts({} as never)).toBeNull();
});

test("the newest chain run across chains wins", () => {
  const chains = [chain(), chain({ id: "c2", name: "Daily sweep" })];
  const picked = latestChainRun(chains, [[chainRun({ startedAt: 10 })], [chainRun({ id: "cr2", chainId: "c2", startedAt: 20 })]]);
  expect(picked?.name).toBe("Daily sweep");
  expect(latestChainRun(chains, [[], []])).toBeNull();
  expect(latestChainRun([], [])).toBeNull();
});

test("the pulse is empty and quiet on an older hub", async () => {
  expect(await loadPulse()).toEqual({ running: null, lastChain: null });
  expect(api.fetchOpsChainRuns).not.toHaveBeenCalled();
});

test("the pulse reads the flow and the last run of each live chain, leaving archived ones out", async () => {
  api.fetchOpsFlowSummary.mockResolvedValue({ agents: [{ id: "a1", running: { runId: "r1", status: "analyzing", trigger: "manual", startedAt: NOW } }] });
  api.fetchOpsChains.mockResolvedValue([chain(), chain({ id: "c2", name: "Old", state: "archived" })]);
  api.fetchOpsChainRuns.mockResolvedValue([chainRun({ status: "partial" })]);
  const pulse = await loadPulse();
  expect(pulse.running).toEqual({ analyzing: 1, queued: 0 });
  expect(pulse.lastChain).toMatchObject({ name: "Weekly review", run: { status: "partial" } });
  expect(api.fetchOpsChainRuns).toHaveBeenCalledTimes(1);
  expect(api.fetchOpsChainRuns).toHaveBeenCalledWith("c1", 1);
});

test("a failing flow, chains or runs request degrades to nothing instead of failing", async () => {
  api.fetchOpsFlowSummary.mockRejectedValue(new Error("boom"));
  api.fetchOpsChains.mockResolvedValue([chain()]);
  api.fetchOpsChainRuns.mockRejectedValue(new Error("down"));
  expect(await loadPulse()).toEqual({ running: null, lastChain: null });
  api.fetchOpsChains.mockRejectedValue(new Error("down"));
  expect(await loadPulse()).toEqual({ running: null, lastChain: null });
});

test("at most ten chains are asked for their last run", async () => {
  api.fetchOpsChains.mockResolvedValue(Array.from({ length: 14 }, (_, index) => chain({ id: `c${index}`, name: `Chain ${index}` })));
  await loadPulse();
  expect(api.fetchOpsChainRuns).toHaveBeenCalledTimes(10);
});

test("the next run is the earliest one, named after the chain for a chain entry", () => {
  expect(nextRunOf([])).toBeNull();
  const runs = [
    { kind: "agent" as const, agentId: "a1", agentName: "Cost watcher", routineId: "r1", nextFireAt: NOW + 3_600_000 },
    { kind: "chain" as const, chainId: "c1", chainName: "Weekly review chain", routineId: "r2", nextFireAt: NOW + 1_800_000 },
  ];
  expect(nextRunOf(runs)).toEqual({ name: "Weekly review chain", chain: true, chainId: "c1", at: NOW + 1_800_000 });
  expect(nextRunOf([runs[0] as (typeof runs)[0]])).toEqual({ name: "Cost watcher", chain: false, chainId: null, at: NOW + 3_600_000 });
  expect(nextRunOf([{ ...(runs[1] as (typeof runs)[1]), chainName: undefined }])?.name).toBe("Chain");
  expect(nextRunOf([{ kind: "agent", routineId: "r3", nextFireAt: NOW }])?.name).toBe("Agent");
  expect(nextRunOf([{ ...(runs[1] as (typeof runs)[1]), chainId: undefined }])?.chainId).toBeNull();
});
