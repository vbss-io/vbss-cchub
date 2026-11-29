import type { ReactNode } from "react";
import { statusLabel, statusTone } from "../../operations-collab";
import { decisionsWithStatus } from "../../operations-decisions";
import { projectsModel } from "../../operations-derived";
import { limitsTileValue } from "../../operations-limits";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf, isStale, sourcesHealth } from "../../operations-model";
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
  onOpenSources: () => void;
  onOpenNeeds: () => void;
  onOpenProject?: (id: string) => void;
}

interface TileProps {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  onOpen: () => void;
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
      <button type="button" className="ops__tilebody ops__tilebody--link" onClick={onOpen}>
        {body}
      </button>
    </li>
  );
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export function HomeStatus({ state, now, onOpenAgents, onOpenChains, onOpenFlow, onOpenAttention, onOpenSources, onOpenNeeds, onOpenProject }: Props) {
  const pulse = useRemote(loadPulse, "home-pulse", state.version, "Could not load the status.");
  const pulseData = dataOf(pulse.value);
  const overview = dataOf(state.overview);
  const sources = dataOf(state.sources);
  const decisions = dataOf(state.decisions);
  const next = overview === null ? null : nextRunOf(overview.nextRuns);
  const health = sources === null ? null : sourcesHealth(sources);
  const open = decisions === null ? null : decisionsWithStatus(decisions, "open").length;
  const overviews = dataOf(state.projectOverviews);
  const limits = overviews === null ? null : projectsModel(overviews).limits;
  const limitsTarget = limits === null ? null : (limits.firstBreaching ?? limits.firstWatched);
  const limitsProject = limitsTarget === null ? null : (overviews?.find((item) => item.project.id === limitsTarget)?.project.name ?? null);
  const limitsTile =
    limits !== null && onOpenProject !== undefined && limitsTarget !== null && (limits.watched > 0 || limits.warning > 0 || limits.critical > 0)
      ? {
          value: limitsTileValue(limits),
          detail: limits.warning + limits.critical > 0 ? (limitsProject ?? undefined) : `${plural(limits.watched, "number", "numbers")} watched${limits.unknown > 0 ? `, ${limits.unknown} unknown` : ""}`,
          open: () => onOpenProject(limitsTarget),
        }
      : null;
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
          value={health === null ? "unknown" : health.total === 0 ? "None yet" : health.needing === 0 ? "All good" : `${health.ready} of ${health.total} ready`}
          detail={health === null || health.total === 0 ? undefined : health.needing > 0 ? plural(health.needing, "needs attention", "need attention") : health.paused > 0 ? `${health.paused} paused` : undefined}
          onOpen={health !== null && health.attention > 0 ? onOpenAttention : onOpenSources}
        />
        <Tile label="Decisions" value={open === null ? "unknown" : open === 0 ? "None open" : plural(open, "open decision", "open decisions")} onOpen={onOpenNeeds} />
        {limitsTile !== null && <Tile label="Limits" value={limitsTile.value} detail={limitsTile.detail} onOpen={limitsTile.open} />}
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
