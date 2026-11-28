import { useEffect, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { cancelOpsChainRun, fetchOpsChainRuns, runOpsChain, setOpsChainState } from "../../operations-api";
import {
  agentsInChain,
  CANCELS_ACTIVE_RUN,
  chainRunStatusLabel,
  chainRunTone,
  CHAIN_STATE_LABEL,
  CHAIN_STATE_TONE,
  durationText,
  isChainRunning,
  ON_FAILURE_EXPLANATION,
  ON_FAILURE_LABEL,
  ownScheduleConflicts,
} from "../../operations-chains";
import { FLOW_POLL_MS, STEP_LABEL, stepTone } from "../../operations-flow-model";
import { useRemote } from "../../operations-hooks";
import { dataOf, TRIGGER_LABEL } from "../../operations-model";
import type { OpsAgent, OpsChain, OpsChainRun, OpsChainState } from "../../operations-types";
import { describeSchedule, formatLocalTime } from "../../routine-model";
import { BackBar, ErrorLine, LoadableBlock, Section, StateChip } from "./parts";

interface Props {
  chain: OpsChain;
  agents: readonly OpsAgent[];
  now: number;
  nextAt: number | null;
  version: number;
  onBack: (() => void) | null;
  onEdit: () => void;
  onOpenFlow: () => void;
  onChanged: () => Promise<void>;
}

function RunRow({ run, names, now, busy, onCancel }: { run: OpsChainRun; names: ReadonlyMap<string, string>; now: number; busy: boolean; onCancel: (id: string) => void }) {
  return (
    <li className="ops__row ops-chain__run">
      <details className="ops__details">
        <summary>
          <StateChip label={chainRunStatusLabel(run.status)} tone={chainRunTone(run.status)} /> {TRIGGER_LABEL[run.trigger]} · {formatLocalTime(run.startedAt, now)} · {durationText(run, now)}
        </summary>
        <ul className="ops__plain" aria-label="Steps">
          {run.steps.map((step) => (
            <li key={`${step.stage}-${step.agentId}`}>
              Stage {step.stage + 1}: {names.get(step.agentId) ?? "Unknown agent"} <StateChip label={STEP_LABEL[step.status]} tone={stepTone(step.status)} />
              {step.note !== null && <span className="muted small"> {step.note}</span>}
            </li>
          ))}
        </ul>
      </details>
      {run.status === "running" && (
        <button type="button" className="act" disabled={busy} onClick={() => onCancel(run.id)}>
          Cancel run
        </button>
      )}
    </li>
  );
}

export function ChainDetail({ chain, agents, now, nextAt, version, onBack, onEdit, onOpenFlow, onChanged }: Props) {
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [pausing, setPausing] = useState(false);
  const runs = useRemote(() => fetchOpsChainRuns(chain.id), `chain-runs|${chain.id}`, `${version}:${tick}`, "Could not load the runs.");
  const list = dataOf(runs.value) ?? [];
  const live = isChainRunning(list);
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setTick((current) => current + 1), FLOW_POLL_MS);
    return () => clearInterval(timer);
  }, [live]);

  const act = async (action: () => Promise<unknown>, fallback: string, done: string | null) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done !== null) setNotice(done);
      setTick((current) => current + 1);
      await onChanged();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const changeState = (state: OpsChainState) => void act(() => setOpsChainState(chain.id, state), "Could not change the chain.", null);

  const config = chain.config;
  const archived = chain.state === "archived";
  const conflicts = ownScheduleConflicts(agentsInChain(config.stages.map((stage) => stage.agents)), config.schedule !== null && chain.state === "active", agents);

  return (
    <div className="ops__stack">
      {onBack !== null && <BackBar onBack={onBack} label="Back to chains" />}
      <div className="ops__cardhead">
        <h2 className="ops__title">{chain.name}</h2>
        <StateChip label={CHAIN_STATE_LABEL[chain.state]} tone={CHAIN_STATE_TONE[chain.state]} />
        <span className="spacer" />
        {(chain.state === "paused") && (
          <button type="button" className="act act--focus" disabled={busy} onClick={() => changeState("active")}>
            Activate
          </button>
        )}
        {chain.state === "active" && (
          <button type="button" className="act" disabled={busy} onClick={() => setPausing(true)}>
            Pause
          </button>
        )}
        {archived && (
          <button type="button" className="act act--focus" disabled={busy} onClick={() => changeState("paused")}>
            Restore
          </button>
        )}
        {!archived && (
          <>
            <button type="button" className="act" disabled={busy || live} onClick={() => void act(() => runOpsChain(chain.id), "Could not start the chain.", "Chain started.")}>
              Run now
            </button>
            <button type="button" className="act" disabled={busy} onClick={onEdit}>
              Edit
            </button>
            <button type="button" className="act act--ghost" disabled={busy} onClick={() => setArchiving(true)}>
              Archive
            </button>
          </>
        )}
        <button type="button" className="act act--ghost" onClick={onOpenFlow}>
          See on the Flow map
        </button>
      </div>
      {notice !== null && (
        <p className="hint" role="status">
          {notice}
        </p>
      )}
      <ErrorLine text={error} />
      {config.description !== null && <p className="ops__meta">{config.description}</p>}
      <p className="ops__meta">
        {config.schedule === null ? "No schedule. It runs only when you start it." : describeSchedule(config.schedule)}
        {nextAt !== null && chain.state === "active" && ` · Next run ${formatLocalTime(nextAt, now)}`}
      </p>
      {conflicts.length > 0 && (
        <p className="callout callout--warn" role="status">
          These agents also have their own schedule, so they may run on their own as well as in this chain: {conflicts.join(", ")}.
        </p>
      )}

      <Section title="Order">
        <div className="ops-chain__stages">
          {config.stages.map((stage, index) => (
            <section key={index} className="ops-chain__stage" aria-label={`Stage ${index + 1}`}>
              <div className="ops-chain__stagehead">
                <strong>Stage {index + 1}</strong>
              </div>
              <ul className="ops__plain ops-chain__agents">
                {stage.agents.map((id) => (
                  <li key={id} className="ops-chain__agent">
                    {names.get(id) ?? "Unknown agent"}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <p className="hint">
          {ON_FAILURE_LABEL[config.onFailure]}. {ON_FAILURE_EXPLANATION[config.onFailure]}
        </p>
      </Section>

      <Section title="Runs">
        <LoadableBlock value={runs.value} since={runs.since} loading="Loading the runs..." banner={false} quiet>
          {(data) =>
            data.length === 0 ? (
              <p className="hint">No runs yet. Use Run now to start the first one.</p>
            ) : (
              <ul className="ops__rows" aria-label="Chain runs">
                {data.map((run) => (
                  <RunRow key={run.id} run={run} names={names} now={now} busy={busy} onCancel={(id) => void act(() => cancelOpsChainRun(id), "Could not cancel the run.", "Cancelled. The agent that is running now finishes first.")} />
                ))}
              </ul>
            )
          }
        </LoadableBlock>
      </Section>

      {pausing && (
        <ConfirmDialog
          title={`Pause "${chain.name}"?`}
          body={`The chain does not run on its schedule until you activate it again. ${CANCELS_ACTIVE_RUN}`}
          confirmLabel="Pause"
          onCancel={() => setPausing(false)}
          onConfirm={() => {
            setPausing(false);
            changeState("paused");
          }}
        />
      )}

      {archiving && (
        <ConfirmDialog
          title={`Archive "${chain.name}"?`}
          body={`The chain stops running and its schedule is removed. ${CANCELS_ACTIVE_RUN} Its run history stays. The agents in it are not changed.`}
          confirmLabel="Archive"
          danger
          onCancel={() => setArchiving(false)}
          onConfirm={() => {
            setArchiving(false);
            changeState("archived");
          }}
        />
      )}
    </div>
  );
}
