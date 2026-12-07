import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { config } from "./config.js";
import { createInternalTask, delegateTask, onRunFinished, startRun, type RunFinishedInfo } from "./delegation-launch.js";
import { getSettings, listReports, listTasks } from "./delegation-store.js";
import type { TaskRecord } from "./delegation-types.js";
import { hadUserActivityOn } from "./routine-activity.js";
import { launchDailyAction, RoutineSkip } from "./routine-daily.js";
import { pendingDependencies } from "./routine-deps.js";
import { unreachableFolder } from "./routine-folder.js";
import { decideDue, detectClockJump } from "./routine-schedule.js";
import {
  advanceRoutine,
  finishRoutineRun,
  getRoutine,
  getRoutineRun,
  getRoutineSettings,
  insertRoutineRun,
  listRoutines,
  listWaitingRuns,
  markRoutineRunsInterrupted,
  resumeWaitingRun,
  runningRoutineRun,
  runningRoutineRunForTask,
  unreadInboxCount,
  updateWaitingRun,
  type RoutineRecord,
  type RoutineRunRecord,
  type RoutineRunStatus,
  type RoutineTrigger,
  type RoutineWaitState,
} from "./routine-store.js";
import { localDate } from "./second-brain.js";
import { broadcast } from "./sse.js";
import { isDirectory, samePath } from "./workspaces.js";
import { addChainHooks, evaluateRunningChains, startChainRun, syncChainRoutines } from "./operations/chain-runner.js";
import { getChain, getChainRun, routineRunIdOfChainRun } from "./operations/chain-store.js";
import { runCollectionTick } from "./operations/collector.js";
import { parseOpsCreatedBy } from "./operations/profile.js";
import type { ChainRunRecord } from "./operations/types.js";
import { ensureDecisionActions } from "./operations/decision-actions.js";
import { ensureOperationsListener, opsRunSummary, OpsRunRefused, recoverOperationsRuns, runAgent, syncAgentRoutines } from "./operations/runner.js";

export const ROUTINE_SOURCE_PREFIX = "routine:";
const SUMMARY_MAX = 4000;
const EVENT_ERROR_MAX = 300;
const DEFAULT_TICK_MS = 30_000;
const DEFAULT_BOOT_DELAY_MS = 5_000;

export class RoutineGateError extends Error {
  readonly status = 409;
}

export const routineSource = (routineId: string): string => `${ROUTINE_SOURCE_PREFIX}${routineId}`;

export const routineIdOfTask = (task: Pick<TaskRecord, "createdBy">): string | null =>
  task.createdBy?.startsWith(ROUTINE_SOURCE_PREFIX) ? task.createdBy.slice(ROUTINE_SOURCE_PREFIX.length) : null;

export function routinesGate(): string | null {
  if (!config.delegationEnabled) return "delegation is disabled on this hub";
  if (!getSettings().features.delegated) return "the Delegated plugin is off";
  return null;
}

export function schedulerGate(): string | null {
  const gate = routinesGate();
  if (gate) return gate;
  if (config.previewMode && process.env.HUB_ROUTINES_IN_PREVIEW !== "1") return "scheduled routines do not fire in preview mode";
  return null;
}

function eventError(run: RoutineRunRecord): string | null {
  if (run.status !== "failed") return null;
  const detail = (run.error ?? "the run failed").replace(/\s+/g, " ").trim();
  return detail.length > EVENT_ERROR_MAX ? `${detail.slice(0, EVENT_ERROR_MAX)}…` : detail;
}

function broadcastInbox(run: RoutineRunRecord, name: string | null = null): void {
  broadcast("routine-run", {
    routineId: run.routineId,
    runId: run.id,
    taskId: run.taskId,
    status: run.status,
    read: run.read,
    routineName: run.routineName ?? name,
    error: eventError(run),
  });
  broadcast("routines-inbox", { unread: unreadInboxCount() });
  broadcast("routines", { changedAt: Date.now() });
}

function folderBusy(routine: RoutineRecord): boolean {
  if (routine.workspace || !routine.cwd) return false;
  const cwd = routine.cwd;
  return listTasks({ limit: 500, includeArchived: true }).some(
    (task) => (task.status === "running" || task.status === "pending") && task.isolation === "shared" && samePath(task.cwd, cwd),
  );
}

function launchRoutineTask(routine: RoutineRecord, trigger: RoutineTrigger, routineRunId: string, now: number): TaskRecord {
  if (routine.action === "daily") return launchDailyAction({ manual: trigger === "manual", now });
  if (routine.agentId) return runAgent(routine.agentId, { trigger, routineRunId }).task;
  const source = routineSource(routine.id);
  if (routine.workspace) {
    return delegateTask({
      prompt: routine.prompt,
      workspace: routine.workspace,
      repo: routine.repo,
      runner: routine.runner,
      model: routine.model,
      permissionMode: null,
      sandbox: null,
      title: routine.name,
      source,
    }).task;
  }
  const cwd = routine.cwd ?? "";
  if (!isDirectory(cwd)) throw new Error(`working directory no longer exists: ${cwd}`);
  const task = createInternalTask({ title: routine.name, prompt: routine.prompt, workspace: basename(cwd) || cwd, cwd, addDirs: [], runner: routine.runner, createdBy: source });
  startRun(task, "launch", routine.prompt, routine.model, null);
  return task;
}

const CHAIN_OUTCOMES: Record<string, RoutineRunStatus> = { completed: "completed", partial: "attention", failed: "failed", cancelled: "cancelled" };

function chainSummary(run: ChainRunRecord, name: string): string {
  const counts = new Map<string, number>();
  for (const step of run.steps) counts.set(step.status, (counts.get(step.status) ?? 0) + 1);
  return `Operations chain "${name}" ${run.status}: ${[...counts].map(([status, count]) => `${count} ${status}`).join(", ")}`;
}

export function settleChainRoutineRun(run: ChainRunRecord): RoutineRunRecord | null {
  const routineRunId = routineRunIdOfChainRun(run.id);
  if (!routineRunId || run.status === "running") return null;
  const status = CHAIN_OUTCOMES[run.status] ?? "failed";
  const failedStep = run.steps.find((step) => step.status === "failed" || step.status === "cancelled");
  const finished = finishRoutineRun(routineRunId, { status, summary: chainSummary(run, getChain(run.chainId)?.name ?? run.chainId), error: status === "failed" || status === "cancelled" ? (failedStep?.note ?? `the chain run ${run.status}`) : null });
  if (finished) broadcastInbox(finished);
  return finished;
}

interface RunSlot {
  id: string;
  routine: RoutineRecord;
  trigger: RoutineTrigger;
  dueAt: number | null;
  note: string | null;
  missedSlots: number | null;
  resumed: boolean;
}

function recordRun(slot: RunSlot, status: RoutineRunStatus, now: number, fields: { taskId?: string | null; note?: string | null; error?: string | null } = {}): RoutineRunRecord {
  const note = fields.note === undefined ? slot.note : fields.note;
  const taskId = fields.taskId ?? null;
  const error = fields.error ?? null;
  if (slot.resumed) return resumeWaitingRun(slot.id, { status, taskId, note, error }, now) ?? (getRoutineRun(slot.id) as RoutineRunRecord);
  return insertRoutineRun({ id: slot.id, routineId: slot.routine.id, taskId, trigger: slot.trigger, status, dueAt: slot.dueAt, startedAt: now, note, error, missedSlots: slot.missedSlots });
}

function skipRun(slot: RunSlot, reason: string, note: string, now: number): RoutineRunRecord {
  if (slot.trigger === "manual") throw new RoutineGateError(reason);
  const skipped = recordRun(slot, "skipped", now, { note });
  broadcastInbox(skipped, slot.routine.name);
  return skipped;
}

function launchFailed(slot: RunSlot, err: unknown, now: number): RoutineRunRecord {
  if (err instanceof OpsRunRefused && err.skip) return skipRun(slot, err.message, `Operations skipped this run: ${err.message}`, now);
  if (err instanceof RoutineSkip) return skipRun(slot, err.message, err.message, now);
  const failed = recordRun(slot, "failed", now, { error: err instanceof Error ? err.message : String(err) });
  broadcastInbox(failed, slot.routine.name);
  return failed;
}

function launchChain(slot: RunSlot, chainId: string, now: number): RoutineRunRecord {
  let chainRun: ChainRunRecord;
  try {
    chainRun = startChainRun(chainId, { trigger: slot.trigger, routineRunId: slot.id, now });
  } catch (err) {
    return launchFailed(slot, err, now);
  }
  const run = recordRun(slot, "running", now);
  advanceRoutine(slot.routine.id, slot.routine.nextFireAt, now);
  broadcast("routines", { changedAt: now });
  const current = getChainRun(chainRun.id);
  return (current && current.status !== "running" ? settleChainRoutineRun(current) : null) ?? run;
}

function launch(slot: RunSlot, now: number): RoutineRunRecord {
  const { routine } = slot;
  if (folderBusy(routine)) {
    if (slot.trigger === "manual") throw new RoutineGateError("the folder is busy with another running task");
    const skipped = recordRun(slot, "skipped", now, { note: "folder busy with another running task" });
    broadcastInbox(skipped);
    return skipped;
  }
  if (routine.chainId && routine.action !== "daily") return launchChain(slot, routine.chainId, now);
  let task: TaskRecord;
  try {
    task = launchRoutineTask(routine, slot.trigger, slot.id, now);
  } catch (err) {
    return launchFailed(slot, err, now);
  }
  const run = recordRun(slot, "running", now, { taskId: task.id });
  advanceRoutine(routine.id, routine.nextFireAt, now);
  broadcast("routines", { changedAt: now });
  return run;
}

const joinNotes = (...parts: (string | null)[]): string | null => {
  const kept = parts.filter((part): part is string => part !== null && part !== "");
  return kept.length > 0 ? kept.join("; ") : null;
};

const namesOf = (names: string[]): string => names.map((name) => `"${name}"`).join(", ");

const MINUTE_MS = 60_000;

const minutesOf = (ms: number): number => Math.round(Math.max(ms, 0) / MINUTE_MS);

const waitingNote = (baseNote: string | null, names: string[], folder: string | null): string | null =>
  joinNotes(baseNote, names.length > 0 ? `waiting for ${namesOf(names)}` : null, folder !== null ? `waiting for ${folder} to be available` : null);

export interface FireOptions {
  trigger: RoutineTrigger;
  dueAt: number | null;
  note?: string | null;
  missedSlots?: number | null;
  now?: number;
}

export function fireRoutine(routine: RoutineRecord, options: FireOptions): RoutineRunRecord {
  const gate = routinesGate();
  if (gate) throw new RoutineGateError(gate);
  const now = options.now ?? Date.now();
  const busy = runningRoutineRun(routine.id);
  if (busy) {
    if (options.trigger === "manual") throw new RoutineGateError(busy.status === "waiting" ? "this routine is waiting for other routines" : "this routine is still running");
    const skipped = insertRoutineRun({ routineId: routine.id, taskId: null, trigger: options.trigger, status: "skipped", dueAt: options.dueAt, startedAt: now, note: "the previous run was still in progress", missedSlots: options.missedSlots ?? null });
    broadcastInbox(skipped);
    return skipped;
  }
  const slot: RunSlot = { id: randomUUID(), routine, trigger: options.trigger, dueAt: options.dueAt, note: options.note ?? null, missedSlots: options.missedSlots ?? null, resumed: false };
  if (options.trigger === "manual") {
    const folder = unreachableFolder(routine);
    if (folder !== null) throw new RoutineGateError(`${folder} is not available`);
  } else {
    if (routine.onlyIfActivity && !hadUserActivityOn(localDate(new Date(now)))) {
      const skipped = recordRun(slot, "skipped", now, { note: "no activity today" });
      broadcastInbox(skipped, routine.name);
      return skipped;
    }
    const pending = pendingDependencies(routine, options.dueAt ?? now);
    const folder = unreachableFolder(routine);
    if (pending.length > 0 || folder !== null) {
      const names = pending.map((item) => item.name);
      const waiting = insertRoutineRun({
        id: slot.id,
        routineId: routine.id,
        taskId: null,
        trigger: options.trigger,
        status: "waiting",
        dueAt: options.dueAt,
        startedAt: now,
        note: waitingNote(slot.note, names, folder),
        missedSlots: slot.missedSlots,
        waitState: { baseNote: slot.note, names, folder, folderSince: folder === null ? null : now, folderNote: null },
      });
      broadcastInbox(waiting, routine.name);
      return waiting;
    }
  }
  return launch(slot, now);
}

const RESUME_PASSES = 10;
let resuming = false;
let delayStartedAt: number | null = null;
let delayAfterSleep = false;

export function restartStartDelay(at: number | null, afterSleep = false): void {
  delayStartedAt = at;
  delayAfterSleep = afterSleep;
}

function startDelayEnd(): number | null {
  const minutes = getRoutineSettings().startDelayMinutes;
  return delayStartedAt === null || minutes <= 0 ? null : delayStartedAt + minutes * MINUTE_MS;
}

export function startDelayUntil(now: number = Date.now()): number | null {
  const end = startDelayEnd();
  return end !== null && now < end ? end : null;
}

function startDelayNote(dueAt: number | null): string | null {
  const end = startDelayEnd();
  if (end === null || dueAt === null || dueAt >= end) return null;
  return `after the ${getRoutineSettings().startDelayMinutes}-min start delay`;
}

function keepWaiting(run: RoutineRunRecord, previous: RoutineWaitState, next: RoutineWaitState, pendingNames: string[], missingFolder: string | null, now: number): null {
  if (previous.folder === null && next.folder === null) return null;
  const note = waitingNote(next.baseNote, pendingNames, missingFolder);
  if (run.note === note && JSON.stringify(previous) === JSON.stringify(next)) return null;
  if (updateWaitingRun(run.id, { note, waitState: next })) broadcast("routines", { changedAt: now });
  return null;
}

function resumeOne(run: RoutineRunRecord, wait: RoutineWaitState, now: number): RoutineRunRecord | null {
  const routine = getRoutine(run.routineId);
  if (!routine) return null;
  const { baseNote } = wait;
  const slot: RunSlot = { id: run.id, routine, trigger: run.trigger, dueAt: run.dueAt, note: baseNote, missedSlots: run.missedSlots, resumed: true };
  if (!routine.enabled) {
    const skipped = recordRun(slot, "skipped", now, { note: joinNotes(baseNote, "the routine was paused while it waited") });
    broadcastInbox(skipped, routine.name);
    return skipped;
  }
  const pending = pendingDependencies(routine, run.dueAt ?? run.startedAt);
  const pendingNames = pending.map((item) => item.name);
  const waitedMs = Math.max(now - run.startedAt, 0);
  const overLimit = waitedMs >= routine.waitLimitMinutes * MINUTE_MS;
  const folder = unreachableFolder(routine);
  if (folder !== null) {
    const folderSince = wait.folder !== null && wait.folderSince !== null ? wait.folderSince : now;
    if (overLimit) {
      const failed = recordRun(slot, "failed", now, { error: `${folder} was not available for ${minutesOf(now - folderSince)} min` });
      broadcastInbox(failed, routine.name);
      return failed;
    }
    return keepWaiting(run, wait, { ...wait, folder, folderSince, folderNote: null }, pendingNames, folder, now);
  }
  const folderNote = wait.folder === null ? null : (wait.folderNote ?? `waited ${minutesOf(now - (wait.folderSince ?? run.startedAt))} min for ${wait.folder}`);
  if (pending.length > 0 && !overLimit) return keepWaiting(run, wait, { ...wait, folderNote }, pendingNames, null, now);
  const dependencyNote =
    pending.length > 0 ? `waited ${minutesOf(waitedMs)} min for ${namesOf(pendingNames)}, started without them` : wait.names.length > 0 ? `waited for ${namesOf(wait.names)}` : null;
  slot.note = joinNotes(baseNote, dependencyNote, folderNote);
  return launch(slot, now);
}

export function resumeWaitingRuns(now: number = Date.now()): RoutineRunRecord[] {
  if (resuming || schedulerGate() || startDelayUntil(now) !== null) return [];
  resuming = true;
  const resumed: RoutineRunRecord[] = [];
  try {
    for (let pass = 0; pass < RESUME_PASSES; pass += 1) {
      let progressed = false;
      for (const { run, wait } of listWaitingRuns()) {
        try {
          const outcome = resumeOne(run, wait, now);
          if (outcome) {
            resumed.push(outcome);
            progressed = true;
          }
        } catch (err) {
          console.error(`waiting routine run ${run.id} could not resume: ${String(err)}`);
        }
      }
      if (!progressed) break;
    }
  } finally {
    resuming = false;
  }
  return resumed;
}

function summaryFor(info: RunFinishedInfo): string | null {
  const report = listReports({ taskId: info.task.id })
    .filter((item) => item.kind === "result")
    .pop();
  const text = report?.text ?? info.result ?? null;
  if (!text) return null;
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX)}…` : text;
}

const STATUS_BY_OUTCOME: Record<string, RoutineRunStatus> = {
  completed: "completed",
  attention: "attention",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
};

export function handleRunFinished(info: RunFinishedInfo): RoutineRunRecord | null {
  const fromOperations = parseOpsCreatedBy(info.task.createdBy) !== null;
  const fromDaily = info.task.createdBy === "daily";
  if (routineIdOfTask(info.task) === null && !fromOperations && !fromDaily) return null;
  const pending = runningRoutineRunForTask(info.task.id);
  if (!pending) return null;
  const status = STATUS_BY_OUTCOME[info.status] ?? "failed";
  const summary = fromOperations ? opsRunSummary(info) : summaryFor(info);
  const finished = finishRoutineRun(pending.id, { status, summary, error: status === "completed" ? null : info.error });
  if (!finished) return null;
  broadcastInbox(finished, info.task.title);
  resumeWaitingRuns();
  return finished;
}

export interface TickOutcome {
  routineId: string;
  action: "run" | "catch-up" | "missed" | "wait" | "blocked" | "resume" | "delayed";
  run: RoutineRunRecord | null;
}

export function runSchedulerTick(now: number = Date.now(), resumed = false): TickOutcome[] {
  try {
    syncAgentRoutines(now);
    syncChainRoutines(now);
    evaluateRunningChains();
  } catch (err) {
    console.error(`operations schedule sync failed: ${String(err)}`);
  }
  void Promise.resolve()
    .then(() => runCollectionTick(now).done)
    .catch((err: unknown) => console.error(`operations collection failed: ${String(err)}`));
  if (resumed) restartStartDelay(now, true);
  const gate = schedulerGate();
  const holdUntil = startDelayUntil(now);
  const catchUpMs = getRoutineSettings().catchUpHours * 3_600_000;
  const outcomes: TickOutcome[] = [];
  const pushResumed = (runs: RoutineRunRecord[]): void => {
    for (const run of runs) outcomes.push({ routineId: run.routineId, action: "resume", run });
  };
  pushResumed(resumeWaitingRuns(now));
  for (const routine of listRoutines()) {
    if (!routine.enabled || routine.nextFireAt === null) continue;
    const decision = decideDue({ schedule: routine.schedule, anchor: routine.anchorAt, nextFireAt: routine.nextFireAt, now, catchUpMs });
    if (decision.action === "wait") continue;
    if (gate) {
      outcomes.push({ routineId: routine.id, action: "blocked", run: null });
      continue;
    }
    if (holdUntil !== null) {
      outcomes.push({ routineId: routine.id, action: "delayed", run: null });
      continue;
    }
    const delayNote = startDelayNote(decision.dueAt);
    const why = resumed || (delayNote !== null && delayAfterSleep) ? "the computer was asleep" : "the hub was off";
    if (decision.action === "missed") {
      advanceRoutine(routine.id, decision.nextFireAt, null);
      const hours = Math.round(((now - (decision.dueAt ?? now)) / 3_600_000) * 10) / 10;
      const missed = insertRoutineRun({
        routineId: routine.id,
        taskId: null,
        trigger: "schedule",
        status: "missed",
        dueAt: decision.dueAt,
        startedAt: now,
        note: `missed by ${hours} h while ${why}; catch-up runs only within ${getRoutineSettings().catchUpHours} h`,
        missedSlots: decision.missedSlots,
      });
      broadcastInbox(missed);
      outcomes.push({ routineId: routine.id, action: "missed", run: missed });
      continue;
    }
    advanceRoutine(routine.id, decision.nextFireAt, null);
    const advanced = { ...routine, nextFireAt: decision.nextFireAt };
    const trigger: RoutineTrigger = decision.action === "catch-up" ? "catch-up" : "schedule";
    const scheduleNote = decision.action === "catch-up" ? `catch-up run: the slot was missed while ${why}` : decision.missedSlots > 0 ? `${decision.missedSlots} earlier slot(s) skipped while ${why}` : null;
    const note = joinNotes(scheduleNote, delayNote);
    try {
      const run = fireRoutine(advanced, { trigger, dueAt: decision.dueAt, note, missedSlots: decision.missedSlots, now });
      outcomes.push({ routineId: routine.id, action: decision.action, run });
    } catch (err) {
      console.error(`routine ${routine.id} could not fire: ${String(err)}`);
      outcomes.push({ routineId: routine.id, action: "blocked", run: null });
    }
  }
  pushResumed(resumeWaitingRuns(now));
  return outcomes;
}

let tickTimer: NodeJS.Timeout | null = null;
let bootTimer: NodeJS.Timeout | null = null;
let lastTickAt: number | null = null;
let unsubscribe: (() => void) | null = null;
let chainUnsubscribe: (() => void) | null = null;

export function ensureRoutineListener(): void {
  ensureOperationsListener();
  ensureDecisionActions();
  chainUnsubscribe ??= addChainHooks({
    finished: (run) => {
      if (settleChainRoutineRun(run)) resumeWaitingRuns();
    },
  });
  if (unsubscribe) return;
  unsubscribe = onRunFinished((info) => {
    handleRunFinished(info);
  });
}

function envMs(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function tick(tickMs: number): void {
  const now = Date.now();
  const resumed = detectClockJump(lastTickAt, now, tickMs);
  lastTickAt = now;
  if (resumed) console.log("routines: clock jump detected, checking missed routines");
  try {
    runSchedulerTick(now, resumed);
  } catch (err) {
    console.error(`routine scheduler tick failed: ${String(err)}`);
  }
}

export function startRoutineScheduler(): void {
  ensureRoutineListener();
  if (tickTimer) return;
  const interrupted = markRoutineRunsInterrupted();
  if (interrupted > 0) console.log(`marked ${interrupted} routine runs interrupted on restart`);
  const recovered = recoverOperationsRuns();
  if (recovered > 0) console.log(`marked ${recovered} operations runs failed on restart`);
  restartStartDelay(Date.now());
  const tickMs = Math.max(envMs("HUB_ROUTINES_TICK_MS", DEFAULT_TICK_MS), 50);
  bootTimer = setTimeout(() => tick(tickMs), envMs("HUB_ROUTINES_BOOT_DELAY_MS", DEFAULT_BOOT_DELAY_MS));
  bootTimer.unref();
  tickTimer = setInterval(() => tick(tickMs), tickMs);
  tickTimer.unref();
}

export function stopRoutineScheduler(): void {
  if (tickTimer) clearInterval(tickTimer);
  if (bootTimer) clearTimeout(bootTimer);
  tickTimer = null;
  bootTimer = null;
  lastTickAt = null;
  restartStartDelay(null);
}
