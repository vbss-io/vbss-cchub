import { useState } from "react";
import { errorText } from "../../hub-request";
import { customizeOpsDashboard, resetOpsDashboard, revertOpsDashboard, saveOpsDashboard } from "../../operations-api";
import { layoutText, parseLayoutText, type DashView, type DashWarning } from "../../operations-dashboard";
import type { OpsAgent } from "../../operations-types";
import { relativeTime } from "../../time";
import { ErrorLine } from "./parts";

interface Props {
  view: DashView;
  agents: readonly OpsAgent[];
  onChanged: () => Promise<void>;
  onClose: () => void;
}

export const assistantsFor = (agents: readonly OpsAgent[]): OpsAgent[] => agents.filter((agent) => agent.state !== "archived" && agent.config.permissions?.level === "hub-actions");

export function DashboardCustomize({ view, agents, onChanged, onClose }: Props) {
  const assistants = assistantsFor(agents);
  const [prompt, setPrompt] = useState("");
  const [agentId, setAgentId] = useState(assistants[0]?.id ?? "");
  const [text, setText] = useState(() => layoutText(view.layout));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<DashWarning[]>([]);

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      setNote(await action());
    } catch (err) {
      setError(errorText(err, "The change could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  const ask = () =>
    run(async () => {
      await customizeOpsDashboard(prompt.trim(), agentId);
      setPrompt("");
      await onChanged();
      return "The assistant is working on it. A proposed layout shows up here when it is ready.";
    });

  const save = () =>
    run(async () => {
      const parsed = parseLayoutText(text);
      if ("error" in parsed) throw new Error(parsed.error);
      const saved = await saveOpsDashboard(parsed.layout);
      setWarnings(saved.warnings);
      setText(layoutText(saved.layout));
      await onChanged();
      return "Saved.";
    });

  const revert = (id: string) =>
    run(async () => {
      const next = await revertOpsDashboard(id);
      setText(layoutText(next.layout));
      await onChanged();
      return "Reverted.";
    });

  const reset = () =>
    run(async () => {
      const next = await resetOpsDashboard();
      setText(layoutText(next.layout));
      setWarnings([]);
      await onChanged();
      return "Back to the default layout.";
    });

  return (
    <section className="ops-dash__panel" aria-label="Customize the dashboard">
      <div className="ops__sectionhead">
        <h2>Customize</h2>
        <span className="spacer" />
        <button type="button" className="act act--ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="ops-dash__panelgrid">
        <div className="ops__stack">
          <h3 className="ops-dash__label">Customize with a prompt</h3>
          {assistants.length === 0 ? (
            <p className="hint">No assistant can propose a layout yet. Give an assistant the hub-actions level in Manage.</p>
          ) : (
            <>
              <label className="field">
                <span>Request</span>
                <textarea value={prompt} rows={3} maxLength={1000} placeholder="For example: show costs first and one page per project" onChange={(event) => setPrompt(event.target.value)} />
              </label>
              <label className="field">
                <span>Assistant</span>
                <select value={agentId} onChange={(event) => setAgentId(event.target.value)}>
                  {assistants.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <button type="button" className="act" disabled={busy || prompt.trim().length === 0 || agentId === ""} onClick={() => void ask()}>
                  Customize with a prompt
                </button>
              </div>
              <p className="muted small">The assistant only proposes a layout. You preview it and apply or discard it; numbers always come from the collected data.</p>
            </>
          )}
          <h3 className="ops-dash__label">Versions</h3>
          {view.versions.length === 0 ? (
            <p className="muted small">No saved versions yet.</p>
          ) : (
            <ul className="ops-dash__versions">
              {view.versions.map((version) => (
                <li key={version.id}>
                  <span>
                    {relativeTime(version.savedAt)}
                    {version.note !== null ? ` · ${version.note}` : ""}
                    {version.custom ? "" : " · default"}
                  </span>
                  <button type="button" className="act act--ghost" disabled={busy} onClick={() => void revert(version.id)}>
                    Revert
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div>
            <button type="button" className="act act--ghost" disabled={busy || view.source === "default"} onClick={() => void reset()}>
              Back to default
            </button>
          </div>
        </div>
        <div className="ops__stack">
          <h3 className="ops-dash__label">Edit layout as JSON</h3>
          <textarea className="ops-dash__json" aria-label="Layout JSON" value={text} rows={16} spellCheck={false} onChange={(event) => setText(event.target.value)} />
          <div>
            <button type="button" className="act" disabled={busy} onClick={() => void save()}>
              Save layout
            </button>
          </div>
          <ErrorLine text={error} />
          {note !== null && (
            <p className="hint" role="status">
              {note}
            </p>
          )}
          {warnings.length > 0 && (
            <ul className="ops-dash__warnings">
              {warnings.map((warning) => (
                <li key={warning.path}>
                  <code>{warning.path}</code> {warning.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
