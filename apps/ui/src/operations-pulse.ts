import { fetchOpsChainRuns, fetchOpsChains, fetchOpsFlowSummary } from "./operations-api";
import type { OpsChain, OpsChainRun, OpsFlowSummary, OpsNextRun } from "./operations-types";

export const CHAIN_RUNS_CHECKED = 10;

export interface Pulse {
  running: { analyzing: number; queued: number } | null;
  lastChain: { name: string; run: OpsChainRun } | null;
}

export function runningCounts(flow: OpsFlowSummary | null): Pulse["running"] {
  if (flow === null || !Array.isArray(flow.agents)) return null;
  const live = flow.agents.flatMap((agent) => (agent.running === null || agent.running === undefined ? [] : [agent.running]));
  return { analyzing: live.filter((item) => item.status === "analyzing").length, queued: live.filter((item) => item.status === "waiting").length };
}

export function latestChainRun(chains: readonly OpsChain[], runs: readonly (readonly OpsChainRun[])[]): Pulse["lastChain"] {
  const found = chains.flatMap((chain, index) => (runs[index] ?? []).map((run) => ({ name: chain.name, run })));
  return found.sort((a, b) => b.run.startedAt - a.run.startedAt)[0] ?? null;
}

export async function loadPulse(): Promise<Pulse> {
  const [flow, chains] = await Promise.all([fetchOpsFlowSummary().catch(() => null), fetchOpsChains().catch((): OpsChain[] => [])]);
  const live = chains.filter((chain) => chain.state !== "archived").slice(0, CHAIN_RUNS_CHECKED);
  const runs = await Promise.all(live.map((chain) => fetchOpsChainRuns(chain.id, 1).catch((): OpsChainRun[] => [])));
  return { running: runningCounts(flow), lastChain: latestChainRun(live, runs) };
}

export interface NextRunView {
  name: string;
  chain: boolean;
  chainId: string | null;
  at: number;
}

export function nextRunOf(runs: readonly OpsNextRun[]): NextRunView | null {
  const first = [...runs].sort((a, b) => a.nextFireAt - b.nextFireAt)[0];
  if (first === undefined) return null;
  const chain = first.kind === "chain";
  return { name: chain ? (first.chainName ?? "Chain") : (first.agentName ?? "Agent"), chain, chainId: chain ? (first.chainId ?? null) : null, at: first.nextFireAt };
}
