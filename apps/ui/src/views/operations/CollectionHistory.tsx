import { useState } from "react";
import { fetchOpsCollections } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import { COLLECTION_STATUS_LABEL, COLLECTION_STATUS_TONE, describeChange, summarizeChanges } from "../../operations-format";
import { formatDuration } from "../../operations-model";
import { relativeTime } from "../../time";
import { LoadableBlock, StateChip } from "./parts";
import { SnapshotView } from "./SnapshotView";

interface Props {
  sourceId: string;
  version: number;
}

const HISTORY_LIMIT = 20;

const ITEMS_SHOWN = 5;

export function CollectionHistory({ sourceId, version }: Props) {
  const [viewing, setViewing] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    setOpened((current) => new Set(current).add(id));
    setViewing((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const { value, since } = useRemote(() => fetchOpsCollections(sourceId, HISTORY_LIMIT), sourceId, version, "Could not load the collection history.");

  return (
    <div className="ops__check" role="region" aria-label="Collection history">
      <LoadableBlock value={value} since={since} loading="Loading the history...">
        {(list) =>
          list.length === 0 ? (
            <p className="hint">No collections yet. Use Collect now to run the first one.</p>
          ) : (
              <ul className="ops__rows">
                {list.map((run) => (
                  <li key={run.id} className="ops__row ops__row--col">
                    <div className="ops__cardhead">
                      <time className="muted small">{relativeTime(run.startedAt)}</time>
                      <StateChip label={COLLECTION_STATUS_LABEL[run.status]} tone={COLLECTION_STATUS_TONE[run.status]} />
                      <span className="muted small">{formatDuration(run.durationMs)}</span>
                      {run.status !== "failed" && <span className="muted small">{summarizeChanges(run.changes)}</span>}
                      {run.snapshotId !== null && (
                        <>
                          <span className="spacer" />
                          <button type="button" className="act act--ghost" aria-pressed={viewing.has(run.id)} onClick={() => toggle(run.id)}>
                            View data
                          </button>
                        </>
                      )}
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
                    {run.snapshotId !== null && opened.has(run.id) && (
                      <div hidden={!viewing.has(run.id)}>
                        <SnapshotView snapshotId={run.snapshotId} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
          )
        }
      </LoadableBlock>
    </div>
  );
}
