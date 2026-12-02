import { db } from "../db.js";
import { lastSuccessfulCollectionAt, latestSnapshot } from "./collect-store.js";
import { listNextRuns } from "./chain-runner.js";
import { selectorsOf, type Widget } from "./dashboard-layout.js";
import type { ResolvedPeriod } from "./dashboard-series.js";
import { getSource } from "./store.js";
import type { CollectionStatus } from "./types.js";

export interface FreshnessSource {
  id: string;
  name: string;
  collectedAt: number | null;
  status: CollectionStatus | null;
}

export interface Freshness {
  period: { label: string | null; current: string | null };
  sources: FreshnessSource[];
  newest: number | null;
  oldest: number | null;
  lastAgentRunAt: number | null;
  nextAgentRunAt: number | null;
}

interface Periods {
  head: ResolvedPeriod | null;
  current: ResolvedPeriod | null;
}

interface Resolvable {
  period?: ResolvedPeriod | null;
  current?: { period: ResolvedPeriod } | null;
  rows?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function periodsOf(resolved: unknown): Periods[] {
  if (!isRecord(resolved)) return [];
  const node = resolved as Resolvable;
  const own: Periods[] = node.period === undefined && node.current === undefined ? [] : [{ head: node.period ?? null, current: node.current?.period ?? null }];
  const rows = Array.isArray(node.rows) ? node.rows : [];
  const inner = rows.flatMap((row) => (isRecord(row) && "value" in row ? periodsOf(row.value) : []));
  return [...own, ...inner];
}

function commonLabel(periods: readonly ResolvedPeriod[]): string | null {
  const counts = new Map<string, { count: number; from: string }>();
  for (const period of periods) {
    const entry = counts.get(period.label);
    if (entry === undefined) counts.set(period.label, { count: 1, from: period.from });
    else entry.count += 1;
  }
  const best = [...counts.entries()].sort(([, a], [, b]) => b.count - a.count || (a.from < b.from ? 1 : a.from > b.from ? -1 : 0))[0];
  return best?.[0] ?? null;
}

export function lastAgentRunAt(): number | null {
  const row = db.prepare(`SELECT MAX(COALESCE(executed_at, started_at)) AS at FROM ops_agent_runs WHERE status NOT IN ('waiting', 'cancelled')`).get() as { at: number | null };
  return row.at;
}

export function nextAgentRunAt(): number | null {
  return listNextRuns(1)[0]?.nextFireAt ?? null;
}

export interface PageLike {
  sections: readonly { widgets: readonly Widget[] }[];
}

export function pageSourceIds(page: PageLike): string[] {
  const ids = new Set<string>();
  for (const section of page.sections) for (const widget of section.widgets) for (const { selector } of selectorsOf(widget)) ids.add(selector.sourceId);
  return [...ids];
}

export function freshnessOf(page: PageLike, resolvedWidgets: readonly unknown[]): Freshness {
  const sources: FreshnessSource[] = [];
  for (const id of pageSourceIds(page)) {
    const source = getSource(id);
    if (source === null || source.archivedAt !== null) continue;
    const snapshot = latestSnapshot(id)?.collectedAt ?? null;
    const success = lastSuccessfulCollectionAt(id);
    const collectedAt = snapshot === null && success === null ? null : Math.max(snapshot ?? 0, success ?? 0);
    sources.push({ id, name: source.name, collectedAt, status: source.lastCollectionStatus });
  }
  const collected = sources.flatMap((source) => (source.collectedAt === null ? [] : [source.collectedAt]));
  const periods = resolvedWidgets.flatMap(periodsOf);
  return {
    period: {
      label: commonLabel(periods.flatMap((item) => (item.head === null ? [] : [item.head]))),
      current: commonLabel(periods.flatMap((item) => (item.current === null ? [] : [item.current]))),
    },
    sources,
    newest: collected.length === 0 ? null : Math.max(...collected),
    oldest: collected.length === 0 ? null : Math.min(...collected),
    lastAgentRunAt: lastAgentRunAt(),
    nextAgentRunAt: nextAgentRunAt(),
  };
}
