import { dimensionChips } from "../../operations-format";
import { humanMetricLabel } from "../../operations-readable";
import { SOURCE_STATE_LABEL, SOURCE_STATE_TONE } from "../../operations-model";
import type { OpsMissingSource, OpsUnmatchedSeries } from "../../operations-types";
import { Headline, StaleBadge } from "./metrics";
import { Section, StateChip } from "./parts";

interface MissingDataProps {
  sources: OpsMissingSource[];
  projectNames: ReadonlyMap<string, string>;
}

export function MissingDataBlock({ sources, projectNames }: MissingDataProps) {
  if (sources.length === 0) return null;
  return (
    <Section title="Missing data">
      <p className="hint">
        {sources.length === 1 ? "1 source is not delivering numbers." : `${sources.length} sources are not delivering numbers.`} Their last collected numbers, if any, stay in the project views marked with the source state and Stale.
      </p>
      <ul className="ops__rows">
        {sources.map((source) => {
          const names = source.projectIds.map((id) => projectNames.get(id) ?? id);
          return (
            <li key={source.id} className="ops__row ops__row--wrap">
              <strong className="ops__name">{source.name}</strong>
              <StateChip label={SOURCE_STATE_LABEL[source.state]} tone={SOURCE_STATE_TONE[source.state]} />
              <span className="muted small">{source.reason}</span>
              <span className="spacer" />
              <span className="muted small">{names.length === 0 ? "Not marked for any project" : `For ${names.join(", ")}`}</span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

export function UnmatchedBlock({ series }: { series: OpsUnmatchedSeries[] }) {
  if (series.length === 0) return null;
  return (
    <Section title="Unmatched">
      <p className="hint">These numbers name a project that no Hub project id or slug matches, or come from a source with no project dimension whose marked projects do not exist, so they are not in any project view.</p>
      <ul className="ops__rows">
        {series.map((entry, index) => (
          <li key={`${entry.sourceId}-${entry.metric.metric}-${entry.project}-${index}`} className="ops__row ops__row--wrap ops__metric">
            <span className="ops__metricname">
              <strong>{humanMetricLabel(entry.metric.metric)}</strong>
              <span className="chip">{entry.project === null ? "No project dimension" : `Project: ${entry.project}`}</span>
              {dimensionChips(entry.metric.dimensions, ["project"]).map((chip) => (
                <span key={chip} className="chip">
                  {chip}
                </span>
              ))}
            </span>
            <span className="spacer" />
            <Headline metric={entry.metric} />
            {entry.sourceState !== "ready" && (
              <>
                <StateChip label={SOURCE_STATE_LABEL[entry.sourceState]} tone={SOURCE_STATE_TONE[entry.sourceState]} />
                <StaleBadge title="The source is not ready: this is its last collected number." />
              </>
            )}
            <span className="muted small">Source {entry.sourceName}</span>
            {entry.project === null && <span className="muted small">{entry.markedFor.length === 0 ? "Not marked for any project" : `Marked for ${entry.markedFor.join(", ")}, which no longer exist`}</span>}
          </li>
        ))}
      </ul>
    </Section>
  );
}
