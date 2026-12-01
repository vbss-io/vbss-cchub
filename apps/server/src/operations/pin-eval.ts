import type { ResolvedValue } from "./dashboard-series.js";
import { formatMetricValue } from "./metric-format.js";
import type { MetricReading } from "./metric-reading.js";
import { crossedLimit, stateOf, type CrossedLimit } from "./pin-limits.js";
import type { KeyMetricRef, PinState, PinWatch } from "./types.js";

export interface PinWatchView {
  changePct: number;
  direction: PinWatch["direction"];
  minBase: number | null;
  pct: number | null;
  breached: boolean;
}

export interface PinEvaluation {
  state: PinState;
  crossed: CrossedLimit | null;
  watch: PinWatchView | null;
  cannotEvaluate: string | null;
}

const RANK: Readonly<Record<PinState, number>> = { unknown: 0, ok: 1, warning: 2, critical: 3 };

const worse = (a: PinState, b: PinState): PinState => (RANK[b] > RANK[a] ? b : a);

function watchOf(watch: PinWatch | undefined, reading: MetricReading): PinWatchView | null {
  if (watch === undefined) return null;
  const view: PinWatchView = { changePct: watch.changePct, direction: watch.direction, minBase: watch.minBase ?? null, pct: null, breached: false };
  if (reading.value === null || reading.partial || reading.previous === null || reading.delta.kind !== "change" || reading.delta.pct === null) return view;
  if (watch.minBase !== undefined && reading.previous.value < watch.minBase) return view;
  const pct = reading.delta.pct;
  const hit = watch.direction === "down" ? pct <= -watch.changePct : watch.direction === "up" ? pct >= watch.changePct : Math.abs(pct) >= watch.changePct;
  return { ...view, pct, breached: hit };
}

export function watchText(view: PinWatchView): string {
  const pct = view.pct === null ? "" : `${view.pct > 0 ? "+" : ""}${Math.round(view.pct * 10) / 10}%`;
  const kind = view.direction === "any" ? "a change" : view.direction === "down" ? "a drop" : "a rise";
  return `${pct} against the previous complete period (${kind} of ${view.changePct}% or more is watched)`;
}

function againstOther(ref: KeyMetricRef, reading: MetricReading, unit: string, other: ResolvedValue | null): { state: PinState; crossed: CrossedLimit | null; problem: string | null } {
  const selector = ref.limits?.maxMetric;
  if (selector === undefined || reading.value === null) return { state: "ok", crossed: null, problem: null };
  const name = `${selector.sourceId}/${selector.metric}`;
  if (other === null || other.state !== "ok" || other.value === null) return { state: "ok", crossed: null, problem: `cannot evaluate: no value is known for ${name}` };
  if (other.unit !== unit) return { state: "ok", crossed: null, problem: `cannot evaluate: ${name} is in ${other.unit ?? "another unit"}, not ${unit || "the unit of this pin"}` };
  if (reading.value <= other.value) return { state: "ok", crossed: null, problem: null };
  return { state: "warning", crossed: { severity: "warning", text: `above ${selector.metric} of ${formatMetricValue(other.value, unit)}` }, problem: null };
}

export function evaluatePinReading(ref: KeyMetricRef, reading: MetricReading, unit: string, other: ResolvedValue | null = null): PinEvaluation {
  const numeric = stateOf(ref.limits, reading.value);
  const compared = againstOther(ref, reading, unit, other);
  const watch = watchOf(ref.watch, reading);
  const watched: PinState = watch?.breached === true ? "warning" : "ok";
  const state = reading.value === null ? "unknown" : worse(worse(numeric, compared.state), watched);
  const fixed = crossedLimit(ref.limits, reading.value, numeric, unit);
  const crossed = numeric === "critical" ? fixed : (fixed ?? compared.crossed ?? (watch?.breached === true ? { severity: "warning" as const, text: watchText(watch) } : null));
  return { state, crossed: state === "ok" || state === "unknown" ? null : crossed, watch, cannotEvaluate: compared.problem };
}
