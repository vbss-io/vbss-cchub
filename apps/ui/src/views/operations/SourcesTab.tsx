import { Fragment, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import type { WorkspaceRecord } from "../../delegation";
import { errorText } from "../../hub-request";
import { archiveOpsSource, collectOpsSource, createOpsSource, fetchOpsCollections, fetchOpsPresets, testOpsSource, updateOpsSource } from "../../operations-api";
import { COLLECTION_STATUS_LABEL, isCollectSource } from "../../operations-format";
import { useCollecting, useRemote, type OperationsState } from "../../operations-hooks";
import { CREDENTIAL_LABEL, checkProblem, dataOf, emptySourceForm, filterSources, formFromPreset, formFromSource, healthValue, isSnapshotsOnly, loadNote, projectName, sourceProblem, sourceStateView, staleInfo, SOURCE_KIND_LABEL, SOURCE_MODE_LABEL, type SourceFilter } from "../../operations-model";
import { checkVerdict, failureReason, NOT_VERIFIED_LABEL } from "../../operations-problems";
import type { OpsSource, OpsSourceCheck, OpsSourceInput, OpsSourcePreset, OpsUploadResult } from "../../operations-types";
import { relativeTime } from "../../time";
import { CollectionHistory } from "./CollectionHistory";
import { StaleBadge } from "./metrics";
import { ErrorLine, LoadableBlock, RawProblems, SourceProblemView, StateChip } from "./parts";
import { PresetPicker } from "./PresetPicker";
import { SourceForm } from "./SourceForm";
import { SourceUpload } from "./SourceUpload";
import { TableFilesList } from "./TableFiles";

interface Props {
  state: OperationsState;
  workspaces: WorkspaceRecord[];
  filter: SourceFilter | null;
  onShowAll: () => void;
}

const FILTER_TEXT: Readonly<Record<SourceFilter, string>> = {
  attention: "Showing the sources that need attention.",
  waiting: "Showing the sources that are waiting.",
};

type Mode = { kind: "list" } | { kind: "pick" } | { kind: "new"; preset: OpsSourcePreset | null } | { kind: "edit"; source: OpsSource };

async function newestRunId(sourceId: string): Promise<string | null> {
  try {
    return (await fetchOpsCollections(sourceId, 1))[0]?.id ?? null;
  } catch {
    return null;
  }
}

function CollectionFailure({ source, version }: { source: OpsSource; version: number }) {
  const { value } = useRemote(() => fetchOpsCollections(source.id, 1), `failure|${source.id}|${source.lastCollectedAt}`, version, "Could not load the last collection.");
  const kept = useRef<string | null>(null);
  const newest = dataOf(value)?.[0];
  if (newest !== undefined && newest.finishedAt !== null) kept.current = failureReason(newest.error);
  return (
    <p className="ops__meta">
      <StaleBadge title="The last collection failed, so the numbers are from an earlier one." />
      {kept.current !== null && <> {kept.current}</>}
    </p>
  );
}

function CheckPanel({ check, onClose }: { check: OpsSourceCheck; onClose: () => void }) {
  const health = check.health;
  const problem = checkProblem(check);
  const verdict = checkVerdict(check);
  return (
    <div className="ops__check" role="region" aria-label="Test result">
      <div className="ops__cardhead">
        <p>
          <StateChip label={verdict.label} tone={verdict.tone} /> {check.ok || problem === null ? check.summary : problem.message}
        </p>
        <span className="spacer" />
        <button type="button" className="act act--ghost" aria-label="Close test result" onClick={onClose}>
          Close
        </button>
      </div>
      {problem !== null && <RawProblems raw={problem.raw} />}
      <div>
        <h4 className="ops__subhead">Tools</h4>
        {check.tools.length === 0 ? (
          <p className="hint">No tools reported.</p>
        ) : (
          <ul className="ops__chips">
            {check.tools.map((tool) => (
              <li key={tool} className="chip">
                {tool}
              </li>
            ))}
          </ul>
        )}
      </div>
      {health !== null && (
        <div>
          <h4 className="ops__subhead">Health</h4>
          <dl className="details">
            <dt>Sign-in</dt>
            <dd>{CREDENTIAL_LABEL[health.credential.state]}</dd>
            <dt>Coverage</dt>
            <dd>
              {health.coverage.from ?? "-"} to {health.coverage.to ?? "-"}
            </dd>
            <dt>Latest data</dt>
            <dd>{health.latestDataAt ?? "-"}</dd>
            {Object.entries(health.details).map(([key, value]) => (
              <Fragment key={key}>
                <dt>{key}</dt>
                <dd>{healthValue(value)}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

export function SourcesTab({ state, workspaces, filter, onShowAll }: Props) {
  const { sources, projects, since, reload, version } = state;
  const { collecting, gaveUp, start: startCollecting } = useCollecting(reload);
  const projectList = dataOf(projects) ?? [];
  const presets = useRemote(fetchOpsPresets, "presets", version, "Could not load the presets.");
  const presetData = dataOf(presets.value);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, OpsSourceCheck>>({});
  const [archiving, setArchiving] = useState<OpsSource | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Record<string, OpsSource>>({});

  const close = () => {
    setMode({ kind: "list" });
    setFormError(null);
  };

  const submit = async (input: OpsSourceInput) => {
    setBusy("form");
    setFormError(null);
    try {
      if (mode.kind === "edit") await updateOpsSource(mode.source.id, input);
      else await createOpsSource(input);
      await reload();
      setMode({ kind: "list" });
    } catch (err) {
      setFormError(errorText(err, "Could not save the source."));
    } finally {
      setBusy(null);
    }
  };

  const test = async (source: OpsSource) => {
    setBusy(`test:${source.id}`);
    setError(null);
    try {
      const result = await testOpsSource(source.id);
      setChecks((current) => ({ ...current, [source.id]: result.check }));
      await reload();
    } catch (err) {
      setError(errorText(err, "Could not test the source."));
    } finally {
      setBusy(null);
    }
  };

  const collect = async (source: OpsSource) => {
    setBusy(`collect:${source.id}`);
    setError(null);
    setNotice(null);
    try {
      const click = { at: Date.now(), baselineId: await newestRunId(source.id) };
      const started = await collectOpsSource(source.id);
      setNotice(started.status === "queued" ? `Collection of ${source.name} is queued behind another one.` : `Collection of ${source.name} started.`);
      startCollecting(source.id, click);
      await reload();
    } catch (err) {
      setError(errorText(err, "Could not start the collection."));
    } finally {
      setBusy(null);
    }
  };

  const closeCheck = (id: string) =>
    setChecks((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));

  const uploaded = async (result: OpsUploadResult) => {
    setChecks((current) => ({ ...current, [result.source.id]: result.check }));
    setFresh((current) => ({ ...current, [result.source.id]: result.source }));
    await reload();
  };

  const archive = async (source: OpsSource) => {
    setBusy(`archive:${source.id}`);
    setError(null);
    try {
      await archiveOpsSource(source.id);
      await reload();
    } catch (err) {
      setError(errorText(err, "Could not archive the source."));
    } finally {
      setBusy(null);
    }
  };

  const pickerLoading = mode.kind === "pick" && presets.value.status === "loading";
  const nothingToPick = presetData === null || (presetData.presets.length === 0 && presetData.problems.length === 0);
  if (mode.kind === "pick" && (pickerLoading || !nothingToPick)) {
    return <PresetPicker presets={pickerLoading ? null : presetData} onPick={(preset) => setMode({ kind: "new", preset })} onScratch={() => setMode({ kind: "new", preset: null })} onCancel={close} />;
  }

  if (mode.kind === "pick" || mode.kind === "new" || mode.kind === "edit") {
    const preset = mode.kind === "new" ? mode.preset : null;
    return (
      <SourceForm
        key={mode.kind === "edit" ? mode.source.id : `new:${preset?.id ?? ""}`}
        initial={mode.kind === "edit" ? formFromSource(mode.source) : preset === null ? emptySourceForm() : formFromPreset(preset)}
        preset={preset}
        editing={mode.kind === "edit"}
        projects={projectList}
        projectsNote={loadNote(projects, "projects")}
        stale={[{ what: "the projects", info: staleInfo(projects, since.projects) }]}
        workspaces={workspaces}
        busy={busy === "form"}
        error={formError}
        onSubmit={(input) => void submit(input)}
        onCancel={close}
      />
    );
  }

  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h2 className="ops__title">Sources</h2>
        <span className="spacer" />
        <button type="button" className="act act--focus" onClick={() => setMode({ kind: "pick" })}>
          New source
        </button>
      </div>
      <ErrorLine text={error} />
      {notice !== null && (
        <p className="hint" role="status">
          {notice}
        </p>
      )}
      {filter !== null && (
        <p className="hint ops__filter">
          {FILTER_TEXT[filter]}{" "}
          <button type="button" className="act act--ghost" onClick={onShowAll}>
            Show all
          </button>
        </p>
      )}
      <LoadableBlock value={sources} since={since.sources} loading="Loading the sources...">
        {(all) => {
          const list = filterSources(all, filter);
          return all.length === 0 ? (
            <p className="empty">No sources yet. A source is where an agent reads its data: an MCP server, a folder or a workspace.</p>
          ) : list.length === 0 ? (
            <p className="empty">No source matches this filter.</p>
          ) : (
              <ul className="ops__cards">
                {list.map((listed) => {
                  const newer = fresh[listed.id];
                  const source = newer !== undefined && newer.updatedAt > listed.updatedAt ? newer : listed;
                  const check = checks[source.id];
                  const problem = check === undefined ? sourceProblem(source) : null;
                  const stateView = sourceStateView(source);
                  return (
                    <li key={source.id} className="ops__card">
                      <div className="ops__cardhead">
                        <strong className="ops__name">{source.name}</strong>
                        <span className="chip">{SOURCE_KIND_LABEL[source.kind]}</span>
                        {isSnapshotsOnly(source) && <span className="chip">Snapshots only</span>}
                        <StateChip label={stateView.label} tone={stateView.tone} />
                        {busy === `test:${source.id}` && (
                          <span className="muted small" role="status">
                            Testing...
                          </span>
                        )}
                        {collecting.has(source.id) && (
                          <span className="muted small" role="status">
                            Collecting...
                          </span>
                        )}
                        {gaveUp.has(source.id) && !collecting.has(source.id) && (
                          <span className="muted small" role="status">
                            Still collecting, check History later
                          </span>
                        )}
                        <span className="spacer" />
                        {isCollectSource(source) && (
                          <>
                            <button type="button" className="act" disabled={busy !== null || collecting.has(source.id)} onClick={() => void collect(source)}>
                              Collect now
                            </button>
                            <button type="button" className="act" aria-pressed={history === source.id} onClick={() => setHistory(history === source.id ? null : source.id)}>
                              History
                            </button>
                          </>
                        )}
                        {source.kind === "path" && (
                          <button type="button" className="act" aria-pressed={uploading === source.id} onClick={() => setUploading(uploading === source.id ? null : source.id)}>
                            Upload file
                          </button>
                        )}
                        <button type="button" className="act" disabled={busy !== null} onClick={() => void test(source)}>
                          Test
                        </button>
                        <button type="button" className="act" disabled={busy !== null} onClick={() => setMode({ kind: "edit", source })}>
                          Edit
                        </button>
                        <button type="button" className="act act--ghost" disabled={busy !== null} onClick={() => setArchiving(source)}>
                          Archive
                        </button>
                      </div>
                      <p className="ops__meta">
                        {SOURCE_MODE_LABEL[source.mode]}
                        {source.projects.length > 0 && <> · {source.projects.map((id) => projectName(projectList, id)).join(", ")}</>}
                      </p>
                      <p className="ops__meta">
                        {source.lastCheckAt === null ? "Never checked" : `Checked ${relativeTime(source.lastCheckAt)}`}
                        {source.lastCheck !== null && problem === null && <> · {source.lastCheck.summary}</>}
                        {source.lastCheck !== null && problem === null && source.lastCheck.connectionChecked === false && <> · {NOT_VERIFIED_LABEL}</>}
                      </p>
                      {problem !== null && <SourceProblemView problem={problem} />}
                      {isCollectSource(source) && problem?.kind === "setup" && <p className="ops__meta">Not collecting until set up</p>}
                      {isCollectSource(source) && problem?.kind !== "setup" && (
                        <p className="ops__meta">
                          {source.lastCollectedAt === null ? "Never collected" : `Collected ${relativeTime(source.lastCollectedAt)}`}
                          {source.lastCollectionStatus !== null && <> · {COLLECTION_STATUS_LABEL[source.lastCollectionStatus]}</>}
                          {(source.config.kind === "mcp" || source.config.kind === "path") && source.config.collect !== undefined && <> · every {source.config.collect.everyHours} h</>}
                        </p>
                      )}
                      {isCollectSource(source) && source.state === "ready" && source.lastCollectionStatus === "failed" && <CollectionFailure source={source} version={version} />}
                      {check !== undefined && <CheckPanel check={check} onClose={() => closeCheck(source.id)} />}
                      {source.kind === "path" && isCollectSource(source) && source.lastCollectedAt !== null && <TableFilesList sourceId={source.id} version={`${version}|${source.lastCollectedAt}`} />}
                      {history === source.id && <CollectionHistory sourceId={source.id} version={version} />}
                      {uploading === source.id && <SourceUpload source={source} onUploaded={uploaded} />}
                    </li>
                  );
                })}
              </ul>
          );
        }}
      </LoadableBlock>
      {archiving !== null && (
        <ConfirmDialog
          title={`Archive "${archiving.name}"?`}
          body="Agents stop using this source. It can still appear in exported packs while an agent references it."
          confirmLabel="Archive"
          danger
          onCancel={() => setArchiving(null)}
          onConfirm={() => {
            const target = archiving;
            setArchiving(null);
            void archive(target);
          }}
        />
      )}
    </div>
  );
}
