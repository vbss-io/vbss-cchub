import { NotFoundError } from "../delegation-launch.js";
import { OUTPUT_CAP_CHARS } from "./agent-output.js";
import { listNextRuns } from "./chain-runner.js";
import { listDecisions } from "./decision-store.js";
import { listNotifications } from "./hub-actions.js";
import { projectGaps, projectsOverview } from "./overview.js";
import { pinReadings, type PinReading } from "./project-brief.js";
import { getAgent, listAgents, listReports, listSources } from "./store.js";
import { permissionsOf } from "./validation.js";

export const BRIEFING_CRITICAL_MAX = 20;
export const BRIEFING_BODY_CUT = 600;
export const BRIEFING_DECISIONS_MAX = 20;
export const BRIEFING_REPORT_BODY_MAX = 12_000;
export const BRIEFING_NEXT_RUNS = 5;
const REPORT_BODY_MIN = 500;
const SLACK_CHARS = 2_000;

const dayStart = (year: number, month: number, day: number): number | null => {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
};

const YEAR_FIRST = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/;
const YEAR_LAST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

export function parseDueDay(due: string | null | undefined): number | null {
  const text = (due ?? "").trim();
  const first = YEAR_FIRST.exec(text);
  if (first !== null) return dayStart(Number(first[1]), Number(first[2]), Number(first[3]));
  const last = YEAR_LAST.exec(text);
  if (last === null) return null;
  const a = Number(last[1]);
  const b = Number(last[2]);
  const year = Number(last[3]);
  if (a > 12 && b <= 12) return dayStart(year, b, a);
  if (b > 12 && a <= 12) return dayStart(year, a, b);
  return a === b ? dayStart(year, a, b) : null;
}

const todayStart = (now: number): number => {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}...` : text);

export interface BriefingDecision {
  id: string;
  question: string;
  options: string[];
  projects: string[];
  due: string | null;
  raisedCount: number;
  overdue: boolean;
}

export interface BriefingReport {
  reportId: string;
  agentId: string;
  agentName: string;
  title: string;
  createdAt: number;
  period: { from: string | null; to: string | null };
  summary: string | null;
  body: string;
  bodyTruncated: boolean;
}

export interface BriefingProject {
  id: string;
  name: string;
  slug: string;
  pins: number;
  keyMetrics: PinReading[];
}

export interface Briefing {
  generatedAt: number;
  counts: { criticalAlerts: number; openDecisions: number; overdueDecisions: number };
  critical: { id: string; title: string; body: string; agentName: string; createdAt: number }[];
  decisions: BriefingDecision[];
  reports: BriefingReport[];
  projects: BriefingProject[];
  nextRuns: { kind: string; name: string; nextFireAt: number }[];
  sourcesNeedingAttention: { id: string; sourceId: string; name: string; reason: string }[];
  note: string | null;
}

function openDecisions(now: number, projectNames: ReadonlyMap<string, string>): BriefingDecision[] {
  const startOfToday = todayStart(now);
  const rows = [...listDecisions({ status: "open", now }), ...listDecisions({ status: "acknowledged", now })].map((item) => {
    const due = parseDueDay(item.due);
    return {
      due,
      createdAt: item.createdAt,
      row: { id: item.id, question: item.question, options: item.options, projects: item.projects.map((id) => projectNames.get(id) ?? id), due: item.due, raisedCount: item.raisedCount, overdue: due !== null && due < startOfToday },
    };
  });
  return rows
    .sort((a, b) => (a.row.overdue === b.row.overdue ? (a.due ?? Number.MAX_SAFE_INTEGER) - (b.due ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt : a.row.overdue ? -1 : 1))
    .map((entry) => entry.row);
}

function reportOf(agentId: string, bodyMax: number): BriefingReport | null {
  const agent = getAgent(agentId);
  const report = listReports({ agentId, limit: 1 })[0];
  if (!agent || !report) return null;
  const bodyTruncated = report.body.length > bodyMax;
  return {
    reportId: report.id,
    agentId,
    agentName: agent.name,
    title: report.title,
    createdAt: report.createdAt,
    period: { from: report.periodFrom, to: report.periodTo },
    summary: report.structured?.summary ?? null,
    body: bodyTruncated ? `${report.body.slice(0, bodyMax)}\n\n[Report cut at ${bodyMax} characters. Fetch the rest with ops_get { what: "reports", id: "${report.id}" }.]` : report.body,
    bodyTruncated,
  };
}

const synthesizerIds = (): string[] =>
  listAgents()
    .filter((agent) => {
      const permissions = permissionsOf(agent.config);
      return permissions.level === "hub-actions" || permissions.consults.length > 0;
    })
    .map((agent) => agent.id);

function reportsFor(agentId: string | null, bodyMax: number): BriefingReport[] {
  if (agentId !== null) {
    if (!getAgent(agentId)) throw new NotFoundError("agent not found");
    const single = reportOf(agentId, bodyMax);
    return single === null ? [] : [single];
  }
  return synthesizerIds()
    .flatMap((id) => reportOf(id, bodyMax) ?? [])
    .sort((a, b) => b.createdAt - a.createdAt);
}

const sizeOf = (value: unknown): number => JSON.stringify(value).length;

export function buildBriefing(options: { agentId?: string | null; now?: number } = {}): Briefing {
  const now = options.now ?? Date.now();
  const agentId = options.agentId ?? null;
  const critical = listNotifications({ unread: true, severity: "critical", limit: BRIEFING_CRITICAL_MAX });
  const overviews = projectsOverview(now);
  const decisions = openDecisions(now, new Map(overviews.map((overview) => [overview.project.id, overview.project.name])));
  const names = new Map(listSources().map((source) => [source.id, source.name]));
  const base = {
    generatedAt: now,
    counts: { criticalAlerts: critical.length, openDecisions: decisions.length, overdueDecisions: decisions.filter((item) => item.overdue).length },
    critical: critical.map((item) => ({ id: item.id, title: item.title, body: cut(item.body, BRIEFING_BODY_CUT), agentName: getAgent(item.agentId)?.name ?? item.agentId, createdAt: item.createdAt })),
    decisions: decisions.slice(0, BRIEFING_DECISIONS_MAX),
    projects: overviews.map((overview) => ({ id: overview.project.id, name: overview.project.name, slug: overview.project.slug, pins: overview.project.keyMetrics.length, keyMetrics: pinReadings(overview.pinned, names) })),
    nextRuns: listNextRuns(BRIEFING_NEXT_RUNS).map((run) => ({ kind: run.kind, name: run.kind === "agent" ? run.agentName : run.chainName, nextFireAt: run.nextFireAt })),
    sourcesNeedingAttention: projectGaps(now).missingSources.map((entry) => ({ id: entry.id, sourceId: entry.id, name: entry.name, reason: entry.reason })),
  };
  const full = reportsFor(agentId, BRIEFING_REPORT_BODY_MAX);
  const free = OUTPUT_CAP_CHARS - sizeOf({ ...base, reports: full.map((report) => ({ ...report, body: "" })), note: null }) - SLACK_CHARS;
  const share = Math.min(BRIEFING_REPORT_BODY_MAX, Math.max(Math.floor(free / Math.max(full.length, 1)), REPORT_BODY_MIN));
  const reports = share < BRIEFING_REPORT_BODY_MAX ? reportsFor(agentId, share) : full;
  const note = share < BRIEFING_REPORT_BODY_MAX ? `Report bodies were cut to ${share} characters each to fit the tool output limit; fetch a full report with ops_get.` : null;
  return { ...base, reports, note };
}
