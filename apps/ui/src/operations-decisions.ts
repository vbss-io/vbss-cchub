import { parseDue } from "./operations-due";
import type { Tone } from "./operations-model";
import type { OpsDecision, OpsDecisionPatch, OpsDecisionStatus } from "./operations-types";

export const DECISION_STATUSES: readonly OpsDecisionStatus[] = ["open", "acknowledged", "snoozed", "resolved"];

export const DECISION_STATUS_LABEL: Readonly<Record<OpsDecisionStatus, string>> = {
  open: "Open",
  acknowledged: "Acknowledged",
  snoozed: "Snoozed",
  resolved: "Resolved",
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

export const resolutionProblem = (text: string): string | null => lengthProblem(text.trim(), "The resolution note", RESOLUTION_MAX);

export const DEFAULT_SNOOZE_KEY = "1";

const DAY_MS = 86_400_000;

export const snoozeUntil = (now: number, days: number): number => now + days * DAY_MS;

export const decisionsWithStatus = (decisions: readonly OpsDecision[], status: OpsDecisionStatus): OpsDecision[] =>
  decisions.filter((decision) => decision.status === status).sort((a, b) => b.updatedAt - a.updatedAt);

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

export function resolvePatch(resolution: string, chosenOption?: string): OpsDecisionPatch {
  const text = resolution.trim();
  return { status: "resolved", ...(text.length > 0 ? { resolution: text } : {}), ...(chosenOption === undefined ? {} : { chosenOption }) };
}

export const MERGE_UNSUPPORTED = "This Hub version cannot merge decisions.";

export const choiceNote = (option: string, note: string | undefined): string => {
  const text = (note ?? "").trim();
  return text.length === 0 ? `Chosen: ${option}` : `Chosen: ${option}. ${text}`;
};

export const raisedLabel = (count: number | undefined): string | null => (count !== undefined && count > 1 ? `raised ${count} times` : null);

export const QUESTION_CUT = 80;

export const cutQuestion = (text: string, max: number = QUESTION_CUT): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

export const duplicateCandidates = (decisions: readonly OpsDecision[], selfId: string): OpsDecision[] =>
  decisions.filter((decision) => decision.id !== selfId && decision.status !== "resolved").sort((a, b) => b.updatedAt - a.updatedAt);
