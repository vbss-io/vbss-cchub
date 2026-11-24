import { fetchOpsProjectGaps } from "../../operations-api";
import { changesOf, groupByScope, type ChangeItem } from "../../operations-changes";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { OpsSource } from "../../operations-types";
import { MetricFigures, MetricName, SourceBadges } from "./metrics";
import { LoadableBlock, Section } from "./parts";

interface Props {
  state: OperationsState;
  onOpenProject: (id: string) => void;
  onOpenSources: () => void;
  onOpenGaps: () => void;
}

function ChangeRow({ item, sources, onOpenProject, onOpenSources }: { item: ChangeItem; sources: readonly OpsSource[]; onOpenProject: (id: string) => void; onOpenSources: () => void }) {
  const scope = item.scope;
  const who = scope.kind === "project" ? scope.projectName : `Shared · ${scope.sourceName}`;
  const open = () => (scope.kind === "project" ? onOpenProject(scope.projectId) : onOpenSources());
  return (
    <li className="ops__row ops__row--wrap ops__metric ops__change" aria-label={who} onClick={open}>
      <span className="muted small ops__changewho">{who}</span>
      <span title={`Source: ${item.sourceName}`}>
        <MetricName metric={item.metric} />
      </span>
      <span className="spacer" />
      <MetricFigures metric={item.metric} />
      <SourceBadges id={item.metric.sourceId} state={item.sourceState} stale={item.sourceStale} sources={sources} title="The source is not ready: this is its last collected number." />
      <button
        type="button"
        className="act act--ghost ops__open"
        aria-label={scope.kind === "project" ? `Open ${scope.projectName}` : `Open source ${scope.sourceName}`}
        onClick={(event) => {
          event.stopPropagation();
          open();
        }}
      >
        Open
      </button>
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
          const items = groupByScope(changesOf(list));
          return items.length === 0 ? (
            <p className="hint">Nothing changed beyond the usual since the last complete period.</p>
          ) : (
            <ul className="ops__rows ops__changes" aria-label="Changes">
              {items.map((item) => (
                <ChangeRow key={item.key} item={item} sources={dataOf(state.sources) ?? []} onOpenProject={onOpenProject} onOpenSources={onOpenSources} />
              ))}
            </ul>
          );
        }}
      </LoadableBlock>
      <GapsNote version={version} onOpenGaps={onOpenGaps} />
    </Section>
  );
}
