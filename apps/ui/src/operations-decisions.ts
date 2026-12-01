import { parseDue } from "./operations-due";
import type { Tone } from "./operations-model";
import type { OpsActAgent, OpsDecision, OpsDecisionAttempt, OpsDecisionAction, OpsDecisionActionRun, OpsDecisionActionStatus, OpsDecisionPatch, OpsDecisionStatus } from "./operations-types";

export const DECISION_STATUSES: readonly OpsDecisionStatus[] = ["open", "acknowledged", "snoozed", "resolved"];

export const DECISION_STATUS_LABEL: Readonly<Record<OpsDecisionStatus, string>> = {
  open: "Open",
  acknowledged: "Acknowledged",
  snoozed: "Snoozed",
  resolved: "Decided",
};

export const DECISION_STATUS_TONE: Readonly<Record<OpsDecisionStatus, Tone>> = {
  open: "hold",
  acknowledged: "pend",
  snoozed: "muted",
  resolved: "go",
};

export const SNOOZE_OPTIONS: readonly { key: string; label: string; days: number }[] = [
  { key: "1", label: "1 day", days: 1 },
  { key: "3", label: "3 days", days: 3 },
  { key: "7", label: "1 week", days: 7 },
  { key: "30", label: "1 month", days: 30 },
];

export const QUESTION_MAX = 1000;

export const RESOLUTION_MAX = 2000;

export const lengthProblem = (text: string, label: string, max: number): string | null =>
  text.length > max ? `${label} can have up to ${max} characters. It has ${text.length}.` : null;

export const questionProblem = (text: string): string | null => lengthProblem(text.trim(), "The question", QUESTION_MAX);

export const optionNoteLimit = (option: string): number => Math.max(0, RESOLUTION_MAX - choiceNote(option, undefined).length - 2);

export const noteFitsOption = (note: string, option: string): boolean => note.trim().length <= optionNoteLimit(option);

export const resolutionProblem = (text: string): string | null => lengthProblem(text.trim(), "The resolution note", RESOLUTION_MAX);

export const DEFAULT_SNOOZE_KEY = "1";

const DAY_MS = 86_400_000;

export const snoozeUntil = (now: number, days: number): number => now + days * DAY_MS;

export const isDone = (decision: Pick<OpsDecision, "done">): boolean => decision.done === true;

export const decisionsWithStatus = (decisions: readonly OpsDecision[], status: OpsDecisionStatus): OpsDecision[] =>
  decisions.filter((decision) => decision.status === status && !(status === "resolved" && isDone(decision))).sort((a, b) => b.updatedAt - a.updatedAt);

export const doneDecisions = (decisions: readonly OpsDecision[]): OpsDecision[] =>
  decisions.filter((decision) => decision.status === "resolved" && isDone(decision)).sort((a, b) => b.updatedAt - a.updatedAt);

export const attemptsOf = (decision: Pick<OpsDecision, "attempts">): readonly OpsDecisionAttempt[] => decision.attempts ?? [];

export const VERDICT_NOTE_MIN = 3;

export const verdictProblem = (worked: boolean, note: string): string | null => {
  const text = note.trim();
  if (!worked && text.length < VERDICT_NOTE_MIN) return `Say what happened, at least ${VERDICT_NOTE_MIN} characters.`;
  return outcomeProblem(note);
};

export const canJudge = (decision: Pick<OpsDecision, "status" | "outcome" | "duplicateOf">): boolean =>
  decision.status === "resolved" && (decision.outcome ?? null) === null && (decision.duplicateOf ?? null) === null;

export function decisionsByDue(decisions: readonly OpsDecision[]): OpsDecision[] {
  return [...decisions].sort((a, b) => {
    const aDue = parseDue(a.due);
    const bDue = parseDue(b.due);
    if (aDue !== null && bDue !== null && aDue !== bDue) return aDue - bDue;
    if (aDue !== null && bDue === null) return -1;
    if (aDue === null && bDue !== null) return 1;
    return b.createdAt - a.createdAt;
  });
}

export const acknowledgePatch = (): OpsDecisionPatch => ({ status: "acknowledged" });

export const reopenPatch = (): OpsDecisionPatch => ({ status: "open" });

export const snoozePatch = (now: number, days: number): OpsDecisionPatch => ({ status: "snoozed", snoozedUntil: snoozeUntil(now, days) });

export function resolvePatch(resolution: string, chosenOption?: string, followUpInDays?: number | null): OpsDecisionPatch {
  const text = resolution.trim();
  const follow = followUpInDays === undefined || followUpInDays === null ? {} : { followUpInDays };
  if (chosenOption !== undefined) return { status: "resolved", chosenOption, resolution: choiceNote(chosenOption, text), ...follow };
  return { status: "resolved", ...(text.length > 0 ? { resolution: text } : {}), ...follow };
}

export const FOLLOW_UP_DEFAULT_DAYS = "7";

export const FOLLOW_UP_MAX_DAYS = 365;

export const OUTCOME_MAX = 2000;

export const LATER_OPTIONS: readonly { key: string; label: string; days: number }[] = [
  { key: "1", label: "1 day", days: 1 },
  { key: "3", label: "3 days", days: 3 },
  { key: "7", label: "7 days", days: 7 },
  { key: "14", label: "14 days", days: 14 },
];

export const DEFAULT_LATER_KEY = "7";

export function followUpDays(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= FOLLOW_UP_MAX_DAYS ? value : null;
}

export const followUpDaysProblem = (raw: string): string | null => (followUpDays(raw) === null ? `Days must be a whole number from 1 to ${FOLLOW_UP_MAX_DAYS}.` : null);

export const outcomeProblem = (text: string): string | null => lengthProblem(text.trim(), "The outcome", OUTCOME_MAX);

export const isFollowUpDue = (decision: Pick<OpsDecision, "status" | "followUpAt" | "outcome">, now: number): boolean =>
  decision.status === "resolved" && typeof decision.followUpAt === "number" && decision.followUpAt <= now && (decision.outcome ?? null) === null;

export const followUpsDue = (decisions: readonly OpsDecision[] | null, now: number): OpsDecision[] =>
  (decisions ?? []).filter((decision) => isFollowUpDue(decision, now)).sort((a, b) => (a.followUpAt as number) - (b.followUpAt as number));

const keepResolution = (decision: OpsDecision): OpsDecisionPatch => ({
  status: "resolved",
  ...(decision.chosenOption === undefined || decision.chosenOption === null ? {} : { chosenOption: decision.chosenOption }),
  ...(decision.resolution === null ? {} : { resolution: decision.resolution }),
});

export const outcomePatch = (decision: OpsDecision, outcome: string): OpsDecisionPatch => ({ ...keepResolution(decision), outcome: outcome.trim() });

export const verdictPatch = (worked: boolean, note: string): OpsDecisionPatch => ({ status: "resolved", worked, ...(note.trim().length > 0 ? { outcome: note.trim() } : {}) });

export const postponePatch = (decision: OpsDecision, days: number): OpsDecisionPatch => ({ ...keepResolution(decision), followUpInDays: days });

export function resolutionNote(decision: Pick<OpsDecision, "resolution" | "chosenOption">): string | null {
  const resolution = decision.resolution;
  const chosen = decision.chosenOption ?? null;
  if (resolution === null || chosen === null) return resolution;
  const prefix = choiceNote(chosen, undefined);
  if (resolution === prefix) return null;
  return resolution.startsWith(`${prefix}. `) ? resolution.slice(prefix.length + 2) : resolution;
}

export const MERGE_UNSUPPORTED = "This Hub version cannot merge decisions.";

export const isMissingRoute = (message: string): boolean => /^(not found|cannot (get|post|put|patch|delete) .*)?$/i.test(message.trim());

const CHOSEN = "Chosen: ";

const choiceHead = (option: string): string => {
  const head = `${CHOSEN}${option}`;
  return head.length <= RESOLUTION_MAX ? head : `${head.slice(0, RESOLUTION_MAX - 1).trimEnd()}…`;
};

export const choiceNote = (option: string, note: string | undefined): string => {
  const text = (note ?? "").trim();
  const head = choiceHead(option);
  return text.length === 0 ? head : `${head}. ${text}`;
};

export const raisedLabel = (count: number | undefined): string | null => (count !== undefined && count > 1 ? `raised ${count} times` : null);

export const QUESTION_CUT = 80;

export const cutQuestion = (text: string, max: number = QUESTION_CUT): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

export function similarQuestion(decision: Pick<OpsDecision, "similarTo" | "status">, everyDecision: readonly OpsDecision[]): string | null {
  const target = decision.similarTo ?? null;
  if (target === null || decision.status === "resolved") return null;
  const found = everyDecision.find((item) => item.id === target);
  return found === undefined || found.status === "resolved" ? null : cutQuestion(found.question);
}

export const hasSimilar = (decisions: readonly OpsDecision[] | null): boolean => (decisions ?? []).some((item) => (item.similarTo ?? null) !== null && item.status !== "resolved");

export const duplicateCandidates = (decisions: readonly OpsDecision[], selfId: string): OpsDecision[] =>
  decisions.filter((decision) => decision.id !== selfId && decision.status !== "resolved").sort((a, b) => b.updatedAt - a.updatedAt);

export const ACTION_LIST_CUT = 300;

export const actionsOf = (decision: Pick<OpsDecision, "actions">): readonly OpsDecisionAction[] => decision.actions ?? [];

export const hasActions = (decision: Pick<OpsDecision, "actions">): boolean => actionsOf(decision).length > 0;

export const actionFor = (decision: Pick<OpsDecision, "actions">, option: string): OpsDecisionAction | null => actionsOf(decision).find((action) => action.option === option) ?? null;

export const actionTarget = (action: OpsDecisionAction): string => (action.kind === "investigate" ? "" : `${action.workspace}${action.repo === undefined || action.repo.length === 0 ? "" : `/${action.repo}`}`);

export const actionLine = (action: OpsDecisionAction, agentLabel: string): string => (action.kind === "investigate" ? `Investigates with ${agentLabel}` : `Starts a task in ${actionTarget(action)}`);

export const actionText = (action: OpsDecisionAction): string => (action.kind === "investigate" ? action.question : action.prompt);

export const mayBeCut = (text: string): boolean => text.length >= ACTION_LIST_CUT - 1 || text.endsWith("…");

export const actionMayBeCut = (action: OpsDecisionAction): boolean => (action.truncated === undefined ? mayBeCut(actionText(action)) : action.truncated);

export const ACTION_COST_NOTE: Readonly<Record<OpsDecisionAction["kind"], string>> = {
  investigate: "Runs an assistant: costs like one run.",
  delegate: "Starts a Claude task in that workspace.",
};

export const ACTION_RUN_LABEL: Readonly<Record<OpsDecisionActionStatus, string>> = {
  running: "running",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
};

export function runPatch(resolution: string, option: string, followUpInDays: number | null | undefined, expectedUpdatedAt: number, actionDigest?: string): OpsDecisionPatch {
  return { ...resolvePatch(resolution, option, followUpInDays), actionOption: option, runAction: true, expectedUpdatedAt, ...(actionDigest === undefined ? {} : { actionDigest }) };
}

export const STALE_DECISION_TEXT = "This decision changed since you opened it. Review what will run again.";

export const followDefault = (decision: Pick<OpsDecision, "actions" | "options">): boolean => (decision.actions === undefined ? decision.options.length > 0 : false);

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export const actionRunElapsed = (run: Pick<OpsDecisionActionRun, "startedAt" | "finishedAt">, now: number): string => formatElapsed((run.finishedAt ?? now) - run.startedAt);

export const actionRunOf = (decision: Pick<OpsDecision, "actionRun">): OpsDecisionActionRun | null => decision.actionRun ?? null;

export const refusalCode = (err: unknown): string | null => {
  const code = ((err as { body?: { code?: unknown } } | null)?.body ?? null)?.code;
  return typeof code === "string" ? code : null;
};

export const ACT_QUESTION_MAX = 1000;

export const ACT_PROMPT_MAX = 20_000;

export const ACT_TITLE_MAX = 120;

export const actStatusAllowsResolve = (decision: Pick<OpsDecision, "status">): boolean => decision.status !== "resolved";

export const canActOn = (decision: Pick<OpsDecision, "duplicateOf">): boolean => (decision.duplicateOf ?? null) === null;

export const orderedActAgents = (agents: readonly OpsActAgent[]): OpsActAgent[] => [...agents.filter((agent) => agent.suggested), ...agents.filter((agent) => !agent.suggested)];

export const actAgentLabel = (agent: OpsActAgent): string => `${agent.name}${agent.area === null ? "" : ` · ${agent.area}`}${agent.state === "draft" ? " (draft)" : ""}${agent.suggested ? " (suggested)" : ""}${agent.busy === true ? " (running now)" : ""}`;

export const BUSY_HINT = "Wait for it to finish or pick another assistant";

export const firstFreeAgent = (agents: readonly OpsActAgent[]): OpsActAgent | null => agents.find((agent) => agent.busy !== true) ?? agents[0] ?? null;

const TASK_PREFIX = /^Task:[ \t]*(.*)$/;

export function taskLineOf(text: string): string | null {
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const found = TASK_PREFIX.exec(lines[index] as string);
    if (found !== null) return (found[1] as string).trim();
  }
  return null;
}

export const taskLineUntouched = (prompt: string, suggested: string): boolean => {
  const current = taskLineOf(prompt);
  if (current === null) return prompt.trim().length === 0;
  return current === "" || current === taskLineOf(suggested);
};

export const TASK_LINE_HINT = "Replace the line after “Task:” with what the task must do.";

export const actLengthProblem = (text: string, label: string, max: number): string | null => (text.trim().length === 0 ? `${label} is required.` : lengthProblem(text.trim(), label, max));

export const actRunOrigin = (run: Pick<OpsDecisionActionRun, "origin">): "owner" | "option" => run.origin ?? "option";

const sameRun = (left: OpsDecisionActionRun, right: OpsDecisionActionRun): boolean => left.startedAt === right.startedAt && left.agentRunId === right.agentRunId && left.taskId === right.taskId;

export const earlierRuns = (decision: Pick<OpsDecision, "actionHistory" | "actionRun">): OpsDecisionActionRun[] => {
  const current = decision.actionRun ?? null;
  return (decision.actionHistory ?? []).filter((run) => current === null || !sameRun(run, current));
};

export const SUMMARY_CLAMP_AT = 280;

export const RESULT_TOLERANCE_MS = 1000;

export const resultReady = (decision: Pick<OpsDecision, "status" | "actionRun" | "outcome" | "updatedAt">): boolean => {
  const run = decision.actionRun ?? null;
  return decision.status !== "resolved" && run !== null && run.status !== "running" && run.finishedAt !== null && (decision.outcome ?? null) === null && decision.updatedAt - run.finishedAt <= RESULT_TOLERANCE_MS;
};

export const dueForResult = (decision: Pick<OpsDecision, "actionRun" | "followUpAt">): boolean => {
  const run = decision.actionRun ?? null;
  return run !== null && run.finishedAt !== null && typeof decision.followUpAt === "number" && decision.followUpAt <= run.finishedAt + RESULT_TOLERANCE_MS;
};

export const resultsFirst = (decisions: readonly OpsDecision[]): OpsDecision[] => [...decisions.filter((decision) => resultReady(decision)), ...decisions.filter((decision) => !resultReady(decision))];

export const actRunTitle = (run: Pick<OpsDecisionActionRun, "kind" | "origin" | "option">): string =>
  `${run.kind === "investigate" ? "Investigation" : "Task"}${actRunOrigin(run) === "owner" ? " started by you" : run.option === null ? "" : ` for ${run.option}`}`;
