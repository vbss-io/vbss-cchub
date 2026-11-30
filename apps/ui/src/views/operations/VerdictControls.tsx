import { useState, type ReactNode } from "react";
import { OUTCOME_MAX, verdictPatch, verdictProblem } from "../../operations-decisions";
import type { OpsDecisionPatch } from "../../operations-types";
import { ErrorLine } from "./parts";

interface Props {
  busy: boolean;
  onPatch: (patch: OpsDecisionPatch) => void;
  children?: ReactNode;
}

export function VerdictControls({ busy, onPatch, children }: Props) {
  const [note, setNote] = useState("");
  const worked = verdictProblem(true, note);
  const failed = verdictProblem(false, note);
  const short = note.trim().length > 0 && failed !== null && worked === null;
  return (
    <div className="ops__verdict" role="group" aria-label="Result">
      <label className="field">
        <span>How did it go?</span>
        <textarea className="in area" placeholder="What happened?" value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <small className="hint">
        {note.trim().length} of {OUTCOME_MAX} characters
      </small>
      <ErrorLine text={worked !== null ? worked : short ? failed : null} />
      <div className="ops__followactions">
        <button type="button" className="act act--focus" disabled={busy || worked !== null} onClick={() => onPatch(verdictPatch(true, note))}>
          It worked
        </button>
        <span className="ops__verdictbad">
          <button type="button" className="act" disabled={busy || failed !== null} onClick={() => onPatch(verdictPatch(false, note))}>
            It did not work
          </button>
          <small className="hint">Reopens the decision</small>
        </span>
        {children}
      </div>
    </div>
  );
}
