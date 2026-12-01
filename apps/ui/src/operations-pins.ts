import type { OpsDashSelectorRef, OpsGoalDirection, OpsKeyMetricRef, OpsOverviewMetric, OpsPinGoal, OpsPinLimits, OpsPinState, OpsPinWatch, OpsPinnedMetric } from "./operations-types";

export const PIN_LIMIT = 12;

export const HOME_PIN_LIMIT = 6;

export const PIN_LABEL_MAX = 40;

export const MAPPING_DIMENSIONS: readonly string[] = ["project"];

const substantive = (dimensions: Record<string, string>): [string, string][] =>
  Object.entries(dimensions)
    .filter(([key]) => !MAPPING_DIMENSIONS.includes(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const sameEntries = (a: readonly [string, string][], b: readonly [string, string][]): boolean => a.length === b.length && a.every(([key, value], index) => b[index]?.[0] === key && b[index]?.[1] === value);

export function refCovers(ref: OpsKeyMetricRef, metric: OpsOverviewMetric): boolean {
  if (ref.sourceId !== metric.sourceId || ref.metric !== metric.metric) return false;
  const wanted = substantive(ref.dimensions ?? {});
  const have = substantive(metric.dimensions);
  if (ref.aggregate !== "sum") return sameEntries(wanted, have);
  return have.length === wanted.length + 1 && have.some(([key]) => key === ref.by) && sameEntries(wanted, have.filter(([key]) => key !== ref.by));
}

export const isPinned = (refs: readonly OpsKeyMetricRef[], metric: OpsOverviewMetric): boolean => refs.some((ref) => refCovers(ref, metric));

export const onHome = (ref: OpsKeyMetricRef): boolean => ref.showOnHome !== false;

export interface PinCounts {
  total: number;
  home: number;
}

export const pinCounts = (refs: readonly OpsKeyMetricRef[]): PinCounts => ({ total: refs.length, home: refs.filter(onHome).length });

export const homeIsFull = (refs: readonly OpsKeyMetricRef[]): boolean => pinCounts(refs).home >= HOME_PIN_LIMIT;

export const counterText = (refs: readonly OpsKeyMetricRef[]): string => {
  const counts = pinCounts(refs);
  return `${counts.total} of ${PIN_LIMIT} pins, ${counts.home} of ${HOME_PIN_LIMIT} on Home`;
};

export function togglePin(refs: readonly OpsKeyMetricRef[], metric: OpsOverviewMetric): OpsKeyMetricRef[] {
  if (isPinned(refs, metric)) return refs.filter((ref) => !refCovers(ref, metric));
  const own = Object.fromEntries(substantive(metric.dimensions));
  const dimensions = Object.keys(own).length === 0 ? {} : { dimensions: own };
  const watch = homeIsFull(refs) ? { showOnHome: false } : {};
  return [...refs, { sourceId: metric.sourceId, metric: metric.metric, ...dimensions, ...watch }];
}

export function swapPins(refs: readonly OpsKeyMetricRef[], from: number, to: number): OpsKeyMetricRef[] {
  if (from === to || from < 0 || to < 0 || from >= refs.length || to >= refs.length) return [...refs];
  const next = [...refs];
  const held = next[from] as OpsKeyMetricRef;
  next[from] = next[to] as OpsKeyMetricRef;
  next[to] = held;
  return next;
}

export const replacePin = (refs: readonly OpsKeyMetricRef[], index: number, ref: OpsKeyMetricRef): OpsKeyMetricRef[] => refs.map((current, at) => (at === index ? ref : current));

export const PIN_STATE_WORD: Readonly<Record<OpsPinState, string>> = {
  ok: "Within limits",
  warning: "Warning",
  critical: "Critical",
  unknown: "Unknown",
};

const PIN_STATES: readonly OpsPinState[] = ["ok", "warning", "critical", "unknown"];

export const pinStateOf = (pin: Pick<OpsPinnedMetric, "state">): OpsPinState | null => (pin.state !== undefined && PIN_STATES.includes(pin.state) ? pin.state : null);

export const hasLimits = (limits: OpsPinLimits | null | undefined): boolean => limits !== null && limits !== undefined && Object.values(limits).some((value) => typeof value === "number");

export function pinStateShown(pin: OpsPinnedMetric): OpsPinState | null {
  const state = pinStateOf(pin);
  if (state === null) return null;
  return state === "warning" || state === "critical" || hasLimits(pin.limits ?? pin.ref.limits) ? state : null;
}

export interface PinForm {
  goalValue: string;
  goalDirection: OpsGoalDirection;
  goalBy: string;
  min: string;
  max: string;
  criticalMin: string;
  criticalMax: string;
  watchPct: string;
  watchDirection: OpsPinWatch["direction"];
  watchMinBase: string;
  compareSource: string;
  compareMetric: string;
  showOnHome: boolean;
}

export const WATCH_PCT_MAX = 1000;

const text = (value: number | undefined): string => (value === undefined ? "" : String(value));

export const pinFormOf = (ref: OpsKeyMetricRef): PinForm => ({
  goalValue: text(ref.goal?.value),
  goalDirection: ref.goal?.direction ?? "at-least",
  goalBy: ref.goal?.by ?? "",
  min: text(ref.limits?.min),
  max: text(ref.limits?.max),
  criticalMin: text(ref.limits?.criticalMin),
  criticalMax: text(ref.limits?.criticalMax),
  watchPct: text(ref.watch?.changePct),
  watchDirection: ref.watch?.direction ?? "down",
  watchMinBase: text(ref.watch?.minBase),
  compareSource: ref.limits?.maxMetric?.sourceId ?? "",
  compareMetric: ref.limits?.maxMetric?.metric ?? "",
  showOnHome: onHome(ref),
});

const NUMBER = /^-?\d+(\.\d+)?$/;

export const parseNumber = (raw: string): number | null => (NUMBER.test(raw.trim()) && Number.isFinite(Number(raw.trim())) ? Number(raw.trim()) : null);

export function isIsoDate(value: string): boolean {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (found === null) return false;
  const date = new Date(Date.UTC(Number(found[1]), Number(found[2]) - 1, Number(found[3])));
  return date.getUTCFullYear() === Number(found[1]) && date.getUTCMonth() === Number(found[2]) - 1 && date.getUTCDate() === Number(found[3]);
}

const LIMIT_FIELDS: readonly { key: "criticalMin" | "min" | "max" | "criticalMax"; label: string }[] = [
  { key: "criticalMin", label: "Critical below" },
  { key: "min", label: "Warn below" },
  { key: "max", label: "Warn above" },
  { key: "criticalMax", label: "Critical above" },
];

export function limitsFrom(form: PinForm): OpsPinLimits | string {
  const limits: OpsPinLimits = {};
  for (const { key, label } of LIMIT_FIELDS) {
    const raw = form[key];
    if (raw.trim() === "") continue;
    const value = parseNumber(raw);
    if (value === null) return `${label} must be a number.`;
    limits[key] = value;
  }
  const given = LIMIT_FIELDS.filter(({ key }) => limits[key] !== undefined);
  for (let at = 1; at < given.length; at += 1) {
    const before = given[at - 1] as (typeof given)[number];
    const after = given[at] as (typeof given)[number];
    if ((limits[before.key] as number) > (limits[after.key] as number)) return `${before.label} cannot be above ${after.label.charAt(0).toLowerCase()}${after.label.slice(1)}.`;
  }
  return limits;
}

export function goalFrom(form: PinForm): OpsPinGoal | null | string {
  const raw = form.goalValue.trim();
  const by = form.goalBy.trim();
  if (raw === "") return by === "" ? null : "Give the goal value, or clear the date.";
  const value = parseNumber(raw);
  if (value === null) return "The goal must be a number.";
  if (by !== "" && !isIsoDate(by)) return "The goal date must be a real date as YYYY-MM-DD.";
  return { value, direction: form.goalDirection, ...(by === "" ? {} : { by }) };
}

export function watchFrom(form: PinForm): OpsPinWatch | null | string {
  const raw = form.watchPct.trim();
  if (raw === "") return form.watchMinBase.trim() === "" ? null : "Give the percent change to watch, or clear the base.";
  const changePct = parseNumber(raw);
  if (changePct === null || changePct <= 0 || changePct > WATCH_PCT_MAX) return `The change to watch must be a number above 0 and at most ${WATCH_PCT_MAX}.`;
  const base = form.watchMinBase.trim();
  if (base === "") return { changePct, direction: form.watchDirection };
  const minBase = parseNumber(base);
  return minBase === null ? "The minimum base must be a number." : { changePct, direction: form.watchDirection, minBase };
}

export function compareFrom(form: PinForm, current: OpsDashSelectorRef | undefined): OpsDashSelectorRef | null | string {
  const source = form.compareSource.trim();
  const metric = form.compareMetric.trim();
  if (source === "" && metric === "") return null;
  if (source === "" || metric === "") return "Pick both the source and the number to compare with.";
  return current !== undefined && current.sourceId === source && current.metric === metric ? current : { sourceId: source, metric };
}

export function applyPinForm(ref: OpsKeyMetricRef, form: PinForm, others: readonly OpsKeyMetricRef[]): OpsKeyMetricRef | string {
  const limits = limitsFrom(form);
  if (typeof limits === "string") return limits;
  const goal = goalFrom(form);
  if (typeof goal === "string") return goal;
  if (form.showOnHome && !onHome(ref) && others.filter(onHome).length >= HOME_PIN_LIMIT) return `Home shows at most ${HOME_PIN_LIMIT} pins. Turn another one off first.`;
  const watch = watchFrom(form);
  if (typeof watch === "string") return watch;
  const compare = compareFrom(form, ref.limits?.maxMetric);
  if (typeof compare === "string") return compare;
  if (compare !== null && limits.max !== undefined) return "Use either Warn above or a comparison with another number, not both.";
  const { limits: _limits, goal: _goal, watch: _watch, showOnHome: _show, ...rest } = ref;
  const kept = compare === null ? limits : { ...limits, maxMetric: compare };
  return { ...rest, ...(watch === null ? {} : { watch }), ...(Object.keys(kept).length > 0 ? { limits: kept } : {}), ...(goal === null ? {} : { goal }), ...(form.showOnHome ? {} : { showOnHome: false }) };
}

export function movePin(refs: readonly OpsKeyMetricRef[], index: number, offset: -1 | 1): OpsKeyMetricRef[] {
  const target = index + offset;
  if (index < 0 || index >= refs.length || target < 0 || target >= refs.length) return [...refs];
  const next = [...refs];
  const [moved] = next.splice(index, 1) as [OpsKeyMetricRef];
  next.splice(target, 0, moved);
  return next;
}

export function renamePin(refs: readonly OpsKeyMetricRef[], index: number, label: string): OpsKeyMetricRef[] {
  const text = label.trim().slice(0, PIN_LABEL_MAX);
  return refs.map((ref, at) => {
    if (at !== index) return ref;
    const { label: _previous, ...rest } = ref;
    return text === "" ? rest : { ...rest, label: text };
  });
}
