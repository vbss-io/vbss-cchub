import { NotFoundError } from "../delegation-launch.js";
import { listNextRuns } from "./chain-runner.js";
import { actionViews } from "./decision-action-parse.js";
import { countFollowUpsDue, listDecisions } from "./decision-store.js";
import { listNotifications } from "./hub-actions.js";
import { breachCounts, projectGaps, projectsOverview } from "./overview.js";
import { pinReadings, type PinReading } from "./project-brief.js";
import { getAgent, listAgents, listReports, listSources } from "./store.js";
import type { DecisionActionRun, DecisionActionView } from "./types.js";
import { permissionsOf } from "./validation.js";

export const BRIEFING_CRITICAL_MAX = 20;
export const BRIEFING_BODY_CUT = 600;
export const BRIEFING_DECISIONS_MAX = 20;
export const BRIEFING_REPORT_BODY_MAX = 12_000;
export const BRIEFING_NEXT_RUNS = 5;
export const BRIEFING_CAP_CHARS = 42_000;
export const BRIEFING_BODY_FLOOR = 1_500;
export const BRIEFING_SOURCES_MAX = 10;
export const BRIEFING_FOLLOW_UPS_MAX = 10;
const SUMMARY_CUT = 2_000;
const QUESTION_CUT = 500;
const OPTION_CUT = 120;
const OPTIONS_MAX = 8;
const NAME_CUT = 100;
export const MONITOR_NAME = "Monitor";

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
  actions: DecisionActionView[];
  actionRun: DecisionActionRun | null;
}

export interface BriefingFollowUp {
  id: string;
  question: string;
  chosenOption: string | null;
  resolution: string | null;
  resolvedAt: number;
  followUpAt: number;
  projects: string[];
  actions: DecisionActionView[];
  actionRun: DecisionActionRun | null;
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

export interface BriefingCut {
  what: string;
  shown: number;
  total: number;
  fetch: string;
}

export interface Briefing {
  generatedAt: number;
  counts: { criticalAlerts: number; openDecisions: number; overdueDecisions: number; followUpsDue: number; breaches: { warning: number; critical: number } };
  critical: { id: string; title: string; body: string; agentName: string; createdAt: number }[];
  decisions: BriefingDecision[];
  followUps: BriefingFollowUp[];
  reports: BriefingReport[];
  projects: BriefingProject[];
  projectsTotal: number;
  projectsNextCursor: string | null;
  nextRuns: { kind: string; name: string; nextFireAt: number }[];
  sourcesNeedingAttention: { id: string; sourceId: string; name: string; reason: string }[];
  truncated: BriefingCut[];
  note: string | null;
}

function openDecisions(now: number, projectNames: ReadonlyMap<string, string>): BriefingDecision[] {
  const startOfToday = todayStart(now);
  const rows = [...listDecisions({ status: "open", now }), ...listDecisions({ status: "acknowledged", now })].map((item) => {
    const due = parseDueDay(item.due);
    return {
      due,
      createdAt: item.createdAt,
      row: {
        id: item.id,
        question: cut(item.question, QUESTION_CUT),
        options: item.options.slice(0, OPTIONS_MAX).map((option) => cut(option, OPTION_CUT)),
        projects: item.projects.slice(0, 5).map((id) => cut(projectNames.get(id) ?? id, NAME_CUT)),
        due: item.due,
        raisedCount: item.raisedCount,
        overdue: due !== null && due < startOfToday,
        actions: actionViews(item.actions, item.question),
        actionRun: item.actionRun,
      },
    };
  });
  return rows
    .sort((a, b) => (a.row.overdue === b.row.overdue ? (a.due ?? Number.MAX_SAFE_INTEGER) - (b.due ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt : a.row.overdue ? -1 : 1))
    .map((entry) => entry.row);
}

function followUpsDue(now: number, projectNames: ReadonlyMap<string, string>): BriefingFollowUp[] {
  return listDecisions({ followUpDue: true, now, limit: BRIEFING_FOLLOW_UPS_MAX }).map((item) => ({
      id: item.id,
      question: cut(item.question, QUESTION_CUT),
      chosenOption: item.chosenOption === null ? null : cut(item.chosenOption, OPTION_CUT),
      resolution: item.resolution === null ? null : cut(item.resolution, QUESTION_CUT),
      resolvedAt: item.resolvedAt ?? item.updatedAt,
      followUpAt: item.followUpAt as number,
      projects: item.projects.slice(0, 5).map((id) => cut(projectNames.get(id) ?? id, NAME_CUT)),
      actions: actionViews(item.actions, item.question),
      actionRun: item.actionRun,
    }));
}

function reportOf(agentId: string, bodyMax: number): BriefingReport | null {
  const agent = getAgent(agentId);
  const report = listReports({ agentId, limit: 1 })[0];
  if (!agent || !report) return null;
  const bodyTruncated = report.body.length > bodyMax;
  return {
    reportId: report.id,
    agentId,
    agentName: cut(agent.name, NAME_CUT),
    title: cut(report.title, 200),
    createdAt: report.createdAt,
    period: { from: report.periodFrom, to: report.periodTo },
    summary: report.structured?.summary === undefined ? null : cut(report.structured.summary, SUMMARY_CUT),
    body: bodyTruncated ? `${report.body.slice(0, bodyMax)}${bodyMax > 0 ? "\n\n" : ""}[Report cut at ${bodyMax} characters. Fetch the rest with ops_get { what: "reports", id: "${report.id}" }.]` : report.body,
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

interface Keep {
  critical: number;
  decisions: number;
  followUps: number;
  projects: number;
  reports: number;
  runs: number;
  sources: number;
}

export function buildBriefing(options: { agentId?: string | null; projectsCursor?: number; now?: number } = {}): Briefing {
  const now = options.now ?? Date.now();
  const agentId = options.agentId ?? null;
  const start = Math.max(options.projectsCursor ?? 0, 0);
  const firstPage = start === 0;
  const criticalAll = listNotifications({ unread: true, severity: "critical", limit: BRIEFING_CRITICAL_MAX });
  const overviews = projectsOverview(now);
  const projectNames = new Map(overviews.map((overview) => [overview.project.id, overview.project.name]));
  const decisionsAll = openDecisions(now, projectNames);
  const followUpsAll = followUpsDue(now, projectNames);
  const followUpsTotal = countFollowUpsDue(now);
  const breaches = breachCounts(overviews);
  const names = new Map(listSources().map((source) => [source.id, source.name]));
  const attention = projectGaps(now).missingSources;
  const nextRuns = listNextRuns(BRIEFING_NEXT_RUNS).map((run) => ({ kind: run.kind, name: cut(run.kind === "agent" ? run.agentName : run.chainName, NAME_CUT), nextFireAt: run.nextFireAt }));
  const projects: BriefingProject[] = overviews.slice(start).map((overview) => ({
    id: overview.project.id,
    name: cut(overview.project.name, NAME_CUT),
    slug: overview.project.slug,
    pins: overview.project.keyMetrics.length,
    keyMetrics: pinReadings(overview.pinned, names).map((pin) => ({
      ...pin,
      label: cut(pin.label, NAME_CUT),
      sourceName: cut(pin.sourceName, NAME_CUT),
      note: pin.note === null ? null : cut(pin.note, 200),
      unknown: pin.unknown === null ? null : cut(pin.unknown, 300),
    })),
  }));
  const critical = firstPage
    ? criticalAll.map((item) => ({ id: item.id, title: cut(item.title, 200), body: cut(item.body, BRIEFING_BODY_CUT), agentName: item.agentId === null ? MONITOR_NAME : cut(getAgent(item.agentId)?.name ?? item.agentId, NAME_CUT), createdAt: item.createdAt }))
    : [];
  const decisions = firstPage ? decisionsAll.slice(0, BRIEFING_DECISIONS_MAX) : [];
  const followUps = firstPage ? followUpsAll : [];
  const sources = attention.slice(0, BRIEFING_SOURCES_MAX).map((entry) => ({ id: entry.id, sourceId: entry.id, name: cut(entry.name, NAME_CUT), reason: cut(entry.reason, 300) }));
  const keep: Keep = { critical: critical.length, decisions: decisions.length, followUps: followUps.length, projects: projects.length, reports: Number.MAX_SAFE_INTEGER, runs: nextRuns.length, sources: sources.length };
  let bodyMax = BRIEFING_REPORT_BODY_MAX;
  let reports = firstPage ? reportsFor(agentId, bodyMax) : [];
  const reportTotal = reports.length;

  const assemble = (): Briefing => ({
    generatedAt: now,
    counts: { criticalAlerts: criticalAll.length, openDecisions: decisionsAll.length, overdueDecisions: decisionsAll.filter((item) => item.overdue).length, followUpsDue: followUpsTotal, breaches },
    critical: critical.slice(0, keep.critical),
    decisions: decisions.slice(0, keep.decisions),
    followUps: followUps.slice(0, keep.followUps),
    reports: reports.slice(0, keep.reports),
    projects: projects.slice(0, keep.projects),
    projectsTotal: overviews.length,
    projectsNextCursor: start + keep.projects < overviews.length ? String(start + keep.projects) : null,
    nextRuns: nextRuns.slice(0, keep.runs),
    sourcesNeedingAttention: sources.slice(0, keep.sources),
    truncated: [],
    note: null,
  });
  const fits = (): boolean => sizeOf(assemble()) <= BRIEFING_CAP_CHARS;
  const narrow = (floor: number): void => {
    while (!fits() && bodyMax > floor) {
      bodyMax = bodyMax / 2 < 200 ? 0 : Math.max(Math.floor(bodyMax / 2), floor);
      reports = reportsFor(agentId, bodyMax);
    }
  };

  narrow(BRIEFING_BODY_FLOOR);
  while (!fits() && keep.projects > 0) keep.projects -= 1;
  narrow(0);
  while (!fits() && keep.followUps > 0) keep.followUps -= 1;
  while (!fits() && keep.decisions > 0) keep.decisions -= 1;
  while (!fits() && keep.critical > 0) keep.critical -= 1;
  while (!fits() && keep.sources > 0) keep.sources -= 1;
  while (!fits() && keep.runs > 0) keep.runs -= 1;
  while (!fits() && reports.length > 0) {
    keep.reports = Math.min(keep.reports, reports.length) - 1;
    reports = reports.slice(0, keep.reports);
  }

  const result = assemble();
  const truncated: BriefingCut[] = [];
  if (result.projectsNextCursor !== null) {
    truncated.push({ what: "projects", shown: result.projects.length, total: overviews.length - start, fetch: `ops_briefing { projectsCursor: "${result.projectsNextCursor}" } for the next projects, or ops_project { id } for one` });
  }
  if (result.reports.length < reportTotal || result.reports.some((report) => report.bodyTruncated)) {
    truncated.push({ what: "report bodies", shown: result.reports.filter((report) => !report.bodyTruncated).length, total: reportTotal, fetch: 'ops_get { what: "reports", id: <reportId> } for a whole report; ops_reports lists them' });
  }
  if (firstPage && result.decisions.length < decisionsAll.length) truncated.push({ what: "decisions", shown: result.decisions.length, total: decisionsAll.length, fetch: 'ops_list { what: "decisions", status: "open" }' });
  if (firstPage && result.followUps.length < followUpsTotal) truncated.push({ what: "follow-ups due", shown: result.followUps.length, total: followUpsTotal, fetch: 'ops_list { what: "decisions", followUp: "due" }' });
  if (firstPage && result.critical.length < criticalAll.length) truncated.push({ what: "critical alerts", shown: result.critical.length, total: criticalAll.length, fetch: "ops_status lists the first 10; the rest are in the Hub app" });
  if (result.sourcesNeedingAttention.length < attention.length) truncated.push({ what: "sources needing attention", shown: result.sourcesNeedingAttention.length, total: attention.length, fetch: 'ops_list { what: "sources" } and ops_status' });
  return { ...result, truncated, note: truncated.length > 0 ? "Some parts were cut to fit one tool answer; the truncated list says what and how to fetch it." : null };
}
