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

export const optionNoteLimit = (option: string): number => Math.max(0, RESOLUTION_MAX - choiceNote(option, undefined).length - 2);

export const noteFitsOption = (note: string, option: string): boolean => note.trim().length <= optionNoteLimit(option);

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
