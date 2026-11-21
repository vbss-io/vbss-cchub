import {
  COMPLETENESS_LABEL,
  COMPLETENESS_TONE,
  describeDelta,
  dimensionChips,
  formatMetricValue,
  metricLabel,
  periodText,
} from "../../operations-format";
import { SOURCE_STATE_LABEL, SOURCE_STATE_TONE } from "../../operations-model";
import type { OpsAverageWindow, OpsCompleteness, OpsMetricDelta, OpsOverviewMetric, OpsOverviewPoint, OpsOverviewSource, OpsSharedGroup, OpsSourceState } from "../../operations-types";
import { StateChip } from "./parts";

export function CompletenessBadge({ completeness }: { completeness: OpsCompleteness }) {
  return <StateChip label={COMPLETENESS_LABEL[completeness]} tone={COMPLETENESS_TONE[completeness]} />;
}

export function StaleBadge({ title = "The last successful collection is older than expected." }: { title?: string }) {
  return (
    <span className="tag tag--hold" title={title}>
      Stale
    </span>
  );
}

export const sourceStates = (sources: readonly OpsOverviewSource[]): ReadonlyMap<string, OpsSourceState> => new Map(sources.map((source) => [source.id, source.state]));

export function DeltaText({ delta, unit }: { delta: OpsMetricDelta; unit: string }) {
  const view = describeDelta(delta, unit);
  return (
    <>
      <span className={`ops__delta ops__delta--${view.direction}`}>{view.text}</span>
      {view.reason !== null && <span className="muted small"> ({view.reason})</span>}
    </>
  );
}

const periodOf = (point: OpsOverviewPoint): string => periodText(point.from, point.to);

export function Headline({ metric }: { metric: OpsOverviewMetric }) {
  const complete = metric.latestComplete;
  if (complete !== null && complete.value !== null) {
    return (
      <>
        <strong className="ops__value">{formatMetricValue(complete.value, metric.unit)}</strong>
        <span className="muted small">{periodOf(complete)}</span>
        <CompletenessBadge completeness={complete.completeness} />
      </>
    );
  }
  const partial = metric.current?.point ?? null;
  if (partial !== null && partial.value !== null) {
    return (
      <>
        <strong className="ops__value">{formatMetricValue(partial.value, metric.unit)}</strong>
        <span className="muted small">{periodOf(partial)}</span>
        <CompletenessBadge completeness={partial.completeness} />
      </>
    );
  }
  return (
    <>
      <strong className="ops__value">{formatMetricValue(null, metric.unit)}</strong>
      <span className="muted small ops__why">{metric.missing === null ? "No reason reported." : metric.missing.detail}</span>
    </>
  );
}

export const DAILY_AVERAGE_LABEL = "7-day average vs previous 7 days";

function AverageValue({ window, unit, days }: { window: OpsAverageWindow; unit: string; days: number }) {
  return (
    <>
      <strong>{formatMetricValue(window.average, unit)}</strong> {periodText(window.from, window.to)}
      {window.average === null && ` (${window.known} of ${days} days known)`}
    </>
  );
}

function SoFar({ metric, showValue }: { metric: OpsOverviewMetric; showValue: boolean }) {
  const current = metric.current;
  if (current === null) return null;
  return (
    <span className="muted small ops__sofar">
      {showValue ? (
        <>
          So far <strong>{formatMetricValue(current.point.value, metric.unit)}</strong> {periodOf(current.point)} <CompletenessBadge completeness={current.point.completeness} />
        </>
      ) : (
        "Partial period."
      )}
      {current.reason !== null && <> No change shown. {current.reason}</>}
      {current.missing !== null && <> Why unknown: {current.missing.detail}</>}
    </span>
  );
}

interface MetricRowProps {
  metric: OpsOverviewMetric;
  stale: boolean;
  sourceState?: OpsSourceState;
}

export function MetricRow({ metric, stale, sourceState = "ready" }: MetricRowProps) {
  const chips = dimensionChips(metric.dimensions, ["project"]);
  const hasHeadline = metric.latestComplete !== null && metric.latestComplete.value !== null;
  const notReady = sourceState !== "ready";
  return (
    <li className="ops__row ops__row--wrap ops__metric">
      <span className="ops__metricname">
        <strong>{metricLabel(metric.metric)}</strong>
        {chips.map((chip) => (
          <span key={chip} className="chip">
            {chip}
          </span>
        ))}
      </span>
      <span className="spacer" />
      <Headline metric={metric} />
      {hasHeadline && (
        <>
          {metric.kind === "daily" && metric.average !== null ? (
            <span className="muted small ops__previous">
              {DAILY_AVERAGE_LABEL}: <AverageValue window={metric.average.current} unit={metric.unit} days={metric.average.windowDays} /> vs{" "}
              <AverageValue window={metric.average.previous} unit={metric.unit} days={metric.average.windowDays} />
            </span>
          ) : (
            <>
              <span className="muted small ops__previous">
                {metric.previousComplete === null ? (
                  "Previous: unknown"
                ) : (
                  <>
                    Previous <strong>{formatMetricValue(metric.previousComplete.value, metric.unit)}</strong> {periodOf(metric.previousComplete)}
                    {metric.pointMissing.previousComplete !== null && <> ({metric.pointMissing.previousComplete.detail})</>}
                  </>
                )}
              </span>
              {metric.previousComplete !== null && <CompletenessBadge completeness={metric.previousComplete.completeness} />}
            </>
          )}
          <span className="muted small">
            Change <DeltaText delta={metric.completeDelta} unit={metric.unit} />
          </span>
        </>
      )}
      {notReady && <StateChip label={SOURCE_STATE_LABEL[sourceState]} tone={SOURCE_STATE_TONE[sourceState]} />}
      {notReady ? <StaleBadge title="The source is not ready: this is its last collected number." /> : stale && <StaleBadge />}
      {(hasHeadline || (metric.current !== null && metric.current.point.value !== null)) && <SoFar metric={metric} showValue={hasHeadline} />}
    </li>
  );
}

export function SharedGroups({ groups, staleIds, states }: { groups: OpsSharedGroup[]; staleIds: ReadonlySet<string>; states: ReadonlyMap<string, OpsSourceState> }) {
  if (groups.length === 0) return null;
  return (
    <div className="ops__stack" aria-label="Shared (source-level)">
      <h3 className="ops__subhead">Shared (source-level)</h3>
      <p className="hint">These numbers come from sources marked for this project but do not say which project they belong to. They are the source total, not this project's own numbers.</p>
      {groups.map((group) => (
        <div key={group.sourceId} className="ops__stack">
          <h4 className="ops__subhead">
            {group.sourceName} <span className="tag tag--muted">Shared</span>
          </h4>
          <ul className="ops__rows">
            {group.metrics.map((metric, index) => (
              <MetricRow key={`${metric.sourceId}-${metric.metric}-${index}`} metric={metric} stale={staleIds.has(metric.sourceId)} sourceState={states.get(metric.sourceId)} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
