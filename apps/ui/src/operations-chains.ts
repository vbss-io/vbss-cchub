import { statusLabel, statusTone } from "./operations-collab";
import { formatElapsed } from "./operations-flow-model";
import type { Tone } from "./operations-model";
import type { OpsAgent, OpsChain, OpsChainInput, OpsChainRun, OpsChainState, OpsNextRun } from "./operations-types";
import { DEFAULT_TIME, emptyRoutineForm, scheduleFromForm, type ScheduleKind } from "./routine-model";

export const CHAIN_NAME_MAX = 80;

export const CHAIN_STAGES_MAX = 10;

export const CHAIN_AGENTS_PER_STAGE_MAX = 10;

export const CHAIN_DESCRIPTION_MAX = 2000;

export const CHAIN_STATE_LABEL: Readonly<Record<OpsChainState, string>> = { active: "Active", paused: "Paused", archived: "Archived" };

export const CHAIN_STATE_TONE: Readonly<Record<OpsChainState, Tone>> = { active: "go", paused: "pend", archived: "muted" };

export const ON_FAILURE_LABEL: Readonly<Record<OpsChain["config"]["onFailure"], string>> = {
  stop: "Stop the chain",
  continue: "Keep going with the next stages",
};

export const ON_FAILURE_EXPLANATION: Readonly<Record<OpsChain["config"]["onFailure"], string>> = {
  stop: "If an agent fails or is cancelled, the later stages are skipped and the chain ends as failed.",
  continue: "If an agent fails or is cancelled, the later stages still run and the chain ends as partly done.",
};

export const CANCELS_ACTIVE_RUN = "If the chain has a run in progress, it is cancelled. The agent that is running at that moment finishes on its own and no later stage starts.";

export const CHAIN_EXPLANATION = "A chain runs agents in order. All agents of a stage must finish before the next stage starts. Agents in the same stage have no order among them.";

export interface ChainForm {
  name: string;
  description: string;
  stages: string[][];
  scheduled: boolean;
  scheduleKind: ScheduleKind;
  time: string;
  days: number[];
  everyHours: string;
  onFailure: OpsChain["config"]["onFailure"];
}

export const emptyChainForm = (): ChainForm => ({
  name: "",
  description: "",
  stages: [[]],
  scheduled: false,
  scheduleKind: "daily",
  time: DEFAULT_TIME,
  days: [1, 2, 3, 4, 5],
  everyHours: "6",
  onFailure: "stop",
});

export function formFromChain(chain: OpsChain): ChainForm {
  const base = emptyChainForm();
  const schedule = chain.config.schedule;
  return {
    ...base,
    name: chain.name,
    description: chain.config.description ?? "",
    stages: chain.config.stages.length === 0 ? [[]] : chain.config.stages.map((stage) => [...stage.agents]),
    onFailure: chain.config.onFailure,
    scheduled: schedule !== null,
    scheduleKind: schedule?.kind ?? base.scheduleKind,
    time: schedule === null || schedule.kind === "interval" ? base.time : schedule.time,
    days: schedule?.kind === "weekdays" ? [...schedule.days] : base.days,
    everyHours: schedule?.kind === "interval" ? String(schedule.everyHours) : base.everyHours,
  };
}

export const agentsInChain = (stages: readonly (readonly string[])[]): string[] => stages.flat();

export const addStage = (stages: readonly (readonly string[])[]): string[][] => (stages.length >= CHAIN_STAGES_MAX ? stages.map((stage) => [...stage]) : [...stages.map((stage) => [...stage]), []]);

export const removeStage = (stages: readonly (readonly string[])[], index: number): string[][] => {
  const next = stages.filter((_, at) => at !== index).map((stage) => [...stage]);
  return next.length === 0 ? [[]] : next;
};

export function moveStage(stages: readonly (readonly string[])[], index: number, delta: -1 | 1): string[][] {
  const target = index + delta;
  const copy = stages.map((stage) => [...stage]);
  if (target < 0 || target >= copy.length) return copy;
  const moved = copy[index]!;
  copy[index] = copy[target]!;
  copy[target] = moved;
  return copy;
}

export function addAgentToStage(stages: readonly (readonly string[])[], index: number, agentId: string): string[][] {
  const without = stages.map((stage) => stage.filter((id) => id !== agentId));
  const target = without[index];
  if (target === undefined || target.length >= CHAIN_AGENTS_PER_STAGE_MAX) return stages.map((stage) => [...stage]);
  return without.map((stage, at) => (at === index ? [...stage, agentId] : stage));
}

export const removeAgentFromStage = (stages: readonly (readonly string[])[], index: number, agentId: string): string[][] => stages.map((stage, at) => (at === index ? stage.filter((id) => id !== agentId) : [...stage]));

export function chainProblem(form: ChainForm, agents: readonly OpsAgent[]): string | null {
  const name = form.name.trim();
  if (name.length === 0) return "Give the chain a name.";
  if (name.length > CHAIN_NAME_MAX) return `The name can have up to ${CHAIN_NAME_MAX} characters.`;
  if (form.description.trim().length > CHAIN_DESCRIPTION_MAX) return `The description can have up to ${CHAIN_DESCRIPTION_MAX} characters.`;
  if (form.stages.length > CHAIN_STAGES_MAX) return `A chain can have up to ${CHAIN_STAGES_MAX} stages.`;
  const empty = form.stages.findIndex((stage) => stage.length === 0);
  if (empty >= 0) return `Stage ${empty + 1} has no agents. Add one or remove the stage.`;
  const tooMany = form.stages.findIndex((stage) => stage.length > CHAIN_AGENTS_PER_STAGE_MAX);
  if (tooMany >= 0) return `Stage ${tooMany + 1} can have up to ${CHAIN_AGENTS_PER_STAGE_MAX} agents.`;
  const all = agentsInChain(form.stages);
  if (new Set(all).size !== all.length) return "An agent can appear only once in a chain.";
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  for (const id of all) {
    const found = byId.get(id);
    if (found === undefined) return "One of the agents in this chain no longer exists. Remove it.";
    if (found.state === "archived") return `${found.name} is archived. Remove it from the chain.`;
  }
  return null;
}

export function buildChainPayload(form: ChainForm, agents: readonly OpsAgent[]): OpsChainInput | string {
  const problem = chainProblem(form, agents);
  if (problem !== null) return problem;
  const schedule = form.scheduled ? scheduleFromForm({ ...emptyRoutineForm(), scheduleKind: form.scheduleKind, time: form.time, days: form.days, everyHours: form.everyHours }) : null;
  if (typeof schedule === "string") return schedule;
  const description = form.description.trim();
  return { name: form.name.trim(), config: { description: description.length === 0 ? null : description, stages: form.stages.map((agentIds) => ({ agents: [...agentIds] })), schedule, onFailure: form.onFailure } };
}

export function ownScheduleConflicts(chainAgents: readonly string[], scheduled: boolean, agents: readonly OpsAgent[]): string[] {
  if (!scheduled) return [];
  const members = new Set(chainAgents);
  return agents.filter((agent) => members.has(agent.id) && agent.state !== "archived" && agent.config.schedule !== null).map((agent) => agent.name);
}

export function chainNextAt(chain: Pick<OpsChain, "id" | "nextRunAt">, nextRuns: readonly OpsNextRun[] | undefined): number | null {
  if (chain.nextRunAt !== undefined) return chain.nextRunAt;
  return nextRuns?.find((item) => item.kind === "chain" && item.chainId === chain.id)?.nextFireAt ?? null;
}

export const chainAgentCount = (chain: OpsChain): number => agentsInChain(chain.config.stages.map((stage) => stage.agents)).length;

export const chainRunTone = (status: OpsChainRun["status"]): Tone => statusTone(status);

export const chainRunStatusLabel = (status: OpsChainRun["status"]): string => statusLabel(status);

export const isChainRunning = (runs: readonly OpsChainRun[]): boolean => runs.some((run) => run.status === "running");

export const sortChains = (chains: readonly OpsChain[]): OpsChain[] => {
  const rank: Readonly<Record<OpsChainState, number>> = { active: 0, paused: 1, archived: 2 };
  return [...chains].sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
};

export const durationText = (run: OpsChainRun, now: number): string => formatElapsed((run.finishedAt ?? now) - run.startedAt);
