import { fetchOpsProjectGaps } from "../../operations-api";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { HomeView } from "../../operations-nav";
import { WhatChanged } from "./changes";
import { History } from "./History";
import { HomeStatus } from "./HomeStatus";
import { NeedsAll, needsHidden, NeedsYou, useFollowUps } from "./NeedsYou";
import { BackBar, StaleBanner } from "./parts";
import { ProjectsGlance } from "./ProjectsGlance";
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
  onOpenAttention: () => void;
  onOpenAgents: () => void;
  onOpenChains: (id: string | null) => void;
  onOpenFlow: () => void;
  onOpenGaps: () => void;
  inlineBack?: boolean;
}

interface MainProps {
  state: OperationsState;
  now: number;
  onView: (view: HomeView) => void;
  onOpenReport: (id: string) => void;
  onOpenAgent: (id: string) => void;
  onOpenAgents: () => void;
  onOpenChains: (id: string | null) => void;
  onOpenFlow: () => void;
  onOpenProject: (id: string) => void;
  onOpenSources: () => void;
  onOpenAttention: () => void;
  onOpenGaps: () => void;
}

function HomeMain({ state, now, onView, onOpenReport, onOpenAgent, onOpenAgents, onOpenChains, onOpenFlow, onOpenProject, onOpenSources, onOpenAttention, onOpenGaps }: MainProps) {
  const gaps = useRemote(fetchOpsProjectGaps, "gaps", state.version, "Could not load the data gaps.");
  const followUps = useFollowUps(state);
  return (
    <div className="ops__stack ops__home">
      <HomeStatus state={state} now={now} onOpenAgents={onOpenAgents} onOpenChains={onOpenChains} onOpenFlow={onOpenFlow} onOpenAttention={onOpenAttention} onOpenSources={onOpenSources} onOpenNeeds={() => onView("needs")} onOpenProject={onOpenProject} />
      <NeedsYou state={state} now={now} onSeeAll={() => onView("needs")} onOpenReport={onOpenReport} onOpenAgent={onOpenAgent} onOpenProject={onOpenProject} />
      <ProjectsGlance state={state} gaps={gaps} onOpenProject={onOpenProject} onOpenGaps={onOpenGaps} />
      <WhatChanged state={state} gaps={gaps} onOpenProject={onOpenProject} onOpenSources={onOpenSources} onOpenGaps={onOpenGaps} />
      <History state={state} onSeeAll={() => onView("history")} onOpenReport={onOpenReport} onOpenNeeds={needsHidden(state, followUps, now) ? () => onView("needs") : null} />
    </div>
  );
}

export function HomeTab({ state, now, view, reportId, onView, onBack, onOpenReport, onOpenAgent, onOpenProject, onOpenSources, onOpenAttention, onOpenAgents, onOpenChains, onOpenFlow, onOpenGaps, inlineBack = true }: Props) {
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
        <NeedsAll state={state} now={now} onOpenReport={onOpenReport} onOpenAgent={onOpenAgent} onOpenProject={onOpenProject} />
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
    <HomeMain
      state={state}
      now={now}
      onView={onView}
      onOpenReport={onOpenReport}
      onOpenAgent={onOpenAgent}
      onOpenAgents={onOpenAgents}
      onOpenChains={onOpenChains}
      onOpenFlow={onOpenFlow}
      onOpenProject={onOpenProject}
      onOpenSources={onOpenSources}
      onOpenAttention={onOpenAttention}
      onOpenGaps={onOpenGaps}
    />
  );
}
