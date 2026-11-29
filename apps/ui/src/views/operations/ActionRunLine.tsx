import { actionRunElapsed, ACTION_RUN_LABEL, actionRunOf } from "../../operations-decisions";
import { useTaskLink } from "../../operations-task-link";
import type { OpsDecision } from "../../operations-types";
import { ErrorLine } from "./parts";

interface Props {
  decision: Pick<OpsDecision, "actionRun">;
  now: number;
  followUp?: boolean;
  onOpenReport: (id: string) => void;
}

export function ActionRunLine({ decision, now, followUp = false, onOpenReport }: Props) {
  const openTask = useTaskLink();
  const run = actionRunOf(decision);
  if (run === null) return null;
  const elapsed = actionRunElapsed(run, now);
  return (
    <div className="ops__actionrun" role="group" aria-label="Action">
      <p className="ops__meta">
        {followUp && run.status !== "running" ? "Action finished: " : "Action: "}
        <strong>{ACTION_RUN_LABEL[run.status]}</strong>
        {` · ${elapsed}`}
      </p>
      {run.kind === "investigate" && run.reportId !== null && (
        <button type="button" className="act act--ghost" aria-label="Open action report" onClick={() => onOpenReport(run.reportId as string)}>
          Open report
        </button>
      )}
      {run.kind === "delegate" && run.taskId !== null &&
        (openTask === null ? (
          <span className="chip">Task {run.taskId}</span>
        ) : (
          <button type="button" className="act act--ghost" aria-label="Open action task" onClick={() => openTask(run.taskId as string)}>
            Open task
          </button>
        ))}
      <ErrorLine text={run.error} />
    </div>
  );
}
