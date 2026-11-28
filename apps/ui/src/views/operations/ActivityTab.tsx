import { useState } from "react";
import { fetchOpsActivity } from "../../operations-api";
import { ACTIVITY_KIND_LABEL, statusLabel, statusTone } from "../../operations-collab";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { agentName, dataOf, staleInfo } from "../../operations-model";
import type { OpsActivityItem, OpsAgent } from "../../operations-types";
import { relativeTime } from "../../time";
import { InvestigationDetail, InvestigationList } from "./Investigations";
import { LoadableBlock, StaleBanners, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpenReport: (id: string) => void;
  onOpenProposals: () => void;
  onOpenChain: (id: string) => void;
  inlineBack?: boolean;
}

type View = "timeline" | "investigations";

const ACTIVITY_LIMIT = 100;

function ActivityRow({ item, agents, onOpenInvestigation, onOpenReport, onOpenProposals, onOpenChain }: { item: OpsActivityItem; agents: OpsAgent[]; onOpenInvestigation: (id: string) => void; onOpenReport: (id: string) => void; onOpenProposals: () => void; onOpenChain: (id: string) => void }) {
  const reportId = item.refs.reportId ?? null;
  const toAgent = item.refs.toAgent ?? null;
  const investigationId = item.investigationId;
  const chainId = item.kind === "chain" ? (item.refs.chainId ?? null) : null;
  return (
    <li className="ops__row ops__row--wrap ops__activity" aria-label={item.kind === "chain" ? item.title : `${ACTIVITY_KIND_LABEL[item.kind]}: ${item.title}`}>
      <span className="tag tag--muted">{ACTIVITY_KIND_LABEL[item.kind]}</span>
      <span className="ops__text">{item.title}</span>
      {item.status !== null && <StateChip label={statusLabel(item.status)} tone={statusTone(item.status)} />}
      {item.agentId !== null && (
        <span className="muted small">
          {agentName(agents, item.agentId)}
          {toAgent !== null && <> to {agentName(agents, toAgent)}</>}
        </span>
      )}
      <span className="spacer" />
      {investigationId !== null && (
        <button type="button" className="act act--ghost" onClick={() => onOpenInvestigation(investigationId)}>
          Open investigation
        </button>
      )}
      {reportId !== null && (
        <button type="button" className="act act--ghost" onClick={() => onOpenReport(reportId)}>
          Open report
        </button>
      )}
      {chainId !== null && (
        <button type="button" className="act act--ghost" onClick={() => onOpenChain(chainId)}>
          Open chain
        </button>
      )}
      {item.kind === "proposal" && (
        <button type="button" className="act act--ghost" onClick={onOpenProposals}>
          Open proposals
        </button>
      )}
      <time className="muted small">{relativeTime(item.at)}</time>
    </li>
  );
}

export function ActivityTab({ state, selectedId, onSelect, onOpenReport, onOpenProposals, onOpenChain, inlineBack = true }: Props) {
  const { agents, projects, since, version } = state;
  const agentList = dataOf(agents) ?? [];
  const projectList = dataOf(projects) ?? [];
  const [view, setView] = useState<View>("timeline");
  const [agentId, setAgentId] = useState("");
  const [projectId, setProjectId] = useState("");

  const activity = useRemote(
    () => fetchOpsActivity({ limit: ACTIVITY_LIMIT, ...(agentId === "" ? {} : { agentId }), ...(projectId === "" ? {} : { projectId }) }),
    `activity|${agentId}|${projectId}`,
    version,
    "Could not load the activity.",
  );

  if (selectedId !== null) {
    return <InvestigationDetail key={selectedId} id={selectedId} agents={agentList} version={version} onBack={inlineBack ? () => onSelect(null) : null} onOpenReport={onOpenReport} />;
  }

  const filtered = agentId !== "" || projectId !== "";

  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h2 className="ops__title">Activity</h2>
        <span className="spacer" />
        <div className="ops__tabs" role="group" aria-label="Activity view">
          <button type="button" className={`pill ${view === "timeline" ? "pill--on" : ""}`} aria-pressed={view === "timeline"} onClick={() => setView("timeline")}>
            Timeline
          </button>
          <button type="button" className={`pill ${view === "investigations" ? "pill--on" : ""}`} aria-pressed={view === "investigations"} onClick={() => setView("investigations")}>
            Investigations
          </button>
        </div>
      </div>
      <StaleBanners
        items={[
          { what: "the agents", info: staleInfo(agents, since.agents) },
          { what: "the projects", info: staleInfo(projects, since.projects) },
        ]}
      />
      <div className="rt__row">
        <label className="field">
          <span>Agent</span>
          <select className="select" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
            <option value="">All agents</option>
            {agentList.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        {view === "timeline" && (
          <label className="field">
            <span>Project</span>
            <select className="select" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">All projects</option>
              {projectList.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {view === "timeline" ? (
        <LoadableBlock value={activity.value} since={activity.since} loading="Loading the activity...">
          {(items) =>
            items.length === 0 ? (
              <p className="empty">{filtered ? "Nothing matches these filters." : "No activity yet. Runs, collections, messages, decisions, notifications, proposals and chain runs appear here."}</p>
            ) : (
              <>
                <ul className="ops__rows" aria-label="Timeline">
                  {items.map((item) => (
                    <ActivityRow key={`${item.kind}-${item.id}`} item={item} agents={agentList} onOpenInvestigation={onSelect} onOpenReport={onOpenReport} onOpenProposals={onOpenProposals} onOpenChain={onOpenChain} />
                  ))}
                </ul>
                {items.length >= ACTIVITY_LIMIT && <p className="hint">Showing the latest {ACTIVITY_LIMIT} events. Filter by agent or project to see further back.</p>}
              </>
            )
          }
        </LoadableBlock>
      ) : (
        <InvestigationList agents={agentList} agentId={agentId} version={version} onOpen={onSelect} />
      )}
    </div>
  );
}
