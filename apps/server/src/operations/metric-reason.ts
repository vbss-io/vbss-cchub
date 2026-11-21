import { isCollectSource } from "./collector.js";
import { byPeriod } from "./metric-compare.js";
import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";
import type { SourceRecord, SourceState } from "./types.js";

export const MISSING_CODES = ["source_not_ready", "never_collected", "collection_failed", "unknown_by_source", "period_withheld", "no_points"] as const;
export type MissingCode = (typeof MISSING_CODES)[number];

export interface MissingReason {
  code: MissingCode;
  detail: string;
}

export interface ReasonContext {
  problem: MissingReason | null;
  notes: readonly string[];
  names: readonly string[];
}

const STATE_TEXT: Readonly<Record<SourceState, string>> = {
  "not-configured": "not configured",
  "waiting-file": "waiting for a file",
  ready: "ready",
  degraded: "degraded",
  "credential-expired": "credential expired",
  paused: "paused",
};

export function sourceProblem(source: SourceRecord, lastError: string | null): MissingReason | null {
  if (source.state !== "ready") {
    const problem = source.lastCheck?.problems[0];
    return { code: "source_not_ready", detail: problem ? `Source ${STATE_TEXT[source.state]}: ${problem}` : `Source ${STATE_TEXT[source.state]}` };
  }
  if (!isCollectSource(source)) return null;
  if (source.lastCollectedAt === null) return { code: "never_collected", detail: "Never collected" };
  if (source.lastCollectionStatus === "failed") return { code: "collection_failed", detail: lastError ? `Last collection failed: ${lastError}` : "Last collection failed" };
  return null;
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mentions = (note: string, name: string): boolean => new RegExp(`(?:^|[^A-Za-z0-9_])${escaped(name)}(?=$|[:@])`).test(note);

export function noteFor(metric: string, names: readonly string[], notes: readonly string[]): string | null {
  const known = [...new Set([...names, metric])];
  for (const note of notes) {
    const owner = known.filter((name) => mentions(note, name)).sort((a, b) => b.length - a.length)[0];
    if (owner === metric) return note;
  }
  return null;
}

export function explainPoint(point: Pick<SnapshotPoint, "completeness">, metric: string, context: ReasonContext): MissingReason {
  if (context.problem !== null) return context.problem;
  if (point.completeness === "partial") return { code: "period_withheld", detail: "The period is withheld or still partial: no value reported yet" };
  return { code: "unknown_by_source", detail: noteFor(metric, context.names, context.notes) ?? "The source marked this value unknown" };
}

export function explainMissing(series: SnapshotSeries, context: ReasonContext): MissingReason {
  const newest = [...series.points].sort(byPeriod).pop();
  if (newest === undefined) return context.problem ?? { code: "no_points", detail: "The source returned no points for this series" };
  return explainPoint(newest, series.metric, context);
}
