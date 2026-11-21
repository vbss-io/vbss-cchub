import { isCollectSource } from "./collector.js";
import { byPeriod } from "./metric-compare.js";
import type { SnapshotSeries } from "./source-contract.js";
import type { SourceRecord, SourceState } from "./types.js";

export const MISSING_CODES = ["source_not_ready", "never_collected", "collection_failed", "unknown_by_source", "period_withheld", "no_points"] as const;
export type MissingCode = (typeof MISSING_CODES)[number];

export interface MissingReason {
  code: MissingCode;
  detail: string;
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

export function explainMissing(series: SnapshotSeries, problem: MissingReason | null, notes: readonly string[]): MissingReason {
  if (problem !== null) return problem;
  const newest = [...series.points].sort(byPeriod).pop();
  if (newest === undefined) return { code: "no_points", detail: "The source returned no points for this series" };
  if (newest.value === null && newest.completeness === "unknown") {
    const needle = series.metric.toLowerCase();
    const note = notes.find((entry) => entry.toLowerCase().includes(needle));
    return { code: "unknown_by_source", detail: note ?? "The source marked this value unknown" };
  }
  return { code: "period_withheld", detail: "The period is withheld or still partial: no value reported yet" };
}
