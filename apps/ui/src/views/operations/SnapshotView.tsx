import { fetchOpsSnapshot } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import { rawSnapshot, summarizeSnapshot } from "../../operations-snapshot";
import { LoadableBlock } from "./parts";

export function SnapshotView({ snapshotId }: { snapshotId: string }) {
  const { value, since } = useRemote(() => fetchOpsSnapshot(snapshotId), snapshotId, 0, "Could not load the collected data.");
  return (
    <div className="ops__check" role="region" aria-label="Collected data">
      <LoadableBlock value={value} since={since} loading="Loading the collected data..." banner={false}>
        {(record) => {
          const summary = summarizeSnapshot(record);
          const raw = rawSnapshot(record);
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
                {raw.truncated && <p className="muted small">Truncated at 200 KB.</p>}
              </details>
            </div>
          );
        }}
      </LoadableBlock>
    </div>
  );
}
