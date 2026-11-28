import type { OpsChain, OpsChainRun, OpsFlow, OpsFlowAgent, OpsFlowChain, OpsFlowSource } from "../operations-types";
import { NOW } from "./operations-fixtures";

export const flowAgent = (overrides: Partial<OpsFlowAgent> = {}): OpsFlowAgent => ({
  id: "a1",
  name: "Cost watcher",
  area: "Finance",
  state: "active",
  level: "read",
  consults: [],
  sources: [],
  projects: [],
  schedule: null,
  nextRunAt: null,
  running: null,
  lastRun: null,
  memoryNotes: 0,
  ...overrides,
});

export const flowSource = (overrides: Partial<OpsFlowSource> = {}): OpsFlowSource => ({ id: "s1", name: "Billing server", kind: "mcp", mode: "collect", state: "ready", ...overrides });

export const flowChain = (overrides: Partial<OpsFlowChain> = {}): OpsFlowChain => ({ id: "c1", name: "Weekly review", state: "active", stages: [{ agents: ["a1"] }], schedule: null, nextRunAt: null, activeRun: null, ...overrides });

export const chainRunFixture = (overrides: Partial<OpsChainRun> = {}): OpsChainRun => ({
  id: "cr1",
  chainId: "c1",
  trigger: "manual",
  status: "running",
  stage: 0,
  steps: [],
  startedAt: NOW - 120_000,
  finishedAt: null,
  ...overrides,
});

export const chainFixture = (overrides: Partial<OpsChain> = {}): OpsChain => ({
  id: "c1",
  name: "Weekly review",
  state: "active",
  config: { description: null, stages: [{ agents: ["a1"] }], schedule: null, onFailure: "stop" },
  createdAt: NOW - 86_400_000,
  updatedAt: NOW - 3_600_000,
  ...overrides,
});

export const flowFixture = (overrides: Partial<OpsFlow> = {}): OpsFlow => ({
  agents: [],
  sources: [],
  chains: [],
  conversations: [],
  attention: { openDecisions: 0, criticalAlerts: 0, pendingProposals: 0 },
  ...overrides,
});

const AREA_NAMES = ["Finance", "Security", "Growth", null] as const;

export function bigFlow(): OpsFlow {
  const sources = Array.from({ length: 20 }, (_, index) => flowSource({ id: `s${index}`, name: `Source number ${index} with a fairly long name`, state: index % 7 === 0 ? "degraded" : "ready" }));
  const agents = Array.from({ length: 12 }, (_, index) =>
    flowAgent({
      id: `a${index}`,
      name: `Agent ${index} with a long descriptive name`,
      area: AREA_NAMES[index % 4] ?? null,
      level: index % 3 === 0 ? "hub-actions" : "read",
      sources: [`s${index}`, `s${(index + 5) % 20}`, `s${(index + 11) % 20}`],
      consults: index >= 8 ? [`a${index - 8}`, `a${index - 7}`] : [],
    }),
  );
  const chains = [
    flowChain({ id: "c1", name: "Morning round", stages: [{ agents: ["a0", "a1", "a2"] }, { agents: ["a3"] }, { agents: ["a8", "a9"] }] }),
    flowChain({ id: "c2", name: "Weekly wrap-up", stages: [{ agents: ["a4", "a5"] }, { agents: ["a10", "a11"] }] }),
  ];
  return flowFixture({ agents, sources, chains, attention: { openDecisions: 3, criticalAlerts: 1, pendingProposals: 2 } });
}
