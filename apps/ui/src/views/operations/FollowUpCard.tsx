import { useState } from "react";
import { DEFAULT_LATER_KEY, LATER_OPTIONS, OUTCOME_MAX, outcomePatch, outcomeProblem, postponePatch, resolutionNote } from "../../operations-decisions";
import { projectName } from "../../operations-model";
import { projectsSummary } from "../../operations-readable";
import type { OpsActBody, OpsDecision, OpsDecisionPatch, OpsProject } from "../../operations-types";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { ActionRunLine } from "./ActionRunLine";
import { ActOnThis } from "./ActOnThis";
import { ErrorLine, StateChip } from "./parts";

interface Props {
  decision: OpsDecision;
  projects: OpsProject[];
  now: number;
  busy: boolean;
  canAct?: boolean;
  onAct?: (body: OpsActBody) => Promise<void>;
  onPatch: (patch: OpsDecisionPatch) => void;
  onOpenReport: (id: string) => void;
}

export function FollowUpCard({ decision, projects, now, busy, canAct = false, onAct, onPatch, onOpenReport }: Props) {
  const [recording, setRecording] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [laterKey, setLaterKey] = useState(DEFAULT_LATER_KEY);
  const days = LATER_OPTIONS.find((option) => option.key === laterKey)?.days ?? 7;
  const chosen = decision.chosenOption ?? null;
  const note = resolutionNote(decision);
  const problem = outcomeProblem(outcome);
  const projectsLabel = projectsSummary(decision.projects.map((id) => projectName(projects, id)));

  return (
    <li className="ops__card" aria-label={`Follow up: ${decision.question}`}>
      <div className="ops__cardhead">
        <StateChip label="Follow-up due" tone="pend" />
        <strong className="ops__name">Follow up: {decision.question}</strong>
        <span className="spacer" />
        <button type="button" className="act act--ghost" onClick={() => onOpenReport(decision.reportId)}>
          Open report
        </button>
      </div>
      {chosen !== null && (
        <p className="ops__meta">
          Chosen: <strong>{chosen}</strong>
        </p>
      )}
      {note !== null && note.length > 0 && <p className="ops__text">{note}</p>}
      <p className="ops__meta">
        Resolved {relativeTime(decision.updatedAt)} · Follow-up was due {decision.followUpAt === null || decision.followUpAt === undefined ? "earlier" : formatLocalTime(decision.followUpAt, now)}
        {decision.projects.length > 0 && (
          <>
            {" · "}
            <span className="chip" title={projectsLabel.title ?? undefined}>
              {projectsLabel.text}
            </span>
          </>
        )}
      </p>
      <ActionRunLine decision={decision} now={now} followUp onOpenReport={onOpenReport} />
      {canAct && onAct !== undefined && <ActOnThis decision={decision} busy={busy} onAct={onAct} />}
      {recording ? (
        <div className="ops__ask">
          <label className="field">
            <span>What happened</span>
            <textarea className="in area" value={outcome} onChange={(event) => setOutcome(event.target.value)} />
          </label>
          <small className="hint">
            {outcome.trim().length} of {OUTCOME_MAX} characters
          </small>
          <ErrorLine text={problem} />
          <div className="actions">
            <button type="button" className="act act--ghost" onClick={() => setRecording(false)}>
              Cancel
            </button>
            <button type="button" className="act act--focus" disabled={busy || problem !== null || outcome.trim().length === 0} onClick={() => onPatch(outcomePatch(decision, outcome))}>
              Save outcome
            </button>
          </div>
        </div>
      ) : (
        <div className="ops__followactions">
          <button type="button" className="act act--focus" disabled={busy} onClick={() => setRecording(true)}>
            Record outcome
          </button>
          <select className="select" aria-label="Ask me again in" value={laterKey} onChange={(event) => setLaterKey(event.target.value)}>
            {LATER_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          <button type="button" className="act" disabled={busy} onClick={() => onPatch(postponePatch(decision, days))}>
            Ask me later
          </button>
        </div>
      )}
    </li>
  );
}
