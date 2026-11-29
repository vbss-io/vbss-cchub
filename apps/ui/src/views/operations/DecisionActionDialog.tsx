import { useEffect, useRef, useState } from "react";
import { errorText } from "../../hub-request";
import { fetchOpsDecision } from "../../operations-api";
import { ACTION_COST_NOTE, actionFor, actionMayBeCut, actionTarget, actionText, FOLLOW_UP_DEFAULT_DAYS, followUpDays, followUpDaysProblem, noteFitsOption, refusalCode, resolutionProblem, RESOLUTION_MAX, STALE_DECISION_TEXT } from "../../operations-decisions";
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
  onResolveOnly: (choice: ActionChoice) => Promise<void>;
  onRun: (choice: ActionChoice, seenUpdatedAt: number, digest: string | undefined) => Promise<void>;
}

interface Seen {
  updatedAt: number;
  action: OpsDecisionAction;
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
  const [seen, setSeen] = useState<Seen | null>(needsFull ? null : { updatedAt: decision.updatedAt, action });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<"run" | "only" | null>(null);
  const [note, setNote] = useState(initialNote);
  const [follow, setFollow] = useState(true);
  const [days, setDays] = useState(FOLLOW_UP_DEFAULT_DAYS);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  const starting = pending !== null;

  useEffect(() => {
    live.current = true;
    cancelRef.current?.focus();
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !starting) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, starting]);

  const load = async (): Promise<boolean> => {
    try {
      const loaded = await fetchOpsDecision(decision.id);
      if (!live.current) return false;
      const found = actionFor(loaded, option);
      if (found === null) {
        setSeen(null);
        setLoadError("The action is no longer attached to this option.");
        return false;
      }
      setSeen({ updatedAt: loaded.updatedAt, action: found });
      setLoadError(null);
      return true;
    } catch (err) {
      if (live.current) {
        setSeen(null);
        setLoadError(errorText(err, "Could not load the full text."));
      }
      return false;
    }
  };

  useEffect(() => {
    if (needsFull) void load();
  }, [decision.id, option, needsFull]);

  const shown = seen?.action ?? action;
  const noteProblem = resolutionProblem(note) ?? (noteFitsOption(note, option) ? null : "The note is too long to go with this option. Shorten it.");
  const daysProblem = follow ? followUpDaysProblem(days) : null;
  const invalid = noteProblem !== null || daysProblem !== null;
  const choice: ActionChoice = { note, followUpInDays: follow ? followUpDays(days) : null };
  const canRun = seen !== null && !invalid && !starting;
  const target = actionTarget(shown);
  const agentLabel = shown.kind === "investigate" ? agentName(agents, shown.agentId) : "";

  const submit = async (kind: "run" | "only", send: () => Promise<void>) => {
    setPending(kind);
    setProblem(null);
    try {
      await send();
    } catch (err) {
      if (!live.current) return;
      setPending(null);
      if (refusalCode(err) === "stale") {
        await load();
        if (live.current) setProblem(STALE_DECISION_TEXT);
        return;
      }
      setProblem(errorText(err, "Could not complete the request."));
    }
  };

  return (
    <div className="modal__overlay" onClick={starting ? undefined : onCancel}>
      <div className="modal modal--wide ops__actiondialog" role="dialog" aria-modal="true" aria-label="Resolve and run" aria-busy={starting} onClick={(event) => event.stopPropagation()}>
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
            <code className="ops__optionbox" aria-label="Option exactly as stored">{`Option: “${option}”`}</code>
            <span className="ops__factlabel" id="ops-action-text-label">
              {shown.kind === "investigate" ? "Question" : "Prompt"}
            </span>
            {seen === null && loadError === null ? (
              <p className="hint" role="status">
                Loading the full text...
              </p>
            ) : (
              <pre className="ops__promptbox" tabIndex={0} aria-labelledby="ops-action-text-label">
                {actionText(shown)}
              </pre>
            )}
            <ErrorLine text={loadError === null ? null : `${loadError} The text above may be cut or out of date, so Resolve and run is unavailable.`} />
            <p className="hint">{ACTION_COST_NOTE[shown.kind]}</p>
          </section>
          <label className="field">
            <span>Resolution note (optional)</span>
            <textarea className="in area" value={note} disabled={starting} onChange={(event) => setNote(event.target.value)} />
          </label>
          <small className="hint">
            {note.trim().length} of {RESOLUTION_MAX} characters
          </small>
          <ErrorLine text={noteProblem} />
          <div className="ops__followup" role="group" aria-label="Follow-up">
            <label className="ops__pincheck">
              <input type="checkbox" checked={follow} disabled={starting} onChange={(event) => setFollow(event.target.checked)} />
              <span>Check the result in</span>
            </label>
            <input className="in" inputMode="numeric" aria-label="Days until the follow-up" value={days} disabled={!follow || starting} onChange={(event) => setDays(event.target.value)} />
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
          <button ref={cancelRef} type="button" className="act act--ghost" disabled={starting} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="act" disabled={invalid || starting} onClick={() => void submit("only", () => onResolveOnly(choice))}>
            {pending === "only" ? "Resolving..." : "Resolve only"}
          </button>
          <button type="button" className="act act--focus" disabled={!canRun} onClick={() => void submit("run", () => onRun(choice, (seen as Seen).updatedAt, (seen as Seen).action.digest))}>
            {pending === "run" ? "Starting..." : "Resolve and run"}
          </button>
        </footer>
      </div>
    </div>
  );
}
