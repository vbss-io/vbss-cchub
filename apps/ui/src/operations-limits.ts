import type { KeyNumber } from "./operations-changes";
import { formatMetricValue } from "./operations-format";
import { hasLimits, pinStateOf, PIN_STATE_WORD } from "./operations-pins";
import { readMetric } from "./operations-readable";
import type { OpsPinGoal, OpsPinLimits, OpsPinnedGoal, OpsPinnedMetric, OpsPinState, OpsProjectOverview } from "./operations-types";
import { relativeTime } from "./time";

export type Breach = "critical" | "warning";

export interface BreachCounts {
  warning: number;
  critical: number;
}

export const breachCountsOf = (overview: OpsProjectOverview): BreachCounts => {
  const counts = { warning: 0, critical: 0 };
  for (const pin of overview.pinned ?? []) {
    const state = pinStateOf(pin);
    if (state === "warning") counts.warning += 1;
    if (state === "critical") counts.critical += 1;
  }
  return counts;
};

export const worstBreach = (counts: BreachCounts): Breach | null => (counts.critical > 0 ? "critical" : counts.warning > 0 ? "warning" : null);

export const breachRank = (breach: Breach | null): number => (breach === "critical" ? 0 : breach === "warning" ? 1 : 2);

export interface LimitsSummary {
  watched: number;
  unknown: number;
  warning: number;
  critical: number;
  firstBreaching: string | null;
  firstWatched: string | null;
}

export function summarizeLimits(ordered: readonly OpsProjectOverview[], counts: ReadonlyMap<string, BreachCounts>): LimitsSummary {
  const summary: LimitsSummary = { watched: 0, unknown: 0, warning: 0, critical: 0, firstBreaching: null, firstWatched: null };
  for (const overview of ordered) {
    const id = overview.project.id;
    const found = counts.get(id) ?? { warning: 0, critical: 0 };
    summary.warning += found.warning;
    summary.critical += found.critical;
    if (summary.firstBreaching === null && worstBreach(found) !== null) summary.firstBreaching = id;
    const watched = (overview.pinned ?? []).filter((pin) => hasLimits(pin.limits));
    summary.watched += watched.length;
    summary.unknown += watched.filter((pin) => pinStateOf(pin) === "unknown").length;
    if (summary.firstWatched === null && watched.length > 0) summary.firstWatched = id;
  }
  return summary;
}

export const limitsTileValue = (summary: LimitsSummary): string => {
  if (summary.warning === 0 && summary.critical === 0) return "All within limits";
  return [summary.warning > 0 ? `${summary.warning} warning` : null, summary.critical > 0 ? `${summary.critical} critical` : null].filter((part) => part !== null).join(", ");
};

const crossed = (limits: OpsPinLimits, value: number, state: OpsPinState, unit: string): string | null => {
  const fmt = (limit: number) => formatMetricValue(limit, unit);
  const [below, above, kind] = state === "critical" ? [limits.criticalMin, limits.criticalMax, "critical limit"] : [limits.min, limits.max, "limit"];
  if (below !== undefined && value < below) return `below the ${kind} ${fmt(below)}`;
  if (above !== undefined && value > above) return `above the ${kind} ${fmt(above)}`;
  return null;
};

export function stateSentence(state: OpsPinState | null, limits: OpsPinLimits | null, value: number | null, unit: string, since: number | null, partial: boolean, reason: string | null = null): string {
  if (state === null) return "";
  const word = PIN_STATE_WORD[state];
  if (state === "unknown") return `${word}: the value is not known, so no limit is checked.`;
  if (state === "ok") return `${word}${since === null ? "" : `, since ${relativeTime(since)}`}.`;
  const how = (limits !== null && value !== null ? crossed(limits, value, state, unit) : null) ?? reason;
  const shown = value === null ? "" : `${partial ? "So far " : ""}${formatMetricValue(value, unit)} is ${how ?? "outside the limits"}`;
  return `${word}: ${shown === "" ? "outside the limits" : shown}${since === null ? "" : `, since ${relativeTime(since)}`}.`;
}

export const numberStateSentence = (number: Pick<KeyNumber, "state" | "limits" | "metric" | "since" | "partial">): string => {
  const reading = readMetric(number.metric);
  return stateSentence(number.state, number.limits, reading.value, number.metric.unit, number.since, number.partial || reading.partial);
};

export const pinStateSentence = (pin: OpsPinnedMetric): string => {
  const reading = readMetric(pin.metric);
  return stateSentence(pinStateOf(pin), pin.limits ?? null, reading.value, pin.metric.unit, pin.since ?? null, pin.partial === true || reading.partial, pin.crossed?.text ?? null);
};

export interface GoalLine {
  text: string;
  pct: number | null;
  met: boolean;
  bar: boolean;
  title: string;
}

const clampPct = (pct: number): number => Math.max(0, Math.min(100, pct));

const goalTitle = (goal: Pick<OpsPinGoal, "value" | "direction" | "by"> | OpsPinnedGoal, unit: string): string => {
  const target = formatMetricValue(goal.value, unit);
  const by = goal.by === undefined || goal.by === null ? "" : ` by ${goal.by}`;
  return goal.direction === "at-least" ? `Goal: at least ${target}${by}` : `Goal: at most ${target}${by}`;
};

export function goalLine(goal: OpsPinnedGoal, value: number | null, unit: string): GoalLine {
  const target = formatMetricValue(goal.value, unit);
  if (goal.direction === "at-most") return { text: `limit ${target} · ${goal.met ? "met" : "not met"}`, pct: null, met: goal.met, bar: false, title: goalTitle(goal, unit) };
  const shown = value === null ? "unknown" : formatMetricValue(value, unit);
  const pct = goal.progressPct === null || !Number.isFinite(goal.progressPct) ? null : clampPct(goal.progressPct);
  return { text: `${shown} of ${target}${goal.met ? " · met" : ""}`, pct, met: goal.met, bar: true, title: goalTitle(goal, unit) };
}

export const goalLineOf = (number: Pick<KeyNumber, "goal" | "metric">): GoalLine | null => (number.goal === null ? null : goalLine(number.goal, readMetric(number.metric).value, number.metric.unit));

export const goalSummary = (goal: OpsPinGoal | undefined, unit: string): string | null => (goal === undefined ? null : goalTitle(goal, unit));

export function limitsSummaryText(limits: OpsPinLimits | undefined, unit: string): string | null {
  if (!hasLimits(limits) || limits === undefined) return null;
  const fmt = (value: number) => formatMetricValue(value, unit);
  const parts = [
    limits.min === undefined ? null : `warn below ${fmt(limits.min)}`,
    limits.max === undefined ? null : `warn above ${fmt(limits.max)}`,
    limits.criticalMin === undefined ? null : `critical below ${fmt(limits.criticalMin)}`,
    limits.criticalMax === undefined ? null : `critical above ${fmt(limits.criticalMax)}`,
  ].filter((part) => part !== null);
  return `Limits: ${parts.join(", ")}`;
}
