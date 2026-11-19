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

export const DEFAULT_SNOOZE_KEY = "1";

const DAY_MS = 86_400_000;

export const snoozeUntil = (now: number, days: number): number => now + days * DAY_MS;

export function decisionCounts(decisions: readonly OpsDecision[]): Record<OpsDecisionStatus, number> {
  const counts: Record<OpsDecisionStatus, number> = { open: 0, acknowledged: 0, snoozed: 0, resolved: 0 };
  for (const decision of decisions) counts[decision.status] += 1;
  return counts;
}

export const decisionsWithStatus = (decisions: readonly OpsDecision[], status: OpsDecisionStatus): OpsDecision[] =>
  decisions.filter((decision) => decision.status === status).sort((a, b) => b.updatedAt - a.updatedAt);

export const decisionsForProject = (decisions: readonly OpsDecision[], projectId: string): OpsDecision[] =>
  decisions.filter((decision) => decision.projects.includes(projectId));

export const acknowledgePatch = (): OpsDecisionPatch => ({ status: "acknowledged" });

export const reopenPatch = (): OpsDecisionPatch => ({ status: "open" });

export const snoozePatch = (now: number, days: number): OpsDecisionPatch => ({ status: "snoozed", snoozedUntil: snoozeUntil(now, days) });

export function resolvePatch(resolution: string): OpsDecisionPatch {
  const text = resolution.trim();
  return text.length > 0 ? { status: "resolved", resolution: text } : { status: "resolved" };
}
