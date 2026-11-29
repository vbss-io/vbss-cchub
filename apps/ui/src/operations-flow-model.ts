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

const RUN_GLYPH: Readonly<Record<string, string>> = { completed: "\u2713", partial: "~", failed: "\u2717", cancelled: "\u2717" };

export interface ShortStatus {
  dot: Tone | null;
  text: string;
}

const nextCompact = (agent: OpsFlowAgent, now: number): string => {
  if (agent.state === "paused") return "Paused";
  if (agent.nextRunAt !== null) return `Next ${formatLocalTime(agent.nextRunAt, now)}`;
  return agent.state === "draft" ? "Draft" : "Not scheduled";
};

const lastCompact = (agent: OpsFlowAgent): string => {
  const last = agent.lastRun;
  if (last === null) return "Never ran";
  const glyph = RUN_GLYPH[last.status] ?? statusLabel(last.status).toLowerCase();
  return ["Last", last.finishedAt === null ? null : relativeTime(last.finishedAt), glyph].filter((part) => part !== null).join(" ");
};

export function shortStatus(agent: OpsFlowAgent, now: number, waiting = false, viaChain: number | null = null): ShortStatus {
  const view = agentView(agent, now, waiting, viaChain);
  if (view.live !== null || waiting) return { dot: null, text: view.status };
  const nextViaChain = agent.nextRunAt === null && viaChain !== null && agent.state !== "paused" ? `Next ${formatLocalTime(viaChain, now)}` : null;
  return { dot: view.tone, text: `${lastCompact(agent)} \u00b7 ${nextViaChain ?? nextCompact(agent, now)}` };
}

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

export function talkLines(live: "asking" | "answering" | null, deferred: number): string[] {
  return [live === "asking" ? "asking now" : live === "answering" ? "answering now" : null, deferred > 0 ? `${deferred} ${deferred === 1 ? "question" : "questions"} for next run` : null].filter((part): part is string => part !== null);
}

export function talkTagLines(live: "asking" | "answering" | null, deferred: number): string[] {
  return [live === "asking" ? "asking now" : live === "answering" ? "answering now" : null, deferred > 0 ? `${deferred} ${deferred === 1 ? "question" : "questions"}` : null, deferred > 0 ? "for next run" : null].filter((part): part is string => part !== null);
}

export const talkLabel = (live: "asking" | "answering" | null, deferred: number): string => talkLines(live, deferred).join(" · ");

export function talkTitle(from: string, to: string, live: "asking" | "answering" | null, deferred: number): string {
  return [
    live === "asking" ? `${from} is asking ${to} now.` : live === "answering" ? `${to} is answering ${from} now.` : null,
    deferred > 0 ? `${from} left ${deferred} ${deferred === 1 ? "question" : "questions"} for ${to}. ${to} answers in its next run.` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" ");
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

export function breachCount(breaches: OpsFlow["attention"]["breaches"]): number | null {
  if (breaches === undefined || breaches === null) return null;
  const total = typeof breaches === "number" ? breaches : breaches.warning + breaches.critical;
  return Number.isFinite(total) ? total : null;
}

export function attentionLines(attention: OpsFlow["attention"]): { label: string; count: number }[] {
  const breaches = breachCount(attention.breaches);
  return [
    { label: attention.openDecisions === 1 ? "decision to make" : "decisions to make", count: attention.openDecisions },
    { label: attention.criticalAlerts === 1 ? "critical alert" : "critical alerts", count: attention.criticalAlerts },
    { label: attention.pendingProposals === 1 ? "proposal to review" : "proposals to review", count: attention.pendingProposals },
    ...(breaches === null ? [] : [{ label: breaches === 1 ? "limit breach" : "limit breaches", count: breaches }]),
  ];
}

export const LIMITS_TAG_W = 48;

export const LIMITS_TAG_GAP = 8;

export const LIMITS_TAG_TITLE = "Also runs when a pinned number crosses a limit";

export const EVERYTHING = "all";

export interface FlowViewOption {
  key: string;
  label: string;
}

export function flowViews(flow: OpsFlow): FlowViewOption[] {
  const areas = [...new Set(flow.agents.map((agent) => (agent.area ?? "").trim()).filter((area) => area.length > 0))].sort((a, b) => a.localeCompare(b));
  return [
    { key: EVERYTHING, label: "Everything" },
    ...flow.chains.filter((chain) => chain.state !== "archived").map((chain) => ({ key: `chain:${chain.id}`, label: `Chain: ${chain.name}` })),
    ...areas.map((area) => ({ key: `area:${area}`, label: `Area: ${area}` })),
  ];
}

export const resolveView = (flow: OpsFlow, key: string): string => (flowViews(flow).some((option) => option.key === key) ? key : EVERYTHING);

export interface ShownFlow {
  flow: OpsFlow;
  chain: OpsFlowChain | null;
}

const only = <T extends { id: string }>(items: readonly T[], ids: ReadonlySet<string>): T[] => items.filter((item) => ids.has(item.id));

const talkingAmong = (flow: OpsFlow, ids: ReadonlySet<string>): OpsFlow["conversations"] => flow.conversations.filter((item) => ids.has(item.from) && ids.has(item.to));

export function shownFlow(flow: OpsFlow, key: string): ShownFlow {
  const view = resolveView(flow, key);
  if (view === EVERYTHING) return { flow, chain: null };
  const known = new Set(flow.agents.map((agent) => agent.id));
  if (view.startsWith("chain:")) {
    const chain = flow.chains.find((item) => item.id === view.slice("chain:".length)) as OpsFlowChain;
    const members = new Set(chain.stages.flatMap((stage) => stage.agents).filter((id) => known.has(id)));
    const included = new Set(members);
    for (const agent of flow.agents) if (members.has(agent.id)) for (const id of agent.consults) if (known.has(id)) included.add(id);
    const sources = new Set(flow.agents.filter((agent) => members.has(agent.id)).flatMap((agent) => agent.sources));
    return { flow: { ...flow, agents: only(flow.agents, included), sources: only(flow.sources, sources), chains: [chain], conversations: talkingAmong(flow, included) }, chain };
  }
  const area = view.slice("area:".length);
  const inArea = new Set(flow.agents.filter((agent) => (agent.area ?? "").trim() === area).map((agent) => agent.id));
  const included = new Set(inArea);
  for (const agent of flow.agents) {
    for (const id of agent.consults) {
      if (!known.has(id)) continue;
      if (inArea.has(agent.id)) included.add(id);
      if (inArea.has(id)) included.add(agent.id);
    }
  }
  const sources = new Set(flow.agents.filter((agent) => inArea.has(agent.id)).flatMap((agent) => agent.sources));
  return { flow: { ...flow, agents: only(flow.agents, included), sources: only(flow.sources, sources), chains: [], conversations: talkingAmong(flow, included) }, chain: null };
}
