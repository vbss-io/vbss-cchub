import { useEffect, useState } from "react";
import { errorText } from "../../hub-request";
import { fetchOpsDecisions, updateOpsDecision } from "../../operations-api";
import {
  acknowledgePatch,
  DECISION_STATUS_LABEL,
  DECISION_STATUS_TONE,
  DECISION_STATUSES,
  decisionsWithStatus,
  DEFAULT_SNOOZE_KEY,
  reopenPatch,
  resolutionProblem,
  resolvePatch,
  SNOOZE_OPTIONS,
  snoozePatch,
} from "../../operations-decisions";
import { agentName, projectName } from "../../operations-model";
import type { OpsAgent, OpsDecision, OpsDecisionPatch, OpsDecisionStatus, OpsProject } from "../../operations-types";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { ErrorLine, StateChip } from "./parts";

interface Shared {
  agents: OpsAgent[];
  projects: OpsProject[];
  now: number;
  onChanged: () => Promise<void>;
  onOpenReport: (id: string) => void;
}

interface PreviewProps extends Shared {
  decisions: OpsDecision[] | null;
  loadError: string | null;
}

interface InboxProps extends Shared {
  version: number;
  projectId?: string;
}

interface ListProps extends Shared {
  items: OpsDecision[];
  shown: OpsDecisionStatus;
  limit?: number;
}

interface CardProps {
  decision: OpsDecision;
  agents: OpsAgent[];
  projects: OpsProject[];
  now: number;
  busy: boolean;
  onPatch: (patch: OpsDecisionPatch) => void;
  onOpenReport: (id: string) => void;
}

const OPEN_LIMIT = 5;

function DecisionCard({ decision, agents, projects, now, busy, onPatch, onOpenReport }: CardProps) {
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState("");
  const [snoozeKey, setSnoozeKey] = useState(DEFAULT_SNOOZE_KEY);
  const status = decision.status;
  const days = SNOOZE_OPTIONS.find((option) => option.key === snoozeKey)?.days ?? 1;
  const noteProblem = resolutionProblem(note);

  return (
    <li className="ops__card" aria-label={decision.question}>
      <div className="ops__cardhead">
        <strong className="ops__name">{decision.question}</strong>
        <StateChip label={DECISION_STATUS_LABEL[status]} tone={DECISION_STATUS_TONE[status]} />
        <span className="spacer" />
        <button type="button" className="act act--ghost" onClick={() => onOpenReport(decision.reportId)}>
          Open report
        </button>
      </div>
      {decision.options.length > 0 && (
        <ul className="ops__plain">
          {decision.options.map((option) => (
            <li key={option}>{option}</li>
          ))}
        </ul>
      )}
      <p className="ops__meta">
        {agentName(agents, decision.agentId)}
        {decision.projects.length > 0 && <> · {decision.projects.map((id) => projectName(projects, id)).join(", ")}</>} · Owner: {decision.owner ?? "not set"} · Due: {decision.due ?? "not set"} · Asked {relativeTime(decision.createdAt)}
      </p>
      {status === "snoozed" && <p className="ops__meta">{decision.snoozedUntil === null ? "Snoozed until unknown" : `Snoozed until ${formatLocalTime(decision.snoozedUntil, now)}`}</p>}
      {status === "resolved" && <p className="ops__text">{decision.resolution ?? "No resolution note."}</p>}

      {resolving ? (
        <div className="ops__ask">
          <label className="field">
            <span>Resolution note (optional)</span>
            <textarea className="in area" value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          <ErrorLine text={noteProblem} />
          <div className="actions">
            <button type="button" className="act act--ghost" onClick={() => setResolving(false)}>
              Cancel
            </button>
            <button type="button" className="act act--focus" disabled={busy || noteProblem !== null} onClick={() => onPatch(resolvePatch(note))}>
              Confirm resolved
            </button>
          </div>
        </div>
      ) : (
        <div className="ops__cardhead">
          {status === "open" && (
            <button type="button" className="act" disabled={busy} onClick={() => onPatch(acknowledgePatch())}>
              Acknowledge
            </button>
          )}
          {(status === "open" || status === "acknowledged") && (
            <>
              <select className="select" aria-label="Snooze for" value={snoozeKey} onChange={(event) => setSnoozeKey(event.target.value)}>
                {SNOOZE_OPTIONS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
              <button type="button" className="act" disabled={busy} onClick={() => onPatch(snoozePatch(Date.now(), days))}>
                Snooze
              </button>
            </>
          )}
          {status !== "resolved" && (
            <button type="button" className="act act--focus" disabled={busy} onClick={() => setResolving(true)}>
              Resolve
            </button>
          )}
          {status !== "open" && (
            <button type="button" className="act act--ghost" disabled={busy} onClick={() => onPatch(reopenPatch())}>
              Reopen
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function DecisionList({ items, shown, agents, projects, now, onChanged, onOpenReport, limit }: ListProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const all = decisionsWithStatus(items, shown);
  const visible = limit === undefined ? all : all.slice(0, limit);

  const patch = async (decision: OpsDecision, change: OpsDecisionPatch) => {
    setBusy(decision.id);
    setError(null);
    try {
      await updateOpsDecision(decision.id, change);
      await onChanged();
    } catch (err) {
      setError(errorText(err, "Could not update the decision."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <ErrorLine text={error} />
      {visible.length === 0 ? (
        <p className="hint">{shown === "open" ? "No open decisions. Agents raise them in their reports." : `No ${DECISION_STATUS_LABEL[shown].toLowerCase()} decisions.`}</p>
      ) : (
        <ul className="ops__cards" aria-label={`${DECISION_STATUS_LABEL[shown]} decisions`}>
          {visible.map((decision) => (
            <DecisionCard key={decision.id} decision={decision} agents={agents} projects={projects} now={now} busy={busy !== null} onPatch={(change) => void patch(decision, change)} onOpenReport={onOpenReport} />
          ))}
        </ul>
      )}
      {limit !== undefined && all.length > limit && <p className="hint">{all.length - limit} more in Reports.</p>}
    </>
  );
}

export function DecisionsPreview({ decisions, loadError, ...shared }: PreviewProps) {
  return (
    <div className="ops__stack">
      <ErrorLine text={loadError} />
      {decisions === null ? loadError === null && <p className="hint">Loading decisions...</p> : <DecisionList items={decisions} shown="open" limit={OPEN_LIMIT} {...shared} />}
    </div>
  );
}

export function DecisionsInbox({ version, projectId, ...shared }: InboxProps) {
  const [status, setStatus] = useState<OpsDecisionStatus>("open");
  const [loaded, setLoaded] = useState<{ key: string; items: OpsDecision[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const key = `${status}|${projectId ?? ""}`;

  useEffect(() => {
    let cancelled = false;
    fetchOpsDecisions({ status, ...(projectId === undefined ? {} : { projectId }) })
      .then((items) => {
        if (cancelled) return;
        setLoaded({ key, items });
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorText(err, "Could not load the decisions."));
      });
    return () => {
      cancelled = true;
    };
  }, [status, projectId, version, key]);

  const items = loaded?.key === key ? loaded.items : null;

  return (
    <div className="ops__stack">
      <div className="ops__tabs" role="group" aria-label="Decision status">
        {DECISION_STATUSES.map((item) => (
          <button key={item} type="button" className={`pill ${status === item ? "pill--on" : ""}`} aria-pressed={status === item} onClick={() => setStatus(item)}>
            {DECISION_STATUS_LABEL[item]}
            {status === item && items !== null && <span className="pill__count">{items.length}</span>}
          </button>
        ))}
      </div>
      <ErrorLine text={loadError} />
      {items === null ? loadError === null && <p className="hint">Loading decisions...</p> : <DecisionList items={items} shown={status} {...shared} />}
    </div>
  );
}
