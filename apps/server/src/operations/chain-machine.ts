import type { ChainFailureMode, ChainRunStatus, ChainStep, ChainStepStatus, RunStatus } from "./types.js";

export interface ObservedRun {
  status: RunStatus;
  error: string | null;
  skip?: string | null;
}

export type Observe = (runId: string) => ObservedRun | null;

export interface MachineState {
  stage: number;
  steps: ChainStep[];
}

export interface Advance extends MachineState {
  status: ChainRunStatus;
  toStart: number[];
  changed: boolean;
}

export type StartOutcome =
  | { kind: "started"; runId: string; runStatus: "waiting" | "analyzing"; attachedTo: string | null }
  | { kind: "skipped"; note: string }
  | { kind: "wait"; note: string }
  | { kind: "failed"; note: string; runId: string | null };

const ACTIVE: readonly ChainStepStatus[] = ["waiting", "running"];

export const isActiveStep = (step: ChainStep): boolean => ACTIVE.includes(step.status);

const joinNotes = (...parts: (string | null)[]): string | null => {
  const kept = parts.filter((part): part is string => part !== null && part !== "");
  return kept.length > 0 ? kept.join("; ") : null;
};

function observeStep(step: ChainStep, observe: Observe): ChainStep {
  if (!isActiveStep(step) || step.runId === null) return step;
  const seen = observe(step.runId);
  if (seen === null) return { ...step, status: "failed", note: joinNotes(step.note, "the agent run was lost") };
  if (seen.skip) return { ...step, status: "skipped", note: joinNotes(step.note, seen.skip) };
  switch (seen.status) {
    case "waiting":
      return step.status === "waiting" ? step : { ...step, status: "waiting" };
    case "analyzing":
      return step.status === "running" ? step : { ...step, status: "running" };
    case "completed":
      return { ...step, status: "completed" };
    case "partial":
      return { ...step, status: "partial", note: joinNotes(step.note, seen.error) };
    case "failed":
      return { ...step, status: "failed", note: joinNotes(step.note, seen.error ?? "the agent run failed") };
    case "cancelled":
      return { ...step, status: "cancelled", note: joinNotes(step.note, seen.error ?? "the agent run was cancelled") };
  }
}

export function observeAll(steps: ChainStep[], observe: Observe): ChainStep[] {
  const next = steps.map((step) => observeStep(step, observe));
  return next.some((step, index) => step !== steps[index]) ? next : steps;
}

const stageSteps = (steps: readonly ChainStep[], stage: number): ChainStep[] => steps.filter((step) => step.stage === stage);

export const lastStageOf = (steps: readonly ChainStep[]): number => steps.reduce((max, step) => Math.max(max, step.stage), 0);

function skipAfter(steps: ChainStep[], stage: number, note: string): ChainStep[] {
  return steps.map((step) => (step.stage > stage && step.status === "pending" ? { ...step, status: "skipped", note } : step));
}

export function advance(state: MachineState, onFailure: ChainFailureMode, observe: Observe): Advance {
  let steps = state.steps;
  let stage = state.stage;
  let changed = false;
  const last = lastStageOf(steps);
  for (;;) {
    const observed = observeAll(steps, observe);
    if (observed !== steps) {
      steps = observed;
      changed = true;
    }
    const current = stageSteps(steps, stage);
    const toStart = steps.flatMap((step, index) => (step.stage === stage && step.status === "pending" ? [index] : []));
    if (toStart.length > 0) return { stage, steps, status: "running", toStart, changed };
    if (current.some(isActiveStep)) return { stage, steps, status: "running", toStart: [], changed };
    const failed = current.some((step) => step.status === "failed" || step.status === "cancelled");
    if (failed && onFailure === "stop") return { stage, steps: skipAfter(steps, stage, "skipped because an earlier step failed"), status: "failed", toStart: [], changed: true };
    if (stage >= last) return { stage, steps, status: steps.every((step) => step.status === "completed") ? "completed" : "partial", toStart: [], changed: true };
    stage += 1;
    changed = true;
  }
}

export function applyStart(steps: ChainStep[], index: number, outcome: StartOutcome): ChainStep[] {
  return steps.map((step, position) => {
    if (position !== index) return step;
    if (outcome.kind === "wait") return step.note === outcome.note ? step : { ...step, note: outcome.note };
    if (outcome.kind === "skipped") return { ...step, status: "skipped", note: outcome.note };
    if (outcome.kind === "failed") return { ...step, status: "failed", runId: outcome.runId, note: outcome.note };
    return {
      ...step,
      runId: outcome.runId,
      status: outcome.runStatus === "waiting" ? "waiting" : "running",
      note: outcome.attachedTo === null ? null : `attached to the run already in progress (${outcome.attachedTo})`,
    };
  });
}

export function closeSteps(steps: ChainStep[], observe: Observe, reason: string): ChainStep[] {
  return observeAll(steps, observe).map((step) => {
    if (step.status === "pending") return { ...step, status: "skipped", note: reason };
    if (isActiveStep(step)) return { ...step, status: "cancelled", note: joinNotes(step.note, `${reason}; its agent run was not stopped by the chain`) };
    return step;
  });
}

export function abandonSteps(steps: ChainStep[], reason: string): ChainStep[] {
  return steps.map((step) => {
    if (step.status === "pending") return { ...step, status: "skipped", note: reason };
    if (isActiveStep(step)) return { ...step, status: "failed", note: joinNotes(step.note, reason) };
    return step;
  });
}
