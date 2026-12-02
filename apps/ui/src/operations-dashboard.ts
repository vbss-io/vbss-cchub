import { formatMetricValue, isCurrencyCode, UNKNOWN } from "./operations-format";

export type DashFormat = "number" | "currency" | "percent" | "duration" | "bytes";

export interface DashSelector {
  sourceId: string;
  metric: string;
  projectId?: string | null;
  where?: Record<string, string>;
  aggregate?: "sum" | "avg" | "min" | "max";
  format?: DashFormat;
}

export interface DashAllocationLineDef {
  label: string;
  metric: DashSelector;
  carry?: boolean;
}

export type DashWidgetDef =
  | { type: "kpi"; label: string; metric: DashSelector; note?: string }
  | { type: "table"; title?: string; rows: { label: string; metric: DashSelector; breakdownBy?: string }[] }
  | { type: "share"; title: string; metric: DashSelector; by: "project" | { dimension: string }; top?: number }
  | { type: "trend"; title: string; metric: DashSelector }
  | { type: "needs"; title?: string; scope?: "all" | "project" }
  | { type: "text"; title?: string; markdown: string }
  | { type: "allocation"; title: string; direct?: DashAllocationLineDef[]; shared?: (DashAllocationLineDef & { by: DashSelector | "equal" })[]; general?: DashAllocationLineDef[]; projects?: string[]; rates?: Record<string, number>; currency?: string };

export interface DashSectionDef {
  title: string;
  note?: string;
  columns?: 1 | 2 | 3 | 4;
  widgets: DashWidgetDef[];
}

export interface DashPageDef {
  id: string;
  title: string;
  projectId?: string | null;
  sections: DashSectionDef[];
}

export interface DashLayout {
  version: 1;
  pages: DashPageDef[];
}

export interface DashWarning {
  path: string;
  reason: string;
}

export interface DashVersion {
  id: string;
  savedAt: number;
  note: string | null;
  custom: boolean;
}

export interface DashProposal {
  id: string;
  createdAt: number;
  agentId: string | null;
  agentName: string | null;
  note: string | null;
  warnings: DashWarning[];
  pages: number;
}

export interface DashView {
  layout: DashLayout;
  source: "default" | "custom";
  updatedAt: number | null;
  versions: DashVersion[];
  proposals: DashProposal[];
  warnings: DashWarning[];
}

export interface DashPeriod {
  from: string;
  to: string;
  partial: boolean;
  granularity: string;
  label: string;
}

export interface DashChange {
  kind: "change" | "from_zero" | "no_change" | "unknown";
  pct: number | null;
  abs: number | null;
  comparable: boolean;
  partial: boolean;
  reason: string | null;
}

export type DashBetter = "up" | "down" | "neutral";

export interface DashCurrent {
  value: number | null;
  period: DashPeriod;
  elapsedPct: number | null;
}

export interface DashValue {
  state: "ok" | "no-series" | "no-data";
  sourceId: string;
  metric: string;
  sourceName: string | null;
  value: number | null;
  unit: string | null;
  format: DashFormat;
  period: DashPeriod | null;
  previous: { value: number; period: DashPeriod } | null;
  change: DashChange | null;
  current?: DashCurrent | null;
  better?: DashBetter;
  matched: number;
  withoutData?: number;
  coverage?: { used: number; total: number } | null;
  stale: { ageDays: number } | null;
  note: string | null;
}

export interface DashBreakdown {
  dimension: string;
  items: { value: string; amount: number; share: number | null }[];
  more: number;
}

export interface DashShare {
  state: "ok" | "no-series" | "no-data";
  sourceId: string;
  metric: string;
  sourceName: string | null;
  unit: string | null;
  period: DashPeriod | null;
  total: number | null;
  rows: { key: string; label: string; value: number; pct: number | null }[];
  current?: DashCurrent | null;
  more: number;
  zero?: number;
  omitted: number;
  stale: { ageDays: number } | null;
  note: string | null;
}

export interface DashTrend extends DashValue {
  points: { from: string; to: string; value: number; partial: boolean }[];
}

export interface DashNeedTarget {
  area: "needs" | "projects";
  kind: "alert" | "decision" | "project";
  id: string;
}

export interface DashNeedItem {
  kind: "alert" | "breach" | "result" | "decision" | "follow-up";
  id: string;
  title: string;
  detail: string | null;
  severity: "info" | "warning" | "critical";
  overdue: boolean;
  notificationId?: string | null;
  read?: boolean;
  action: { label: string; target: DashNeedTarget };
  link: DashNeedTarget;
}

export interface DashNeeds {
  items: DashNeedItem[];
  total: number;
  more: number;
}

export interface DashTable {
  rows: { value: DashValue; breakdown: DashBreakdown | null }[];
}

export type DashAllocationStatus = "ok" | "no-series" | "no-data" | "otherPeriod" | "otherCurrency";

export interface DashAllocationLine {
  kind: "direct" | "shared" | "general";
  label: string;
  status: DashAllocationStatus;
  total: number | null;
  unit: string | null;
  period: DashPeriod | null;
  rule: string;
  projects: number | null;
  driver: string | null;
  fallback: boolean;
  note?: string | null;
  carry?: boolean;
  last?: { total: number; period: DashPeriod | null } | null;
  converted?: { fromUnit: string; fromTotal: number; rate: number } | null;
}

export interface DashAllocationRow {
  projectId: string | null;
  name: string;
  direct: number;
  shared: number;
  total: number;
  pctOfSplit: number | null;
}

export interface DashAllocation {
  state: "ok" | "no-series" | "no-data";
  unit: string | null;
  format: DashFormat;
  period: DashPeriod | null;
  rows: DashAllocationRow[];
  more: number;
  totals: { direct: number; shared: number; split: number; general: number; grand: number };
  lines: DashAllocationLine[];
  notes: string[];
  converted?: boolean;
}

export type DashResolved = DashValue | DashShare | DashTrend | DashNeeds | DashTable | DashAllocation | null;

export type DashRenderedWidget = DashWidgetDef & { resolved: DashResolved };

export interface DashRenderedPage {
  id: string;
  title: string;
  projectId?: string | null;
  sections: (Omit<DashSectionDef, "widgets"> & { widgets: DashRenderedWidget[] })[];
}

export interface DashPageSummary {
  id: string;
  title: string;
  projectId: string | null;
  needs: number;
}

export interface DashFreshnessSource {
  id: string;
  name: string;
  collectedAt: number | null;
  status: "ok" | "unchanged" | "failed" | null;
}

export interface DashFreshness {
  period: { label: string | null; current: string | null };
  sources: DashFreshnessSource[];
  newest: number | null;
  oldest: number | null;
  lastAgentRunAt: number | null;
  nextAgentRunAt: number | null;
}

export interface DashRender {
  page: DashRenderedPage;
  pages: DashPageSummary[];
  source: "default" | "custom" | "proposal";
  proposalId: string | null;
  updatedAt: number | null;
  collectedAt: number | null;
  generatedAt: number;
  freshness?: DashFreshness;
}

export const NO_DATA_TEXT = "no data collected";

export function missingText(value: Pick<DashValue, "sourceId" | "metric" | "sourceName" | "state" | "note">): string {
  const where = `${value.sourceName ?? value.sourceId} / ${value.metric}`;
  if (value.note !== null) return `${NO_DATA_TEXT}: ${where} (${value.note})`;
  return `${NO_DATA_TEXT}: ${where}`;
}

const KEPT_UNITS: ReadonlySet<string> = new Set(["%", "percent", "pct", "ratio", "bytes", "byte", "b", "ms", "s", "sec", "seconds", "min", "minutes", "h", "hours", "days"]);

export function dashNumber(value: number | null, unit: string | null): string {
  if (value === null) return UNKNOWN;
  const text = (unit ?? "").trim();
  return formatMetricValue(value, KEPT_UNITS.has(text.toLowerCase()) || isCurrencyCode(text.toUpperCase()) ? text : "");
}

export function valueText(value: DashValue): string {
  return dashNumber(value.value, value.unit);
}

export function coverageText(value: { coverage?: { used: number; total: number } | null }): string | null {
  const coverage = value.coverage ?? null;
  return coverage === null || coverage.used >= coverage.total ? null : `${coverage.used} of ${coverage.total} series`;
}

export function periodChip(period: DashPeriod | null): string | null {
  if (period === null) return null;
  return period.partial ? `${period.label}, partial` : period.label;
}

export interface ChangeView {
  text: string;
  direction: "up" | "down" | "flat" | "none";
  tone: "good" | "bad" | "neutral";
  muted: boolean;
  title: string | null;
}

const sign = (value: number): string => (value > 0 ? "+" : "");

function toneOf(direction: ChangeView["direction"], better: DashBetter): ChangeView["tone"] {
  if (better === "neutral" || direction === "flat" || direction === "none") return "neutral";
  return direction === better ? "good" : "bad";
}

export function changeView(change: DashChange | null, unit: string | null, better: DashBetter = "up"): ChangeView {
  if (change === null) return { text: "", direction: "none", tone: "neutral", muted: true, title: null };
  if (!change.comparable) return { text: "no comparison", direction: "none", tone: "neutral", muted: true, title: change.reason };
  const muted = change.partial;
  const title = change.partial ? "The latest period is not complete, so this change is partial." : null;
  const view = (text: string, direction: ChangeView["direction"]): ChangeView => ({ text, direction, tone: toneOf(direction, better), muted, title });
  if (change.kind === "no_change") return view("no change", "flat");
  if (change.kind === "from_zero") return { text: "was 0", direction: (change.abs ?? 0) >= 0 ? "up" : "down", tone: "neutral", muted: true, title: `From zero by ${sign(change.abs ?? 0)}${dashNumber(change.abs ?? 0, unit)}` };
  if (change.kind === "change" && change.pct !== null) {
    const pct = Math.round(change.pct * 10) / 10;
    return view(`${sign(pct)}${pct}%`, pct > 0 ? "up" : pct < 0 ? "down" : "flat");
  }
  return { text: "no comparison", direction: "none", tone: "neutral", muted: true, title: change.reason };
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function soFarText(current: DashCurrent | null | undefined, unit: string | null): string | null {
  if (current === null || current === undefined) return null;
  const month = MONTH_NAMES[Number(current.period.from.slice(5, 7)) - 1];
  const name = current.period.granularity === "month" && month !== undefined ? month : current.period.label;
  const elapsed = current.elapsedPct === null ? "" : ` (${current.elapsedPct}% of the ${current.period.granularity})`;
  return current.value === null ? `${name} so far${elapsed}` : `${name} so far: ${dashNumber(current.value, unit)}${elapsed}`;
}

export const staleText = (stale: { ageDays: number } | null): string | null => (stale === null ? null : `Last data is ${stale.ageDays} days old`);

export function trendPath(points: readonly { value: number }[], width: number, height: number, pad = 2): string {
  if (points.length === 0) return "";
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const step = points.length === 1 ? 0 : (width - pad * 2) / (points.length - 1);
  return points
    .map((point, index) => {
      const x = pad + index * step;
      const y = span === 0 ? height / 2 : height - pad - ((point.value - low) / span) * (height - pad * 2);
      return `${index === 0 ? "M" : "L"}${Math.round(x * 100) / 100} ${Math.round(y * 100) / 100}`;
    })
    .join(" ");
}

export function agoText(timestamp: number | null, now: number): string {
  if (timestamp === null) return "never";
  const minutes = Math.max(Math.floor((now - timestamp) / 60_000), 0);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

export const pageIdAfterChange = (pages: readonly DashPageSummary[], current: string | null): string | null => (current !== null && pages.some((page) => page.id === current) ? current : (pages[0]?.id ?? null));

export const layoutText = (layout: DashLayout): string => JSON.stringify(layout, null, 2);

export function parseLayoutText(text: string): { layout: unknown } | { error: string } {
  try {
    return { layout: JSON.parse(text) as unknown };
  } catch (err) {
    return { error: `The text is not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export const STALE_SOURCE_HOURS = 36;

const HOUR_MS = 3_600_000;

export function dateTimeText(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(timestamp);
}

export interface FreshnessView {
  numbers: string;
  collected: string | null;
  stale: { text: string; title: string } | null;
  assistants: string;
}

export function freshnessView(freshness: DashFreshness, now: number): FreshnessView {
  const { label, current } = freshness.period;
  const numbers = label === null ? "Numbers: none on this page" : `Numbers: ${label}${current === null ? "" : ` · ${current} so far where shown`}`;
  const old = freshness.sources.filter((source) => source.collectedAt === null || now - source.collectedAt > STALE_SOURCE_HOURS * HOUR_MS);
  const stale =
    old.length === 0
      ? null
      : {
          text: `${old.length} ${old.length === 1 ? "source" : "sources"} older than ${STALE_SOURCE_HOURS} h`,
          title: old.map((source) => `${source.name}: ${source.collectedAt === null ? "never collected" : dateTimeText(source.collectedAt)}`).join("\n"),
        };
  const last = freshness.lastAgentRunAt === null ? "last run: none yet" : `last run ${dateTimeText(freshness.lastAgentRunAt)}, ${agoText(freshness.lastAgentRunAt, now)}`;
  const next = freshness.nextAgentRunAt === null ? "none scheduled" : `next ${dateTimeText(freshness.nextAgentRunAt)}`;
  return {
    numbers,
    collected: freshness.newest === null ? null : `${dateTimeText(freshness.newest)} (${agoText(freshness.newest, now)})`,
    stale,
    assistants: `Assistants: ${last} · ${next}`,
  };
}

export const allocationAmount = (value: number | null, unit: string | null): string => dashNumber(value, unit);

function rateText(rate: number): string {
  const text = String(rate);
  const decimals = text.includes(".") ? (text.split(".")[1] ?? "").length : 0;
  return rate.toFixed(Math.min(Math.max(decimals, 2), 6));
}

export function allocationSentence(line: DashAllocationLine, periodLabel: string | null = null): string {
  const note = line.note === undefined || line.note === null ? "" : `; ${line.note}`;
  if (line.status === "no-series" || line.status === "no-data") return `${line.label}: ${NO_DATA_TEXT}${note}`;
  if (line.status === "otherPeriod") {
    const last = line.last ?? null;
    if (line.carry === true && last !== null) return `${line.label}: no charge in ${periodLabel ?? "this period"}; last was ${dashNumber(last.total, line.unit)} in ${last.period?.label ?? "an earlier period"}`;
    return `${line.label}: not counted, its latest number is for ${line.period?.label ?? "another period"}`;
  }
  if (line.status === "otherCurrency") return `${line.label}: not counted, it is in ${line.unit ?? "another currency"}`;
  const converted = line.converted ?? null;
  if (converted === null) return `${line.label}: ${dashNumber(line.total, line.unit)} ${line.rule}${note}`;
  return `${line.label}: ${dashNumber(line.total, line.unit)}, converted from ${dashNumber(converted.fromTotal, converted.fromUnit)} at ${rateText(converted.rate)} (fixed rate set in this layout); ${line.rule}${note}`;
}
