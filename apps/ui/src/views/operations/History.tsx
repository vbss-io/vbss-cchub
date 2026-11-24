import type { OperationsState } from "../../operations-hooks";
import { agentName, dataOf } from "../../operations-model";
import { LoadableBlock, ReportRow, Section } from "./parts";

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
            <ul className="ops__plainrows" aria-label="Report list">
              {shown.map((report) => (
                <ReportRow key={report.id} title={report.title} agent={agentName(agentList, report.agentId)} createdAt={report.createdAt} unread={report.readAt === null} onOpen={() => onOpenReport(report.id)} />
              ))}
            </ul>
          );
        }}
      </LoadableBlock>
    </Section>
  );
}
