import type { OperationsState, PauseControls } from "../../operations-hooks";
import { summarizeSources, type SourceFilter } from "../../operations-model";
import { relativeTime } from "../../time";
import { LoadableBlock, StaleTag } from "./parts";

interface StatusProps {
  state: OperationsState;
  onOpenSources: (filter: SourceFilter) => void;
}

export function StatusLine({ state, onOpenSources }: StatusProps) {
  return (
    <div className="ops__status" role="group" aria-label="Status">
      <LoadableBlock value={state.sources} since={state.since.sources} loading="Loading the sources..." banner={false} quiet>
        {(list, stale) => {
          const summary = summarizeSources(list);
          return (
            <>
              <span>
                {summary.ready} {summary.ready === 1 ? "source" : "sources"} ready
              </span>
              {summary.attention > 0 && (
                <button type="button" className="act act--ghost" onClick={() => onOpenSources("attention")}>
                  {summary.attention} {summary.attention === 1 ? "needs" : "need"} attention
                </button>
              )}
              {summary.waiting > 0 && (
                <button type="button" className="act act--ghost" onClick={() => onOpenSources("waiting")}>
                  {summary.waiting} waiting
                </button>
              )}
              {summary.lastCollectedAt !== null && <span className="muted">Last collection {relativeTime(summary.lastCollectedAt)}</span>}
              {stale && <StaleTag />}
            </>
          );
        }}
      </LoadableBlock>
    </div>
  );
}

export function PausedBanner({ pause }: { pause: PauseControls }) {
  if (pause.paused !== true) return null;
  return (
    <div className="callout callout--warn ops__banner" role="status">
      <span>Operations are paused.</span>
      <span className="spacer" />
      <button type="button" className="act act--focus" disabled={pause.busy} onClick={() => void pause.resume()}>
        Resume
      </button>
    </div>
  );
}
