import { useState } from "react";
import type { WorkspaceRecord } from "../../delegation";
import { AGENT_ACCESS_LABEL, AGENT_ACCESS_MODES, buildSourcePayload, projectIdOf, SOURCE_KIND_LABEL, SOURCE_KINDS, SOURCE_MODE_LABEL, SOURCE_MODES, type SourceForm as SourceFormState } from "../../operations-model";
import type { OpsAgentAccess, OpsProject, OpsSourceInput, OpsSourceKind, OpsSourceMode, OpsSourcePreset } from "../../operations-types";
import { ChipPicker, EnvEditor, ErrorLine, StaleBanners, StringListEditor, type StaleItem } from "./parts";
import { PresetGuide } from "./PresetGuide";
import { TableFilesHelp } from "./TableFiles";

interface Props {
  initial: SourceFormState;
  preset?: OpsSourcePreset | null;
  editing: boolean;
  projects: OpsProject[];
  projectsNote: string | null;
  stale: StaleItem[];
  workspaces: WorkspaceRecord[];
  busy: boolean;
  error: string | null;
  onSubmit: (payload: OpsSourceInput) => void;
  onCancel: () => void;
}

export function SourceForm({ initial, preset = null, editing, projects, projectsNote, stale, workspaces, busy, error, onSubmit, onCancel }: Props) {
  const [form, setForm] = useState<SourceFormState>(initial);
  const patch = (change: Partial<SourceFormState>) => setForm((current) => ({ ...current, ...change }));
  const built = buildSourcePayload(form);
  const problem = typeof built === "string" ? built : null;

  return (
    <section className="panel ops__form" aria-label={editing ? "Edit source" : "New source"}>
      <h3>{editing ? "Edit source" : "New source"}</h3>
      <StaleBanners items={stale} />
      {preset !== null && <PresetGuide preset={preset} onTemplateCreated={(path) => setForm((current) => (current.kind === "mcp" && current.envFile.trim() === "" ? { ...current, envFile: path } : current))} />}
      <div className="form">
        <div className="rt__row">
          <label className="field rt__grow">
            <span>Kind</span>
            <select className="select" value={form.kind} disabled={editing} onChange={(event) => patch({ kind: event.target.value as OpsSourceKind, agentAccess: "tools" })}>
              {SOURCE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {SOURCE_KIND_LABEL[kind]}
                </option>
              ))}
            </select>
          </label>
          <label className="field rt__grow">
            <span>Mode</span>
            <select className="select" value={form.mode} onChange={(event) => patch({ mode: event.target.value as OpsSourceMode })}>
              {SOURCE_MODES.map((mode) => (
                <option key={mode} value={mode} disabled={mode !== "collect" && form.agentAccess === "snapshots"}>
                  {SOURCE_MODE_LABEL[mode]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {form.agentAccess === "snapshots" && <p className="hint">Set agent access to tools and snapshots before leaving collect mode.</p>}
        <label className="field">
          <span>Name</span>
          <input className="in" value={form.name} onChange={(event) => patch({ name: event.target.value })} />
        </label>
        <ChipPicker label="Projects" options={projects.map((project) => ({ id: project.id, label: project.name }))} selected={[...new Set(form.projects.map((reference) => projectIdOf(projects, reference)))]} empty={projectsNote ?? "No projects yet. Add them in Settings."} onChange={(next) => patch({ projects: next })} />

        {form.kind === "mcp" && (
          <>
            <label className="field">
              <span>Server name</span>
              <input className="in" value={form.serverName} placeholder="my-server" onChange={(event) => patch({ serverName: event.target.value })} />
              <small>Lowercase letters, numbers and dashes.</small>
            </label>
            <label className="field">
              <span>Command</span>
              <input className="in" value={form.command} placeholder="npx" onChange={(event) => patch({ command: event.target.value })} />
            </label>
            <StringListEditor label="Arguments" items={form.args} addLabel="Add argument" onChange={(args) => patch({ args })} />
            <EnvEditor pairs={form.env} onChange={(env) => patch({ env })} />
            <label className="field">
              <span>Env file</span>
              <input className="in" value={form.envFile} placeholder="Absolute path of a file with the secrets" onChange={(event) => patch({ envFile: event.target.value })} />
              <small>Secrets go in the env file, never in the fields above.</small>
            </label>
            {form.mode === "collect" && (
              <fieldset className="ops__list">
                <legend>Collection</legend>
                <small className="hint">The hub reads this server on a schedule and keeps the numbers, without using an agent.</small>
                <div className="rt__row">
                  <label className="field rt__grow">
                    <span>Collect every (hours)</span>
                    <input className="in" inputMode="decimal" value={form.collectEveryHours} onChange={(event) => patch({ collectEveryHours: event.target.value })} />
                    <small>From 1 to 168.</small>
                  </label>
                  <label className="field rt__grow">
                    <span>Look back (days)</span>
                    <input className="in" inputMode="numeric" value={form.collectLookbackDays} onChange={(event) => patch({ collectLookbackDays: event.target.value })} />
                    <small>From 1 to 400.</small>
                  </label>
                  <label className="field rt__grow">
                    <span>Change threshold (%)</span>
                    <input className="in" inputMode="decimal" value={form.collectThresholdPct} onChange={(event) => patch({ collectThresholdPct: event.target.value })} />
                    <small>A value that moves more than this counts as a change.</small>
                  </label>
                </div>
                <label className="field">
                  <span>Agent access</span>
                  <select className="select" value={form.agentAccess} onChange={(event) => patch({ agentAccess: event.target.value as OpsAgentAccess })}>
                    {AGENT_ACCESS_MODES.map((access) => (
                      <option key={access} value={access}>
                        {AGENT_ACCESS_LABEL[access]}
                      </option>
                    ))}
                  </select>
                  <small>With snapshots only, agents read the numbers the hub collected and never call this server.</small>
                </label>
              </fieldset>
            )}
          </>
        )}

        {form.kind === "path" && (
          <>
            <label className="field">
              <span>Path</span>
              <input className="in" value={form.path} placeholder="Absolute path of a folder" onChange={(event) => patch({ path: event.target.value })} />
            </label>
            <StringListEditor label="Excluded paths" items={form.excludePaths} addLabel="Add exclusion" placeholder="A folder or file to leave out" hint="Start with / to match from the source root." onChange={(excludePaths) => patch({ excludePaths })} />
            {form.mode === "collect" && (
              <fieldset className="ops__list">
                <legend>Collection</legend>
                <label className="field">
                  <span>Collect every (hours)</span>
                  <input className="in" inputMode="decimal" value={form.collectEveryHours} onChange={(event) => patch({ collectEveryHours: event.target.value })} />
                  <small>From 1 to 168. The hub reads the *.metrics.csv files of the folder on this schedule.</small>
                </label>
              </fieldset>
            )}
            <TableFilesHelp />
          </>
        )}

        {form.kind === "workspace" && (
          <>
            <label className="field">
              <span>Workspace</span>
              <select className="select" value={form.workspace} onChange={(event) => patch({ workspace: event.target.value })}>
                {form.workspace === "" && <option value="">Pick a workspace</option>}
                {workspaces.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
                {form.workspace !== "" && !workspaces.some((item) => item.name === form.workspace) && <option value={form.workspace}>{form.workspace}</option>}
              </select>
            </label>
            <StringListEditor label="MCP server names" items={form.mcpServers} addLabel="Add server" placeholder="Name of a server the workspace already has" onChange={(mcpServers) => patch({ mcpServers })} />
            <StringListEditor label="Excluded paths" items={form.excludePaths} addLabel="Add exclusion" placeholder="A folder or file to leave out" hint="Start with / to match from the source root." onChange={(excludePaths) => patch({ excludePaths })} />
          </>
        )}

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
            {editing ? "Save source" : "Create source"}
          </button>
        </div>
      </div>
    </section>
  );
}
