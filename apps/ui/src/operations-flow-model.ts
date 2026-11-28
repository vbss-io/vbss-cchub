import { statusLabel, statusTone } from "./operations-collab";
import { AGENT_STATE_LABEL, SOURCE_KIND_LABEL, SOURCE_MODE_LABEL, SOURCE_STATE_LABEL, SOURCE_STATE_TONE, type Tone } from "./operations-model";
import type { OpsChainRun, OpsChainStepStatus, OpsFlow, OpsFlowAgent, OpsFlowChain, OpsFlowSource, OpsPermissionLevel } from "./operations-types";
import { formatLocalTime } from "./routine-model";
import { relativeTime } from "./time";

export const FLOW_POLL_MS = 5_000;

export const FLOW_TICK_MS = 1_000;

export const LEVEL_LABEL: Readonly<Record<OpsPermissionLevel, string>> = { read: "Reads only", "hub-actions": "Can act in the Hub" };

export const CHAIN_COLORS = 6;

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export const isRunningNow = (flow: OpsFlow | null): boolean =>
  flow !== null && (flow.agents.some((agent) => agent.running !== null) || flow.chains.some((chain) => chain.activeRun !== null && chain.activeRun.status === "running") || flow.conversations.some((item) => item.kind !== "deferred"));

export const agentStateLabel = (state: string): string => (state in AGENT_STATE_LABEL ? AGENT_STATE_LABEL[state as keyof typeof AGENT_STATE_LABEL] : statusLabel(state));

export interface AgentView {
  tone: Tone;
  live: "analyzing" | "waiting" | null;
  headline: string;
  status: string;
  next: string;
  notes: string | null;
}

const finishedText = (agent: OpsFlowAgent): string => {
  const last = agent.lastRun;
  if (last === null) return "Has not run yet";
  return `Last run: ${statusLabel(last.status).toLowerCase()}${last.finishedAt === null ? "" : ` ${relativeTime(last.finishedAt)}`}`;
};

export function chainNextAts(flow: Pick<OpsFlow, "chains">): ReadonlyMap<string, number> {
  const earliest = new Map<string, number>();
  for (const chain of flow.chains) {
    if (chain.state === "archived" || chain.nextRunAt === null) continue;
    for (const agentId of chain.stages.flatMap((stage) => stage.agents)) {
      const known = earliest.get(agentId);
      if (known === undefined || chain.nextRunAt < known) earliest.set(agentId, chain.nextRunAt);
    }
  }
  return earliest;
}

const nextShort = (agent: OpsFlowAgent, now: number, viaChain: number | null): string => {
  if (agent.state === "paused") return "Paused";
  if (agent.nextRunAt !== null) return `Next: ${formatLocalTime(agent.nextRunAt, now)}`;
  if (viaChain !== null) return `Next: ${formatLocalTime(viaChain, now)} (chain)`;
  return agent.state === "draft" ? "Draft" : "Not scheduled";
};

const nextText = (agent: OpsFlowAgent, now: number, viaChain: number | null): string => (agent.state === "draft" && agent.nextRunAt === null && viaChain === null ? "Draft: runs only when you start it" : nextShort(agent, now, viaChain));

export const WAITING_FOR_ANSWERS = "Waiting for answers";

export function waitingForAnswers(flow: OpsFlow): ReadonlySet<string> {
  const stillRunning = new Set(flow.chains.flatMap((chain) => (chain.activeRun?.status === "running" ? chain.activeRun.steps.filter((step) => step.status === "running").map((step) => step.agentId) : [])));
  const asking = new Set(flow.conversations.filter((item) => item.kind === "asking" || item.kind === "answering").map((item) => item.from));
  return new Set(flow.agents.filter((agent) => agent.running === null && stillRunning.has(agent.id) && asking.has(agent.id)).map((agent) => agent.id));
}

export const stepLabel = (status: OpsChainStepStatus, waiting: boolean): string => (waiting && status === "running" ? WAITING_FOR_ANSWERS : STEP_LABEL[status]);

export function agentView(agent: OpsFlowAgent, now: number, waiting = false, viaChain: number | null = null): AgentView {
  const running = agent.running;
  const notes = agent.memoryNotes > 0 ? `${agent.memoryNotes} ${agent.memoryNotes === 1 ? "note" : "notes"} remembered` : null;
  const headline = `${agent.area !== null && agent.area.trim().length > 0 ? `${agent.area.trim()} · ` : ""}${agentStateLabel(agent.state)}`;
  const next = nextText(agent, now, viaChain);
  if (running !== null) {
    const live = running.status === "waiting" ? "waiting" : "analyzing";
    const status = live === "waiting" ? "Queued, waiting its turn" : `Analyzing · ${formatElapsed(now - running.startedAt)}`;
    return { tone: "pend", live, headline, status, next, notes };
  }
  if (waiting) return { tone: "pend", live: null, headline, status: WAITING_FOR_ANSWERS, next, notes };
  const last = agent.lastRun;
  const tone: Tone = agent.state === "paused" || agent.state === "draft" ? "muted" : last !== null && (last.status === "failed" || last.status === "cancelled") ? "hold" : last === null ? "muted" : "go";
  return { tone, live: null, headline, status: finishedText(agent), next, notes };
}

export const LEVEL_SHORT: Readonly<Record<OpsPermissionLevel, string>> = { read: "reads only", "hub-actions": "can act" };

export function agentLines(agent: OpsFlowAgent, now: number, waiting = false, viaChain: number | null = null): { second: string; third: string } {
  const area = (agent.area ?? "").trim();
  const second = [...(area.length > 0 ? [area] : []), agentStateLabel(agent.state), LEVEL_SHORT[agent.level]].join(" · ");
  const view = agentView(agent, now, waiting, viaChain);
  if (view.live !== null || waiting) return { second, third: view.status };
  const last = agent.lastRun === null ? "Never ran" : `Last: ${statusLabel(agent.lastRun.status).toLowerCase()}${agent.lastRun.finishedAt === null ? "" : ` ${relativeTime(agent.lastRun.finishedAt)}`}`;
  return { second, third: `${last} · ${nextShort(agent, now, viaChain)}` };
}

export function sourceView(source: OpsFlowSource): { tone: Tone; subtitle: string; state: string; kind: string; mode: string } {
  const kind = source.kind in SOURCE_KIND_LABEL ? SOURCE_KIND_LABEL[source.kind as keyof typeof SOURCE_KIND_LABEL] : source.kind;
  const mode = source.mode in SOURCE_MODE_LABEL ? SOURCE_MODE_LABEL[source.mode as keyof typeof SOURCE_MODE_LABEL] : source.mode;
  const state = source.state in SOURCE_STATE_LABEL ? SOURCE_STATE_LABEL[source.state as keyof typeof SOURCE_STATE_LABEL] : statusLabel(source.state);
  const tone: Tone = source.state in SOURCE_STATE_TONE ? SOURCE_STATE_TONE[source.state as keyof typeof SOURCE_STATE_TONE] : "muted";
  return { tone, subtitle: `${kind} · ${mode} · ${state}`, state, kind, mode };
}

export interface Membership {
  chainId: string;
  chainName: string;
  color: number;
  stage: number;
}

export function memberships(chains: readonly OpsFlowChain[]): ReadonlyMap<string, Membership[]> {
  const found = new Map<string, Membership[]>();
  chains.forEach((chain, index) => {
    chain.stages.forEach((stage, at) => {
      for (const agentId of new Set(stage.agents)) found.set(agentId, [...(found.get(agentId) ?? []), { chainId: chain.id, chainName: chain.name, color: index % CHAIN_COLORS, stage: at + 1 }]);
    });
  });
  return found;
}

export function talkLabel(live: "asking" | "answering" | null, deferred: number): string {
  const parts = [live === "asking" ? "asking" : live === "answering" ? "answering" : null, deferred > 0 ? `${deferred} waiting` : null].filter((part): part is string => part !== null);
  return parts.join(" · ");
}

export const STEP_LABEL: Readonly<Record<OpsChainStepStatus, string>> = {
  pending: "Not started",
  waiting: "Queued",
  running: "Running",
  completed: "Done",
  partial: "Partly done",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

export const stepTone = (status: OpsChainStepStatus): Tone => (status === "skipped" || status === "pending" ? "muted" : statusTone(status));

export function stepOf(run: OpsChainRun | null, stage: number, agentId: string): OpsChainRun["steps"][number] | null {
  return run?.steps.find((step) => step.stage === stage && step.agentId === agentId) ?? null;
}

export const stageSummary = (run: OpsChainRun | null): string | null => (run === null || run.status !== "running" ? null : `Stage ${run.stage + 1}`);

export const chainRunLabel = (status: OpsChainRun["status"]): string => statusLabel(status);

export function chainNext(chain: OpsFlowChain, now: number): string {
  if (chain.state === "paused") return "Paused";
  if (chain.nextRunAt === null) return "Not scheduled";
  return `Next: ${formatLocalTime(chain.nextRunAt, now)}`;
}

export function attentionLines(attention: OpsFlow["attention"]): { label: string; count: number }[] {
  return [
    { label: attention.openDecisions === 1 ? "decision to make" : "decisions to make", count: attention.openDecisions },
    { label: attention.criticalAlerts === 1 ? "critical alert" : "critical alerts", count: attention.criticalAlerts },
    { label: attention.pendingProposals === 1 ? "proposal to review" : "proposals to review", count: attention.pendingProposals },
  ];
}
