import { useState } from "react";
import { errorText } from "../../hub-request";
import { updateOpsDecision } from "../../operations-api";
import {
  acknowledgePatch,
  DECISION_STATUS_LABEL,
  DECISION_STATUS_TONE,
  DECISION_STATUSES,
  decisionCounts,
  decisionsWithStatus,
  DEFAULT_SNOOZE_KEY,
  reopenPatch,
  resolvePatch,
  SNOOZE_OPTIONS,
  snoozePatch,
} from "../../operations-decisions";
import { agentName, projectName } from "../../operations-model";
import type { OpsAgent, OpsDecision, OpsDecisionPatch, OpsDecisionStatus, OpsProject } from "../../operations-types";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { ErrorLine, StateChip } from "./parts";

interface Props {
  decisions: OpsDecision[];
  agents: OpsAgent[];
  projects: OpsProject[];
  now: number;
  mode: "inbox" | "open";
  loadError: string | null;
  onChanged: () => Promise<void>;
  onOpenReport: (id: string) => void;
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
          <div className="actions">
            <button type="button" className="act act--ghost" onClick={() => setResolving(false)}>
              Cancel
            </button>
            <button type="button" className="act act--focus" disabled={busy} onClick={() => onPatch(resolvePatch(note))}>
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

export function DecisionsInbox({ decisions, agents, projects, now, mode, loadError, onChanged, onOpenReport }: Props) {
  const [status, setStatus] = useState<OpsDecisionStatus>("open");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const counts = decisionCounts(decisions);
  const shown = mode === "open" ? "open" : status;
  const all = decisionsWithStatus(decisions, shown);
  const visible = mode === "open" ? all.slice(0, OPEN_LIMIT) : all;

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
    <div className="ops__stack">
      {mode === "inbox" && (
        <div className="ops__tabs" role="group" aria-label="Decision status">
          {DECISION_STATUSES.map((item) => (
            <button key={item} type="button" className={`pill ${status === item ? "pill--on" : ""}`} aria-pressed={status === item} onClick={() => setStatus(item)}>
              {DECISION_STATUS_LABEL[item]}
              <span className="pill__count">{counts[item]}</span>
            </button>
          ))}
        </div>
      )}
      <ErrorLine text={loadError} />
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
      {mode === "open" && all.length > OPEN_LIMIT && <p className="hint">{all.length - OPEN_LIMIT} more in Reports.</p>}
    </div>
  );
}
