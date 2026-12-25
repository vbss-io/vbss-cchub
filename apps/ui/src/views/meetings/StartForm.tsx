import { useId, useState, type FormEvent } from "react";
import { MultiSelectDropdown } from "../../components/MultiSelectDropdown";
import type { WorkspaceRecord } from "../../delegation";
import { startMeeting } from "../../meetings-api";
import { useAction } from "../../meetings-hooks";
import { EMPTY_FORM, toStartInput, validateStart, type StartForm as StartFormState, type StartErrors } from "../../meetings-model";
import type { MeetingDetail } from "../../meetings-types";
import type { SessionRecord } from "../../types";
import { sessionChoices } from "./session-choices";

interface Props {
  workspaces: WorkspaceRecord[];
  sessions: Record<string, SessionRecord>;
  onStarted: (detail: MeetingDetail) => void;
  onRejected: () => void;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="meet__toggle">
      <span className="switch">
        <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span className="switch__track" aria-hidden="true" />
      </span>
      {label}
    </label>
  );
}

export function StartForm({ workspaces, sessions, onStarted, onRejected }: Props) {
  const [form, setForm] = useState<StartFormState>(EMPTY_FORM);
  const [submitted, setSubmitted] = useState(false);
  const action = useAction();
  const errorId = useId();
  const errors: StartErrors = submitted ? validateStart(form) : {};
  const choices = sessionChoices(sessions, workspaces, form.workspace);
  const picked = form.sessionIds.length;
  const patch = (next: Partial<StartFormState>) => setForm((current) => ({ ...current, ...next }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(validateStart(form)).length > 0) return;
    void action.run(async () => {
      try {
        onStarted(await startMeeting(toStartInput(form)));
      } catch (err) {
        onRejected();
        throw err;
      }
    }, "Could not start the meeting.");
  };

  return (
    <form className="panel form meet__form" aria-labelledby="meet-start-title" noValidate onSubmit={submit}>
      <h2 id="meet-start-title" className="meet__title">
        Start a meeting
      </h2>
      <div className="meet__fields">
        <label className="field">
          <span>Workspace</span>
          <select
            className="select"
            required
            value={form.workspace}
            aria-invalid={errors.workspace !== undefined}
            aria-describedby={errors.workspace ? `${errorId}-workspace` : undefined}
            onChange={(event) => patch({ workspace: event.target.value, sessionIds: [] })}
          >
            <option value="">Pick a workspace</option>
            {workspaces.map((workspace) => (
              <option key={workspace.name} value={workspace.name}>
                {workspace.name}
              </option>
            ))}
          </select>
          {errors.workspace && (
            <small id={`${errorId}-workspace`} className="error">
              {errors.workspace}
            </small>
          )}
        </label>
        <div className="field">
          <span>Sessions (optional)</span>
          {choices.length > 0 ? (
            <MultiSelectDropdown
              label="Sessions"
              summary={picked === 0 ? "No sessions" : `${picked} ${picked === 1 ? "session" : "sessions"}`}
              options={choices.map((choice) => ({ ...choice, checked: form.sessionIds.includes(choice.id) }))}
              shortcuts={[{ label: "Clear", onClick: () => patch({ sessionIds: [] }), disabled: picked === 0 }]}
              onToggle={(id) =>
                patch({ sessionIds: form.sessionIds.includes(id) ? form.sessionIds.filter((item) => item !== id) : [...form.sessionIds, id] })
              }
            />
          ) : (
            <small>{form.workspace ? "No sessions in this workspace." : "Pick a workspace to choose its sessions."}</small>
          )}
        </div>
      </div>
      <label className="field">
        <span>Focus (optional)</span>
        <textarea className="in area" value={form.focus} placeholder="What is this meeting about? What should the cards focus on?" onChange={(event) => patch({ focus: event.target.value })} />
      </label>
      <label className="field">
        <span>Participants (optional)</span>
        <input className="in" value={form.participants} maxLength={1000} aria-describedby={`${errorId}-people`} onChange={(event) => patch({ participants: event.target.value })} />
        <small id={`${errorId}-people`}>Names and roles, for example: Ana (security), Bruno (network)</small>
      </label>
      <label className="field">
        <span>Title (optional)</span>
        <input className="in" value={form.title} onChange={(event) => patch({ title: event.target.value })} />
      </label>
      <div className="meet__row meet__row--wide" role="group" aria-label="Audio sources" aria-describedby={errors.listen ? `${errorId}-listen` : undefined}>
        <Toggle label="My microphone" checked={form.listenMe} onChange={(listenMe) => patch({ listenMe })} />
        <Toggle label="Computer audio" checked={form.listenOthers} onChange={(listenOthers) => patch({ listenOthers })} />
      </div>
      {errors.listen && (
        <p id={`${errorId}-listen`} className="error" role="alert">
          {errors.listen}
        </p>
      )}
      <ul className="meet__notes">
        <li className="hint">Audio stays on this PC and is never saved. The transcript, excerpts of workspace documents and the history of the sessions you pick are sent to Claude to create cards.</li>
        <li className="hint">Tell everyone in the meeting that it is being transcribed. Some places require their consent.</li>
        <li className="hint">Use headphones to avoid echo.</li>
        <li className="hint">Cards answer what other people ask. To ask something yourself, say Claude or type it.</li>
      </ul>
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
      <div className="meet__row">
        <button type="submit" className="act act--focus meet__start" disabled={action.busy}>
          {action.busy ? "Checking the speech files..." : "Start listening"}
        </button>
      </div>
    </form>
  );
}
