import type { ReactNode } from "react";
import { statusLabel, statusTone } from "../../operations-collab";
import { decisionsWithStatus } from "../../operations-decisions";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf, isStale, summarizeSources } from "../../operations-model";
import { loadPulse, nextRunOf } from "../../operations-pulse";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { StaleTag, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  now: number;
  onOpenAgents: () => void;
  onOpenChains: (id: string | null) => void;
  onOpenFlow: () => void;
  onOpenAttention: () => void;
  onOpenNeeds: () => void;
}

interface TileProps {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  onOpen: (() => void) | null;
}

function Tile({ label, value, detail, onOpen }: TileProps) {
  const body = (
    <>
      <span className="muted small ops__tilelabel">{label}</span>
      <strong className="ops__tilevalue">{value}</strong>
      {detail !== undefined && <span className="muted small ops__tiledetail">{detail}</span>}
    </>
  );
  return (
    <li className="ops__tile">
      {onOpen === null ? (
        <div className="ops__tilebody">{body}</div>
      ) : (
        <button type="button" className="ops__tilebody ops__tilebody--link" onClick={onOpen}>
          {body}
        </button>
      )}
    </li>
  );
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export function HomeStatus({ state, now, onOpenAgents, onOpenChains, onOpenFlow, onOpenAttention, onOpenNeeds }: Props) {
  const pulse = useRemote(loadPulse, "home-pulse", state.version, "Could not load the status.");
  const pulseData = dataOf(pulse.value);
  const overview = dataOf(state.overview);
  const sources = dataOf(state.sources);
  const decisions = dataOf(state.decisions);
  const next = overview === null ? null : nextRunOf(overview.nextRuns);
  const attention = sources === null ? null : summarizeSources(sources).attention;
  const open = decisions === null ? null : decisionsWithStatus(decisions, "open").length;
  const running = pulseData?.running ?? null;
  const last = pulseData?.lastChain ?? null;
  const stale = isStale(state.sources) || isStale(state.decisions) || isStale(state.overview);

  return (
    <section className="ops__section" aria-label="Operation summary">
      <ul className="ops__tiles">
        {running !== null && (
          <Tile
            label="Running now"
            value={running.analyzing === 0 && running.queued === 0 ? "Nothing running" : plural(running.analyzing, "agent analyzing", "agents analyzing")}
            detail={running.queued > 0 ? `${running.queued} queued` : undefined}
            onOpen={onOpenFlow}
          />
        )}
        <Tile
          label="Next run"
          value={overview === null ? "unknown" : next === null ? "Nothing scheduled" : next.name}
          detail={next === null ? undefined : `${next.chain ? "Chain · " : ""}${formatLocalTime(next.at, now)}`}
          onOpen={next !== null && next.chain ? () => onOpenChains(next.chainId) : onOpenAgents}
        />
        <Tile
          label="Sources"
          value={attention === null ? "unknown" : attention === 0 ? "All good" : plural(attention, "needs attention", "need attention")}
          onOpen={attention !== null && attention > 0 ? onOpenAttention : null}
        />
        <Tile label="Decisions" value={open === null ? "unknown" : open === 0 ? "None open" : plural(open, "open decision", "open decisions")} onOpen={open !== null && open > 0 ? onOpenNeeds : null} />
        {last !== null && (
          <Tile
            label="Last chain run"
            value={last.name}
            detail={
              <>
                <StateChip label={statusLabel(last.run.status)} tone={statusTone(last.run.status)} /> {relativeTime(last.run.finishedAt ?? last.run.startedAt)}
              </>
            }
            onOpen={() => onOpenChains(last.run.chainId)}
          />
        )}
      </ul>
      {stale && (
        <p className="muted small">
          Some of these numbers may be out of date. <StaleTag />
        </p>
      )}
    </section>
  );
}
