import { useState } from "react";
import { errorText } from "../../hub-request";
import { collectOpsSource, fetchOpsDecisions, fetchOpsProjectDetail, updateOpsProject } from "../../operations-api";
import { dimensionChips, formatMetricValue, formatPointPeriod, isCollectSource, metricLabel, periodText } from "../../operations-format";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { agentName, dataOf, sourceName, sourceViewOf } from "../../operations-model";
import { homeIsFull, isPinned, PIN_LIMIT, togglePin } from "../../operations-pins";
import type { OpsKeyMetricRef, OpsOverviewMetric, OpsProjectOverview, OpsProjectSnapshot } from "../../operations-types";
import { overviewFailureReason } from "../../operations-problems";
import { relativeTime } from "../../time";
import { DecisionsInbox } from "./DecisionsInbox";
import { CompletenessBadge, KeyNumbers, sourceNeedsStaleTag, StaleBadge, type PinControl } from "./metrics";
import { PinnedNumbers } from "./PinnedNumbers";
import type { PinPicks } from "./PinEditor";
import { BackBar, ErrorLine, LoadableBlock, ProjectSlug, ReportRow, Section, StaleBanner, StateChip } from "./parts";

const pinPicks = (sources: readonly { id: string; name: string; archivedAt: number | null }[], overview: OpsProjectOverview): PinPicks => {
  const metrics: Record<string, string[]> = {};
  for (const metric of [...overview.metrics, ...overview.shared.flatMap((group) => group.metrics)]) {
    const list = (metrics[metric.sourceId] ??= []);
    if (!list.includes(metric.metric)) list.push(metric.metric);
  }
  return { sources: sources.filter((source) => source.archivedAt === null).map((source) => ({ id: source.id, name: source.name })), metrics };
};

interface Props {
  overview: OpsProjectOverview;
  state: OperationsState;
  now: number;
  onBack: (() => void) | null;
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
  const [pinBusy, setPinBusy] = useState(false);

  const detail = useRemote(() => fetchOpsProjectDetail(id), `project-detail|${id}`, `${version}|${refresh}`, "Could not load the project.");

  const everyDecision = useRemote(() => fetchOpsDecisions({ projectId: id }), `decisions-any|${id}`, version, "Could not load the decisions.");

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

  const savePins = async (next: OpsKeyMetricRef[]): Promise<boolean> => {
    setPinBusy(true);
    setError(null);
    try {
      await updateOpsProject(id, { keyMetrics: next });
      await reload();
      return true;
    } catch (err) {
      setError(errorText(err, "Could not save the pinned numbers."));
      return false;
    } finally {
      setPinBusy(false);
    }
  };

  const detailData = dataOf(detail.value);
  const current = detailData ?? overview;
  const refs = current.project.keyMetrics ?? [];
  const pin: PinControl = {
    isPinned: (metric: OpsOverviewMetric) => isPinned(refs, metric),
    canPin: refs.length < PIN_LIMIT,
    homeFull: homeIsFull(refs),
    busy: pinBusy,
    toggle: (metric: OpsOverviewMetric) => void savePins(togglePin(refs, metric)),
  };
  const staleIds = new Set(current.sources.filter((source) => sourceNeedsStaleTag(source.id, source.state, source.stale, sources)).map((source) => source.id));

  return (
    <div className="ops__stack">
      {onBack !== null && <BackBar onBack={onBack} label="Back to projects" />}
      <div className="ops__cardhead">
        <h2 className="ops__title">{current.project.name}</h2>
        <ProjectSlug slug={current.project.slug} />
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

      <PinnedNumbers pinned={current.pinned ?? []} refs={refs} busy={pinBusy} picks={pinPicks(sources, current)} onChange={savePins} />

      <KeyNumbers overview={current} sources={sources} pin={pin} />

      {(current.openDecisions > 0 || (dataOf(everyDecision.value)?.length ?? 0) > 0) && (
        <Section title="Decisions">
          <DecisionsInbox agents={agents} projects={projects} now={now} version={version} projectId={id} onChanged={reload} onOpenReport={onOpenReport} />
        </Section>
      )}

      <Section title="Latest reports">
        {current.latestReports.length === 0 ? (
          <p className="hint">No reports for this project yet.</p>
        ) : (
          <ul className="ops__plainrows" aria-label="Latest reports">
            {current.latestReports.map((report) => (
              <ReportRow key={report.id} title={report.title} agent={agentName(agents, report.agentId)} createdAt={report.createdAt} unread={!report.read} onOpen={() => onOpenReport(report.id)} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Sources">
        {current.sources.length === 0 ? (
          <p className="hint">No sources for this project yet.</p>
        ) : (
          <ul className="ops__rows">
            {current.sources.map((source) => {
              const full = sources.find((item) => item.id === source.id);
              const view = sourceViewOf(source.id, source.state, sources);
              const failure = overviewFailureReason(source.reason);
              return (
                <li key={source.id} className="ops__row ops__row--wrap">
                  <strong className="ops__name">{source.name}</strong>
                  <StateChip label={view.label} tone={view.tone} />
                  {sourceNeedsStaleTag(source.id, source.state, source.stale || failure !== null, sources) && <StaleBadge />}
                  {failure !== null && <span className="muted small">{failure}</span>}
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

      <details className="ops__details">
        <summary>See raw data</summary>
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
      </details>
    </div>
  );
}
