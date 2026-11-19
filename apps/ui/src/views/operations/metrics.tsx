import {
  COMPLETENESS_LABEL,
  COMPLETENESS_TONE,
  deltaDirection,
  dimensionChips,
  formatDelta,
  formatMetricValue,
  metricLabel,
  periodText,
} from "../../operations-format";
import type { OpsCompleteness, OpsOverviewMetric } from "../../operations-types";
import { StateChip } from "./parts";

export function CompletenessBadge({ completeness }: { completeness: OpsCompleteness }) {
  return <StateChip label={COMPLETENESS_LABEL[completeness]} tone={COMPLETENESS_TONE[completeness]} />;
}

export function StaleBadge() {
  return (
    <span className="tag tag--hold" title="The last successful collection is older than expected.">
      Stale
    </span>
  );
}

export function DeltaText({ pct }: { pct: number | null }) {
  return <span className={`ops__delta ops__delta--${deltaDirection(pct)}`}>{formatDelta(pct)}</span>;
}

interface MetricRowProps {
  metric: OpsOverviewMetric;
  stale: boolean;
}

export function MetricRow({ metric, stale }: MetricRowProps) {
  const chips = dimensionChips(metric.dimensions, ["project"]);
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
      <strong className="ops__value">{formatMetricValue(metric.latest?.value ?? null, metric.unit)}</strong>
      <span className="muted small">{periodText(metric.latest?.from ?? null, metric.latest?.to ?? null)}</span>
      {metric.latest !== null && <CompletenessBadge completeness={metric.latest.completeness} />}
      <span className="muted small ops__previous">
        {metric.previous === null ? (
          "Previous: unknown"
        ) : (
          <>
            Previous <strong>{formatMetricValue(metric.previous.value, metric.unit)}</strong> {periodText(metric.previous.from, metric.previous.to)}
          </>
        )}
      </span>
      {metric.previous !== null && <CompletenessBadge completeness={metric.previous.completeness} />}
      <span className="muted small">
        Change <DeltaText pct={metric.deltaPct} />
      </span>
      {stale && <StaleBadge />}
    </li>
  );
}
