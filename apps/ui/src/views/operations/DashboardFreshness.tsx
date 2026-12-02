import { freshnessView, type DashFreshness } from "../../operations-dashboard";

interface Props {
  freshness: DashFreshness;
  now: number;
  canCollect: boolean;
  collecting: boolean;
  onCollect: () => void;
}

export function DashboardFreshness({ freshness, now, canCollect, collecting, onCollect }: Props) {
  const view = freshnessView(freshness, now);
  return (
    <div className="ops-dash__fresh muted small" role="group" aria-label="Dates and freshness">
      <span>{view.numbers}</span>
      <span>
        Collected: {view.collected ?? "never"}
        {canCollect && (
          <>
            {" · "}
            <button type="button" className="ops-dash__link" disabled={collecting} onClick={onCollect}>
              {collecting ? "Collecting" : "Collect now"}
            </button>
          </>
        )}
        {view.stale !== null && (
          <>
            {" "}
            <span className="tag tag--pend ops-dash__stale" title={view.stale.title}>
              {view.stale.text}
            </span>
          </>
        )}
      </span>
      <span>{view.assistants}</span>
    </div>
  );
}
