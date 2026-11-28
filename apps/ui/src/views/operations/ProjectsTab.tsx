import { changesOfProject } from "../../operations-derived";
import type { OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { OpsProjectOverview, OpsSource } from "../../operations-types";
import { MetricRow, sourceNeedsStaleTag, StaleBadge } from "./metrics";
import { LoadableBlock, StaleBanner, StateChip } from "./parts";
import { ProjectDetail } from "./ProjectDetail";

interface Props {
  state: OperationsState;
  now: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpenReport: (id: string) => void;
  inlineBack?: boolean;
}

const CARD_NUMBERS = 3;

function ProjectCard({ overview, sources, stale, onOpen }: { overview: OpsProjectOverview; sources: readonly OpsSource[]; stale: boolean; onOpen: () => void }) {
  const changed = changesOfProject(overview).slice(0, CARD_NUMBERS);
  const sourceStale = overview.sources.some((source) => sourceNeedsStaleTag(source.id, source.state, source.stale, sources));
  return (
    <li className="ops__card" aria-label={overview.project.name}>
      <div className="ops__cardhead">
        <h3 className="ops__name">{overview.project.name}</h3>
        {overview.openDecisions > 0 && <StateChip label={`${overview.openDecisions} open ${overview.openDecisions === 1 ? "decision" : "decisions"}`} tone="hold" />}
        {(sourceStale || stale) && <StaleBadge title={stale ? "The last refresh failed, so these numbers may be out of date." : undefined} />}
        <span className="spacer" />
        <button type="button" className="act" onClick={onOpen}>
          Open project
        </button>
      </div>
      {overview.metrics.length === 0 ? (
        <p className="hint">No numbers collected yet.</p>
      ) : (
        <ul className="ops__rows" aria-label={`Numbers for ${overview.project.name}`}>
          {changed.length > 0
            ? changed.map((item) => <MetricRow key={item.key} metric={item.metric} />)
            : overview.metrics.slice(0, CARD_NUMBERS).map((metric, index) => <MetricRow key={`${metric.sourceId}-${metric.metric}-${index}`} metric={metric} />)}
        </ul>
      )}
    </li>
  );
}

export function ProjectsTab({ state, now, selectedId, onSelect, onOpenReport, inlineBack = true }: Props) {
  const { projectOverviews, since } = state;
  const selected = selectedId === null ? null : ((dataOf(projectOverviews) ?? []).find((item) => item.project.id === selectedId) ?? null);
  if (selected !== null) {
    return (
      <div className="ops__stack">
        {projectOverviews.status === "failed" && <StaleBanner since={since.projectOverviews} error={projectOverviews.error} />}
        <ProjectDetail key={selected.project.id} overview={selected} state={state} now={now} onBack={inlineBack ? () => onSelect(null) : null} onOpenReport={onOpenReport} />
      </div>
    );
  }

  return (
    <div className="ops__stack">
      <h2 className="ops__title">Projects</h2>
      <LoadableBlock value={projectOverviews} since={since.projectOverviews} loading="Loading projects...">
        {(list, stale) =>
          list.length === 0 ? (
            <p className="empty">No projects yet. Add projects in Settings, then link sources and agents to them.</p>
          ) : (
            <ul className="ops__cards" aria-label="Projects">
              {list.map((overview) => (
                <ProjectCard key={overview.project.id} overview={overview} sources={dataOf(state.sources) ?? []} stale={stale} onOpen={() => onSelect(overview.project.id)} />
              ))}
            </ul>
          )
        }
      </LoadableBlock>
    </div>
  );
}
