import { useEffect, useRef, useState } from "react";
import { errorText } from "../../hub-request";
import { FOLLOW_UP_DEFAULT_DAYS, followUpDays, followUpDaysProblem, noteFitsOption, orderedActAgents, resolutionProblem, RESOLUTION_MAX } from "../../operations-decisions";
import type { OpsDecision } from "../../operations-types";
import type { ActAvailability } from "./ActOnThis";
import type { ActMode, ActPreset } from "./DecisionActDialog";
import type { ActionChoice } from "./DecisionActionDialog";
import { ErrorLine } from "./parts";

interface Props {
  decision: OpsDecision;
  option: string;
  initialNote: string;
  act: ActAvailability;
  onCancel: () => void;
  onDecide: (choice: ActionChoice) => Promise<void>;
  onSwitch: (mode: ActMode, preset: ActPreset) => void;
}

export function ChooseOptionDialog({ decision, option, initialNote, act, onCancel, onDecide, onSwitch }: Props) {
  const [note, setNote] = useState(initialNote);
  const [follow, setFollow] = useState(false);
  const [days, setDays] = useState(FOLLOW_UP_DEFAULT_DAYS);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    cancelRef.current?.focus();
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, pending]);

  const noteProblem = resolutionProblem(note) ?? (noteFitsOption(note, option) ? null : "The note is too long to go with this option. Shorten it.");
  const daysProblem = follow ? followUpDaysProblem(days) : null;
  const checking = act.status === "loading";
  const invalid = noteProblem !== null || daysProblem !== null || checking;
  const assistant = act.status === "ready" ? (orderedActAgents(act.options.agents)[0] ?? null) : null;
  const presetFor = (mode: ActMode): ActPreset => ({ on: mode === "delegate", option, note, follow, days });

  const decideOnly = async () => {
    setPending(true);
    setProblem(null);
    try {
      await onDecide({ note, followUpInDays: follow ? followUpDays(days) : null });
    } catch (err) {
      if (!live.current) return;
      setPending(false);
      setProblem(errorText(err, "Could not complete the request."));
    }
  };

  return (
    <div className="modal__overlay" onClick={pending ? undefined : onCancel}>
      <div className="modal modal--wide ops__actiondialog" role="dialog" aria-modal="true" aria-label="Choose this option" aria-busy={pending} onClick={(event) => event.stopPropagation()}>
        <header className="modal__header">
          <h2>Choose this option</h2>
        </header>
        <div className="modal__body">
          <dl className="ops__facts">
            <div className="ops__fact">
              <dt>Decision</dt>
              <dd>{decision.question}</dd>
            </div>
            <div className="ops__fact">
              <dt>Chosen option</dt>
              <dd>{option}</dd>
            </div>
          </dl>
          <p className="hint">Nothing runs for this option.</p>
          {(act.status === "loading" || act.status === "ready") && (
            <section className="ops__whatruns ops__wantrun" aria-label="Want something to run?">
              <h3 className="ops__subhead">Want something to run?</h3>
              {checking && (
                <p className="hint" role="status">
                  Checking what can run...
                </p>
              )}
              {act.status === "ready" && (
                <div className="ops__actrow">
                  {assistant !== null && (
                    <button type="button" className="act act--focus" disabled={pending} onClick={() => onSwitch("investigate", presetFor("investigate"))}>
                      Investigate with {assistant.name}...
                    </button>
                  )}
                  <button type="button" className="act" disabled={pending} onClick={() => onSwitch("delegate", presetFor("delegate"))}>
                    Delegate...
                  </button>
                </div>
              )}
            </section>
          )}
          <label className="field">
            <span>Note (optional)</span>
            <textarea className="in area" value={note} disabled={pending} onChange={(event) => setNote(event.target.value)} />
          </label>
          <small className="hint">
            {note.trim().length} of {RESOLUTION_MAX} characters
          </small>
          <ErrorLine text={noteProblem} />
          <div className="ops__followup" role="group" aria-label="Follow-up">
            <label className="ops__pincheck">
              <input type="checkbox" checked={follow} disabled={pending} onChange={(event) => setFollow(event.target.checked)} />
              <span>Check the result in</span>
            </label>
            <input className="in" inputMode="numeric" aria-label="Days until the follow-up" value={days} disabled={!follow || pending} onChange={(event) => setDays(event.target.value)} />
            <span>days</span>
          </div>
          <ErrorLine text={daysProblem} />
        </div>
        {problem !== null && (
          <div className="ops__actionerr">
            <ErrorLine text={problem} />
          </div>
        )}
        <footer className="modal__footer ops__actionfoot">
          <button ref={cancelRef} type="button" className="act act--ghost" disabled={pending} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="act act--focus" disabled={invalid || pending} onClick={() => void decideOnly()}>
            {pending ? "Deciding..." : "Decide only"}
          </button>
        </footer>
      </div>
    </div>
  );
}
