import { actionRunElapsed, ACTION_RUN_LABEL, actionRunOf, actRunOrigin, actRunTitle, earlierRuns } from "../../operations-decisions";
import { useTaskLink } from "../../operations-task-link";
import type { OpsDecision, OpsDecisionActionRun } from "../../operations-types";
import { ErrorLine } from "./parts";

interface Props {
  decision: Pick<OpsDecision, "actionRun" | "actionHistory">;
  now: number;
  followUp?: boolean;
  onOpenReport: (id: string) => void;
}

interface LinkProps {
  run: OpsDecisionActionRun;
  earlier: boolean;
  onOpenReport: (id: string) => void;
}

function RunLinks({ run, earlier, onOpenReport }: LinkProps) {
  const openTask = useTaskLink();
  const prefix = earlier ? "Open earlier" : "Open action";
  return (
    <>
      {run.kind === "investigate" && run.reportId !== null && (
        <button type="button" className="act act--ghost" aria-label={`${prefix} report`} onClick={() => onOpenReport(run.reportId as string)}>
          Open report
        </button>
      )}
      {run.kind === "delegate" && run.taskId !== null &&
        (openTask === null ? (
          <span className="chip">Task {run.taskId}</span>
        ) : (
          <button type="button" className="act act--ghost" aria-label={`${prefix} task`} onClick={() => openTask(run.taskId as string)}>
            Open task
          </button>
        ))}
    </>
  );
}

function EarlierRuns({ runs, now, onOpenReport }: { runs: OpsDecisionActionRun[]; now: number; onOpenReport: (id: string) => void }) {
  return (
    <details className="ops__earlier">
      <summary>Earlier actions ({runs.length})</summary>
      <ul className="ops__plain" aria-label="Earlier actions">
        {runs.map((run) => (
          <li key={`${run.startedAt}:${run.agentRunId ?? ""}:${run.taskId ?? ""}`} className="ops__earlierrun">
            <span className="ops__meta">
              {actRunTitle(run)}: <strong>{ACTION_RUN_LABEL[run.status]}</strong>
              {` · ${actionRunElapsed(run, now)}`}
            </span>
            <RunLinks run={run} earlier onOpenReport={onOpenReport} />
            <ErrorLine text={run.error} />
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ActionRunLine({ decision, now, followUp = false, onOpenReport }: Props) {
  const run = actionRunOf(decision);
  if (run === null) return null;
  const elapsed = actionRunElapsed(run, now);
  const earlier = earlierRuns(decision);
  return (
    <div className="ops__actionrun" role="group" aria-label="Action">
      <p className="ops__meta">
        {followUp && run.status !== "running" ? "Action finished: " : "Action: "}
        <strong>{ACTION_RUN_LABEL[run.status]}</strong>
        {` · ${elapsed}`}
      </p>
      {actRunOrigin(run) === "owner" && <span className="chip">Started by you</span>}
      <RunLinks run={run} earlier={false} onOpenReport={onOpenReport} />
      <ErrorLine text={run.error} />
      {earlier.length > 0 && <EarlierRuns runs={earlier} now={now} onOpenReport={onOpenReport} />}
    </div>
  );
}
