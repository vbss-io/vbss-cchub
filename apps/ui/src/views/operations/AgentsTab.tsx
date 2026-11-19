import { useState } from "react";
import { errorText } from "../../hub-request";
import { createOpsAgent, updateOpsAgent } from "../../operations-api";
import type { OperationsState } from "../../operations-hooks";
import { AGENT_STATE_LABEL, AGENT_STATE_TONE, AGENT_TEMPLATES, emptyAgentForm, formFromAgent, formFromTemplate, type AgentPayload } from "../../operations-model";
import type { OpsAgent } from "../../operations-types";
import { describeSchedule } from "../../routine-model";
import { AgentDetail } from "./AgentDetail";
import { AgentForm } from "./AgentForm";
import { ErrorLine, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

type Mode = { kind: "list" } | { kind: "pick" } | { kind: "new"; templateKey: string | null } | { kind: "edit"; agent: OpsAgent };

export function AgentsTab({ state, selectedId, onSelect }: Props) {
  const { agents, sources, projects, reload, version } = state;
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
        sources={sources.filter((source) => source.archivedAt === null)}
        projects={projects}
        busy={busy}
        error={error}
        onSubmit={(payload) => void submit(payload)}
        onCancel={close}
      />
    );
  }

  const selected = selectedId === null ? null : (agents.find((agent) => agent.id === selectedId) ?? null);
  if (selected !== null) {
    return <AgentDetail agent={selected} sources={sources} projects={projects} version={version} onBack={() => onSelect(null)} onEdit={() => setMode({ kind: "edit", agent: selected })} onChanged={reload} />;
  }

  const archivedCount = agents.filter((agent) => agent.state === "archived").length;
  const visible = showArchived ? agents : agents.filter((agent) => agent.state !== "archived");

  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h2 className="ops__title">Agents</h2>
        <span className="spacer" />
        <label className="ops__chipcheck">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived ({archivedCount})
        </label>
        <button type="button" className="act act--focus" onClick={() => setMode({ kind: "pick" })}>
          New agent
        </button>
      </div>
      <ErrorLine text={error} />
      {visible.length === 0 ? (
        <p className="empty">{agents.length === 0 ? "No agents yet. An agent reads your sources on a schedule and leaves a report." : "No active agents. Turn on Show archived to see the archived ones."}</p>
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
      )}
    </div>
  );
}
