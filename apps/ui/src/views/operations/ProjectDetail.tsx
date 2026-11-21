import { useState } from "react";
import { errorText } from "../../hub-request";
import { collectOpsSource, fetchOpsProjectDetail } from "../../operations-api";
import { dimensionChips, formatMetricValue, formatPointPeriod, isCollectSource, metricLabel, periodText } from "../../operations-format";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { agentName, dataOf, isStale, SOURCE_STATE_LABEL, SOURCE_STATE_TONE, sourceName } from "../../operations-model";
import type { OpsProjectOverview, OpsProjectSnapshot } from "../../operations-types";
import { relativeTime } from "../../time";
import { DecisionsInbox } from "./DecisionsInbox";
import { CompletenessBadge, MetricRow, SharedGroups, sourceStates, StaleBadge } from "./metrics";
import { ErrorLine, LoadableBlock, ProjectSlug, Section, StaleBanner, StaleTag, StateChip } from "./parts";

interface Props {
  overview: OpsProjectOverview;
  state: OperationsState;
  now: number;
  onBack: () => void;
  onOpenReport: (id: string) => void;
}

function SnapshotTable({ snapshot, name, stale }: { snapshot: OpsProjectSnapshot; name: string; stale: boolean }) {
  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h3 className="ops__name">{name}</h3>
        {stale && <StaleBadge />}
        <span className="muted small">
          Collected {relativeTime(snapshot.collectedAt)} · Covers {periodText(snapshot.periodFrom, snapshot.periodTo)}
        </span>
      </div>
      {snapshot.notes.length > 0 && (
        <ul className="ops__plain">
          {snapshot.notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      )}
      {snapshot.series.length === 0 ? (
        <p className="hint">This collection has no numbers for the project.</p>
      ) : (
        <div className="ops__tablewrap">
          <table className="ops__table" aria-label={`Numbers from ${name}`}>
            <thead>
              <tr>
                <th>Metric</th>
                <th>Details</th>
                <th>Period</th>
                <th>Value</th>
                <th>Completeness</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.series.flatMap((series, seriesIndex) => {
                const chips = dimensionChips(series.dimensions, ["project"]).join(", ");
                if (series.points.length === 0) {
                  return [
                    <tr key={`${seriesIndex}-none`}>
                      <td>{metricLabel(series.metric)}</td>
                      <td>{chips === "" ? "-" : chips}</td>
                      <td colSpan={3}>No data points</td>
                    </tr>,
                  ];
                }
                return [...series.points]
                  .sort((a, b) => (a.from === b.from ? (a.to < b.to ? 1 : -1) : a.from < b.from ? 1 : -1))
                  .map((point, pointIndex) => (
                    <tr key={`${seriesIndex}-${pointIndex}`}>
                      <td>{metricLabel(series.metric)}</td>
                      <td>{chips === "" ? "-" : chips}</td>
                      <td>{formatPointPeriod(point.from, point.to)}</td>
                      <td>
                        {formatMetricValue(point.value, series.unit)}
                        {point.missing !== undefined && point.missing !== null && <span className="muted small ops__why"> {point.missing.detail}</span>}
                      </td>
                      <td>
                        <CompletenessBadge completeness={point.completeness} />
                      </td>
                    </tr>
                  ));
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ProjectDetail({ overview, state, now, onBack, onOpenReport }: Props) {
  const { reload, version } = state;
  const sources = dataOf(state.sources) ?? [];
  const agents = dataOf(state.agents) ?? [];
  const projects = dataOf(state.projects) ?? [];
  const id = overview.project.id;
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const detail = useRemote(() => fetchOpsProjectDetail(id), id, `${version}|${refresh}`, "Could not load the project.");

  const collect = async (sourceId: string) => {
    setBusy(sourceId);
    setError(null);
    setNotice(null);
    try {
      const started = await collectOpsSource(sourceId);
      setNotice(started.status === "queued" ? `Collection of ${sourceName(sources, sourceId)} is queued behind another one.` : `Collection of ${sourceName(sources, sourceId)} started.`);
      await reload();
    } catch (err) {
      setError(errorText(err, "Could not start the collection."));
    } finally {
      setBusy(null);
    }
  };

  const detailData = dataOf(detail.value);
  const current = detailData ?? overview;
  const staleIds = new Set(current.sources.filter((source) => source.stale).map((source) => source.id));
  const states = sourceStates(current.sources);
  const countStale = detailData === null ? isStale(state.projectOverviews) : isStale(detail.value);

  return (
    <div className="ops__stack">
      <div className="ops__crumbs">
        <button type="button" className="act act--ghost" onClick={onBack}>
          Back to projects
        </button>
      </div>
      <div className="ops__cardhead">
        <h2 className="ops__title">{current.project.name}</h2>
        <ProjectSlug slug={current.project.slug} />
        <StateChip label={current.openDecisions === 0 ? "No open decisions" : `${current.openDecisions} open decisions`} tone={current.openDecisions === 0 ? "muted" : "hold"} />
        {countStale && <StaleTag />}
        <span className="spacer" />
        <button type="button" className="act" onClick={() => setRefresh((value) => value + 1)}>
          Refresh
        </button>
      </div>
      {detail.value.status === "failed" && detail.value.last !== null && <StaleBanner since={detail.since} error={detail.value.error} />}
      <ErrorLine text={error} />
      {notice !== null && (
        <p className="hint" role="status">
          {notice}
        </p>
      )}

      <Section title="Sources">
        {current.sources.length === 0 ? (
          <p className="hint">No sources for this project yet.</p>
        ) : (
          <ul className="ops__rows">
            {current.sources.map((source) => {
              const full = sources.find((item) => item.id === source.id);
              return (
                <li key={source.id} className="ops__row ops__row--wrap">
                  <strong className="ops__name">{source.name}</strong>
                  <StateChip label={SOURCE_STATE_LABEL[source.state]} tone={SOURCE_STATE_TONE[source.state]} />
                  {source.stale && <StaleBadge />}
                  <span className="muted small">{source.lastCollectedAt === null ? "Not collected" : `Collected ${relativeTime(source.lastCollectedAt)}`}</span>
                  {source.reason !== null && <span className="muted small">{source.reason}</span>}
                  <span className="spacer" />
                  {full !== undefined && isCollectSource(full) && (
                    <button type="button" className="act" disabled={busy !== null} onClick={() => void collect(source.id)}>
                      Collect now
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Key numbers">
        {current.metrics.length === 0 ? (
          <p className="hint">No numbers collected yet.</p>
        ) : (
          <ul className="ops__rows">
            {current.metrics.map((metric, index) => (
              <MetricRow key={`${metric.sourceId}-${metric.metric}-${index}`} metric={metric} stale={staleIds.has(metric.sourceId)} sourceState={states.get(metric.sourceId)} />
            ))}
          </ul>
        )}
        <SharedGroups groups={current.shared} staleIds={staleIds} states={states} />
      </Section>

      <Section title="Latest collections">
        <LoadableBlock value={detail.value} since={detail.since} loading="Loading the full series..." banner={false}>
          {(data) =>
            data.snapshots.length === 0 ? (
              <p className="hint">Nothing has been collected for this project yet.</p>
            ) : (
              <>
                {data.snapshots.map((snapshot) => (
                  <SnapshotTable key={snapshot.snapshotId} snapshot={snapshot} name={sourceName(sources, snapshot.sourceId)} stale={staleIds.has(snapshot.sourceId)} />
                ))}
              </>
            )
          }
        </LoadableBlock>
      </Section>

      <Section title="Decisions">
        <DecisionsInbox agents={agents} projects={projects} now={now} version={version} projectId={id} onChanged={reload} onOpenReport={onOpenReport} />
      </Section>

      <Section title="Latest reports">
        {current.latestReports.length === 0 ? (
          <p className="hint">No reports for this project yet.</p>
        ) : (
          <ul className="ops__rows">
            {current.latestReports.map((report) => (
              <li key={report.id} className="ops__row ops__row--wrap">
                <button type="button" className={`act act--ghost ops__link ${report.read ? "" : "ops__unread"}`} onClick={() => onOpenReport(report.id)}>
                  {report.title}
                </button>
                <span className="muted small">{agentName(agents, report.agentId)}</span>
                <span className="spacer" />
                <time className="muted small">{relativeTime(report.createdAt)}</time>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
