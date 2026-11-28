import { useState } from "react";
import {
  addAgentToStage,
  addStage,
  agentsInChain,
  buildChainPayload,
  CHAIN_AGENTS_PER_STAGE_MAX,
  CHAIN_EXPLANATION,
  CHAIN_NAME_MAX,
  CHAIN_STAGES_MAX,
  moveStage,
  ON_FAILURE_EXPLANATION,
  ON_FAILURE_LABEL,
  ownScheduleConflicts,
  removeAgentFromStage,
  removeStage,
  type ChainForm as ChainFormState,
} from "../../operations-chains";
import type { OpsAgent, OpsChainInput } from "../../operations-types";
import { ErrorLine } from "./parts";
import { ScheduleFields } from "./ScheduleFields";

interface Props {
  initial: ChainFormState;
  editing: boolean;
  agents: readonly OpsAgent[];
  busy: boolean;
  error: string | null;
  onSubmit: (payload: OpsChainInput) => void;
  onCancel: () => void;
}

const FAILURE_MODES = ["stop", "continue"] as const;

export function ChainForm({ initial, editing, agents, busy, error, onSubmit, onCancel }: Props) {
  const [form, setForm] = useState<ChainFormState>(initial);
  const patch = (change: Partial<ChainFormState>) => setForm((current) => ({ ...current, ...change }));
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const used = new Set(agentsInChain(form.stages));
  const available = agents.filter((agent) => agent.state !== "archived" && !used.has(agent.id));
  const built = buildChainPayload(form, agents);
  const problem = typeof built === "string" ? built : null;
  const conflicts = ownScheduleConflicts(agentsInChain(form.stages), form.scheduled, agents);

  return (
    <section className="panel ops__form" aria-label={editing ? "Edit chain" : "New chain"}>
      <h3>{editing ? "Edit chain" : "New chain"}</h3>
      <p className="hint">{CHAIN_EXPLANATION}</p>
      <div className="form">
        <label className="field">
          <span>Name</span>
          <input className="in" value={form.name} maxLength={CHAIN_NAME_MAX + 20} onChange={(event) => patch({ name: event.target.value })} />
        </label>
        <label className="field">
          <span>Description (optional)</span>
          <textarea className="in area" value={form.description} onChange={(event) => patch({ description: event.target.value })} />
          <small>What this chain is for, in a sentence.</small>
        </label>

        <fieldset className="ops__list">
          <legend>Stages</legend>
          <small className="hint">
            Up to {CHAIN_STAGES_MAX} stages and {CHAIN_AGENTS_PER_STAGE_MAX} agents in each. An agent can be in one stage of a chain.
          </small>
          <div className="ops-chain__stages">
            {form.stages.map((stage, index) => (
              <section key={index} className="ops-chain__stage" aria-label={`Stage ${index + 1}`}>
                <div className="ops-chain__stagehead">
                  <strong>Stage {index + 1}</strong>
                  <span className="spacer" />
                  <button type="button" className="act act--ghost" aria-label={`Move stage ${index + 1} earlier`} disabled={index === 0} onClick={() => patch({ stages: moveStage(form.stages, index, -1) })}>
                    Earlier
                  </button>
                  <button type="button" className="act act--ghost" aria-label={`Move stage ${index + 1} later`} disabled={index === form.stages.length - 1} onClick={() => patch({ stages: moveStage(form.stages, index, 1) })}>
                    Later
                  </button>
                </div>
                {stage.length === 0 ? (
                  <p className="hint">No agents yet.</p>
                ) : (
                  <ul className="ops__plain ops-chain__agents">
                    {stage.map((id) => (
                      <li key={id} className="ops-chain__agent">
                        <span>{names.get(id) ?? "Unknown agent"}</span>
                        <button type="button" className="act act--ghost" aria-label={`Remove ${names.get(id) ?? "agent"} from stage ${index + 1}`} onClick={() => patch({ stages: removeAgentFromStage(form.stages, index, id) })}>
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <select
                  className="select"
                  aria-label={`Add agent to stage ${index + 1}`}
                  value=""
                  disabled={available.length === 0 || stage.length >= CHAIN_AGENTS_PER_STAGE_MAX}
                  onChange={(event) => {
                    if (event.target.value !== "") patch({ stages: addAgentToStage(form.stages, index, event.target.value) });
                  }}
                >
                  <option value="">{available.length === 0 ? "No more agents to add" : "Add an agent..."}</option>
                  {available.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
                <button type="button" className="act act--ghost" aria-label={`Remove stage ${index + 1}`} onClick={() => patch({ stages: removeStage(form.stages, index) })}>
                  Remove stage
                </button>
              </section>
            ))}
          </div>
          <div>
            <button type="button" className="act" disabled={form.stages.length >= CHAIN_STAGES_MAX} onClick={() => patch({ stages: addStage(form.stages) })}>
              Add stage
            </button>
          </div>
        </fieldset>

        <ScheduleFields value={form} checkboxLabel="Run this chain on a schedule" hint="A chain does not replace the schedules of its agents." onChange={patch} />
        {conflicts.length > 0 && (
          <p className="callout callout--warn" role="status">
            These agents also have their own schedule, so they may run on their own as well as in this chain: {conflicts.join(", ")}. You can keep both.
          </p>
        )}

        <fieldset className="ops__list">
          <legend>If an agent fails</legend>
          <div role="radiogroup" aria-label="If an agent fails" className="ops__radios">
            {FAILURE_MODES.map((mode) => (
              <label key={mode} className={`ops__radio ${form.onFailure === mode ? "ops__radio--on" : ""}`}>
                <input type="radio" name="chain-on-failure" value={mode} checked={form.onFailure === mode} onChange={() => patch({ onFailure: mode })} />
                <span>
                  <strong>{ON_FAILURE_LABEL[mode]}</strong>
                  <small className="hint">{ON_FAILURE_EXPLANATION[mode]}</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {problem !== null && <p className="hint">{problem}</p>}
        <ErrorLine text={error} />
        <div className="actions">
          <button type="button" className="act act--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="act act--focus"
            disabled={busy || problem !== null}
            onClick={() => {
              if (typeof built !== "string") onSubmit(built);
            }}
          >
            {editing ? "Save chain" : "Create chain"}
          </button>
        </div>
      </div>
    </section>
  );
}
