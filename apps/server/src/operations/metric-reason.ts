import { isCollectSource } from "./collector.js";
import { byPeriod } from "./metric-compare.js";
import { resolveProjectRef, type ProjectRef } from "./project-slug.js";
import type { SnapshotPoint, SnapshotSeries } from "./source-contract.js";
import type { SourceRecord, SourceState } from "./types.js";

export const MISSING_CODES = ["source_not_ready", "never_collected", "collection_failed", "unknown_by_source", "period_withheld", "no_points", "no_pin_match"] as const;
export type MissingCode = (typeof MISSING_CODES)[number];

export interface MissingReason {
  code: MissingCode;
  detail: string;
}

export interface ReasonContext {
  problem: MissingReason | null;
  notes: readonly string[];
  names: readonly string[];
  projects: readonly ProjectRef[];
}

export interface NoteTarget {
  metric: string;
  dimensions: Record<string, string>;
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

interface NoteOwner {
  name: string;
  scope: string | null;
}

function ownersOf(note: string, names: readonly string[]): NoteOwner[] {
  const colon = note.indexOf(":");
  const head = colon >= 0 ? note.slice(0, colon) : note;
  const owners: NoteOwner[] = [];
  for (const part of head.split(",")) {
    const found = names
      .flatMap((name) => {
        const match = new RegExp(`(?:^|[^A-Za-z0-9_])${escaped(name)}(?:@([^\\s,:]+))?\\s*$`).exec(part);
        return match ? [{ name, scope: match[1] ?? null }] : [];
      })
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (found) owners.push(found);
  }
  return owners;
}

function scopeApplies(scope: string | null, target: NoteTarget, projects: readonly ProjectRef[]): boolean {
  if (scope === null) return true;
  const equals = scope.indexOf("=");
  if (equals > 0) return target.dimensions[scope.slice(0, equals)] === scope.slice(equals + 1);
  const project = target.dimensions.project;
  return project !== undefined && resolveProjectRef(project, projects) === resolveProjectRef(scope, projects);
}

export function noteFor(target: NoteTarget, names: readonly string[], notes: readonly string[], projects: readonly ProjectRef[] = []): string | null {
  const known = [...new Set([...names, target.metric])];
  return notes.find((note) => ownersOf(note, known).some((owner) => owner.name === target.metric && scopeApplies(owner.scope, target, projects))) ?? null;
}

export function explainPoint(point: Pick<SnapshotPoint, "completeness">, target: NoteTarget, context: ReasonContext): MissingReason {
  if (context.problem !== null) return context.problem;
  if (point.completeness === "partial") return { code: "period_withheld", detail: "The period is withheld or still partial: no value reported yet" };
  return { code: "unknown_by_source", detail: noteFor(target, context.names, context.notes, context.projects) ?? "The source marked this value unknown" };
}

export function explainMissing(series: SnapshotSeries, context: ReasonContext): MissingReason {
  const newest = [...series.points].sort(byPeriod).pop();
  if (newest === undefined) return context.problem ?? { code: "no_points", detail: "The source returned no points for this series" };
  return explainPoint(newest, series, context);
}
