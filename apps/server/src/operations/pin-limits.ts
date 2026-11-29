import { formatMetricValue } from "./metric-format.js";
import type { GoalDirection, PinGoal, PinLimits, PinState } from "./types.js";

export interface PinGoalView {
  value: number;
  direction: GoalDirection;
  by: string | null;
  met: boolean;
  progressPct: number | null;
}

export interface CrossedLimit {
  severity: "warning" | "critical";
  text: string;
}

const PROGRESS_DECIMALS = 10;

export function stateOf(limits: PinLimits | undefined, value: number | null): PinState {
  if (value === null) return "unknown";
  if (limits === undefined) return "ok";
  if ((limits.criticalMin !== undefined && value < limits.criticalMin) || (limits.criticalMax !== undefined && value > limits.criticalMax)) return "critical";
  if ((limits.min !== undefined && value < limits.min) || (limits.max !== undefined && value > limits.max)) return "warning";
  return "ok";
}

export function crossedLimit(limits: PinLimits | undefined, value: number | null, state: PinState, unit = ""): CrossedLimit | null {
  if (limits === undefined || value === null) return null;
  const phrase = (side: "below" | "above", critical: boolean, bound: number): string =>
    `${side} the ${critical ? "critical " : ""}${side === "below" ? "minimum" : "maximum"} of ${formatMetricValue(bound, unit)}`;
  if (state === "critical") {
    if (limits.criticalMin !== undefined && value < limits.criticalMin) return { severity: "critical", text: phrase("below", true, limits.criticalMin) };
    if (limits.criticalMax !== undefined && value > limits.criticalMax) return { severity: "critical", text: phrase("above", true, limits.criticalMax) };
  }
  if (state === "warning") {
    if (limits.min !== undefined && value < limits.min) return { severity: "warning", text: phrase("below", false, limits.min) };
    if (limits.max !== undefined && value > limits.max) return { severity: "warning", text: phrase("above", false, limits.max) };
  }
  return null;
}

export function goalView(goal: PinGoal | undefined, value: number | null): PinGoalView | null {
  if (goal === undefined) return null;
  const base = { value: goal.value, direction: goal.direction, by: goal.by ?? null };
  if (value === null) return { ...base, met: false, progressPct: null };
  if (goal.direction === "at-most") return { ...base, met: value <= goal.value, progressPct: null };
  const met = value >= goal.value;
  const ratio = goal.value > 0 ? (value / goal.value) * 100 : met ? 100 : 0;
  return { ...base, met, progressPct: Math.round(Math.min(Math.max(ratio, 0), 100) * PROGRESS_DECIMALS) / PROGRESS_DECIMALS };
}
