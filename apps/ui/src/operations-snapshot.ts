import { dimensionChips, formatMetricValue, COMPLETENESS_LABEL } from "./operations-format";
import { humanPeriod } from "./operations-readable";
import type { OpsSnapshotRecord } from "./operations-types";

export const SNAPSHOT_SERIES_SHOWN = 50;

export const SNAPSHOT_RAW_MAX = 200_000;

export const SNAPSHOT_NOTES_SHOWN = 50;

export interface SnapshotRow {
  metric: string;
  dimensions: string;
  lastValue: string;
  completeness: string;
}

export interface SnapshotSummary {
  seriesCount: number;
  nonNullPoints: number;
  period: string | null;
  notes: string[];
  hiddenNotes: number;
  rows: SnapshotRow[];
  hiddenSeries: number;
}

export function summarizeSnapshot(record: OpsSnapshotRecord): SnapshotSummary {
  const rows = record.series.slice(0, SNAPSHOT_SERIES_SHOWN).map((series): SnapshotRow => {
    const last = series.points[series.points.length - 1];
    return {
      metric: series.metric,
      dimensions: dimensionChips(series.dimensions).join(", "),
      lastValue: formatMetricValue(last?.value ?? null, series.unit),
      completeness: last === undefined ? "-" : COMPLETENESS_LABEL[last.completeness],
    };
  });
  return {
    seriesCount: record.series.length,
    nonNullPoints: record.series.reduce((sum, series) => sum + series.points.filter((point) => point.value !== null).length, 0),
    period: record.periodFrom === null && record.periodTo === null ? null : humanPeriod(record.periodFrom, record.periodTo).label,
    notes: record.notes.slice(0, SNAPSHOT_NOTES_SHOWN),
    hiddenNotes: Math.max(0, record.notes.length - SNAPSHOT_NOTES_SHOWN),
    rows,
    hiddenSeries: Math.max(0, record.series.length - rows.length),
  };
}

export interface RawSnapshot {
  text: string;
  truncated: boolean;
}

export function rawSnapshot(record: OpsSnapshotRecord, max: number = SNAPSHOT_RAW_MAX): RawSnapshot {
  const text = JSON.stringify(record, null, 2);
  return text.length <= max ? { text, truncated: false } : { text: text.slice(0, max), truncated: true };
}
