import { useEffect, useRef, useState } from "react";
import { errorText } from "../../hub-request";
import { fetchOpsDecision } from "../../operations-api";
import { ACTION_COST_NOTE, actionFor, actionMayBeCut, actionTarget, actionText, FOLLOW_UP_DEFAULT_DAYS, followUpDays, followUpDaysProblem, noteFitsOption, resolutionProblem, RESOLUTION_MAX } from "../../operations-decisions";
import { agentName } from "../../operations-model";
import type { OpsAgent, OpsDecision, OpsDecisionAction } from "../../operations-types";
import { ErrorLine } from "./parts";

export interface ActionChoice {
  note: string;
  followUpInDays: number | null;
}

interface Props {
  decision: OpsDecision;
  option: string;
  action: OpsDecisionAction;
  agents: OpsAgent[];
  initialNote: string;
  onCancel: () => void;
  onResolveOnly: (choice: ActionChoice) => void;
  onRun: (choice: ActionChoice) => void;
}

function Fact({ label, children, title }: { label: string; children: string; title?: string }) {
  return (
    <div className="ops__fact">
      <dt>{label}</dt>
      <dd title={title}>{children}</dd>
    </div>
  );
}

export function DecisionActionDialog({ decision, option, action, agents, initialNote, onCancel, onResolveOnly, onRun }: Props) {
  const needsFull = actionMayBeCut(action);
  const [full, setFull] = useState<OpsDecisionAction | null>(needsFull ? null : action);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState(initialNote);
  const [follow, setFollow] = useState(true);
  const [days, setDays] = useState(FOLLOW_UP_DEFAULT_DAYS);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  useEffect(() => {
    if (!needsFull) return;
    let live = true;
    fetchOpsDecision(decision.id)
      .then((loaded) => {
        if (!live) return;
        const found = actionFor(loaded, option);
        if (found === null) setLoadError("The action is no longer attached to this option.");
        else setFull(found);
      })
      .catch((err: unknown) => {
        if (live) setLoadError(errorText(err, "Could not load the full text."));
      });
    return () => {
      live = false;
    };
  }, [decision.id, option, needsFull]);

  const shown = full ?? action;
  const noteProblem = resolutionProblem(note) ?? (noteFitsOption(note, option) ? null : `The note is too long to go with this option. Shorten it.`);
  const daysProblem = follow ? followUpDaysProblem(days) : null;
  const invalid = noteProblem !== null || daysProblem !== null;
  const choice: ActionChoice = { note, followUpInDays: follow ? followUpDays(days) : null };
  const canRun = full !== null && !invalid;
  const target = actionTarget(shown);
  const agentLabel = shown.kind === "investigate" ? agentName(agents, shown.agentId) : "";

  return (
    <div className="modal__overlay" onClick={onCancel}>
      <div className="modal modal--wide ops__actiondialog" role="dialog" aria-modal="true" aria-label="Resolve and run" onClick={(event) => event.stopPropagation()}>
        <header className="modal__header">
          <h2>Resolve and run</h2>
        </header>
        <div className="modal__body">
          <dl className="ops__facts">
            <Fact label="Decision">{decision.question}</Fact>
            <Fact label="Chosen option">{option}</Fact>
          </dl>
          <section className="ops__whatruns" aria-label="What will run">
            <h3 className="ops__subhead">What will run</h3>
            <dl className="ops__facts">
              {shown.kind === "investigate" ? (
                <Fact label="Assistant" title={agentLabel}>
                  {agentLabel}
                </Fact>
              ) : (
                <>
                  <Fact label="Workspace" title={target}>
                    {target}
                  </Fact>
                  <Fact label="Title">{shown.title}</Fact>
                </>
              )}
            </dl>
            <span className="ops__factlabel" id="ops-action-text-label">
              {shown.kind === "investigate" ? "Question" : "Prompt"}
            </span>
            {full === null && loadError === null ? (
              <p className="hint" role="status">
                Loading the full text...
              </p>
            ) : (
              full !== null && (
                <pre className="ops__promptbox" tabIndex={0} aria-labelledby="ops-action-text-label">
                  {actionText(full)}
                </pre>
              )
            )}
            {full === null && loadError !== null && <pre className="ops__promptbox" tabIndex={0} aria-labelledby="ops-action-text-label">{actionText(action)}</pre>}
            <ErrorLine text={loadError === null ? null : `${loadError} The text above may be cut, so Resolve and run is unavailable.`} />
            <p className="hint">{ACTION_COST_NOTE[shown.kind]}</p>
          </section>
          <label className="field">
            <span>Resolution note (optional)</span>
            <textarea className="in area" value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          <small className="hint">
            {note.trim().length} of {RESOLUTION_MAX} characters
          </small>
          <ErrorLine text={noteProblem} />
          <div className="ops__followup" role="group" aria-label="Follow-up">
            <label className="ops__pincheck">
              <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
              <span>Check the result in</span>
            </label>
            <input className="in" inputMode="numeric" aria-label="Days until the follow-up" value={days} disabled={!follow} onChange={(event) => setDays(event.target.value)} />
            <span>days</span>
          </div>
          <ErrorLine text={daysProblem} />
        </div>
        <footer className="modal__footer ops__actionfoot">
          <button ref={cancelRef} type="button" className="act act--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="act" disabled={invalid} onClick={() => onResolveOnly(choice)}>
            Resolve only
          </button>
          <button type="button" className="act act--focus" disabled={!canRun} onClick={() => onRun(choice)}>
            Resolve and run
          </button>
        </footer>
      </div>
    </div>
  );
}
