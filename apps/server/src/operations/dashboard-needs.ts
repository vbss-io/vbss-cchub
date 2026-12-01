import { parseDueDay } from "./due-day.js";
import { listDecisions } from "./decision-store.js";
import { collapseByFact, factKey, listNotifications } from "./hub-actions.js";
import { pinKeyOf } from "./key-metrics.js";
import { formatMetricValue } from "./metric-format.js";
import { readingOf } from "./metric-reading.js";
import { getSource } from "./store.js";
import type { ProjectPins } from "./overview.js";
import type { DecisionRecord, NotifySeverity } from "./types.js";

export const NEEDS_ITEMS_MAX = 12;
const ALERTS_MAX = 20;
const DETAIL_CUT = 200;
const TITLE_CUT = 160;
const RESULT_TOLERANCE_MS = 1000;

export const NEED_KINDS = ["alert", "breach", "result", "decision", "follow-up"] as const;
export type NeedKind = (typeof NEED_KINDS)[number];

export interface NeedTarget {
  area: "needs" | "projects";
  kind: "alert" | "decision" | "project";
  id: string;
}

export interface NeedItem {
  kind: NeedKind;
  id: string;
  title: string;
  detail: string | null;
  severity: NotifySeverity;
  projectIds: string[];
  dueAt: string | null;
  overdue: boolean;
  notificationId: string | null;
  read: boolean;
  at: number;
  action: { label: string; target: NeedTarget };
  link: NeedTarget;
}

export interface NeedsView {
  items: NeedItem[];
  total: number;
  more: number;
  counts: Record<NeedKind, number>;
}

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}...` : text);

const todayStart = (now: number): number => {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

const resultReady = (decision: DecisionRecord): boolean => {
  const run = decision.actionRun;
  return decision.status !== "resolved" && run !== null && run.status !== "running" && run.finishedAt !== null && decision.outcome === null && decision.updatedAt - run.finishedAt <= RESULT_TOLERANCE_MS;
};

const item = (base: Omit<NeedItem, "action" | "link" | "dueAt" | "overdue" | "detail" | "notificationId" | "read"> & Partial<Pick<NeedItem, "dueAt" | "overdue" | "detail" | "notificationId" | "read">>, label: string, target: NeedTarget): NeedItem => ({
  dueAt: null,
  overdue: false,
  notificationId: null,
  read: false,
  detail: null,
  ...base,
  action: { label, target },
  link: target,
});

const decisionTarget = (id: string): NeedTarget => ({ area: "needs", kind: "decision", id });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function periodWord(from: string, to: string): string {
  if (from.slice(0, 7) === to.slice(0, 7)) return `${MONTHS[Number(from.slice(5, 7)) - 1] ?? from.slice(5, 7)} ${from.slice(0, 4)}`;
  return `${from.slice(0, 10)} to ${to.slice(0, 10)}`;
}

const breachedKeys = (overviews: readonly ProjectPins[]): Set<string> =>
  new Set(overviews.flatMap((overview) => overview.pinned.filter((pin) => pin.state === "warning" || pin.state === "critical").map((pin) => `${overview.project.id}|${pinKeyOf(pin.ref)}`)));

function alertItems(overviews: readonly ProjectPins[]): NeedItem[] {
  const covered = breachedKeys(overviews);
  const unread = listNotifications({ unread: true, severity: "critical", limit: 200 }).filter((alert) => {
    const key = factKey(alert);
    return key === null || !covered.has(key);
  });
  return collapseByFact(unread)
    .slice(0, ALERTS_MAX)
    .map((alert) =>
      item(
        { kind: "alert", id: alert.id, title: cut(alert.title, TITLE_CUT), detail: cut(alert.body, DETAIL_CUT), severity: "critical", projectIds: alert.projectId === null ? [] : [alert.projectId], notificationId: alert.id, at: alert.createdAt },
        "Review",
        { area: "needs", kind: "alert", id: alert.id },
      ),
    );
}

function breachItems(overviews: readonly ProjectPins[]): NeedItem[] {
  const newest = new Map<string, { id: string; read: boolean }>();
  for (const record of listNotifications({ limit: 500 })) {
    const key = factKey(record);
    if (key !== null && !newest.has(key)) newest.set(key, { id: record.id, read: record.readAt !== null });
  }
  const rows = overviews.flatMap((overview) =>
    overview.pinned
      .filter((pin) => pin.state === "warning" || pin.state === "critical")
      .map((pin) => ({ overview, pin })),
  );
  return rows
    .sort((a, b) => (a.pin.state === b.pin.state ? (b.pin.since ?? 0) - (a.pin.since ?? 0) : a.pin.state === "critical" ? -1 : 1))
    .map(({ overview, pin }) => {
      const reading = readingOf(pin.metric);
      const key = pinKeyOf(pin.ref);
      const note = newest.get(`${overview.project.id}|${key}`) ?? null;
      const label = pin.label ?? pin.ref.metric;
      const period = reading.period === null ? null : `${periodWord(reading.period.from, reading.period.to)}${reading.partial ? " so far" : ""}`;
      const parts = [pin.crossed === null ? "outside its limits" : pin.crossed.text, overview.project.name, getSource(pin.ref.sourceId)?.name ?? pin.ref.sourceId, period].filter((part): part is string => part !== null);
      return item(
        {
          kind: "breach",
          id: `${overview.project.id}:${pin.ref.sourceId}:${pin.ref.metric}`,
          title: cut(`${label}: ${formatMetricValue(reading.value, pin.metric.unit)}`, TITLE_CUT),
          detail: cut(parts.join(" · "), DETAIL_CUT),
          severity: pin.state === "critical" ? "critical" : "warning",
          projectIds: [overview.project.id],
          notificationId: note?.id ?? null,
          read: note?.read ?? false,
          at: pin.since ?? 0,
        },
        "Open number",
        { area: "projects", kind: "project", id: overview.project.id },
      );
    });
}

function decisionItems(now: number): NeedItem[] {
  const start = todayStart(now);
  const all = listDecisions({ now, limit: 1000 });
  const results = all.filter(resultReady).map((decision) =>
    item(
      { kind: "result", id: decision.id, title: cut(decision.question, TITLE_CUT), detail: decision.actionRun?.summary === null || decision.actionRun === null ? null : cut(decision.actionRun.summary, DETAIL_CUT), severity: "info", projectIds: decision.projects, at: decision.updatedAt },
      "See result",
      decisionTarget(decision.id),
    ),
  );
  const readyIds = new Set(results.map((entry) => entry.id));
  const open = all
    .filter((decision) => decision.status === "open" && !readyIds.has(decision.id))
    .map((decision) => ({ decision, due: parseDueDay(decision.due) }))
    .map(({ decision, due }) => ({ decision, due, overdue: due !== null && due < start }))
    .sort((a, b) => (a.overdue === b.overdue ? (a.due ?? Number.MAX_SAFE_INTEGER) - (b.due ?? Number.MAX_SAFE_INTEGER) || b.decision.createdAt - a.decision.createdAt : a.overdue ? -1 : 1))
    .map(({ decision, overdue }) =>
      item(
        { kind: "decision", id: decision.id, title: cut(decision.question, TITLE_CUT), detail: decision.due === null ? null : `Due ${decision.due}`, severity: overdue ? "warning" : "info", projectIds: decision.projects, dueAt: decision.due, overdue, at: decision.createdAt },
        "Decide",
        decisionTarget(decision.id),
      ),
    );
  const followUps = listDecisions({ followUpDue: true, now, limit: 1000 }).map((decision) =>
    item(
      { kind: "follow-up", id: decision.id, title: cut(decision.question, TITLE_CUT), detail: decision.resolution === null ? null : cut(decision.resolution, DETAIL_CUT), severity: "info", projectIds: decision.projects, at: decision.followUpAt ?? decision.updatedAt },
      "Review result",
      decisionTarget(decision.id),
    ),
  );
  return [...results, ...open, ...followUps];
}

export function collectNeeds(overviews: readonly ProjectPins[], now: number): NeedItem[] {
  return [...alertItems(overviews), ...breachItems(overviews), ...decisionItems(now)];
}

export function needsFor(all: readonly NeedItem[], projectId: string | null, max: number = NEEDS_ITEMS_MAX): NeedsView {
  const scoped = projectId === null ? all : all.filter((entry) => entry.projectIds.includes(projectId));
  const counts: Record<NeedKind, number> = { alert: 0, breach: 0, result: 0, decision: 0, "follow-up": 0 };
  for (const entry of scoped) counts[entry.kind] += 1;
  return { items: scoped.slice(0, max), total: scoped.length, more: Math.max(scoped.length - max, 0), counts };
}
