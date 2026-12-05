import { useState } from "react";
import { AREA_MAX, BREACH_HINT, buildAgentPayload, MEMORY_EXPLANATION, MEMORY_MODE_LABEL, MEMORY_MODES, MEMORY_NOTES_MAX, MEMORY_TTL_MAX, TOKEN_LIMIT_HINT, type AgentForm as AgentFormState, type AgentPayload } from "../../operations-model";
import type { OpsAgent, OpsProject, OpsSource } from "../../operations-types";
import { isCollectSource } from "../../operations-format";
import { consultOptions, PERMISSION_EXPLANATION, PERMISSION_LABEL, PERMISSION_LEVELS } from "../../operations-collab";
import { ScheduleFields } from "./ScheduleFields";
import { ChipPicker, ErrorLine, StaleBanners, StringListEditor, type StaleItem } from "./parts";

interface Props {
  initial: AgentFormState;
  editing: boolean;
  sources: OpsSource[];
  projects: OpsProject[];
  agents: OpsAgent[];
  selfId: string | null;
  sourcesNote: string | null;
  projectsNote: string | null;
  agentsNote: string | null;
  reportGitCommit?: boolean;
  stale: StaleItem[];
  busy: boolean;
  error: string | null;
  onSubmit: (payload: AgentPayload) => void;
  onCancel: () => void;
}

export function AgentForm({ initial, editing, sources, projects, agents, selfId, sourcesNote, projectsNote, agentsNote, reportGitCommit = false, stale, busy, error, onSubmit, onCancel }: Props) {
  const [form, setForm] = useState<AgentFormState>(initial);
  const patch = (change: Partial<AgentFormState>) => setForm((current) => ({ ...current, ...change }));
  const built = buildAgentPayload(form);
  const problem = typeof built === "string" ? built : null;

  return (
    <section className="panel ops__form" aria-label={editing ? "Edit agent" : "New agent"}>
      <h3>{editing ? "Edit agent" : "New agent"}</h3>
      <StaleBanners items={stale} />
      <div className="form">
        <label className="field">
          <span>Name</span>
          <input className="in" value={form.name} onChange={(event) => patch({ name: event.target.value })} />
        </label>
        <label className="field">
          <span>Objective</span>
          <textarea className="in area" value={form.objective} onChange={(event) => patch({ objective: event.target.value })} />
          <small>What the agent is here to find out or keep an eye on.</small>
        </label>
        <label className="field">
          <span>Instructions</span>
          <textarea className="in area" value={form.instructions} onChange={(event) => patch({ instructions: event.target.value })} />
          <small>How it should work: what to compare, what to cite, what to avoid.</small>
        </label>
        <StringListEditor
          label="Expected outcomes"
          items={form.expectedOutcomes}
          addLabel="Add outcome"
          placeholder="Something the report must answer"
          onChange={(expectedOutcomes) => patch({ expectedOutcomes })}
        />
        <ChipPicker label="Projects" options={projects.map((project) => ({ id: project.id, label: project.name }))} selected={form.projects} empty={projectsNote ?? "No projects yet. Add them in Settings."} onChange={(next) => patch({ projects: next })} />
        <ChipPicker label="Sources" options={sources.map((source) => ({ id: source.id, label: source.name }))} selected={form.sources} empty={sourcesNote ?? "No sources yet. Add one in the Sources tab."} onChange={(next) => patch({ sources: next })} />
        <label className="field">
          <span>Area (optional)</span>
          <input className="in" value={form.area} maxLength={AREA_MAX} placeholder="For example Finance or Security" onChange={(event) => patch({ area: event.target.value })} />
          <small>A label that groups agents that work on the same kind of thing.</small>
        </label>
        <label className="field">
          <span>Model (optional)</span>
          <input className="in" value={form.model} placeholder="Default model" onChange={(event) => patch({ model: event.target.value })} />
        </label>

        <fieldset className="ops__list">
          <legend>Limits</legend>
          <div className="rt__row">
            <label className="field rt__grow">
              <span>Max turns</span>
              <input className="in" inputMode="numeric" value={form.maxTurns} onChange={(event) => patch({ maxTurns: event.target.value })} />
            </label>
            <label className="field rt__grow">
              <span>Max minutes</span>
              <input className="in" inputMode="numeric" value={form.maxDurationMin} onChange={(event) => patch({ maxDurationMin: event.target.value })} />
            </label>
            <label className="field rt__grow">
              <span>Tokens per run</span>
              <input className="in" inputMode="numeric" value={form.maxTokensPerRun} placeholder="No limit" onChange={(event) => patch({ maxTokensPerRun: event.target.value })} />
            </label>
            <label className="field rt__grow">
              <span>Runs per day</span>
              <input className="in" inputMode="numeric" value={form.maxRunsPerDay} placeholder="No limit" onChange={(event) => patch({ maxRunsPerDay: event.target.value })} />
            </label>
          </div>
          <small className="hint">{TOKEN_LIMIT_HINT}</small>
        </fieldset>

        <ScheduleFields value={form} hint="Schedules run through Routines; they fire only while the Delegated plugin is on." onChange={patch} />

        <fieldset className="ops__list">
          <legend>Triggers</legend>
          <ChipPicker
            label="Run when a source changes"
            options={sources.filter(isCollectSource).map((source) => ({ id: source.id, label: source.name }))}
            selected={form.triggerSources}
            empty={sourcesNote ?? "No collect sources yet. Add an MCP source in Collect mode in the Sources tab."}
            onChange={(next) => patch({ triggerSources: next })}
          />
          <label className="ops__pincheck">
            <input type="checkbox" checked={form.onBreach} onChange={(event) => patch({ onBreach: event.target.checked })} />
            <span>Run when a limit is crossed</span>
          </label>
          <small className="hint">{BREACH_HINT}</small>
          {(form.triggerSources.length > 0 || form.onBreach) && (
            <label className="field">
              <span>Wait between runs (hours)</span>
              <input className="in rt__time" inputMode="decimal" value={form.debounceHours} onChange={(event) => patch({ debounceHours: event.target.value })} />
              <small>After a change or a crossed limit starts a run, further ones within this time do not start another. From 0 to 720.</small>
            </label>
          )}
        </fieldset>

        <fieldset className="ops__list">
          <legend>Permissions</legend>
          <div role="radiogroup" aria-label="Permission level" className="ops__radios">
            {PERMISSION_LEVELS.map((level) => (
              <label key={level} className={`ops__radio ${form.permissionLevel === level ? "ops__radio--on" : ""}`}>
                <input type="radio" name="permission-level" value={level} checked={form.permissionLevel === level} onChange={() => patch({ permissionLevel: level })} />
                <span>
                  <strong>{PERMISSION_LABEL[level]}</strong>
                  <small className="hint">{PERMISSION_EXPLANATION[level]}</small>
                </span>
              </label>
            ))}
          </div>
          <ChipPicker
            label="Agents it may ask"
            options={consultOptions(agents, selfId, form.consults)}
            selected={form.consults}
            empty={agentsNote ?? "No other agents yet. Create another agent to let this one ask it."}
            onChange={(next) => patch({ consults: next })}
          />
          <small className="hint">An agent can only ask the agents listed here. Questions are answered from the other agent's own sources.</small>
        </fieldset>

        <fieldset className="ops__list">
          <legend>Memory</legend>
          <small className="hint">{MEMORY_EXPLANATION}</small>
          <div role="radiogroup" aria-label="Memory mode" className="ops__radios">
            {MEMORY_MODES.map((mode) => (
              <label key={mode} className={`ops__radio ${form.memoryMode === mode ? "ops__radio--on" : ""}`}>
                <input type="radio" name="memory-mode" value={mode} checked={form.memoryMode === mode} onChange={() => patch({ memoryMode: mode })} />
                <span>
                  <strong>{MEMORY_MODE_LABEL[mode]}</strong>
                </span>
              </label>
            ))}
          </div>
          {form.memoryMode === "notes" && (
            <div className="rt__row">
              <label className="field rt__grow">
                <span>Max notes</span>
                <input className="in" inputMode="numeric" value={form.memoryMaxNotes} onChange={(event) => patch({ memoryMaxNotes: event.target.value })} />
                <small>From 1 to {MEMORY_NOTES_MAX}. The least recently confirmed note is dropped first.</small>
              </label>
              <label className="field rt__grow">
                <span>Keep for (days)</span>
                <input className="in" inputMode="numeric" value={form.memoryTtlDays} onChange={(event) => patch({ memoryTtlDays: event.target.value })} />
                <small>From 1 to {MEMORY_TTL_MAX}.</small>
              </label>
            </div>
          )}
        </fieldset>

        <label className="field">
          <span>Audience</span>
          <input className="in" value={form.audience} placeholder="Who reads the report" onChange={(event) => patch({ audience: event.target.value })} />
        </label>
        <label className="field">
          <span>Output format</span>
          <input className="in" value={form.outputFormat} onChange={(event) => patch({ outputFormat: event.target.value })} />
        </label>
        <label className="ops__pincheck">
          <input type="checkbox" checked={form.commitDailyNote} onChange={(event) => patch({ commitDailyNote: event.target.checked })} />
          <span>Also commit the day's daily note with this agent's report</span>
        </label>
        <small className="hint">
          {reportGitCommit
            ? "When this agent's report is committed to git, the daily note of the report's date goes into the same commit, if it exists and has changes."
            : "Takes effect once reports are committed to git. Turn that on in the Settings tab."}
        </small>
        <StringListEditor
          label="Stop conditions"
          items={form.stopConditions}
          addLabel="Add stop condition"
          placeholder="When to stop and report what is known"
          onChange={(stopConditions) => patch({ stopConditions })}
        />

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
            {editing ? "Save agent" : "Create agent"}
          </button>
        </div>
      </div>
    </section>
  );
}
