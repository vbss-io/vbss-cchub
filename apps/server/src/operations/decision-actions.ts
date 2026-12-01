import { BadRequestError, isTaskActive, NotFoundError, onRunFinished, resolveWorkspaceTarget, type RunFinishedInfo } from "../delegation-launch.js";
import { getTask } from "../delegation-store.js";
import { broadcast } from "../sse.js";
import { DecisionConflictError, getDecision, listRunningActions, planDecisionUpdate, storeActionRun, type DecisionPatch } from "./decision-store.js";
import { extractReportSummary, taskSummary } from "./decision-summary.js";
import { createNotification, startOpsTask } from "./hub-actions.js";
import { redactSourceSecrets } from "./source-mask.js";
import { actionDigest, type OwnerAction } from "./decision-action-parse.js";
import { OPS_DECISION_CREATED_BY_PREFIX, opsDecisionCreatedBy } from "./profile.js";
import { isGitRoot, NotRepoRootError, REPO_ROOT_PROBLEM } from "./repo-root.js";
import { addOpsRunHooks, agentGate, askAgent, limitBreach, OpsRunRefused } from "./runner.js";
import { getAgent, getAgentRun, getReport, isPaused } from "./store.js";
import type { AgentRunRecord, DecisionAction, DecisionActionOrigin, DecisionActionRun, DecisionActionRunStatus, DecisionRecord } from "./types.js";

export const DELEGATE_PREAMBLE =
  "This task was started by the owner from an Operations decision. Do exactly what is described. If you lack the access to do it, stop and report the manual steps instead of trying alternatives.";
const DECISION_QUESTION_CUT = 300;
const NOTIFY_QUESTION_CUT = 80;
export const DIRECT_ANSWER_LINE = "Start the report with a short section 'Direct answer' (2 to 4 sentences, in the language of the question) and end with a section 'Suggested next step' with one concrete step.";
const RESTART_ERROR = "the hub restarted while the action was running";

export const ACTION_REFUSAL_CODES = ["paused", "agent-unavailable", "run-limit", "workspace-missing", "already-ran", "stale", "start-failed"] as const;
export type ActionRefusalCode = (typeof ACTION_REFUSAL_CODES)[number];

export class DecisionActionRefused extends Error {
  readonly status = 409;

  constructor(
    readonly code: ActionRefusalCode,
    message: string,
  ) {
    super(message);
  }
}

const notifyChanged = (): void => broadcast("operations", { changedAt: Date.now() });

const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
};

type InvestigateAction = Extract<OwnerAction, { kind: "investigate" }>;
type DelegateAction = Extract<OwnerAction, { kind: "delegate" }>;

interface StartMeta {
  option: string | null;
  origin: DecisionActionOrigin;
}

export const investigateFraming = (decision: Pick<DecisionRecord, "id" | "question">): { before: string; after: string } => ({
  before: `From decision ${decision.id}: ${oneLine(decision.question, DECISION_QUESTION_CUT)}`,
  after: DIRECT_ANSWER_LINE,
});

function checkAgentAction(action: InvestigateAction, now: number): void {
  const agent = getAgent(action.agentId);
  if (!agent) throw new DecisionActionRefused("agent-unavailable", `agent "${action.agentId}" no longer exists`);
  const refusal = agentGate(agent, "ask");
  if (refusal) throw new DecisionActionRefused(refusal.code === "paused" ? "paused" : "agent-unavailable", refusal.message);
  const breach = limitBreach(agent, now);
  if (breach) throw new DecisionActionRefused("run-limit", breach);
}

function checkDelegateAction(action: DelegateAction): void {
  let repoPath: string | null;
  try {
    repoPath = resolveWorkspaceTarget(action.workspace, action.repo ?? null).repoPath;
  } catch (err) {
    throw new DecisionActionRefused("workspace-missing", err instanceof Error ? err.message : "the workspace is not available");
  }
  if (repoPath !== null && !isGitRoot(repoPath)) throw new DecisionActionRefused("start-failed", REPO_ROOT_PROBLEM);
}

export function checkActionGates(decision: DecisionRecord, action: OwnerAction, now: number): void {
  if (isPaused()) throw new DecisionActionRefused("paused", "Operations are paused");
  if (decision.actionRun?.status === "running") throw new DecisionActionRefused("already-ran", "an action of this decision is still running");
  if (action.kind === "investigate") checkAgentAction(action, now);
  else checkDelegateAction(action);
}

function startInvestigation(decision: DecisionRecord, action: InvestigateAction, meta: StartMeta, now: number): DecisionActionRun {
  try {
    const { run } = askAgent(action.agentId, action.question, null, now, investigateFraming(decision));
    return { ...meta, kind: "investigate", status: "running", startedAt: now, finishedAt: null, agentRunId: run.id, agentId: action.agentId, reportId: null, taskId: null, summary: null, error: null };
  } catch (err) {
    if (err instanceof OpsRunRefused) throw new DecisionActionRefused(err.code === "paused" ? "paused" : err.code === "run-limit" ? "run-limit" : "agent-unavailable", err.message);
    throw err;
  }
}

function startDelegation(decision: DecisionRecord, action: DelegateAction, meta: StartMeta, now: number): DecisionActionRun {
  try {
    const detail = startOpsTask({ prompt: `${DELEGATE_PREAMBLE}\n\n${action.prompt}`, workspace: action.workspace, repo: action.repo ?? null, title: action.title, source: opsDecisionCreatedBy(decision.id) });
    return { ...meta, kind: "delegate", status: "running", startedAt: now, finishedAt: null, agentRunId: null, agentId: null, reportId: null, taskId: detail.task.id, summary: null, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "the task could not be started";
    throw new DecisionActionRefused(err instanceof NotRepoRootError ? "start-failed" : err instanceof NotFoundError || err instanceof BadRequestError ? "workspace-missing" : "start-failed", message);
  }
}

export const startAction = (decision: DecisionRecord, action: OwnerAction, meta: StartMeta, now: number): DecisionActionRun =>
  action.kind === "investigate" ? startInvestigation(decision, action, meta, now) : startDelegation(decision, action, meta, now);

export interface ResolveAndRun {
  id: string;
  patch: DecisionPatch;
  option: string;
  expectedUpdatedAt: number;
  actionDigest: string;
  now?: number;
}

export function resolveAndRunAction(input: ResolveAndRun): DecisionRecord {
  const now = input.now ?? Date.now();
  const current = getDecision(input.id, now);
  if (!current) throw new NotFoundError("decision not found");
  if (current.status === "resolved") {
    if (current.actionRun !== null) throw new DecisionActionRefused("already-ran", "this decision is already resolved and an action ran for it; reopen it to run an action again");
    throw new DecisionConflictError("a resolved decision cannot run an action; reopen it first");
  }
  if (current.updatedAt !== input.expectedUpdatedAt) throw new DecisionActionRefused("stale", "the decision changed after it was shown; reload it and read the action again before running it");
  const action = current.actions.find((item) => item.option === input.option);
  if (!action) throw new BadRequestError("the chosen option has no action");
  if (actionDigest(action, current.question) !== input.actionDigest) throw new DecisionActionRefused("stale", "the action of this option is not the one that was shown; reload the decision and read it again before running it");
  const plan = planDecisionUpdate(input.id, input.patch, now);
  checkActionGates(plan.current, action, now);
  return plan.apply(startAction(plan.current, action, { option: action.option, origin: "option" }, now));
}

export interface OwnerActInput {
  id: string;
  action: OwnerAction;
  resolve: boolean;
  chosenOption: string | null;
  patch: DecisionPatch | null;
  now?: number;
}

export function actOnDecision(input: OwnerActInput): DecisionRecord {
  const now = input.now ?? Date.now();
  const current = getDecision(input.id, now);
  if (!current) throw new NotFoundError("decision not found");
  if (current.duplicateOf !== null) throw new DecisionConflictError("a merged duplicate cannot start an action; use the decision it was merged into");
  if (input.chosenOption !== null && !current.options.includes(input.chosenOption)) throw new BadRequestError("chosenOption must be one of the options of the decision");
  const plan = input.patch === null ? null : planDecisionUpdate(input.id, input.patch, now);
  checkActionGates(current, input.action, now);
  const run = startAction(current, input.action, { option: input.chosenOption, origin: "owner" }, now);
  if (plan) return plan.apply(run);
  return storeActionRun(input.id, run, now) as DecisionRecord;
}

const redactSummary = (summary: string | null): string | null => (summary === null ? null : redactSourceSecrets(summary));

function announce(decision: DecisionRecord, run: DecisionActionRun, now: number): void {
  const subject = run.kind === "investigate" ? "Investigation" : "Task";
  const verb = run.status === "completed" ? "finished" : run.status === "cancelled" ? "cancelled" : "failed";
  const body = run.status === "completed" ? (run.summary ?? "The result is ready.") : (run.error ?? `The ${subject.toLowerCase()} did not finish.`);
  void createNotification({
    agentId: run.agentId ?? decision.agentId,
    runId: run.agentRunId,
    projectId: decision.projects[0] ?? null,
    decisionId: decision.id,
    reportId: run.reportId,
    title: `${subject} ${verb}: ${oneLine(decision.question, NOTIFY_QUESTION_CUT)}`,
    body,
    severity: run.status === "completed" ? "info" : "warning",
    now,
  });
}

function settle(decision: DecisionRecord, status: DecisionActionRunStatus, patch: Partial<DecisionActionRun>, now: number): void {
  const run = decision.actionRun;
  if (!run || run.status !== "running") return;
  const finished: DecisionActionRun = { ...run, ...patch, status, finishedAt: now };
  storeActionRun(decision.id, finished, now, { followUp: true });
  announce(decision, finished, now);
  notifyChanged();
}

function agentRunOutcome(run: AgentRunRecord): { status: DecisionActionRunStatus; reportId: string | null; error: string | null } {
  if (run.status === "completed" || run.status === "partial") return { status: "completed", reportId: run.reportId, error: run.status === "partial" ? run.error : null };
  if (run.status === "cancelled") return { status: "cancelled", reportId: null, error: run.error };
  return { status: "failed", reportId: null, error: run.error ?? "the run failed" };
}

const FINAL_RUN_STATUSES: readonly string[] = ["completed", "partial", "failed", "cancelled"];

export function settleAgentRun(run: AgentRunRecord, now: number = Date.now()): number {
  if (!FINAL_RUN_STATUSES.includes(run.status)) return 0;
  const waiting = listRunningActions().filter((decision) => decision.actionRun?.agentRunId === run.id);
  for (const decision of waiting) {
    const outcome = agentRunOutcome(run);
    const report = outcome.reportId === null ? null : getReport(outcome.reportId);
    settle(decision, outcome.status, { reportId: outcome.reportId, error: outcome.error, summary: report === null ? null : redactSummary(extractReportSummary(report.body)) }, now);
  }
  return waiting.length;
}

function taskOutcome(status: string, error: string | null): { status: DecisionActionRunStatus; error: string | null } {
  if (status === "completed" || status === "attention") return { status: "completed", error: null };
  if (status === "cancelled") return { status: "cancelled", error };
  return { status: "failed", error: error ?? "the task did not finish" };
}

export function settleTask(info: Pick<RunFinishedInfo, "task" | "status" | "error"> & { result?: string | null }, now: number = Date.now()): boolean {
  const marker = info.task.createdBy;
  if (marker === null || !marker.startsWith(OPS_DECISION_CREATED_BY_PREFIX)) return false;
  const decision = getDecision(marker.slice(OPS_DECISION_CREATED_BY_PREFIX.length), now);
  if (!decision?.actionRun || decision.actionRun.taskId !== info.task.id) return false;
  const outcome = taskOutcome(info.status, info.error);
  settle(decision, outcome.status, { error: outcome.error, summary: outcome.status === "completed" ? redactSummary(taskSummary(info.result ?? null)) : null }, now);
  return true;
}

export function recoverDecisionActions(now: number = Date.now()): number {
  let settled = 0;
  for (const decision of listRunningActions()) {
    const run = decision.actionRun as DecisionActionRun;
    if (run.kind === "delegate") {
      const task = run.taskId === null ? null : getTask(run.taskId);
      if (run.taskId !== null && isTaskActive(run.taskId)) continue;
      const outcome = task === null ? { status: "failed" as const, error: "the task no longer exists" } : task.status === "pending" || task.status === "running" ? { status: "failed" as const, error: RESTART_ERROR } : taskOutcome(task.status, null);
      settle(decision, outcome.status, { error: outcome.error }, now);
      settled += 1;
      continue;
    }
    const agentRun = run.agentRunId === null ? null : getAgentRun(run.agentRunId);
    if (agentRun !== null && FINAL_RUN_STATUSES.includes(agentRun.status)) settled += settleAgentRun(agentRun, now);
    else if (agentRun === null) {
      settle(decision, "failed", { error: "the run no longer exists" }, now);
      settled += 1;
    }
  }
  return settled;
}

let hooked = false;

export function ensureDecisionActions(): void {
  if (hooked) return;
  hooked = true;
  addOpsRunHooks({ finished: (run) => void settleAgentRun(run), recovered: () => void recoverDecisionActions() });
  onRunFinished((info) => void settleTask(info));
}
