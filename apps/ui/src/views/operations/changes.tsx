import { fetchOpsProjectGaps } from "../../operations-api";
import { changesOf, type ChangeItem } from "../../operations-changes";
import { dimensionChips, formatMetricValue, metricLabel } from "../../operations-format";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf, SOURCE_STATE_LABEL, SOURCE_STATE_TONE } from "../../operations-model";
import type { OpsOverviewMetric } from "../../operations-types";
import { DeltaText, Headline, StaleBadge } from "./metrics";
import { LoadableBlock, Section, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  onOpenProject: (id: string) => void;
  onOpenSources: () => void;
  onOpenGaps: () => void;
}

export function ChangeLine({ item }: { item: ChangeItem }) {
  return (
    <li className="ops__row ops__row--wrap ops__metric">
      <strong>{metricLabel(item.metric.metric)}</strong>
      <span className="spacer" />
      <strong className="ops__value">{formatMetricValue(item.value, item.metric.unit)}</strong>
      <DeltaText delta={item.delta} unit={item.metric.unit} />
      <span className="muted small">{item.period}</span>
      {item.sourceState !== "ready" && <StateChip label={SOURCE_STATE_LABEL[item.sourceState]} tone={SOURCE_STATE_TONE[item.sourceState]} />}
      {item.sourceState !== "ready" ? <StaleBadge title="The source is not ready: this is its last collected number." /> : item.sourceStale && <StaleBadge />}
    </li>
  );
}

export function KeyNumberLine({ metric }: { metric: OpsOverviewMetric }) {
  return (
    <li className="ops__row ops__row--wrap ops__metric">
      <strong>{metricLabel(metric.metric)}</strong>
      <span className="spacer" />
      <Headline metric={metric} />
    </li>
  );
}

function ChangeCard({ item, onOpenProject, onOpenSources }: { item: ChangeItem; onOpenProject: (id: string) => void; onOpenSources: () => void }) {
  const scope = item.scope;
  const title = scope.kind === "project" ? scope.projectName : `Shared · ${scope.sourceName}`;
  return (
    <li className="ops__card" aria-label={title}>
      <div className="ops__cardhead">
        <h3 className="ops__name">{title}</h3>
        <span className="spacer" />
        {scope.kind === "project" ? (
          <button type="button" className="act" onClick={() => onOpenProject(scope.projectId)}>
            Open project
          </button>
        ) : (
          <button type="button" className="act" onClick={onOpenSources}>
            Open source
          </button>
        )}
      </div>
      <ul className="ops__rows">
        <ChangeLine item={item} />
      </ul>
      <p className="ops__meta">
        {dimensionChips(item.metric.dimensions, ["project"]).map((chip) => (
          <span key={chip} className="chip">
            {chip}
          </span>
        ))}{" "}
        Source: {item.sourceName}
      </p>
    </li>
  );
}

function GapsNote({ version, onOpenGaps }: { version: number; onOpenGaps: () => void }) {
  const gaps = useRemote(fetchOpsProjectGaps, "gaps", version, "Could not load the data gaps.");
  const data = dataOf(gaps.value);
  const count = data === null ? 0 : data.missingSources.length + data.unmatched.length;
  if (count === 0) return null;
  return (
    <p className="muted small ops__gapsnote">
      {count === 1 ? "1 data gap." : `${count} data gaps.`}{" "}
      <button type="button" className="act act--ghost ops__link" onClick={onOpenGaps}>
        See data gaps
      </button>
    </p>
  );
}

export function WhatChanged({ state, onOpenProject, onOpenSources, onOpenGaps }: Props) {
  const { projectOverviews, since, version } = state;
  return (
    <Section title="What changed">
      <LoadableBlock value={projectOverviews} since={since.projectOverviews} loading="Loading what changed...">
        {(list) => {
          const items = changesOf(list);
          return items.length === 0 ? (
            <p className="hint">Nothing changed beyond the usual since the last complete period.</p>
          ) : (
            <ul className="ops__cards" aria-label="Changes">
              {items.map((item) => (
                <ChangeCard key={item.key} item={item} onOpenProject={onOpenProject} onOpenSources={onOpenSources} />
              ))}
            </ul>
          );
        }}
      </LoadableBlock>
      <GapsNote version={version} onOpenGaps={onOpenGaps} />
    </Section>
  );
}
