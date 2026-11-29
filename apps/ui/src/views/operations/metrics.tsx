import { useState } from "react";
import { COMPLETENESS_LABEL, COMPLETENESS_TONE, describeDelta, formatMetricValue } from "../../operations-format";
import { isUnclassified, sourceHasProblem, sourceViewOf } from "../../operations-model";
import { dimensionSuffix, dimensionTitle, humanMetricLabel, humanPeriod, readMetric, splitDimensions, type ShortDelta } from "../../operations-readable";
import type { OpsAverageWindow, OpsCompleteness, OpsMetricDelta, OpsOverviewMetric, OpsOverviewPoint, OpsOverviewSource, OpsProjectOverview, OpsSharedGroup, OpsSource, OpsSourceState } from "../../operations-types";
import { Section, StateChip } from "./parts";

export const GROUP_VISIBLE = 8;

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

export function DeltaText({ delta, unit }: { delta: OpsMetricDelta; unit: string }) {
  const view = describeDelta(delta, unit);
  return (
    <>
      <span className={`ops__delta ops__delta--${view.direction}`}>{view.text}</span>
      {view.reason !== null && <span className="muted small"> ({view.reason})</span>}
    </>
  );
}

export function DeltaChip({ delta, firstPeriod }: { delta: ShortDelta | null; firstPeriod: boolean }) {
  if (delta !== null) {
    return (
      <span className={`ops__delta ops__delta--${delta.direction}`} title={delta.title ?? undefined}>
        {delta.text}
      </span>
    );
  }
  return firstPeriod ? <span className="muted small">first period</span> : null;
}

const periodOf = (point: OpsOverviewPoint): string => humanPeriod(point.from, point.to).label;

export function Headline({ metric }: { metric: OpsOverviewMetric }) {
  const reading = readMetric(metric);
  if (reading.value !== null) {
    const point = metric.latestComplete !== null && metric.latestComplete.value !== null ? metric.latestComplete : (metric.current?.point ?? null);
    return (
      <>
        <strong className="ops__value">{formatMetricValue(reading.value, metric.unit)}</strong>
        <span className="muted small">{reading.period}</span>
        {reading.partial && <span className="muted small">so far</span>}
        {point !== null && (
          <details className="ops__inline">
            <summary>Details</summary>
            <CompletenessBadge completeness={point.completeness} />
          </details>
        )}
      </>
    );
  }
  return (
    <>
      <strong className="ops__value">{formatMetricValue(null, metric.unit)}</strong>
      <details className="ops__inline">
        <summary>Details</summary>
        <span className="muted small ops__why">{metric.missing === null ? "No reason reported." : metric.missing.detail}</span>
      </details>
    </>
  );
}

export const NOT_READY_TITLE = "The source is not ready: these are its last collected numbers.";

export function SourceBadges({ id, state, stale, sources, title = NOT_READY_TITLE }: { id: string; state: OpsSourceState; stale: boolean; sources: readonly OpsSource[]; title?: string }) {
  const view = sourceViewOf(id, state, sources);
  return (
    <>
      {state !== "ready" && <StateChip label={view.label} tone={view.tone} />}
      {sourceNeedsStaleTag(id, state, stale, sources) && <StaleBadge title={sourceHasProblem(state, view) ? title : undefined} />}
    </>
  );
}

export function sourceNeedsStaleTag(id: string, state: OpsSourceState, stale: boolean, sources: readonly OpsSource[]): boolean {
  if (isUnclassified(id, state, sources)) return stale;
  const view = sourceViewOf(id, state, sources);
  return !view.setup && (stale || sourceHasProblem(state, view));
}

function PointFigure({ point, unit }: { point: OpsOverviewPoint; unit: string }) {
  return (
    <>
      <strong>{formatMetricValue(point.value, unit)}</strong> {periodOf(point)} <CompletenessBadge completeness={point.completeness} />
    </>
  );
}

function AverageFigure({ window, unit, days }: { window: OpsAverageWindow; unit: string; days: number }) {
  return (
    <>
      <strong>{formatMetricValue(window.average, unit)}</strong> {humanPeriod(window.from, window.to).label}
      {window.average === null && ` (${window.known} of ${days} days known)`}
    </>
  );
}

export function MetricDetails({ metric }: { metric: OpsOverviewMetric }) {
  const complete = metric.latestComplete !== null && metric.latestComplete.value !== null ? metric.latestComplete : null;
  const current = metric.current;
  const average = metric.average;
  return (
    <ul className="ops__plain ops__metricdetails" aria-label={`Details for ${humanMetricLabel(metric.metric)}`}>
      {complete !== null ? (
        <li>
          Latest complete period: <PointFigure point={complete} unit={metric.unit} />
        </li>
      ) : (
        <li>Why unknown: {metric.missing === null ? "No reason reported." : metric.missing.detail}</li>
      )}
      {complete !== null && metric.kind === "daily" && average !== null ? (
        <li>
          Average of the last {average.windowDays} days: <AverageFigure window={average.current} unit={metric.unit} days={average.windowDays} />, previous {average.windowDays} days:{" "}
          <AverageFigure window={average.previous} unit={metric.unit} days={average.windowDays} />
        </li>
      ) : (
        complete !== null && (
          <li>
            {metric.previousComplete === null ? (
              "Previous: unknown"
            ) : (
              <>
                Previous: <PointFigure point={metric.previousComplete} unit={metric.unit} />
                {metric.pointMissing.previousComplete !== null && <> ({metric.pointMissing.previousComplete.detail})</>}
              </>
            )}
          </li>
        )
      )}
      {complete !== null && (
        <li>
          Change: <DeltaText delta={metric.completeDelta} unit={metric.unit} />
        </li>
      )}
      {current !== null && (complete !== null || current.point.value !== null) && (
        <li>
          So far: <PointFigure point={current.point} unit={metric.unit} />
          {current.reason !== null && <> No change shown. {current.reason}</>}
          {current.missing !== null && <> Why unknown: {current.missing.detail}</>}
        </li>
      )}
    </ul>
  );
}

export function MetricName({ metric, suffix }: { metric: OpsOverviewMetric; suffix?: string }) {
  const tail = suffix ?? dimensionSuffix(metric.dimensions);
  return (
    <span className="ops__metricname">
      <strong>{humanMetricLabel(metric.metric)}</strong>
      {tail !== "" && (
        <span className="muted small">
          {" · "}
          <span title={dimensionTitle(metric.dimensions)}>{tail}</span>
        </span>
      )}
    </span>
  );
}

export function MetricFigures({ metric }: { metric: OpsOverviewMetric }) {
  const reading = readMetric(metric);
  return (
    <>
      <strong className="ops__value">{formatMetricValue(reading.value, metric.unit)}</strong>
      <DeltaChip delta={reading.delta} firstPeriod={reading.firstPeriod} />
      {reading.period !== "" && <span className="muted small ops__period">{reading.period}</span>}
      {reading.partial && <span className="muted small">so far</span>}
    </>
  );
}

export interface PinControl {
  isPinned: (metric: OpsOverviewMetric) => boolean;
  canPin: boolean;
  homeFull?: boolean;
  busy: boolean;
  toggle: (metric: OpsOverviewMetric) => void;
}

interface MetricRowProps {
  metric: OpsOverviewMetric;
  suffix?: string;
  details?: boolean;
  pin?: PinControl;
}

function PinToggle({ metric, pin }: { metric: OpsOverviewMetric; pin: PinControl }) {
  const pinned = pin.isPinned(metric);
  const blocked = !pinned && !pin.canPin;
  const watch = !pinned && pin.homeFull === true;
  return (
    <button
      type="button"
      className="act act--ghost act--small ops__pintoggle"
      aria-pressed={pinned}
      disabled={pin.busy || blocked}
      title={blocked ? "A project can pin at most 12 numbers. Unpin one first." : pinned ? "Stop pinning this number" : watch ? "Home already shows 6 pins. This one is kept as a watch: checked against its limits, not shown on Home." : "Show this number first on Home"}
      onClick={() => pin.toggle(metric)}
    >
      {pinned ? "Unpin" : watch ? "Pin as watch" : "Pin to Home"}
    </button>
  );
}

export function MetricRow({ metric, suffix, details = false, pin }: MetricRowProps) {
  return (
    <li className={`ops__row ops__row--wrap ops__metric${pin === undefined ? "" : " ops__metric--pinnable"}`}>
      <MetricName metric={metric} suffix={suffix} />
      <span className="spacer" />
      <MetricFigures metric={metric} />
      {pin !== undefined && <PinToggle metric={metric} pin={pin} />}
      {details && (
        <div className="ops__rowdetails">
          <MetricDetails metric={metric} />
        </div>
      )}
    </li>
  );
}

interface MetricGroupProps {
  title: string;
  tag?: string;
  metrics: OpsOverviewMetric[];
  sourceId: string;
  state: OpsSourceState | undefined;
  stale: boolean;
  sources: readonly OpsSource[];
  details: boolean;
  pin?: PinControl;
}

function MetricGroup({ title, tag, metrics, sourceId, state, stale, sources, details, pin }: MetricGroupProps) {
  const [all, setAll] = useState(false);
  const split = splitDimensions(metrics);
  const shown = all ? metrics : metrics.slice(0, GROUP_VISIBLE);
  return (
    <div className="ops__group" role="group" aria-label={title}>
      <div className="ops__grouphead">
        <h3 className="ops__groupname">{title}</h3>
        {tag !== undefined && <span className="tag tag--muted">{tag}</span>}
        {state === undefined ? stale && <StaleBadge /> : <SourceBadges id={sourceId} state={state} stale={stale} sources={sources} />}
      </div>
      {split.common.length > 0 && <p className="ops__meta ops__groupsub">{split.common.join(" · ")}</p>}
      <ul className="ops__rows">
        {shown.map((metric, index) => (
          <MetricRow key={`${metric.sourceId}-${metric.metric}-${index}`} metric={metric} suffix={split.suffixes[index] ?? ""} details={details} pin={pin} />
        ))}
      </ul>
      {metrics.length > GROUP_VISIBLE && (
        <div>
          <button type="button" className="act act--ghost" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all (${metrics.length})`}
          </button>
        </div>
      )}
    </div>
  );
}

const sourceIndex = (sources: readonly OpsOverviewSource[]): ReadonlyMap<string, OpsOverviewSource> => new Map(sources.map((source) => [source.id, source]));

export function groupBySource(metrics: readonly OpsOverviewMetric[]): { sourceId: string; metrics: OpsOverviewMetric[] }[] {
  const groups = new Map<string, OpsOverviewMetric[]>();
  for (const metric of metrics) groups.set(metric.sourceId, [...(groups.get(metric.sourceId) ?? []), metric]);
  return [...groups].map(([sourceId, list]) => ({ sourceId, metrics: list }));
}

function SharedGroups({ groups, sources, all, details, pin }: { groups: OpsSharedGroup[]; sources: ReadonlyMap<string, OpsOverviewSource>; all: readonly OpsSource[]; details: boolean; pin?: PinControl }) {
  if (groups.length === 0) return null;
  return (
    <div className="ops__stack" aria-label="Shared (source-level)">
      <h3 className="ops__subhead">Shared (source-level)</h3>
      <p className="hint">These numbers come from sources marked for this project but do not say which project they belong to. They are the source total, not this project's own numbers.</p>
      {groups.map((group) => {
        const source = sources.get(group.sourceId);
        return <MetricGroup key={group.sourceId} title={group.sourceName} tag="Shared" metrics={group.metrics} sourceId={group.sourceId} state={source?.state} stale={source?.stale ?? false} sources={all} details={details} pin={pin} />;
      })}
    </div>
  );
}

export function KeyNumbers({ overview, sources: known = [], pin }: { overview: Pick<OpsProjectOverview, "metrics" | "shared" | "sources">; sources?: readonly OpsSource[]; pin?: PinControl }) {
  const [details, setDetails] = useState(false);
  const sources = sourceIndex(overview.sources);
  const empty = overview.metrics.length === 0 && overview.shared.length === 0;
  return (
    <Section
      title="Key numbers"
      actions={
        empty ? undefined : (
          <button type="button" className="act act--ghost" aria-expanded={details} onClick={() => setDetails(!details)}>
            Details
          </button>
        )
      }
    >
      {overview.metrics.length === 0 ? (
        <p className="hint">No numbers collected yet.</p>
      ) : (
        <div className="ops__stack">
          {groupBySource(overview.metrics).map((group) => {
            const source = sources.get(group.sourceId);
            return <MetricGroup key={group.sourceId} title={source?.name ?? group.sourceId} metrics={group.metrics} sourceId={group.sourceId} state={source?.state} stale={source?.stale ?? false} sources={known} details={details} pin={pin} />;
          })}
        </div>
      )}
      <SharedGroups groups={overview.shared} sources={sources} all={known} details={details} pin={pin} />
    </Section>
  );
}
