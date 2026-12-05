import { useEffect, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { createOpsProject, deleteOpsProject, exportOpsPack, exportOpsReports, fetchOpsPresets, importOpsPack, saveOpsLimits, saveOpsPresetDirs, saveOpsReportDir, saveOpsReportGit, updateOpsProject } from "../../operations-api";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { bucketTotal, cleanList, dataOf, downloadJson, failedOf, limitField, LOADING, loadedOf, NAME_MAX, parseLimitField, parsePackText, PLAN_ENTITIES, PLAN_ENTITY_LABEL, SLUG_MAX, validateSlug } from "../../operations-model";
import type { Loadable, OpsExportWarning, OpsImportPlan, OpsProject, OpsReportExportSummary, OpsReportGit } from "../../operations-types";
import { ErrorLine, LoadableBlock, ProjectSlug, Section, StringListEditor } from "./parts";
import { PresetProblems } from "./PresetPicker";

function LimitsPanel({ state }: { state: OperationsState }) {
  const limits = dataOf(state.settings)?.limits ?? null;
  const [runs, setRuns] = useState("");
  const [tokens, setTokens] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (limits === null) return;
    setRuns(limitField(limits.maxRunsPerDay));
    setTokens(limitField(limits.maxTokensPerDay));
  }, [limits?.maxRunsPerDay, limits?.maxTokensPerDay]);

  const save = async () => {
    const maxRunsPerDay = parseLimitField(runs, "Runs per day");
    if (typeof maxRunsPerDay === "string") return setError(maxRunsPerDay);
    const maxTokensPerDay = parseLimitField(tokens, "Tokens per day");
    if (typeof maxTokensPerDay === "string") return setError(maxTokensPerDay);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await saveOpsLimits({ maxRunsPerDay, maxTokensPerDay });
      await state.reload();
      setSaved(true);
    } catch (err) {
      setError(errorText(err, "Could not save the limits."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Global limits">
      <LoadableBlock value={state.settings} since={state.since.settings} loading="Loading the limits...">
        {() => (
          <>
            <p className="hint">Limits across every agent together. Leave a field empty for no limit.</p>
            <div className="rt__row">
              <label className="field rt__grow">
                <span>Runs per day</span>
                <input className="in" inputMode="numeric" value={runs} placeholder="No limit" onChange={(event) => setRuns(event.target.value)} />
              </label>
              <label className="field rt__grow">
                <span>Tokens per day</span>
                <input className="in" inputMode="numeric" value={tokens} placeholder="No limit" onChange={(event) => setTokens(event.target.value)} />
              </label>
            </div>
            <ErrorLine text={error} />
            <div className="actions">
              {saved && (
                <span className="muted small" role="status">
                  Limits saved.
                </span>
              )}
              <button type="button" className="act act--focus" disabled={busy || limits === null} onClick={() => void save()}>
                Save limits
              </button>
            </div>
          </>
        )}
      </LoadableBlock>
    </Section>
  );
}

const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\/|\\\\)/;

export const presetDirsProblem = (dirs: readonly string[]): string | null => {
  const bad = dirs.find((dir) => !ABSOLUTE_PATH.test(dir));
  return bad === undefined ? null : `"${bad}" is not an absolute folder path.`;
};

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item, index) => item === b[index]);

function PresetDirsPanel({ state }: { state: OperationsState }) {
  const settings = dataOf(state.settings);
  const saved = settings?.presetDirs;
  const [dirs, setDirs] = useState<string[]>(saved ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const key = JSON.stringify(saved ?? null);
  const presets = useRemote(fetchOpsPresets, "presets", state.version, "Could not load the presets.");

  useEffect(() => {
    setDirs(saved ?? []);
  }, [key]);

  if (settings === undefined || settings === null || saved === undefined) return null;

  const edit = (next: string[]) => {
    setDirs(next);
    setDone(false);
  };
  const cleaned = cleanList(dirs);
  const problem = presetDirsProblem(cleaned);
  const save = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await saveOpsPresetDirs(settings.limits, [...new Set(cleaned)]);
      await state.reload();
      setDone(true);
    } catch (err) {
      setError(errorText(err, "Could not save the preset folders."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Preset folders">
      <p className="hint">Source presets are ready-made starting points for the New source form. Add folders that hold preset files (each one ends in .preset.json). The hub reads them and never runs anything from them.</p>
      <StringListEditor label="Folder" items={dirs} addLabel="Add folder" placeholder="Absolute path of a folder" onChange={edit} />
      {problem !== null && <p className="hint">{problem}</p>}
      <PresetProblems problems={dataOf(presets.value)?.problems ?? []} />
      <ErrorLine text={error} />
      <div className="actions">
        {done && (
          <span className="muted small" role="status">
            Preset folders saved.
          </span>
        )}
        <button type="button" className="act act--focus" disabled={busy || problem !== null || sameList(cleaned, saved)} onClick={() => void save()}>
          Save preset folders
        </button>
      </div>
    </Section>
  );
}

export const exportSummaryText = (summary: OpsReportExportSummary): string => {
  const parts = [`${summary.written} written`, `${summary.skipped} already there`];
  if (summary.failed.length > 0) parts.push(`${summary.failed.length} could not be written`);
  return `Exported to ${summary.dir}: ${parts.join(", ")}.`;
};

function ReportDirPanel({ state }: { state: OperationsState }) {
  const settings = dataOf(state.settings);
  const saved = settings?.reportDir;
  const [dir, setDir] = useState(saved ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    setDir(saved ?? "");
  }, [saved]);

  if (settings === undefined || settings === null || saved === undefined) return null;

  const cleaned = dir.trim();
  const problem = cleaned === "" ? null : presetDirsProblem([cleaned]);
  const changed = cleaned !== (saved ?? "");
  const act = async (action: () => Promise<string>, failure: string) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await action());
    } catch (err) {
      setError(errorText(err, failure));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    act(async () => {
      await saveOpsReportDir(cleaned === "" ? null : cleaned);
      await state.reload();
      return cleaned === "" ? "Reports stay only in the hub." : "Report folder saved.";
    }, "Could not save the report folder.");
  const exportAll = () => act(async () => exportSummaryText(await exportOpsReports()), "Could not export the reports.");
  const git = settings.reportGit;
  const saveGit = (change: Partial<OpsReportGit>) =>
    act(async () => {
      await saveOpsReportGit(change);
      await state.reload();
      return "Git setting saved.";
    }, "Could not save the git setting.");

  return (
    <Section title="Report files">
      <p className="hint">Every new report is also written to this folder as a Markdown file, one folder per agent, so any tool that reads the folder (a notes vault, a repository) sees them. Files are never overwritten. Leave it empty to keep reports only in the hub.</p>
      <label className="field">
        <span>Report folder</span>
        <input
          className="in"
          value={dir}
          placeholder="Absolute path of a folder"
          onChange={(event) => {
            setDir(event.target.value);
            setStatus(null);
          }}
        />
      </label>
      {problem !== null && <p className="hint">{problem}</p>}
      {git !== undefined && (
        <fieldset className="ops__list">
          <legend>Git</legend>
          <label className="ops__pincheck">
            <input type="checkbox" checked={git.commit} disabled={busy || saved === null} onChange={(event) => void saveGit(event.target.checked ? { commit: true } : { commit: false, push: false })} />
            <span>Commit each report to git</span>
          </label>
          <label className="ops__pincheck">
            <input type="checkbox" checked={git.push} disabled={busy || saved === null || !git.commit} onChange={(event) => void saveGit({ push: event.target.checked })} />
            <span>Push after committing</span>
          </label>
          <small className="hint">
            {saved === null
              ? "Set a report folder first. It must be inside a git repository."
              : "Each report becomes its own commit with only that report file, plus the day's daily note for agents that opt in. Nothing else in the repository is staged, changed or committed."}
          </small>
        </fieldset>
      )}
      <ErrorLine text={error} />
      <div className="actions">
        {status !== null && (
          <span className="muted small" role="status">
            {status}
          </span>
        )}
        <button type="button" className="act" disabled={busy || saved === null || changed} onClick={() => void exportAll()}>
          Export existing reports
        </button>
        <button type="button" className="act act--focus" disabled={busy || problem !== null || !changed} onClick={() => void save()}>
          Save report folder
        </button>
      </div>
    </Section>
  );
}

function PlanView({ plan }: { plan: OpsImportPlan }) {
  return (
    <ul className="ops__rows" aria-label="Import plan">
      {PLAN_ENTITIES.map((entity) => {
        const bucket = plan[entity];
        return (
          <li key={entity} className="ops__row ops__row--col">
            <strong>{PLAN_ENTITY_LABEL[entity]}</strong>
            {bucketTotal(bucket) === 0 ? (
              <span className="muted small">Nothing in the pack.</span>
            ) : (
              <span className="small">
                {bucket.create.length} to create, {bucket.update.length} to update, {bucket.unchanged.length} unchanged
              </span>
            )}
            {bucket.create.length > 0 && <span className="muted small">Create: {bucket.create.join(", ")}</span>}
            {bucket.update.length > 0 && <span className="muted small">Update: {bucket.update.join(", ")}</span>}
          </li>
        );
      })}
      {plan.timezone.changed && (
        <li className="ops__row ops__row--col">
          <strong>Timezone</strong>
          <span className="small">
            Timezone: {plan.timezone.current} -&gt; {plan.timezone.next}
          </span>
        </li>
      )}
    </ul>
  );
}

function PackPanel({ state }: { state: OperationsState }) {
  const [warnings, setWarnings] = useState<OpsExportWarning[] | null>(null);
  const [text, setText] = useState("");
  const [plan, setPlan] = useState<{ value: Loadable<OpsImportPlan>; since: number | null } | null>(null);
  const [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const exportPack = async () => {
    setBusy("export");
    setError(null);
    try {
      const { warnings: found, ...pack } = await exportOpsPack();
      downloadJson("operations-pack.json", pack);
      setWarnings(found);
    } catch (err) {
      setError(errorText(err, "Could not export the pack."));
    } finally {
      setBusy(null);
    }
  };

  const edit = (value: string) => {
    setText(value);
    setPlan(null);
    setApplied(false);
  };

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    void file.text().then(edit);
  };

  const importPack = async (dryRun: boolean) => {
    const parsed = parsePackText(text);
    if (!parsed.ok) return setError(parsed.error);
    setBusy("import");
    setError(null);
    setPlan((current) => (current === null ? { value: LOADING, since: null } : current));
    try {
      const result = await importOpsPack(parsed.pack, dryRun);
      setPlan({ value: loadedOf(result.plan), since: Date.now() });
      setApplied(!dryRun);
      if (!dryRun) await state.reload();
    } catch (err) {
      const message = errorText(err, "Could not import the pack.");
      setPlan((current) => ({ value: failedOf(message, current === null ? null : dataOf(current.value)), since: current === null ? null : current.since }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section title="Pack">
      <p className="hint">A pack holds your projects, sources, agents and audiences so you can move them to another machine. Secrets are never included.</p>
      <div className="actions ops__actions-start">
        <button type="button" className="act" disabled={busy !== null} onClick={() => void exportPack()}>
          Export pack
        </button>
      </div>
      {warnings !== null && (
        <div role="region" aria-label="Export warnings">
          {warnings.length === 0 ? (
            <p className="hint">Exported with no warnings.</p>
          ) : (
            <>
              <p className="hint">Some values were removed from the export:</p>
              <ul className="ops__plain">
                {warnings.map((warning, index) => (
                  <li key={index}>
                    {warning.source}: {warning.location} {warning.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      <div className="form">
        <label className="field">
          <span>Import a pack</span>
          <input className="in" type="file" accept="application/json,.json" aria-label="Pack file" onChange={pickFile} />
        </label>
        <label className="field">
          <span>Or paste the pack</span>
          <textarea className="in area" value={text} placeholder="Paste the pack JSON here" onChange={(event) => edit(event.target.value)} />
        </label>
        <div className="actions ops__actions-start">
          <button type="button" className="act" disabled={busy !== null || text.trim().length === 0} onClick={() => void importPack(true)}>
            Check import
          </button>
          {plan !== null && dataOf(plan.value) !== null && !applied && (
            <button type="button" className="act act--focus" disabled={busy !== null} onClick={() => void importPack(false)}>
              Apply import
            </button>
          )}
        </div>
      </div>
      <ErrorLine text={error} />
      {plan !== null && (
        <LoadableBlock value={plan.value} since={plan.since} loading="Checking the import...">
          {(data) => (
            <div>
              <p className="hint" role="status">
                {applied ? "Import applied." : "Nothing is changed yet. Review the plan, then apply it."}
              </p>
              <PlanView plan={data} />
            </div>
          )}
        </LoadableBlock>
      )}
    </Section>
  );
}

function ProjectRow({ project, busy, onSave, onDelete }: { project: OpsProject; busy: boolean; onSave: (next: { name: string; slug: string }) => void; onDelete: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const [slug, setSlug] = useState(project.slug);
  const slugProblem = validateSlug(slug);
  const canSave = !busy && name.trim().length > 0 && slugProblem === null;
  const save = () => {
    if (!canSave) return;
    onSave({ name: name.trim(), slug: slug.trim() });
    setEditing(false);
  };
  const saveOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    save();
  };
  if (editing) {
    return (
      <li className="ops__row ops__row--wrap">
        <input className="in" aria-label={`Name of ${project.name}`} value={name} maxLength={NAME_MAX} onChange={(event) => setName(event.target.value)} onKeyDown={saveOnEnter} />
        <input className="in" aria-label={`Slug of ${project.name}`} value={slug} maxLength={SLUG_MAX} onChange={(event) => setSlug(event.target.value)} onKeyDown={saveOnEnter} />
        <button type="button" className="act act--focus" disabled={!canSave} onClick={save}>
          Save
        </button>
        <button
          type="button"
          className="act act--ghost"
          onClick={() => {
            setName(project.name);
            setSlug(project.slug);
            setEditing(false);
          }}
        >
          Cancel
        </button>
        {slugProblem !== null && <span className="hint">{slugProblem}</span>}
      </li>
    );
  }
  return (
    <li className="ops__row ops__row--wrap">
      <strong className="ops__name">{project.name}</strong>
      <ProjectSlug slug={project.slug} label="Use in sources:" />
      <span className="spacer" />
      <button type="button" className="act" disabled={busy} onClick={() => setEditing(true)}>
        Edit
      </button>
      <button type="button" className="act act--ghost" disabled={busy} onClick={onDelete}>
        Delete
      </button>
    </li>
  );
}

function ProjectsPanel({ state }: { state: OperationsState }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<OpsProject | null>(null);

  const run = async (action: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await state.reload();
      return true;
    } catch (err) {
      setError(errorText(err, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (busy || name.trim().length === 0) return;
    if (await run(() => createOpsProject(name.trim()), "Could not add the project.")) setName("");
  };

  return (
    <Section title="Projects">
      <p className="hint">Projects group agents and sources by what they are about. A source can name its project by the slug shown here.</p>
      <LoadableBlock value={state.projects} since={state.since.projects} loading="Loading the projects...">
        {(list) =>
          list.length === 0 ? (
            <p className="hint">No projects yet.</p>
          ) : (
            <ul className="ops__rows" aria-label="Projects">
              {list.map((project) => (
                <ProjectRow
                  key={`${project.id}:${project.updatedAt}`}
                  project={project}
                  busy={busy}
                  onSave={(next) => void run(() => updateOpsProject(project.id, next), "Could not update the project.")}
                  onDelete={() => setDeleting(project)}
                />
              ))}
            </ul>
          )
        }
      </LoadableBlock>
      <div className="ops__listrow">
        <input className="in" aria-label="New project name" value={name}
          maxLength={NAME_MAX}
          placeholder="Project name"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void add();
          }}
        />
        <button type="button" className="act act--focus" disabled={busy || name.trim().length === 0} onClick={() => void add()}>
          Add project
        </button>
      </div>
      <ErrorLine text={error} />
      {deleting !== null && (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          body="The project is removed. Agents and sources that mention it keep working."
          confirmLabel="Delete"
          danger
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const target = deleting;
            setDeleting(null);
            void run(() => deleteOpsProject(target.id), "Could not delete the project.");
          }}
        />
      )}
    </Section>
  );
}

export function SettingsTab({ state }: { state: OperationsState }) {
  return (
    <div className="ops__stack">
      <LimitsPanel state={state} />
      <PresetDirsPanel state={state} />
      <ReportDirPanel state={state} />
      <PackPanel state={state} />
      <ProjectsPanel state={state} />
    </div>
  );
}
