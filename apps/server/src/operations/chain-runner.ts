import { NotFoundError } from "../delegation-launch.js";
import { createRoutine, getRoutineByChain, listRoutines, updateRoutine } from "../routine-store.js";
import { broadcast } from "../sse.js";
import { abandonSteps, advance, applyStart, closeSteps, observeAll, type ObservedRun, type StartOutcome } from "./chain-machine.js";
import { activeChainRun, createChainRun, getChain, getChainRun, listChains, listRunningChainRuns, updateChainRun } from "./chain-store.js";
import { OpsConflictError } from "./hub-actions.js";
import { addOpsRunHooks, listNextAgentRuns, OpsRunRefused, pluginGate, runAgent, type NextAgentRun, type PromptChain, type RefusalCode } from "./runner.js";
import { getAgent, getAgentRun, isPaused, listActiveAgentRuns } from "./store.js";
import type { ChainRecord, ChainRunRecord, ChainRunStatus, ChainRunTrigger, ChainStep } from "./types.js";

export const CHAIN_ROUTINE_PROMPT = "Operations chain run (managed by Operations)";
const MAX_PASSES = 100;

const notifyChanged = (): void => broadcast("operations", { changedAt: Date.now() });

export interface ChainHooks {
  finished?: (run: ChainRunRecord) => void;
}

const chainHooks = new Set<ChainHooks>();

export function addChainHooks(hooks: ChainHooks): () => void {
  chainHooks.add(hooks);
  return () => chainHooks.delete(hooks);
}

function fireChainHooks(run: ChainRunRecord): void {
  for (const hooks of chainHooks) {
    try {
      hooks.finished?.(run);
    } catch (err) {
      console.error(`operations chain hook failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function observeRun(runId: string): ObservedRun | null {
  const run = getAgentRun(runId);
  return run ? { status: run.status, error: run.error } : null;
}

function refuse(code: RefusalCode, message: string): never {
  throw new OpsRunRefused(code, message);
}

function finalize(run: ChainRunRecord, status: ChainRunStatus, steps: ChainStep[], stage: number): ChainRunRecord {
  const finished = updateChainRun(run.id, { status, steps, stage, finishedAt: Date.now() });
  notifyChanged();
  fireChainHooks(finished);
  return finished;
}

function promptFor(chain: ChainRecord, steps: readonly ChainStep[], step: ChainStep): PromptChain | undefined {
  if (step.stage === 0) return undefined;
  return {
    name: chain.name,
    stage: step.stage,
    stages: chain.config.stages.length,
    earlier: steps
      .filter((other) => other.stage < step.stage)
      .map((other) => ({
        agentId: other.agentId,
        agentName: getAgent(other.agentId)?.name ?? other.agentId,
        status: other.status,
        reportId: other.runId === null ? null : (getAgentRun(other.runId)?.reportId ?? null),
      })),
  };
}

function attach(runId: string, status: string, trigger: string): StartOutcome {
  return { kind: "started", runId, runStatus: status === "waiting" ? "waiting" : "analyzing", attachedTo: trigger };
}

function startStep(run: ChainRunRecord, chain: ChainRecord, steps: readonly ChainStep[], step: ChainStep): StartOutcome {
  const agent = getAgent(step.agentId);
  if (!agent) return { kind: "failed", note: "the agent no longer exists", runId: null };
  if (agent.state === "archived") return { kind: "failed", note: "the agent is archived", runId: null };
  if (agent.state === "paused") return { kind: "skipped", note: "the agent is paused" };
  const active = listActiveAgentRuns(agent.id)[0];
  if (active) return attach(active.id, active.status, active.trigger);
  try {
    const started = runAgent(agent.id, { trigger: "chain", chainRunId: run.id, chain: promptFor(chain, steps, step) });
    return { kind: "started", runId: started.run.id, runStatus: started.run.status === "waiting" ? "waiting" : "analyzing", attachedTo: null };
  } catch (err) {
    if (err instanceof OpsRunRefused) {
      const racing = err.code === "busy" ? listActiveAgentRuns(agent.id)[0] : undefined;
      if (racing) return attach(racing.id, racing.status, racing.trigger);
      return { kind: "failed", note: err.message, runId: err.run?.id ?? null };
    }
    return { kind: "failed", note: err instanceof Error ? err.message : String(err), runId: null };
  }
}

function pass(id: string): boolean {
  const run = getChainRun(id);
  if (!run || run.status !== "running") return false;
  const chain = getChain(run.chainId);
  if (!chain) {
    finalize(run, "failed", abandonSteps(run.steps, "the chain no longer exists"), run.stage);
    return false;
  }
  if (isPaused()) {
    finalize(run, "cancelled", closeSteps(run.steps, observeRun, "Operations are paused"), run.stage);
    return false;
  }
  const next = advance({ stage: run.stage, steps: run.steps }, chain.config.onFailure, observeRun);
  if (next.status !== "running") {
    finalize(run, next.status, next.steps, next.stage);
    return false;
  }
  let steps = next.steps;
  if (next.changed) updateChainRun(run.id, { steps, stage: next.stage });
  for (const index of next.toStart) {
    steps = applyStart(steps, index, startStep(run, chain, steps, steps[index] as ChainStep));
    updateChainRun(run.id, { steps, stage: next.stage });
  }
  if (next.toStart.length > 0) notifyChanged();
  return next.toStart.length > 0;
}

const evaluating = new Set<string>();
const dirty = new Set<string>();

export function evaluateChainRun(id: string): void {
  if (evaluating.has(id)) {
    dirty.add(id);
    return;
  }
  evaluating.add(id);
  try {
    do {
      dirty.delete(id);
      let passes = 0;
      while (passes < MAX_PASSES && pass(id)) passes += 1;
    } while (dirty.has(id));
  } finally {
    evaluating.delete(id);
    dirty.delete(id);
  }
}

export function evaluateRunningChains(): void {
  for (const run of listRunningChainRuns()) evaluateChainRun(run.id);
}

export interface StartChainOptions {
  trigger: ChainRunTrigger;
  routineRunId?: string | null;
  now?: number;
}

export function startChainRun(chainId: string, options: StartChainOptions): ChainRunRecord {
  const chain = getChain(chainId);
  if (!chain) throw new NotFoundError("chain not found");
  const gate = pluginGate();
  if (gate) refuse("plugin-off", gate);
  if (isPaused()) refuse("paused", "Operations are paused");
  if (chain.state === "archived") refuse("archived", "the chain is archived");
  if (options.trigger !== "manual" && chain.state !== "active") refuse("not-active", "the chain is not active");
  if (activeChainRun(chain.id)) refuse("busy", "this chain is already running");
  const steps = chain.config.stages.flatMap((stage, index): ChainStep[] => stage.agents.map((agentId) => ({ stage: index, agentId, runId: null, status: "pending", note: null })));
  const run = createChainRun({ chainId: chain.id, trigger: options.trigger, steps, routineRunId: options.routineRunId ?? null, startedAt: options.now });
  notifyChanged();
  evaluateChainRun(run.id);
  return getChainRun(run.id) as ChainRunRecord;
}

export function cancelChainRun(id: string): ChainRunRecord {
  const run = getChainRun(id);
  if (!run) throw new NotFoundError("chain run not found");
  if (run.status !== "running") throw new OpsConflictError("this chain run is not running");
  return finalize(run, "cancelled", closeSteps(run.steps, observeRun, "the chain was cancelled"), run.stage);
}

function recoverChainRuns(): void {
  for (const run of listRunningChainRuns()) finalize(run, "failed", abandonSteps(run.steps, "the hub restarted while the chain was running"), run.stage);
}

addOpsRunHooks({ finished: () => evaluateRunningChains(), paused: evaluateRunningChains, recovering: recoverChainRuns });

export function chainRunView(run: ChainRunRecord): ChainRunRecord {
  if (run.status !== "running") return run;
  const steps = observeAll(run.steps, observeRun);
  return steps === run.steps ? run : { ...run, steps };
}

export function syncChainRoutine(chainId: string, now: number = Date.now()): string | null {
  const chain = getChain(chainId);
  if (!chain) return null;
  const schedule = chain.config.schedule;
  const wanted = pluginGate() === null && chain.state === "active" && schedule !== null;
  const existing = getRoutineByChain(chain.id);
  if (!existing) {
    if (!wanted || !schedule) return null;
    const created = createRoutine({ name: chain.name, prompt: CHAIN_ROUTINE_PROMPT, workspace: null, repo: null, cwd: null, runner: "claude", model: null, schedule, enabled: true, chainId: chain.id }, now);
    broadcast("routines", { changedAt: now });
    return created.id;
  }
  const scheduleChanged = schedule !== null && JSON.stringify(schedule) !== JSON.stringify(existing.schedule);
  if (existing.enabled !== wanted || scheduleChanged || existing.name !== chain.name) {
    updateRoutine(existing.id, { name: chain.name, enabled: wanted, ...(schedule ? { schedule } : {}) }, now);
    broadcast("routines", { changedAt: now });
  }
  return existing.id;
}

export function syncChainRoutines(now: number = Date.now()): void {
  for (const chain of listChains({ includeArchived: true })) syncChainRoutine(chain.id, now);
}

export interface NextChainRun {
  kind: "chain";
  chainId: string;
  chainName: string;
  routineId: string;
  nextFireAt: number;
}

export function listNextChainRuns(): NextChainRun[] {
  const chains = new Map(listChains().map((chain) => [chain.id, chain]));
  const next: NextChainRun[] = [];
  for (const routine of listRoutines()) {
    const chain = routine.chainId ? chains.get(routine.chainId) : undefined;
    if (!chain || !routine.enabled || routine.nextFireAt === null) continue;
    next.push({ kind: "chain", chainId: chain.id, chainName: chain.name, routineId: routine.id, nextFireAt: routine.nextFireAt });
  }
  return next;
}

export function listNextRuns(limit = 10): (NextAgentRun | NextChainRun)[] {
  const bound = Math.max(1, limit);
  return [...listNextAgentRuns(bound), ...listNextChainRuns()].sort((a, b) => a.nextFireAt - b.nextFireAt).slice(0, bound);
}
