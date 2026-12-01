import { useState } from "react";
import { actionRunElapsed, ACTION_RUN_LABEL, actionRunOf, actRunOrigin, actRunTitle, earlierRuns, SUMMARY_CLAMP_AT } from "../../operations-decisions";
import { agentName } from "../../operations-model";
import { useTaskLink } from "../../operations-task-link";
import type { OpsAgent, OpsDecision, OpsDecisionActionRun } from "../../operations-types";
import { relativeTime } from "../../time";
import { ErrorLine } from "./parts";

interface Props {
  decision: Pick<OpsDecision, "actionRun" | "actionHistory">;
  agents?: readonly OpsAgent[];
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
  return (
    <>
      {run.kind === "investigate" && run.reportId !== null && (
        <button type="button" className="act act--ghost" aria-label={earlier ? "Open earlier report" : "Open full report"} onClick={() => onOpenReport(run.reportId as string)}>
          Open full report
        </button>
      )}
      {run.kind === "delegate" && run.taskId !== null &&
        (openTask === null ? (
          <span className="chip">Task {run.taskId}</span>
        ) : (
          <button type="button" className="act act--ghost" aria-label={earlier ? "Open earlier task" : "Open task"} onClick={() => openTask(run.taskId as string)}>
            Open task
          </button>
        ))}
    </>
  );
}

function Summary({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > SUMMARY_CLAMP_AT;
  return (
    <>
      <p className={`ops__summary ${long && !open ? "ops__summary--clamped" : ""}`}>{text}</p>
      {long && (
        <button type="button" className="act act--ghost ops__summary-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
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

export function ActionRunLine({ decision, agents = [], now, followUp = false, onOpenReport }: Props) {
  const run = actionRunOf(decision);
  if (run === null) return null;
  const elapsed = actionRunElapsed(run, now);
  const earlier = earlierRuns(decision);
  const owner = actRunOrigin(run) === "owner" ? <span className="chip">Started by you</span> : null;
  if (run.status === "running") {
    const lead = run.kind === "investigate" ? `Investigating with ${run.agentId === null || run.agentId === undefined ? "an assistant" : agentName(agents as OpsAgent[], run.agentId)}` : "Task running";
    return (
      <div className="ops__actionrun" role="group" aria-label="Action">
        <p className="ops__strip" role="status">
          <span className="ops__spin" aria-hidden="true" />
          {`${lead} · started ${relativeTime(run.startedAt)} · ${elapsed}`}
        </p>
        {owner}
        {earlier.length > 0 && <EarlierRuns runs={earlier} now={now} onOpenReport={onOpenReport} />}
      </div>
    );
  }
  return (
    <div className="ops__actionrun" role="group" aria-label="Action">
      <section className="ops__result" aria-label="Result">
        <div className="ops__resulthead">
          <strong>Result</strong>
          <p className="ops__meta">
            {followUp ? "Action finished: " : "Action: "}
            <strong>{ACTION_RUN_LABEL[run.status]}</strong>
            {` · ${elapsed}`}
          </p>
          {owner}
        </div>
        {run.summary !== null && run.summary !== undefined && run.summary.length > 0 && <Summary text={run.summary} />}
        <ErrorLine text={run.error} />
        <div className="ops__resultbtns">
          <RunLinks run={run} earlier={false} onOpenReport={onOpenReport} />
        </div>
      </section>
      {earlier.length > 0 && <EarlierRuns runs={earlier} now={now} onOpenReport={onOpenReport} />}
    </div>
  );
}
