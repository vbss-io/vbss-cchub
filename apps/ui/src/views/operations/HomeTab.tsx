import type { OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { HomeView } from "../../operations-nav";
import { WhatChanged } from "./changes";
import { History } from "./History";
import { NeedsAll, needsHidden, NeedsYou } from "./NeedsYou";
import { BackBar, StaleBanner } from "./parts";
import { ReportDetail } from "./ReportDetail";

interface Props {
  state: OperationsState;
  now: number;
  view: HomeView;
  reportId: string | null;
  onView: (view: HomeView) => void;
  onBack: () => void;
  onOpenReport: (id: string) => void;
  onOpenAgent: (id: string) => void;
  onOpenProject: (id: string) => void;
  onOpenSources: () => void;
  onOpenGaps: () => void;
  inlineBack?: boolean;
}

export function HomeTab({ state, now, view, reportId, onView, onBack, onOpenReport, onOpenAgent, onOpenProject, onOpenSources, onOpenGaps, inlineBack = true }: Props) {
  const { reports, since } = state;

  if (reportId !== null) {
    const report = (dataOf(reports) ?? []).find((item) => item.id === reportId);
    return report === undefined ? (
      <div className="ops__stack">
        {inlineBack && <BackBar onBack={onBack} />}
        <p className="hint">The report is not available.</p>
      </div>
    ) : (
      <div className="ops__stack">
        {reports.status === "failed" && <StaleBanner since={since.reports} error={reports.error} />}
        <ReportDetail key={report.id} report={report} state={state} onBack={inlineBack ? onBack : null} onOpen={onOpenReport} />
      </div>
    );
  }

  if (view === "needs") {
    return (
      <div className="ops__stack">
        {inlineBack && <BackBar onBack={onBack} />}
        <NeedsAll state={state} now={now} onOpenReport={onOpenReport} onOpenAgent={onOpenAgent} />
      </div>
    );
  }

  if (view === "history") {
    return (
      <div className="ops__stack">
        {inlineBack && <BackBar onBack={onBack} />}
        <History state={state} onSeeAll={null} onOpenReport={onOpenReport} />
      </div>
    );
  }

  return (
    <div className="ops__stack">
      <WhatChanged state={state} onOpenProject={onOpenProject} onOpenSources={onOpenSources} onOpenGaps={onOpenGaps} />
      <NeedsYou state={state} now={now} onSeeAll={() => onView("needs")} onOpenReport={onOpenReport} onOpenAgent={onOpenAgent} />
      <History state={state} onSeeAll={() => onView("history")} onOpenReport={onOpenReport} onOpenNeeds={needsHidden(state) ? () => onView("needs") : null} />
    </div>
  );
}
