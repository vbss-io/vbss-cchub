import { useState } from "react";
import { errorText } from "../../hub-request";
import { createOpsAgent, updateOpsAgent } from "../../operations-api";
import type { OperationsState, PauseControls } from "../../operations-hooks";
import { AGENT_STATE_LABEL, AGENT_STATE_TONE, AGENT_TEMPLATES, dataOf, emptyAgentForm, formFromAgent, formFromTemplate, isStale, loadNote, staleInfo, type AgentPayload } from "../../operations-model";
import type { OpsAgent } from "../../operations-types";
import { describeSchedule, formatLocalTime } from "../../routine-model";
import { AgentDetail } from "./AgentDetail";
import { AgentForm } from "./AgentForm";
import { ErrorLine, Figure, LoadableBlock, Section, StaleBanner, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  now: number;
  pause: PauseControls;
  inlineBack?: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpenChain: (id: string) => void;
}

type Mode = { kind: "list" } | { kind: "pick" } | { kind: "new"; templateKey: string | null } | { kind: "edit"; agent: OpsAgent };

export function AgentsTab({ state, now, pause, inlineBack = true, selectedId, onSelect, onOpenChain }: Props) {
  const { agents, sources, projects, overview, since, reload, version } = state;
  const agentList = dataOf(agents);
  const sourceList = dataOf(sources) ?? [];
  const projectList = dataOf(projects) ?? [];
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const close = () => {
    setMode({ kind: "list" });
    setError(null);
  };

  const submit = async (payload: AgentPayload) => {
    setBusy(true);
    setError(null);
    try {
      const saved = mode.kind === "edit" ? await updateOpsAgent(mode.agent.id, payload.name, payload.config) : await createOpsAgent(payload.name, payload.config);
      await reload();
      setMode({ kind: "list" });
      onSelect(saved.id);
    } catch (err) {
      setError(errorText(err, "Could not save the agent."));
    } finally {
      setBusy(false);
    }
  };

  if (mode.kind === "pick") {
    return (
      <section className="ops__stack" aria-label="Choose a template">
        <h2 className="ops__title">New agent</h2>
        <p className="hint">Start from a template and change anything, or start blank.</p>
        <ul className="ops__templates">
          {AGENT_TEMPLATES.map((template) => (
            <li key={template.key}>
              <button type="button" className="ops__template" onClick={() => setMode({ kind: "new", templateKey: template.key })}>
                <strong>{template.label}</strong>
                <span className="muted small">{template.description}</span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" className="ops__template" onClick={() => setMode({ kind: "new", templateKey: null })}>
              <strong>Blank</strong>
              <span className="muted small">Write the objective yourself.</span>
            </button>
          </li>
        </ul>
        <div>
          <button type="button" className="act act--ghost" onClick={close}>
            Cancel
          </button>
        </div>
      </section>
    );
  }

  if (mode.kind === "new" || mode.kind === "edit") {
    const template = mode.kind === "new" ? (AGENT_TEMPLATES.find((item) => item.key === mode.templateKey) ?? null) : null;
    return (
      <AgentForm
        key={mode.kind === "edit" ? mode.agent.id : (mode.templateKey ?? "blank")}
        initial={mode.kind === "edit" ? formFromAgent(mode.agent) : template === null ? emptyAgentForm() : formFromTemplate(template)}
        editing={mode.kind === "edit"}
        sources={sourceList.filter((source) => source.archivedAt === null)}
        projects={projectList}
        agents={agentList ?? []}
        selfId={mode.kind === "edit" ? mode.agent.id : null}
        sourcesNote={loadNote(sources, "sources")}
        projectsNote={loadNote(projects, "projects")}
        agentsNote={loadNote(agents, "agents")}
        reportGitCommit={dataOf(state.settings)?.reportGit?.commit === true}
        stale={[
          { what: "the sources", info: staleInfo(sources, since.sources) },
          { what: "the projects", info: staleInfo(projects, since.projects) },
          { what: "the agents", info: staleInfo(agents, since.agents) },
        ]}
        busy={busy}
        error={error}
        onSubmit={(payload) => void submit(payload)}
        onCancel={close}
      />
    );
  }

  const selected = selectedId === null ? null : ((agentList ?? []).find((agent) => agent.id === selectedId) ?? null);
  if (selected !== null) {
    return (
      <div className="ops__stack">
        {agents.status === "failed" && <StaleBanner since={since.agents} error={agents.error} />}
        <AgentDetail agent={selected} agents={agentList ?? []} sources={sourceList} projects={projectList} version={version} onBack={inlineBack ? () => onSelect(null) : null} onEdit={() => setMode({ kind: "edit", agent: selected })} onChanged={reload} />
      </div>
    );
  }

  const archivedCount = agentList === null ? null : agentList.filter((agent) => agent.state === "archived").length;

  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h2 className="ops__title">Agents</h2>
        <span className="spacer" />
        {pause.paused === true && (
          <button type="button" className="act act--focus" disabled={pause.busy} onClick={() => void pause.resume()}>
            Resume
          </button>
        )}
        {pause.paused === false && (
          <button type="button" className="act" disabled={pause.busy} onClick={pause.ask}>
            Pause all
          </button>
        )}
        <label className="ops__chipcheck">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived (<Figure count={archivedCount} stale={isStale(agents)} />)
        </label>
        <button type="button" className="act act--focus" onClick={() => setMode({ kind: "pick" })}>
          New agent
        </button>
      </div>
      <ErrorLine text={error} />
      <Section title="Next runs">
        <LoadableBlock value={overview} since={since.overview} loading="Loading the next runs..." banner={false} quiet>
          {(data) =>
            data.nextRuns.length === 0 ? (
              <p className="hint">Nothing is scheduled. Give an active agent a schedule to see its next run here.</p>
            ) : (
              <ul className="ops__rows">
                {data.nextRuns.map((next) => (
                  <li key={next.routineId} className="ops__row">
                    {next.kind === "chain" ? (
                      <button type="button" className="act act--ghost ops__link" disabled={next.chainId === undefined} onClick={() => next.chainId !== undefined && onOpenChain(next.chainId)}>
                        Chain · {next.chainName ?? "Unnamed chain"}
                      </button>
                    ) : (
                      <button type="button" className="act act--ghost ops__link" disabled={next.agentId === undefined} onClick={() => next.agentId !== undefined && onSelect(next.agentId)}>
                        {next.agentName ?? "Agent"}
                      </button>
                    )}
                    <span className="spacer" />
                    <span className="muted small">{formatLocalTime(next.nextFireAt, now)}</span>
                  </li>
                ))}
              </ul>
            )
          }
        </LoadableBlock>
      </Section>
      <LoadableBlock value={agents} since={since.agents} loading="Loading the agents...">
        {(list) => {
          const visible = showArchived ? list : list.filter((agent) => agent.state !== "archived");
          return visible.length === 0 ? (
            <p className="empty">{list.length === 0 ? "No agents yet. An agent reads your sources on a schedule and leaves a report." : "No active agents. Turn on Show archived to see the archived ones."}</p>
          ) : (
            <ul className="ops__cards">
              {visible.map((agent) => (
                <li key={agent.id} className="ops__card">
                  <div className="ops__cardhead">
                    <strong className="ops__name">{agent.name}</strong>
                    <StateChip label={AGENT_STATE_LABEL[agent.state]} tone={AGENT_STATE_TONE[agent.state]} />
                    <span className="spacer" />
                    <button type="button" className="act" onClick={() => onSelect(agent.id)}>
                      Open
                    </button>
                  </div>
                  <p className="ops__meta">{agent.config.objective}</p>
                  <p className="ops__meta">
                    {agent.config.schedule === null ? "No schedule" : describeSchedule(agent.config.schedule)} · {agent.config.sources.length} sources
                  </p>
                </li>
              ))}
            </ul>
          );
        }}
      </LoadableBlock>
    </div>
  );
}
