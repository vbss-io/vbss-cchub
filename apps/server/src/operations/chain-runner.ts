import { db } from "../db.js";
import { NotFoundError } from "../delegation-launch.js";
import { createRoutine, getRoutineByChain, listRoutines, updateRoutine } from "../routine-store.js";
import { broadcast } from "../sse.js";
import { abandonSteps, advance, applyStart, closeSteps, observeAll, type Observe, type ObservedRun, type StartOutcome } from "./chain-machine.js";
import { continuationOf, getInvestigation } from "./collab-store.js";
import { activeChainRun, createChainRun, getChain, getChainRun, listChains, listRunningChainRuns, updateChainRun } from "./chain-store.js";
import { OpsConflictError } from "./hub-actions.js";
import { addOpsRunHooks, listNextAgentRuns, OpsRunRefused, pluginGate, runAgent, STATE_MESSAGES, type NextAgentRun, type PromptChain, type RefusalCode } from "./runner.js";
import { getAgent, getAgentRun, getRevision, isPaused, listActiveAgentRuns } from "./store.js";
import type { AgentRunRecord, ChainRecord, ChainRunRecord, ChainRunStatus, ChainRunTrigger, ChainState, ChainStep, RunTrigger } from "./types.js";

export const CHAIN_ROUTINE_PROMPT = "Operations chain run (managed by Operations)";
const MAX_PASSES = 100;
export const STUCK_GRACE_MIN = 15;
const MINUTE_MS = 60_000;
const REGULAR_TRIGGERS: readonly RunTrigger[] = ["manual", "schedule", "catch-up", "source-change", "chain"];
const FINAL_RUN_STATUSES: readonly string[] = ["completed", "partial", "failed", "cancelled"];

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

function limitMinOf(agentId: string, revision: number | null): number {
  const agent = getAgent(agentId);
  const limits = ((revision === null ? null : getRevision(agentId, revision)?.config) ?? agent?.config)?.limits;
  return (limits?.maxDurationMin ?? 0) + STUCK_GRACE_MIN;
}

const stuckNote = (minutes: number, what: string): string => `${what} did not finish within ${minutes} minutes (the duration limit of the agent plus ${STUCK_GRACE_MIN} minutes)`;

interface TimedRunRow {
  agent_id: string;
  revision: number;
  status: string;
  started_at: number;
  executed_at: number | null;
  finished_at: number | null;
}

const analysisStartOf = (row: Pick<TimedRunRow, "status" | "started_at" | "executed_at">): number | null => row.executed_at ?? (row.status === "analyzing" ? row.started_at : null);

function overdueRun(runId: string, now: number): { minutes: number } | null {
  const row = db.prepare(`SELECT agent_id, revision, status, started_at, executed_at, finished_at FROM ops_agent_runs WHERE id = ?`).get(runId) as TimedRunRow | undefined;
  if (!row || row.status !== "analyzing") return null;
  const minutes = limitMinOf(row.agent_id, row.revision);
  const began = analysisStartOf(row) ?? now;
  return now - began > minutes * MINUTE_MS ? { minutes } : null;
}

interface CollaborationState {
  active: boolean;
  overdue: { agentId: string; minutes: number } | null;
  lastActivityAt: number;
}

function collaborationOf(investigationId: string, now: number, since: number): CollaborationState {
  const runs = db.prepare(`SELECT agent_id, revision, status, started_at, executed_at, finished_at FROM ops_agent_runs WHERE investigation_id = ?`).all(investigationId) as TimedRunRow[];
  const items = db.prepare(`SELECT status, updated_at FROM ops_queue WHERE investigation_id = ?`).all(investigationId) as { status: string; updated_at: number }[];
  const messages = db.prepare(`SELECT created_at, updated_at FROM ops_messages WHERE investigation_id = ?`).all(investigationId) as { created_at: number | null; updated_at: number | null }[];
  const touched = [...items.map((item) => item.updated_at), ...messages.flatMap((message) => [message.created_at ?? 0, message.updated_at ?? 0])];
  const state: CollaborationState = { active: items.some((item) => item.status === "queued"), overdue: null, lastActivityAt: Math.max(since, ...touched) };
  for (const row of runs) {
    if (row.status === "waiting") state.active = true;
    else if (row.status === "analyzing") {
      const minutes = limitMinOf(row.agent_id, row.revision);
      if (now - (analysisStartOf(row) ?? now) > minutes * MINUTE_MS) state.overdue ??= { agentId: row.agent_id, minutes };
      else state.active = true;
    } else state.lastActivityAt = Math.max(state.lastActivityAt, row.finished_at ?? 0);
  }
  return state;
}

export function finalReportId(run: AgentRunRecord): string | null {
  const continuation = run.investigationId ? continuationOf(run.id) : null;
  const complement = continuation?.runId ? getAgentRun(continuation.runId) : null;
  return complement?.reportId ?? run.reportId;
}

function observerAt(now: number, detectStuck: boolean): Observe {
  return (runId): ObservedRun | null => {
    const run = getAgentRun(runId);
    if (!run) return null;
    if (!FINAL_RUN_STATUSES.includes(run.status)) {
      const overdue = detectStuck ? overdueRun(run.id, now) : null;
      if (overdue) return { status: "failed", error: stuckNote(overdue.minutes, "the agent run") };
      return { status: run.status, error: null };
    }
    const investigation = run.investigationId ? getInvestigation(run.investigationId) : null;
    if (investigation && investigation.status === "open") {
      if (detectStuck) {
        const state = collaborationOf(investigation.id, now, run.finishedAt ?? run.startedAt);
        if (state.overdue) return { status: "failed", error: stuckNote(state.overdue.minutes, `a run of the collaboration (agent ${state.overdue.agentId})`) };
        if (!state.active && now - state.lastActivityAt > STUCK_GRACE_MIN * MINUTE_MS) return { status: "failed", error: `the collaboration of the run had nothing running or queued for ${STUCK_GRACE_MIN} minutes` };
      }
      return { status: "analyzing", error: null };
    }
    const continuation = run.investigationId ? continuationOf(run.id) : null;
    const complement = continuation?.runId ? getAgentRun(continuation.runId) : null;
    const effective = complement && FINAL_RUN_STATUSES.includes(complement.status) ? complement : run;
    const paused = effective.status === "cancelled" && effective.error === STATE_MESSAGES["not-active"] && getAgent(effective.agentId)?.state === "paused";
    return { status: effective.status, error: effective.error, ...(paused ? { skip: "the agent was paused before its run started" } : {}) };
  };
}

const observeRun: Observe = observerAt(0, false);

function refuse(code: RefusalCode, message: string): never {
  throw new OpsRunRefused(code, message);
}

function finalize(run: ChainRunRecord, status: ChainRunStatus, steps: ChainStep[], stage: number): ChainRunRecord {
  const finished = updateChainRun(run.id, { status, steps, stage, finishedAt: Date.now() });
  notifyChanged();
  fireChainHooks(finished);
  return finished;
}

function reportIdOf(runId: string | null): string | null {
  const run = runId === null ? null : getAgentRun(runId);
  return run ? finalReportId(run) : null;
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
        reportId: reportIdOf(other.runId),
      })),
  };
}

function claim(agentId: string, now: number): StartOutcome | null {
  const active = listActiveAgentRuns(agentId);
  const regular = active.find((run) => REGULAR_TRIGGERS.includes(run.trigger));
  if (regular) return { kind: "started", runId: regular.id, runStatus: regular.status === "waiting" ? "waiting" : "analyzing", attachedTo: regular.trigger };
  const other = active[0];
  if (!other) return null;
  const overdue = overdueRun(other.id, now);
  if (overdue) return { kind: "failed", note: stuckNote(overdue.minutes, `the ${other.trigger} run of the agent that blocked this step`), runId: null };
  return { kind: "wait", note: `waiting for the ${other.trigger} run of the agent to end` };
}

function startStep(run: ChainRunRecord, chain: ChainRecord, steps: readonly ChainStep[], step: ChainStep, now: number): StartOutcome {
  const agent = getAgent(step.agentId);
  if (!agent) return { kind: "failed", note: "the agent no longer exists", runId: null };
  if (agent.state === "archived") return { kind: "failed", note: "the agent is archived", runId: null };
  if (agent.state === "paused") return { kind: "skipped", note: "the agent is paused" };
  const busy = claim(agent.id, now);
  if (busy) return busy;
  try {
    const started = runAgent(agent.id, { trigger: "chain", chainRunId: run.id, chain: promptFor(chain, steps, step) });
    return { kind: "started", runId: started.run.id, runStatus: started.run.status === "waiting" ? "waiting" : "analyzing", attachedTo: null };
  } catch (err) {
    if (err instanceof OpsRunRefused) {
      const racing = err.code === "busy" ? claim(agent.id, now) : null;
      if (racing) return racing;
      return { kind: "failed", note: err.message, runId: err.run?.id ?? null };
    }
    return { kind: "failed", note: err instanceof Error ? err.message : String(err), runId: null };
  }
}

function pass(id: string, now: number): boolean {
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
  const next = advance({ stage: run.stage, steps: run.steps }, chain.config.onFailure, observerAt(now, true));
  if (next.status !== "running") {
    finalize(run, next.status, next.steps, next.stage);
    return false;
  }
  let steps = next.steps;
  if (next.changed) updateChainRun(run.id, { steps, stage: next.stage });
  let progressed = false;
  for (const index of next.toStart) {
    const outcome = startStep(run, chain, steps, steps[index] as ChainStep, now);
    steps = applyStart(steps, index, outcome);
    if (outcome.kind !== "wait") progressed = true;
    updateChainRun(run.id, { steps, stage: next.stage });
  }
  if (progressed) notifyChanged();
  return progressed;
}

const evaluating = new Set<string>();
const dirty = new Set<string>();

export function evaluateChainRun(id: string, now: number = Date.now()): void {
  if (evaluating.has(id)) {
    dirty.add(id);
    return;
  }
  evaluating.add(id);
  try {
    do {
      dirty.delete(id);
      let passes = 0;
      while (passes < MAX_PASSES && pass(id, now)) passes += 1;
    } while (dirty.has(id));
  } finally {
    evaluating.delete(id);
    dirty.delete(id);
  }
}

export function evaluateRunningChains(now: number = Date.now()): void {
  for (const run of listRunningChainRuns()) evaluateChainRun(run.id, now);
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

export function cancelChainRun(id: string, reason: string = "the chain was cancelled"): ChainRunRecord {
  const run = getChainRun(id);
  if (!run) throw new NotFoundError("chain run not found");
  if (run.status !== "running") throw new OpsConflictError("this chain run is not running");
  return finalize(run, "cancelled", closeSteps(run.steps, observeRun, reason), run.stage);
}

function recoverChainRuns(): void {
  for (const run of listRunningChainRuns()) finalize(run, "failed", abandonSteps(run.steps, "the hub restarted while the chain was running"), run.stage);
}

addOpsRunHooks({ finished: () => evaluateRunningChains(), paused: () => evaluateRunningChains(), recovering: recoverChainRuns });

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

export function reconcileChain(chainId: string, previousState: ChainState | null = null, now: number = Date.now()): void {
  const chain = getChain(chainId);
  if (!chain) return;
  const active = previousState === null || previousState === chain.state || chain.state === "active" ? null : activeChainRun(chain.id);
  if (active) cancelChainRun(active.id, `the chain was ${chain.state}`);
  syncChainRoutine(chain.id, now);
}

export interface ChainView extends ChainRecord {
  nextRunAt: number | null;
}

export function chainView(chain: ChainRecord): ChainView {
  const routine = getRoutineByChain(chain.id);
  return { ...chain, nextRunAt: routine && routine.enabled ? routine.nextFireAt : null };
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
