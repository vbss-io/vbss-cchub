import { db } from "../db.js";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";
import { broadcast } from "../sse.js";
import { evaluateRunningChains } from "./chain-runner.js";
import {
  answerOf,
  closeInvestigation,
  continuationOf,
  countRequest,
  createInvestigation,
  createMessage,
  enqueue,
  getInvestigation,
  getMessage,
  getQueueItem,
  listMessages,
  listOpenInvestigations,
  listQueue,
  nextQueued,
  noteInvestigationReason,
  queueItemOfRun,
  requestsOfRun,
  setMessageStatus,
  updateQueueItem,
  type QueueItem,
} from "./collab-store.js";
import { countPendingPair, DEFERRED_PER_PAIR, dropStaleDeferred, insertDeferred } from "./deferred-store.js";
import { relinkRunDecisions } from "./hub-actions.js";
import { addOpsRunHooks, ANSWER_BODY_MAX, OpsRunRefused, pluginGate, runAgent, type RequestAnswer } from "./runner.js";
import { getAgent, getAgentRun, getProject, getReport, getRevision, isPaused, listActiveAgentRuns, setRunInvestigation, tokensOfInvestigation } from "./store.js";
import type { AgentConfig, AgentRecord, AgentRunRecord, InvestigationRecord, MessageRecord, ReportRecord, RequestStatus } from "./types.js";
import { permissionsOf } from "./validation.js";

export const MAX_REQUESTS = 2;
export const MAX_DEPTH = 2;
export const PAUSED_REASON = "Operations are paused";
export const UNANSWERED_REASON = "some requests were not answered";
const CONTEXT_MAX = 4000;
const OUTSTANDING: readonly RequestStatus[] = ["pending", "queued", "running"];

export class CollabRefused extends Error {
  constructor(
    readonly status: 403 | 409,
    message: string,
  ) {
    super(message);
  }
}

const notifyChanged = (): void => broadcast("operations", { changedAt: Date.now() });
const refuse = (status: 403 | 409, message: string): never => {
  throw new CollabRefused(status, message);
};

const depthOf = (runId: string): number => queueItemOfRun(runId)?.depth ?? 0;

function chainOf(investigation: InvestigationRecord): Set<string> {
  const agents = new Set([investigation.agentId]);
  for (const message of listMessages(investigation.id)) if (message.kind === "request" && message.toAgent) agents.add(message.toAgent);
  return agents;
}

function checkTarget(config: AgentConfig, targetId: string, chain: ReadonlySet<string>): AgentRecord {
  if (!permissionsOf(config).consults.includes(targetId)) refuse(403, `agent "${targetId}" is not one of the agents this agent may consult`);
  const target = getAgent(targetId);
  if (!target || (target.state !== "active" && target.state !== "draft")) return refuse(409, `agent "${targetId}" is not active or draft`);
  if (chain.has(targetId)) refuse(409, `agent "${targetId}" is already part of this investigation`);
  return target;
}

function askGate(run: AgentRunRecord): number {
  if (isPaused()) refuse(409, PAUSED_REASON);
  if (run.trigger === "answers") refuse(409, "a run that receives answers cannot ask other agents");
  const depth = depthOf(run.id) + 1;
  if (depth > MAX_DEPTH) refuse(409, `the investigation reached its maximum depth of ${MAX_DEPTH}`);
  return depth;
}

function projectOf(projectId: string | null): string | null {
  if (projectId === null) return null;
  if (!getProject(projectId)) throw new NotFoundError("project not found");
  return projectId;
}

export interface AskInput {
  agentId: string;
  question: string;
  projectId: string | null;
}

export interface AskResult {
  requestId: string;
  investigationId: string;
  status: "queued";
}

export function requestHelp(run: AgentRunRecord, config: AgentConfig, input: AskInput, now: number = Date.now()): AskResult {
  const depth = askGate(run);
  const projectId = projectOf(input.projectId);
  const current = run.investigationId ? getInvestigation(run.investigationId) : null;
  if (current && current.status !== "open") refuse(409, `the investigation is ${current.status}`);
  checkTarget(config, input.agentId, current ? chainOf(current) : new Set([run.agentId]));
  if ((current?.requests ?? 0) >= MAX_REQUESTS) refuse(409, `the investigation already has ${MAX_REQUESTS} requests`);
  const record = db.transaction((): AskResult => {
    const investigation = current ?? createInvestigation({ rootRunId: run.id, agentId: run.agentId, question: input.question, now });
    if (!current) setRunInvestigation(run.id, investigation.id);
    const message = createMessage({ investigationId: investigation.id, runId: run.id, fromAgent: run.agentId, toAgent: input.agentId, kind: "request", body: input.question, status: "pending", projectId, now });
    countRequest(investigation.id, depth);
    return { requestId: message.id, investigationId: investigation.id, status: "queued" };
  })();
  notifyChanged();
  return record;
}

export interface DeferResult {
  questionId: string;
  status: "deferred";
  agentId: string;
  note: string;
}

export function deferHelp(run: AgentRunRecord, config: AgentConfig, input: AskInput, now: number = Date.now()): DeferResult {
  if (run.trigger === "answers") refuse(409, "a run that receives answers cannot ask other agents");
  const projectId = projectOf(input.projectId);
  if (!permissionsOf(config).consults.includes(input.agentId)) refuse(403, `agent "${input.agentId}" is not one of the agents this agent may consult`);
  const target = getAgent(input.agentId);
  if (!target || target.state === "archived") refuse(409, `agent "${input.agentId}" is archived or does not exist`);
  dropStaleDeferred(now);
  if (countPendingPair(run.agentId, input.agentId) >= DEFERRED_PER_PAIR) {
    refuse(409, `${DEFERRED_PER_PAIR} questions of this agent are already waiting for agent "${input.agentId}"; wait until it answers them or ask with when "now"`);
  }
  const question = insertDeferred({ askerAgentId: run.agentId, targetAgentId: input.agentId, projectId, question: input.question, askerRunId: run.id, now });
  notifyChanged();
  return { questionId: question.id, status: "deferred", agentId: input.agentId, note: "The question was left for that agent; it answers in its next run and nothing starts now." };
}

export interface OpenInput {
  question: string;
  agents: string[];
}

export interface OpenResult {
  investigationId: string;
  requestIds: string[];
  status: "queued";
}

export function openInvestigation(run: AgentRunRecord, config: AgentConfig, input: OpenInput, now: number = Date.now()): OpenResult {
  const depth = askGate(run);
  if (run.investigationId) refuse(409, "this run already belongs to an investigation; use ops_ask to add a request");
  const agents = [...new Set(input.agents)];
  if (agents.length === 0 || agents.length > MAX_REQUESTS) throw new BadRequestError(`agents must list between 1 and ${MAX_REQUESTS} distinct agents`);
  const chain = new Set([run.agentId]);
  for (const agentId of agents) {
    checkTarget(config, agentId, chain);
    chain.add(agentId);
  }
  const result = db.transaction((): OpenResult => {
    const investigation = createInvestigation({ rootRunId: run.id, agentId: run.agentId, question: input.question, now });
    setRunInvestigation(run.id, investigation.id);
    const requestIds = agents.map((agentId) => {
      countRequest(investigation.id, depth);
      return createMessage({ investigationId: investigation.id, runId: run.id, fromAgent: run.agentId, toAgent: agentId, kind: "request", body: input.question, status: "pending", now }).id;
    });
    return { investigationId: investigation.id, requestIds, status: "queued" };
  })();
  notifyChanged();
  return result;
}

export function recordRunMessage(run: AgentRunRecord, kind: "notify" | "decision-request", body: string, refs: Record<string, string | null>): MessageRecord | null {
  if (!run.investigationId) return null;
  return createMessage({ investigationId: run.investigationId, runId: run.id, fromAgent: run.agentId, toAgent: null, kind, body, refs });
}

const reportBody = (report: ReportRecord): string => {
  const text = `${report.title}\n\n${report.body}`;
  return text.length > ANSWER_BODY_MAX ? `${text.slice(0, ANSWER_BODY_MAX)}\n[truncated]` : text;
};

function finishInvestigation(investigation: InvestigationRecord, run: AgentRunRecord, report: ReportRecord | null, now: number): void {
  const current = getInvestigation(investigation.id);
  if (!current || current.status !== "open") return;
  const unanswered = listMessages(current.id).some((message) => message.kind === "request" && message.status !== "answered");
  const reason = report ? (unanswered ? UNANSWERED_REASON : null) : (run.error ?? `the final run ended ${run.status}`);
  closeInvestigation(current.id, report && current.reason === null && !unanswered ? "answered" : "partial", reason, now);
  if (report) createMessage({ investigationId: current.id, runId: run.id, fromAgent: run.agentId, toAgent: null, kind: "resolution", body: reportBody(report), refs: { reportId: report.id }, now });
}

function continueAsker(askerRunId: string | null, investigation: InvestigationRecord, now: number): void {
  if (!askerRunId) return;
  if (requestsOfRun(askerRunId).some((message) => message.status !== null && OUTSTANDING.includes(message.status))) return;
  if (continuationOf(askerRunId)) return;
  const asker = getAgentRun(askerRunId);
  const current = getInvestigation(investigation.id);
  if (!asker || !current || current.status !== "open") return;
  const askerItem = queueItemOfRun(askerRunId);
  enqueue({ investigationId: current.id, kind: "answers", agentId: asker.agentId, askerRunId, answersMessageId: askerItem?.answersMessageId ?? null, depth: askerItem?.depth ?? 0, now });
}

function answerFor(run: AgentRunRecord, item: QueueItem | null, investigation: InvestigationRecord, report: ReportRecord | null, now: number): void {
  const replyTo = item?.answersMessageId ?? null;
  if (replyTo === null) {
    if (run.id === investigation.rootRunId || item?.kind === "answers") finishInvestigation(investigation, run, report, now);
    return;
  }
  const request = getMessage(replyTo);
  if (!request) return;
  if (report) {
    createMessage({ investigationId: investigation.id, runId: run.id, fromAgent: run.agentId, toAgent: request.fromAgent, kind: "answer", body: reportBody(report), refs: { reportId: report.id, requestId: request.id }, replyTo: request.id, projectId: request.projectId, now });
    setMessageStatus(request.id, "answered", null, now);
  } else {
    setMessageStatus(request.id, "failed", run.error ?? `the run ended ${run.status}`, now);
  }
  continueAsker(request.runId, investigation, now);
}

function settleRun(run: AgentRunRecord, item: QueueItem | null, now: number): void {
  const investigation = run.investigationId ? getInvestigation(run.investigationId) : null;
  if (!investigation) return;
  const report = run.reportId ? getReport(run.reportId) : null;
  const own = requestsOfRun(run.id).filter((message) => message.status === "pending");
  if (own.length > 0) {
    if (report && investigation.status === "open") {
      for (const message of own) {
        enqueue({ investigationId: investigation.id, kind: "request", agentId: message.toAgent as string, messageId: message.id, answersMessageId: message.id, depth: (item?.depth ?? 0) + 1, now });
        setMessageStatus(message.id, "queued", null, now);
      }
      return;
    }
    for (const message of own) setMessageStatus(message.id, "failed", report ? `the investigation is ${investigation.status}` : "the asking run did not finish", now);
  }
  answerFor(run, item, investigation, report, now);
}

export function handleCoordinatorRun(run: AgentRunRecord, now: number = Date.now()): void {
  if (run.reportId) relinkRunDecisions(run.id, run.reportId);
  const item = queueItemOfRun(run.id);
  if (item && item.status === "started") updateQueueItem(item.id, { status: "done" }, now);
  if (run.investigationId) settleRun(run, item, now);
  notifyChanged();
  schedulePump();
  evaluateRunningChains();
}

export function stopInvestigations(reason: string, now: number = Date.now()): number {
  let stopped = 0;
  db.transaction(() => {
    for (const item of listQueue(["queued"])) {
      updateQueueItem(item.id, { status: "failed", error: reason }, now);
      if (item.messageId) setMessageStatus(item.messageId, "failed", reason, now);
    }
    for (const investigation of listOpenInvestigations()) {
      closeInvestigation(investigation.id, "partial", reason, now);
      stopped += 1;
    }
  })();
  if (stopped > 0) notifyChanged();
  evaluateRunningChains();
  return stopped;
}

function budgetBreach(investigation: InvestigationRecord): string | null {
  const root = getAgentRun(investigation.rootRunId);
  const limit = root ? (getRevision(root.agentId, root.revision)?.config.limits.maxTokensPerRun ?? null) : null;
  if (limit === null) return null;
  const spent = tokensOfInvestigation(investigation.id, investigation.rootRunId);
  return spent >= limit ? `the investigation used ${spent} of its ${limit} tokens` : null;
}

function askerContext(investigation: InvestigationRecord, asker: AgentRecord | null, report: ReportRecord | null): string {
  const summary = report ? (report.structured?.summary || report.body) : "";
  return [
    `Investigation question: ${investigation.question}`,
    ...(asker ? [`Asker objective: ${asker.config.objective}`] : []),
    ...(report ? [`Asker report "${report.title}": ${summary.length > CONTEXT_MAX ? `${summary.slice(0, CONTEXT_MAX)} [truncated]` : summary}`] : []),
  ].join("\n");
}

interface StartFailure {
  stop: boolean;
  limited: boolean;
  message: string;
}

function failureOf(err: unknown): StartFailure {
  if (err instanceof OpsRunRefused) return { stop: err.code === "paused" || err.code === "plugin-off", limited: err.code === "run-limit", message: err.message };
  return { stop: false, limited: false, message: err instanceof Error ? err.message : String(err) };
}

function failRequest(item: QueueItem, message: MessageRecord, investigation: InvestigationRecord, failure: StartFailure, now: number): void {
  updateQueueItem(item.id, { status: "failed", error: failure.message }, now);
  setMessageStatus(message.id, failure.limited ? "limited" : "failed", failure.message, now);
  if (failure.limited) noteInvestigationReason(investigation.id, failure.message);
  continueAsker(message.runId, investigation, now);
}

function startRequest(item: QueueItem, investigation: InvestigationRecord, budget: string | null, now: number): boolean {
  const message = item.messageId ? getMessage(item.messageId) : null;
  if (!message) {
    updateQueueItem(item.id, { status: "failed", error: "the request was removed" }, now);
    return false;
  }
  if (budget) {
    failRequest(item, message, investigation, { stop: false, limited: true, message: budget }, now);
    return false;
  }
  const asker = message.fromAgent ? getAgent(message.fromAgent) : null;
  const askerRun = message.runId ? getAgentRun(message.runId) : null;
  const report = askerRun?.reportId ? getReport(askerRun.reportId) : null;
  const project = message.projectId ? getProject(message.projectId) : null;
  try {
    const { run } = runAgent(item.agentId, {
      trigger: "request",
      now,
      investigationId: investigation.id,
      request: {
        kind: "request",
        question: message.body,
        asker: { id: message.fromAgent ?? "unknown", name: asker?.name ?? message.fromAgent ?? "unknown" },
        context: askerContext(investigation, asker, report),
        project: project ? { id: project.id, name: project.name } : null,
      },
    });
    updateQueueItem(item.id, { status: "started", runId: run.id }, now);
    setMessageStatus(message.id, "running", null, now);
    return true;
  } catch (err) {
    const failure = failureOf(err);
    if (failure.stop) stopInvestigations(failure.message, now);
    else failRequest(item, message, investigation, failure, now);
    return false;
  }
}

function answersOf(askerRunId: string): RequestAnswer[] {
  return requestsOfRun(askerRunId).map((message) => {
    const answer = answerOf(message.id);
    const target = message.toAgent ? getAgent(message.toAgent) : null;
    return {
      agentId: message.toAgent ?? "unknown",
      agentName: target?.name ?? message.toAgent ?? "unknown",
      question: message.body,
      status: message.status ?? "failed",
      body: answer ? answer.body : null,
      error: message.error,
    };
  });
}

function failContinuation(item: QueueItem, investigation: InvestigationRecord, failure: StartFailure, now: number): void {
  updateQueueItem(item.id, { status: "failed", error: failure.message }, now);
  if (failure.limited) noteInvestigationReason(investigation.id, failure.message);
  if (item.answersMessageId === null) {
    closeInvestigation(investigation.id, "partial", failure.message, now);
    return;
  }
  setMessageStatus(item.answersMessageId, failure.limited ? "limited" : "failed", failure.message, now);
  continueAsker(getMessage(item.answersMessageId)?.runId ?? null, investigation, now);
}

function startContinuation(item: QueueItem, investigation: InvestigationRecord, budget: string | null, now: number): boolean {
  if (budget) {
    failContinuation(item, investigation, { stop: false, limited: true, message: budget }, now);
    return false;
  }
  const askerRun = item.askerRunId ? getAgentRun(item.askerRunId) : null;
  const report = askerRun?.reportId ? getReport(askerRun.reportId) : null;
  const asked = item.answersMessageId ? getMessage(item.answersMessageId) : null;
  try {
    const { run } = runAgent(item.agentId, {
      trigger: "answers",
      now,
      investigationId: investigation.id,
      request: { kind: "answers", question: asked?.body ?? investigation.question, report, answers: item.askerRunId ? answersOf(item.askerRunId) : [] },
    });
    updateQueueItem(item.id, { status: "started", runId: run.id }, now);
    return true;
  } catch (err) {
    const failure = failureOf(err);
    if (failure.stop) stopInvestigations(failure.message, now);
    else failContinuation(item, investigation, failure, now);
    return false;
  }
}

function startItem(item: QueueItem, now: number): boolean {
  const investigation = getInvestigation(item.investigationId);
  if (!investigation || investigation.status !== "open") {
    updateQueueItem(item.id, { status: "failed", error: "the investigation is closed" }, now);
    if (item.messageId) setMessageStatus(item.messageId, "failed", "the investigation is closed", now);
    return false;
  }
  const budget = budgetBreach(investigation);
  return item.kind === "request" ? startRequest(item, investigation, budget, now) : startContinuation(item, investigation, budget, now);
}

export function pumpQueue(now: number = Date.now()): QueueItem | null {
  try {
    return pumpOnce(now);
  } finally {
    evaluateRunningChains();
  }
}

function pumpOnce(now: number): QueueItem | null {
  if (!nextQueued()) return null;
  const gate = pluginGate() ?? (isPaused() ? PAUSED_REASON : null);
  if (gate) {
    stopInvestigations(gate, now);
    return null;
  }
  while (listActiveAgentRuns().length === 0) {
    const item = nextQueued();
    if (!item) return null;
    if (startItem(item, now)) {
      notifyChanged();
      return getQueueItem(item.id);
    }
  }
  notifyChanged();
  return null;
}

let pumpScheduled = false;

export function schedulePump(): void {
  if (pumpScheduled) return;
  pumpScheduled = true;
  setImmediate(() => {
    pumpScheduled = false;
    try {
      pumpQueue();
    } catch (err) {
      console.error(`operations coordinator failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

const FINAL = ["completed", "partial", "failed", "cancelled"];

export function recoverCoordinator(now: number = Date.now()): number {
  let settled = 0;
  for (const item of listQueue(["started"])) {
    const run = item.runId ? getAgentRun(item.runId) : null;
    if (run && !FINAL.includes(run.status)) continue;
    if (run) handleCoordinatorRun(run, now);
    else updateQueueItem(item.id, { status: "failed", error: "the run of this item was lost" }, now);
    settled += 1;
  }
  const handled = new Set<string>();
  for (const investigation of listOpenInvestigations()) {
    for (const message of listMessages(investigation.id)) {
      if (message.kind !== "request" || message.status !== "pending" || !message.runId || handled.has(message.runId)) continue;
      const run = getAgentRun(message.runId);
      if (!run || !FINAL.includes(run.status)) continue;
      handled.add(run.id);
      handleCoordinatorRun(run, now);
      settled += 1;
    }
  }
  schedulePump();
  return settled;
}

let unhook: (() => void) | null = null;

export function ensureCoordinator(): void {
  if (unhook) return;
  unhook = addOpsRunHooks({ finished: (run) => handleCoordinatorRun(run), recovered: () => void recoverCoordinator() });
}
