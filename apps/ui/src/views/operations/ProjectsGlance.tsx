import { hasData, projectsModel } from "../../operations-derived";
import { gapsByProject } from "../../operations-glance";
import type { OperationsState, Remote } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { OpsOverviewMetric, OpsProjectGaps, OpsProjectOverview } from "../../operations-types";
import { MetricFigures, MetricName } from "./metrics";
import { LoadableBlock, Section, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  gaps: Remote<OpsProjectGaps>;
  onOpenProject: (id: string) => void;
  onOpenGaps: () => void;
}


interface RowProps {
  overview: OpsProjectOverview;
  numbers: readonly OpsOverviewMetric[];
  gapCount: number | null;
  onOpen: () => void;
  onOpenGaps: () => void;
}

function EmptyProjectRow({ overview, gapCount, onOpen, onOpenGaps }: RowProps) {
  const decisions = overview.openDecisions;
  return (
    <li className="ops__glancerow ops__glancerow--empty" aria-label={overview.project.name}>
      <h3 className="ops__name">{overview.project.name}</h3>
      {decisions > 0 && <StateChip label={`${decisions} open ${decisions === 1 ? "decision" : "decisions"}`} tone="hold" />}
      {gapCount !== null && gapCount > 0 && <StateChip label={`${gapCount} data ${gapCount === 1 ? "gap" : "gaps"}`} tone="pend" />}
      <span className="muted small">No data yet.</span>
      <button type="button" className="act act--ghost ops__link" onClick={onOpenGaps}>
        See data gaps
      </button>
      <span className="spacer" />
      <button type="button" className="act" aria-label={`Open ${overview.project.name}`} onClick={onOpen}>
        Open
      </button>
    </li>
  );
}

function ProjectGlanceRow({ overview, numbers, gapCount, onOpen, onOpenGaps }: RowProps) {
  if (!hasData(overview)) return <EmptyProjectRow overview={overview} numbers={numbers} gapCount={gapCount} onOpen={onOpen} onOpenGaps={onOpenGaps} />;
  const decisions = overview.openDecisions;
  return (
    <li className="ops__glancerow" aria-label={overview.project.name}>
      <div className="ops__cardhead">
        <h3 className="ops__name">{overview.project.name}</h3>
        {decisions > 0 && <StateChip label={`${decisions} open ${decisions === 1 ? "decision" : "decisions"}`} tone="hold" />}
        {gapCount !== null && gapCount > 0 && <StateChip label={`${gapCount} data ${gapCount === 1 ? "gap" : "gaps"}`} tone="pend" />}
        <span className="spacer" />
        <button type="button" className="act" aria-label={`Open ${overview.project.name}`} onClick={onOpen}>
          Open
        </button>
      </div>
      {numbers.length > 0 ? (
        <ul className="ops__glancenumbers" aria-label={`Key numbers for ${overview.project.name}`}>
          {numbers.map((metric, index) => (
            <li key={`${metric.sourceId}-${metric.metric}-${index}`} className="ops__glancenumber">
              <MetricName metric={metric} />
              <span className="ops__glancefigures">
                <MetricFigures metric={metric} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint ops__glancenone">Only shared numbers so far. Open the project to see them.</p>
      )}
    </li>
  );
}

export function ProjectsGlance({ state, gaps, onOpenProject, onOpenGaps }: Props) {
  const { projectOverviews, since } = state;
  const counts = gapsByProject(dataOf(gaps.value));
  return (
    <Section title="Projects at a glance">
      <LoadableBlock value={projectOverviews} since={since.projectOverviews} loading="Loading projects..." banner={false} quiet>
        {(list) => {
          const model = projectsModel(list);
          return list.length === 0 ? (
            <p className="hint">No projects yet. Add projects in Setup, then link sources and agents to them.</p>
          ) : (
            <ul className="ops__glance" aria-label="Projects">
              {model.ordered.map((overview) => (
                <ProjectGlanceRow key={overview.project.id} overview={overview} numbers={model.keyNumbers.get(overview.project.id) ?? []} gapCount={counts === null ? null : (counts.get(overview.project.id) ?? 0)} onOpen={() => onOpenProject(overview.project.id)} onOpenGaps={onOpenGaps} />
              ))}
            </ul>
          );
        }}
      </LoadableBlock>
    </Section>
  );
}
