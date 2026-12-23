import { useState, type FormEvent } from "react";
import { askMeeting } from "../../meetings-api";
import { useAction } from "../../meetings-hooks";
import type { MeetingCard } from "../../meetings-types";

export function AskBox({ meetingId, disabled, onCard }: { meetingId: string; disabled: boolean; onCard: (card: MeetingCard) => void }) {
  const [question, setQuestion] = useState("");
  const action = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || action.busy || disabled) return;
    void action.run(async () => {
      onCard(await askMeeting(meetingId, text));
      setQuestion("");
    }, "Could not ask the question.");
  };
  return (
    <form className="meet__ask" onSubmit={submit}>
      <div className="meet__row meet__row--nowrap">
        <input className="in" value={question} aria-label="Ask a question" placeholder="Ask a question about this meeting" disabled={disabled} onChange={(event) => setQuestion(event.target.value)} />
        <button type="submit" className="act act--focus" disabled={disabled || action.busy || question.trim().length === 0}>
          Ask
        </button>
      </div>
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
    </form>
  );
}
