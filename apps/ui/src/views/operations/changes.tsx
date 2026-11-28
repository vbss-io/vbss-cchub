import { useState } from "react";
import type { ChangeItem } from "../../operations-changes";
import { IconPin } from "../../icons";
import { projectsModel } from "../../operations-derived";
import type { OperationsState, Remote } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { OpsProjectGaps, OpsSource } from "../../operations-types";
import { MetricFigures, MetricName, SourceBadges } from "./metrics";
import { LoadableBlock, Section } from "./parts";

interface Props {
  state: OperationsState;
  gaps: Remote<OpsProjectGaps>;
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
      <span className="ops__changename" title={`Source: ${item.sourceName}`}>
        {item.pinned && (
          <span className="ops__pinmark" role="img" aria-label="Pinned" title="Pinned to Home">
            <IconPin />
          </span>
        )}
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

function GapsNote({ gaps, onOpenGaps }: { gaps: Remote<OpsProjectGaps>; onOpenGaps: () => void }) {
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

export const CHANGES_SHOWN = 12;

export function WhatChanged({ state, gaps, onOpenProject, onOpenSources, onOpenGaps }: Props) {
  const { projectOverviews, since } = state;
  const [all, setAll] = useState(false);
  return (
    <Section title="What changed">
      <LoadableBlock value={projectOverviews} since={since.projectOverviews} loading="Loading what changed...">
        {(list) => {
          const items = projectsModel(list).changes;
          const shown = all ? items : items.slice(0, CHANGES_SHOWN);
          const sources = dataOf(state.sources) ?? [];
          return items.length === 0 ? (
            <p className="hint">Nothing changed beyond the usual since the last complete period.</p>
          ) : (
            <>
              <ul className="ops__rows ops__changes" aria-label="Changes">
                {shown.map((item) => (
                  <ChangeRow key={item.key} item={item} sources={sources} onOpenProject={onOpenProject} onOpenSources={onOpenSources} />
                ))}
              </ul>
              {items.length > CHANGES_SHOWN && (
                <div>
                  <button type="button" className="act act--ghost" aria-expanded={all} onClick={() => setAll(!all)}>
                    {all ? "Show fewer" : `Show all (${items.length})`}
                  </button>
                </div>
              )}
            </>
          );
        }}
      </LoadableBlock>
      <GapsNote gaps={gaps} onOpenGaps={onOpenGaps} />
    </Section>
  );
}
