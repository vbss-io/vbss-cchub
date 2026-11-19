import { useEffect, useState } from "react";
import type { WorkspaceRecord } from "../delegation";
import { pendingProposals } from "../operations-collab";
import { useOperations } from "../operations-hooks";
import { dataOf, isStale } from "../operations-model";
import type { OpsSubscribe } from "../operations-types";
import { Figure } from "./operations/parts";
import { ActivityTab } from "./operations/ActivityTab";
import { AgentsTab } from "./operations/AgentsTab";
import { OverviewTab } from "./operations/OverviewTab";
import { ProjectsTab } from "./operations/ProjectsTab";
import { ProposalsTab } from "./operations/ProposalsTab";
import { ReportsTab } from "./operations/ReportsTab";
import { SettingsTab } from "./operations/SettingsTab";
import { SourcesTab } from "./operations/SourcesTab";
import "../operations.css";

interface Props {
  workspaces: WorkspaceRecord[];
  subscribe: OpsSubscribe;
  enabled: boolean;
}

type TabKey = "overview" | "projects" | "agents" | "sources" | "reports" | "activity" | "proposals" | "settings";

const TABS: readonly { key: TabKey; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "projects", label: "Projects" },
  { key: "agents", label: "Agents" },
  { key: "sources", label: "Sources" },
  { key: "reports", label: "Reports" },
  { key: "activity", label: "Activity" },
  { key: "proposals", label: "Proposals" },
  { key: "settings", label: "Settings" },
];

const NOW_TICK_MS = 60_000;

export function OperationsView({ workspaces, subscribe, enabled }: Props) {
  const state = useOperations(subscribe, enabled);
  const [tab, setTab] = useState<TabKey>("overview");
  const [agentId, setAgentId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [investigationId, setInvestigationId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  if (!enabled) return <p className="empty">The hub is not running, so Operations is unavailable. It needs a live hub and is not shown with sample data.</p>;

  const unread = dataOf(state.overview)?.counts.unreadReports ?? null;
  const unreadShown = unread === null || unread > 0;
  const proposalList = dataOf(state.proposals);
  const pending = proposalList === null ? null : pendingProposals(proposalList).length;
  const pendingShown = pending === null || pending > 0;
  const openReport = (id: string) => {
    setReportId(id);
    setTab("reports");
  };
  const openAgent = (id: string) => {
    setAgentId(id);
    setTab("agents");
  };

  return (
    <div className="view ops">
      <div className="ops__tabs" role="tablist" aria-label="Operations sections">
        {TABS.map((item) => (
          <button key={item.key} type="button" role="tab" id={`ops-tab-${item.key}`} aria-selected={tab === item.key} aria-controls="ops-panel" className={`pill ${tab === item.key ? "pill--on" : ""}`} onClick={() => setTab(item.key)}>
            {item.label}
            {item.key === "reports" && unreadShown && (
              <span className="pill__count">
                <Figure count={unread} stale={isStale(state.overview)} />
              </span>
            )}
            {item.key === "proposals" && pendingShown && (
              <span className="pill__count">
                <Figure count={pending} stale={isStale(state.proposals)} />
              </span>
            )}
          </button>
        ))}
      </div>
      <div id="ops-panel" role="tabpanel" aria-labelledby={`ops-tab-${tab}`} className="ops__panel">
        {tab === "overview" && (
          <OverviewTab
            state={state}
            now={now}
            onOpenAgent={openAgent}
            onOpenReport={openReport}
            onOpenSources={() => setTab("sources")}
            onOpenProposals={() => setTab("proposals")}
          />
        )}
        {tab === "projects" && (
          <ProjectsTab
            state={state}
            now={now}
            selectedId={projectId}
            onSelect={setProjectId}
            onOpenReport={openReport}
          />
        )}
        {tab === "agents" && <AgentsTab state={state} selectedId={agentId} onSelect={setAgentId} />}
        {tab === "sources" && <SourcesTab state={state} workspaces={workspaces} />}
        {tab === "reports" && <ReportsTab state={state} now={now} selectedId={reportId} onSelect={setReportId} />}
        {tab === "activity" && <ActivityTab state={state} selectedId={investigationId} onSelect={setInvestigationId} onOpenReport={openReport} onOpenProposals={() => setTab("proposals")} />}
        {tab === "proposals" && <ProposalsTab state={state} onOpenAgent={openAgent} />}
        {tab === "settings" && <SettingsTab state={state} />}
      </div>
    </div>
  );
}
