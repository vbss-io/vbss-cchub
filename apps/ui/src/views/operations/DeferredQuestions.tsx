import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { dismissOpsDeferredQuestion, fetchOpsDeferredQuestions } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { OpsDeferredQuestion } from "../../operations-types";
import { relativeTime } from "../../time";
import { ErrorLine, Section } from "./parts";

interface Props {
  fromId?: string;
  toId: string;
  toName: string;
  names: ReadonlyMap<string, string>;
  version: number | string;
  count?: number;
  title?: string;
  hideEmpty?: boolean;
  onChanged?: () => void;
}

const plural = (count: number): string => `${count} ${count === 1 ? "question" : "questions"}`;

export function DeferredQuestions({ fromId, toId, toName, names, version, count, title, hideEmpty = false, onChanged }: Props) {
  const [refresh, setRefresh] = useState(0);
  const [dismissing, setDismissing] = useState<OpsDeferredQuestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const found = useRemote(() => fetchOpsDeferredQuestions({ from: fromId, to: toId }), `deferred|${fromId ?? ""}|${toId}`, `${version}|${refresh}`, "Could not load the questions.");
  const list = dataOf(found.value);
  const loading = found.value.status === "loading";
  const unsupported = found.value.status === "loaded" && list === null;

  if (hideEmpty && (loading || unsupported || (list !== null && list.length === 0))) return null;

  const dismiss = async (question: OpsDeferredQuestion) => {
    setBusy(true);
    setError(null);
    try {
      await dismissOpsDeferredQuestion(question.id);
      setRefresh((value) => value + 1);
      onChanged?.();
    } catch (err) {
      setError(errorText(err, "Could not dismiss the question."));
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <div className="ops__qwrap">
      <ErrorLine text={found.value.status === "failed" && list === null ? found.value.error : null} />
      <ErrorLine text={error} />
      {loading && <p className="hint">Loading the questions...</p>}
      {unsupported && <p className="hint">{count === undefined ? "This version of CC Hub cannot list the questions." : `${plural(count)} waiting. This version of CC Hub cannot list them.`}</p>}
      {list !== null && list.length === 0 && <p className="hint">No questions are waiting.</p>}
      {list !== null && list.length > 0 && (
        <ul className="ops__qlist" aria-label="Pending questions">
          {list.map((question) => (
            <li key={question.id} className="ops__qcard">
              <p className="ops__meta">
                {fromId === undefined ? <span title={names.get(question.fromAgentId) ?? "Unknown agent"}>{`From ${names.get(question.fromAgentId) ?? "an agent"} · `}</span> : null}
                Asked {relativeTime(question.createdAt)}
              </p>
              <p className="ops__text ops__preline ops__qtext">{question.question}</p>
              <div className="ops__qactions">
                <button type="button" className="act act--ghost" disabled={busy} onClick={() => setDismissing(question)}>
                  Dismiss
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {dismissing !== null && (
        <ConfirmDialog
          title="Dismiss this question?"
          body={`${toName} will not see it in its next run. This cannot be undone.`}
          confirmLabel="Dismiss"
          danger
          onCancel={() => setDismissing(null)}
          onConfirm={() => {
            const question = dismissing;
            setDismissing(null);
            void dismiss(question);
          }}
        />
      )}
    </div>
  );

  return title === undefined ? body : <Section title={title}>{body}</Section>;
}
