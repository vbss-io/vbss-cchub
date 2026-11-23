import type { OperationsState } from "../../operations-hooks";
import { agentName, dataOf } from "../../operations-model";
import { relativeTime } from "../../time";
import { LoadableBlock, Section } from "./parts";

const HISTORY_PREVIEW = 10;

interface Props {
  state: OperationsState;
  onSeeAll: (() => void) | null;
  onOpenReport: (id: string) => void;
  onOpenNeeds?: (() => void) | null;
}

export function History({ state, onSeeAll, onOpenReport, onOpenNeeds = null }: Props) {
  const { reports, agents, since } = state;
  const agentList = dataOf(agents) ?? [];
  const total = dataOf(reports)?.length ?? 0;
  return (
    <Section
      title="History"
      actions={
        <>
          {onOpenNeeds !== null && (
            <button type="button" className="act act--ghost ops__link muted small" onClick={onOpenNeeds}>
              Decisions and proposals
            </button>
          )}
          {onSeeAll !== null && total > HISTORY_PREVIEW && (
            <button type="button" className="act act--ghost" onClick={onSeeAll}>
              See all
            </button>
          )}
        </>
      }
    >
      <LoadableBlock value={reports} since={since.reports} loading="Loading the reports...">
        {(list) => {
          const newest = [...list].sort((a, b) => b.createdAt - a.createdAt);
          const shown = onSeeAll === null ? newest : newest.slice(0, HISTORY_PREVIEW);
          return shown.length === 0 ? (
            <p className="hint">No reports yet. Reports appear here when an agent finishes a run.</p>
          ) : (
            <ul className="ops__rows" aria-label="Report list">
              {shown.map((report) => (
                <li key={report.id} className="ops__row ops__row--wrap">
                  <button type="button" className={`act act--ghost ops__link ${report.readAt === null ? "ops__unread" : ""}`} onClick={() => onOpenReport(report.id)}>
                    {report.title}
                  </button>
                  <span className="muted small">{agentName(agentList, report.agentId)}</span>
                  <span className="spacer" />
                  <time className="muted small">{relativeTime(report.createdAt)}</time>
                </li>
              ))}
            </ul>
          );
        }}
      </LoadableBlock>
    </Section>
  );
}
