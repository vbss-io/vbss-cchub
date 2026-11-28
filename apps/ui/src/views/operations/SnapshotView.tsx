import { useRef } from "react";
import { fetchOpsSnapshot } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import { rawSnapshot, summarizeSnapshot, type RawSnapshot, type SnapshotSummary } from "../../operations-snapshot";
import type { OpsSnapshotRecord } from "../../operations-types";
import { LoadableBlock } from "./parts";

interface Computed {
  record: OpsSnapshotRecord;
  summary: SnapshotSummary;
  raw: RawSnapshot;
}

function SnapshotBody({ summary, raw }: Pick<Computed, "summary" | "raw">) {
  return (
    <div className="ops__stack">
      <p className="muted small">
        {summary.seriesCount} series · {summary.nonNullPoints} {summary.nonNullPoints === 1 ? "point" : "points"} with a value · Period {summary.period ?? "unknown"}
      </p>
      {summary.notes.length > 0 && (
        <ul className="ops__plain">
          {summary.notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
          {summary.hiddenNotes > 0 && <li className="muted">{summary.hiddenNotes} more notes are in the raw JSON.</li>}
        </ul>
      )}
      {summary.rows.length > 0 && (
        <div className="ops__tablewrap">
          <table className="ops__table" aria-label="Series in this collection">
            <thead>
              <tr>
                <th>Metric</th>
                <th>Dimensions</th>
                <th>Last value</th>
                <th>Completeness</th>
              </tr>
            </thead>
            <tbody>
              {summary.rows.map((row, index) => (
                <tr key={index}>
                  <td>{row.metric}</td>
                  <td>{row.dimensions.length > 0 ? row.dimensions : "-"}</td>
                  <td>{row.lastValue}</td>
                  <td>{row.completeness}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {summary.hiddenSeries > 0 && <p className="muted small">{summary.hiddenSeries} more series are in the raw JSON.</p>}
      <details className="ops__details">
        <summary>Raw JSON</summary>
        <pre className="ops__pre">{raw.text}</pre>
        {raw.truncated && <p className="muted small">Truncated at 200,000 characters.</p>}
      </details>
    </div>
  );
}

export function SnapshotView({ snapshotId, visible }: { snapshotId: string; visible: boolean }) {
  const { value, since } = useRemote(() => fetchOpsSnapshot(snapshotId), `snapshot|${snapshotId}`, 0, "Could not load the collected data.");
  const cache = useRef<Computed | null>(null);
  if (!visible) return null;
  const computed = (record: OpsSnapshotRecord): Computed => {
    if (cache.current === null || cache.current.record !== record) cache.current = { record, summary: summarizeSnapshot(record), raw: rawSnapshot(record) };
    return cache.current;
  };
  return (
    <div className="ops__check" role="region" aria-label="Collected data">
      <LoadableBlock value={value} since={since} loading="Loading the collected data..." banner={false}>
        {(record) => <SnapshotBody {...computed(record)} />}
      </LoadableBlock>
    </div>
  );
}
