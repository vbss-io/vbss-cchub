import type { ReactNode } from "react";
import type { WorkspaceRecord } from "../../delegation";
import type { OperationsState, PauseControls } from "../../operations-hooks";
import type { SourceFilter } from "../../operations-model";
import { SETUP_TABS, type SetupTab } from "../../operations-nav";
import { ActivityTab } from "./ActivityTab";
import { AgentsTab } from "./AgentsTab";
import { ChainsTab } from "./ChainsTab";
import { GapsTab } from "./GapsTab";
import { SettingsTab } from "./SettingsTab";
import { SetupWithClaude } from "./SetupWithClaude";
import { SourcesTab } from "./SourcesTab";

interface Props {
  state: OperationsState;
  workspaces: WorkspaceRecord[];
  now: number;
  pause: PauseControls;
  tab: SetupTab;
  inlineBack: boolean;
  sourceFilter: SourceFilter | null;
  agentId: string | null;
  chainId: string | null;
  investigationId: string | null;
  onTab: (tab: SetupTab) => void;
  onShowAllSources: () => void;
  onSelectAgent: (id: string | null) => void;
  onSelectChain: (id: string | null) => void;
  onOpenFlow: () => void;
  onSelectInvestigation: (id: string | null) => void;
  onOpenReport: (id: string) => void;
  onOpenProposals: () => void;
  back?: ReactNode;
}

export function SetupArea({ state, workspaces, now, pause, tab, inlineBack, sourceFilter, agentId, chainId, investigationId, onTab, onShowAllSources, onSelectAgent, onSelectChain, onOpenFlow, onSelectInvestigation, onOpenReport, onOpenProposals, back }: Props) {
  return (
    <div className="ops__stack">
      <div className="ops__subbar">
        {back}
        <div className="ops__tabs ops__tabs--sub" role="tablist" aria-label="Setup sections">
          {SETUP_TABS.map((item) => (
            <button key={item.key} type="button" role="tab" id={`ops-setup-tab-${item.key}`} aria-selected={tab === item.key} aria-controls="ops-setup-panel" className={`pill ${tab === item.key ? "pill--on" : ""}`} onClick={() => onTab(item.key)}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <SetupWithClaude />
      <div id="ops-setup-panel" role="tabpanel" aria-labelledby={`ops-setup-tab-${tab}`} className="ops__panel">
        {tab === "sources" && <SourcesTab state={state} workspaces={workspaces} filter={sourceFilter} onShowAll={onShowAllSources} />}
        {tab === "agents" && <AgentsTab state={state} now={now} pause={pause} inlineBack={inlineBack} selectedId={agentId} onSelect={onSelectAgent} onOpenChain={onSelectChain} />}
        {tab === "chains" && <ChainsTab state={state} now={now} selectedId={chainId} inlineBack={inlineBack} onSelect={onSelectChain} onOpenFlow={onOpenFlow} />}
        {tab === "activity" && <ActivityTab state={state} selectedId={investigationId} onSelect={onSelectInvestigation} onOpenReport={onOpenReport} onOpenProposals={onOpenProposals} onOpenChain={onSelectChain} inlineBack={inlineBack} />}
        {tab === "gaps" && <GapsTab state={state} />}
        {tab === "settings" && <SettingsTab state={state} />}
      </div>
    </div>
  );
}
