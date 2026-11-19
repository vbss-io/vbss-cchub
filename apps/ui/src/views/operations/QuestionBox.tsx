import { useState, type ReactNode } from "react";
import { errorText } from "../../hub-request";
import { questionProblem } from "../../operations-decisions";
import { ErrorLine } from "./parts";

interface Props {
  label: string;
  placeholder: string;
  submitLabel: string;
  failure: string;
  success: string;
  disabled?: boolean;
  extra?: ReactNode;
  onAsk: (question: string) => Promise<unknown>;
}

export function QuestionBox({ label, placeholder, submitLabel, failure, success, disabled = false, extra, onAsk }: Props) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const text = question.trim();
  const problem = questionProblem(text);

  const submit = async () => {
    if (text.length === 0) return;
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      await onAsk(text);
      setQuestion("");
      setSent(true);
    } catch (err) {
      setError(errorText(err, failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ops__ask">
      <label className="field">
        <span>{label}</span>
        <textarea className="in area" value={question} placeholder={placeholder} onChange={(event) => setQuestion(event.target.value)} />
      </label>
      <div className="ops__cardhead">
        {extra}
        <span className="spacer" />
        <button type="button" className="act act--focus" disabled={disabled || busy || text.length === 0 || problem !== null} onClick={() => void submit()}>
          {submitLabel}
        </button>
      </div>
      <ErrorLine text={problem ?? error} />
      {sent && (
        <p className="hint" role="status">
          {success}
        </p>
      )}
    </div>
  );
}
