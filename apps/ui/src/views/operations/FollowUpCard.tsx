import { useState } from "react";
import { DEFAULT_LATER_KEY, dueForResult, LATER_OPTIONS, postponePatch, resolutionNote } from "../../operations-decisions";
import { projectName } from "../../operations-model";
import { projectsSummary } from "../../operations-readable";
import type { OpsActBody, OpsAgent, OpsDecision, OpsDecisionPatch, OpsProject } from "../../operations-types";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { ActionRunLine } from "./ActionRunLine";
import { ActOnThis } from "./ActOnThis";
import { StateChip } from "./parts";
import { VerdictControls } from "./VerdictControls";

interface Props {
  decision: OpsDecision;
  agents?: OpsAgent[];
  projects: OpsProject[];
  now: number;
  busy: boolean;
  canAct?: boolean;
  onAct?: (body: OpsActBody) => Promise<void>;
  onPatch: (patch: OpsDecisionPatch) => void;
  onOpenReport: (id: string) => void;
}

export function FollowUpCard({ decision, agents = [], projects, now, busy, canAct = false, onAct, onPatch, onOpenReport }: Props) {
  const [laterKey, setLaterKey] = useState(DEFAULT_LATER_KEY);
  const days = LATER_OPTIONS.find((option) => option.key === laterKey)?.days ?? 7;
  const chosen = decision.chosenOption ?? null;
  const note = resolutionNote(decision);
  const ready = dueForResult(decision);
  const lead = ready ? "Result ready" : "Follow up";
  const projectsLabel = projectsSummary(decision.projects.map((id) => projectName(projects, id)));

  return (
    <li className="ops__card" aria-label={`${lead}: ${decision.question}`}>
      <div className="ops__cardhead">
        <StateChip label={ready ? "Result ready" : "Follow-up due"} tone="pend" />
        <strong className="ops__name">
          {lead}: {decision.question}
        </strong>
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
        Decided {relativeTime(decision.updatedAt)} · Follow-up was due {decision.followUpAt === null || decision.followUpAt === undefined ? "earlier" : formatLocalTime(decision.followUpAt, now)}
        {decision.projects.length > 0 && (
          <>
            {" · "}
            <span className="chip" title={projectsLabel.title ?? undefined}>
              {projectsLabel.text}
            </span>
          </>
        )}
      </p>
      <ActionRunLine decision={decision} agents={agents} now={now} followUp onOpenReport={onOpenReport} />
      {canAct && onAct !== undefined && <ActOnThis decision={decision} busy={busy} onAct={onAct} />}
      <VerdictControls busy={busy} onPatch={onPatch}>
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
      </VerdictControls>
    </li>
  );
}
