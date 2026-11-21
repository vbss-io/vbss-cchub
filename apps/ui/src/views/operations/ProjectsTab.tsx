import { fetchOpsProjectGaps } from "../../operations-api";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf, SOURCE_STATE_LABEL, SOURCE_STATE_TONE } from "../../operations-model";
import type { OpsProjectOverview } from "../../operations-types";
import { relativeTime } from "../../time";
import { MissingDataBlock, UnmatchedBlock } from "./gaps";
import { MetricRow, sourceStates, StaleBadge } from "./metrics";
import { Figure, LoadableBlock, ProjectSlug, StaleBanner, StaleTag, StateChip } from "./parts";
import { ProjectDetail } from "./ProjectDetail";

interface Props {
  state: OperationsState;
  now: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpenReport: (id: string) => void;
}

const CARD_METRICS = 6;

const CARD_REPORTS = 3;

export const staleSourceIds = (overview: OpsProjectOverview): Set<string> => new Set(overview.sources.filter((source) => source.stale).map((source) => source.id));

function ProjectCard({ overview, stale: dataStale, onOpen, onOpenReport }: { overview: OpsProjectOverview; stale: boolean; onOpen: () => void; onOpenReport: (id: string) => void }) {
  const stale = staleSourceIds(overview);
  const states = sourceStates(overview.sources);
  const metrics = overview.metrics.slice(0, CARD_METRICS);
  const ready = overview.sources.filter((source) => source.reason === null);
  const notReady = overview.sources.length - ready.length;
  const sharedCount = overview.shared.reduce((total, group) => total + group.metrics.length, 0);
  return (
    <li className="ops__card" aria-label={overview.project.name}>
      <div className="ops__cardhead">
        <h3 className="ops__name">{overview.project.name}</h3>
        <ProjectSlug slug={overview.project.slug} />
        <StateChip label={overview.openDecisions === 0 ? "No open decisions" : `${overview.openDecisions} open decisions`} tone={overview.openDecisions === 0 ? "muted" : "hold"} />
        {dataStale && <StaleTag />}
        <span className="spacer" />
        <button type="button" className="act" onClick={onOpen}>
          Open project
        </button>
      </div>

      <div>
        <h4 className="ops__subhead">Sources</h4>
        {overview.sources.length === 0 ? (
          <p className="hint">No sources for this project yet.</p>
        ) : (
          <ul className="ops__rows">
            {ready.map((source) => (
              <li key={source.id} className="ops__row ops__row--wrap">
                <strong className="ops__name">{source.name}</strong>
                <StateChip label={SOURCE_STATE_LABEL[source.state]} tone={SOURCE_STATE_TONE[source.state]} />
                {source.stale && <StaleBadge />}
                <span className="spacer" />
                <span className="muted small">{source.lastCollectedAt === null ? "Not collected" : `Collected ${relativeTime(source.lastCollectedAt)}`}</span>
              </li>
            ))}
          </ul>
        )}
        {notReady > 0 && <p className="hint">{notReady === 1 ? "1 source is not delivering numbers" : `${notReady} sources are not delivering numbers`}: see Missing data.</p>}
      </div>

      <div>
        <h4 className="ops__subhead">Key numbers</h4>
        {metrics.length === 0 ? (
          <p className="hint">No numbers collected yet.</p>
        ) : (
          <ul className="ops__rows">
            {metrics.map((metric, index) => (
              <MetricRow key={`${metric.sourceId}-${metric.metric}-${index}`} metric={metric} stale={stale.has(metric.sourceId)} sourceState={states.get(metric.sourceId)} />
            ))}
          </ul>
        )}
        {overview.metrics.length > CARD_METRICS && (
          <p className="hint">
            <Figure count={overview.metrics.length - CARD_METRICS} stale={dataStale} /> more in the project view.
          </p>
        )}
        {sharedCount > 0 && (
          <p className="hint">
            <Figure count={sharedCount} stale={dataStale} /> shared source-level {sharedCount === 1 ? "number is" : "numbers are"} in the project view, not counted as this project's own.
          </p>
        )}
      </div>

      <div>
        <h4 className="ops__subhead">Latest reports</h4>
        {overview.latestReports.length === 0 ? (
          <p className="hint">No reports for this project yet.</p>
        ) : (
          <ul className="ops__rows">
            {overview.latestReports.slice(0, CARD_REPORTS).map((report) => (
              <li key={report.id} className="ops__row">
                <button type="button" className={`act act--ghost ops__link ${report.read ? "" : "ops__unread"}`} onClick={() => onOpenReport(report.id)}>
                  {report.title}
                </button>
                <span className="spacer" />
                <time className="muted small">{relativeTime(report.createdAt)}</time>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function GapsSections({ version, names }: { version: number; names: ReadonlyMap<string, string> }) {
  const gaps = useRemote(fetchOpsProjectGaps, "gaps", version, "Could not load the data gaps.");
  return (
    <LoadableBlock value={gaps.value} since={gaps.since} loading="Loading data gaps..." banner={false}>
      {(data) => (
        <>
          <MissingDataBlock sources={data.missingSources} projectNames={names} />
          <UnmatchedBlock series={data.unmatched} />
        </>
      )}
    </LoadableBlock>
  );
}

export function ProjectsTab({ state, now, selectedId, onSelect, onOpenReport }: Props) {
  const { projectOverviews, since } = state;
  const selected = selectedId === null ? null : ((dataOf(projectOverviews) ?? []).find((item) => item.project.id === selectedId) ?? null);
  if (selected !== null) {
    return (
      <div className="ops__stack">
        {projectOverviews.status === "failed" && <StaleBanner since={since.projectOverviews} error={projectOverviews.error} />}
        <ProjectDetail key={selected.project.id} overview={selected} state={state} now={now} onBack={() => onSelect(null)} onOpenReport={onOpenReport} />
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
            <>
              <GapsSections version={state.version} names={new Map(list.map((overview) => [overview.project.id, overview.project.name]))} />
              <ul className="ops__cards" aria-label="Projects">
                {list.map((overview) => (
                  <ProjectCard key={overview.project.id} overview={overview} stale={stale} onOpen={() => onSelect(overview.project.id)} onOpenReport={onOpenReport} />
                ))}
              </ul>
            </>
          )
        }
      </LoadableBlock>
    </div>
  );
}
