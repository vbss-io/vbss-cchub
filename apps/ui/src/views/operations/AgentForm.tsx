import { useState } from "react";
import { AREA_MAX, buildAgentPayload, MEMORY_EXPLANATION, MEMORY_MODE_LABEL, MEMORY_MODES, MEMORY_NOTES_MAX, MEMORY_TTL_MAX, type AgentForm as AgentFormState, type AgentPayload } from "../../operations-model";
import type { OpsAgent, OpsProject, OpsSource } from "../../operations-types";
import { EVERY_HOURS_MAX, EVERY_HOURS_MIN, SCHEDULE_KINDS, toggleDay, WEEKDAY_SHORT, type ScheduleKind } from "../../routine-model";
import { isCollectSource } from "../../operations-format";
import { consultOptions, PERMISSION_EXPLANATION, PERMISSION_LABEL, PERMISSION_LEVELS } from "../../operations-collab";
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
  stale: StaleItem[];
  busy: boolean;
  error: string | null;
  onSubmit: (payload: AgentPayload) => void;
  onCancel: () => void;
}

const DAY_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

export function AgentForm({ initial, editing, sources, projects, agents, selfId, sourcesNote, projectsNote, agentsNote, stale, busy, error, onSubmit, onCancel }: Props) {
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
        </fieldset>

        <fieldset className="ops__list">
          <legend>Schedule</legend>
          <label className="check">
            <input type="checkbox" checked={form.scheduled} onChange={(event) => patch({ scheduled: event.target.checked })} />
            Run on a schedule
          </label>
          {form.scheduled && (
            <>
              <div className="rt__row">
                <label className="field rt__grow">
                  <span>Repeats</span>
                  <select className="select" value={form.scheduleKind} onChange={(event) => patch({ scheduleKind: event.target.value as ScheduleKind })}>
                    {SCHEDULE_KINDS.map((kind) => (
                      <option key={kind.key} value={kind.key}>
                        {kind.label}
                      </option>
                    ))}
                  </select>
                </label>
                {form.scheduleKind !== "interval" && (
                  <label className="field">
                    <span>Time</span>
                    <input className="in rt__time" type="time" value={form.time} onChange={(event) => patch({ time: event.target.value })} />
                  </label>
                )}
                {form.scheduleKind === "interval" && (
                  <label className="field">
                    <span>Every (hours)</span>
                    <input className="in rt__time" inputMode="numeric" value={form.everyHours} onChange={(event) => patch({ everyHours: event.target.value })} />
                  </label>
                )}
              </div>
              {form.scheduleKind === "weekdays" && (
                <div className="rt__days" role="group" aria-label="Days">
                  {DAY_ORDER.map((day) => (
                    <button key={day} type="button" className={`pill ${form.days.includes(day) ? "pill--on" : ""}`} aria-pressed={form.days.includes(day)} onClick={() => patch({ days: toggleDay(form.days, day) })}>
                      {WEEKDAY_SHORT[day]}
                    </button>
                  ))}
                </div>
              )}
              {form.scheduleKind === "interval" && (
                <small className="hint">
                  From {EVERY_HOURS_MIN} to {EVERY_HOURS_MAX} hours. Times are in this computer's local time.
                </small>
              )}
            </>
          )}
          <small className="hint">Schedules run through Routines; they fire only while the Delegated plugin is on.</small>
        </fieldset>

        <fieldset className="ops__list">
          <legend>Triggers</legend>
          <ChipPicker
            label="Run when a source changes"
            options={sources.filter(isCollectSource).map((source) => ({ id: source.id, label: source.name }))}
            selected={form.triggerSources}
            empty={sourcesNote ?? "No collect sources yet. Add an MCP source in Collect mode in the Sources tab."}
            onChange={(next) => patch({ triggerSources: next })}
          />
          {form.triggerSources.length > 0 && (
            <label className="field">
              <span>Wait between runs (hours)</span>
              <input className="in rt__time" inputMode="decimal" value={form.debounceHours} onChange={(event) => patch({ debounceHours: event.target.value })} />
              <small>After a change starts a run, further changes within this time do not start another. From 0 to 720.</small>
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
