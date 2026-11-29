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

export function crossedLimit(limits: PinLimits | undefined, value: number | null, state: PinState): CrossedLimit | null {
  if (limits === undefined || value === null) return null;
  if (state === "critical") {
    if (limits.criticalMin !== undefined && value < limits.criticalMin) return { severity: "critical", text: `critical minimum ${formatNumber(limits.criticalMin)}` };
    if (limits.criticalMax !== undefined && value > limits.criticalMax) return { severity: "critical", text: `critical maximum ${formatNumber(limits.criticalMax)}` };
  }
  if (state === "warning") {
    if (limits.min !== undefined && value < limits.min) return { severity: "warning", text: `minimum ${formatNumber(limits.min)}` };
    if (limits.max !== undefined && value > limits.max) return { severity: "warning", text: `maximum ${formatNumber(limits.max)}` };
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

export const formatNumber = (value: number): string => String(Number(value.toFixed(4)));

export const formatValue = (value: number, unit: string): string => (unit.trim() === "" ? formatNumber(value) : `${formatNumber(value)} ${unit.trim()}`);
