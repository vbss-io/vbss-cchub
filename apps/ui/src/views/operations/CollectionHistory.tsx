import { useEffect, useState } from "react";
import { errorText } from "../../hub-request";
import { fetchOpsCollections } from "../../operations-api";
import { COLLECTION_STATUS_LABEL, COLLECTION_STATUS_TONE, describeChange, summarizeChanges } from "../../operations-format";
import { formatDuration } from "../../operations-model";
import type { OpsCollectionRun } from "../../operations-types";
import { relativeTime } from "../../time";
import { ErrorLine, StateChip } from "./parts";

interface Props {
  sourceId: string;
  version: number;
}

const HISTORY_LIMIT = 20;

const ITEMS_SHOWN = 5;

export function CollectionHistory({ sourceId, version }: Props) {
  const [runs, setRuns] = useState<OpsCollectionRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchOpsCollections(sourceId, HISTORY_LIMIT)
      .then((list) => {
        if (!alive) return;
        setRuns(list);
        setError(null);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorText(err, "Could not load the collection history."));
      });
    return () => {
      alive = false;
    };
  }, [sourceId, version]);

  return (
    <div className="ops__check" role="region" aria-label="Collection history">
      <ErrorLine text={error} />
      {runs === null && error === null && <p className="hint">Loading the history...</p>}
      {runs !== null && runs.length === 0 && <p className="hint">No collections yet. Use Collect now to run the first one.</p>}
      {runs !== null && runs.length > 0 && (
        <ul className="ops__rows">
          {runs.map((run) => (
            <li key={run.id} className="ops__row ops__row--col">
              <div className="ops__cardhead">
                <time className="muted small">{relativeTime(run.startedAt)}</time>
                <StateChip label={COLLECTION_STATUS_LABEL[run.status]} tone={COLLECTION_STATUS_TONE[run.status]} />
                <span className="muted small">{formatDuration(run.durationMs)}</span>
                {run.status !== "failed" && <span className="muted small">{summarizeChanges(run.changes)}</span>}
              </div>
              {run.error !== null && <p className="error ops__error">{run.error}</p>}
              {run.changes !== null && run.changes.items.length > 0 && (
                <ul className="ops__plain">
                  {run.changes.items.slice(0, ITEMS_SHOWN).map((item, index) => (
                    <li key={index}>{describeChange(item)}</li>
                  ))}
                  {(run.changes.items.length > ITEMS_SHOWN || run.changes.truncated) && <li className="muted">and more changes</li>}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
