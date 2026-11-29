import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { askOpsAgent, fetchOpsAgent, fetchOpsRuns, fetchOpsStats, runOpsAgent, setOpsAgentState } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import {
  agentName,
  AGENT_STATE_LABEL,
  AGENT_STATE_TONE,
  formatCost,
  formatDuration,
  formatCounted,
  formatTokens,
  projectName,
  RUN_STATUS_LABEL,
  RUN_STATUS_TONE,
  sourceName,
  STATS_WINDOWS,
  stopReasonLabel,
  TRIGGER_LABEL,
} from "../../operations-model";
import { isQueued, PERMISSION_LABEL, talkedRows } from "../../operations-collab";
import type { OpsAgent, OpsAgentState, OpsProject, OpsSource, OpsStats } from "../../operations-types";
import { describeSchedule } from "../../routine-model";
import { relativeTime } from "../../time";
import { BackBar, ErrorLine, Figure, LoadableBlock, Section, StateChip } from "./parts";
import { AgentMemory } from "./AgentMemory";
import { DeferredQuestions } from "./DeferredQuestions";
import { QuestionBox } from "./QuestionBox";

interface Props {
  agent: OpsAgent;
  agents: OpsAgent[];
  sources: OpsSource[];
  projects: OpsProject[];
  version: number;
  onBack: (() => void) | null;
  onEdit: () => void;
  onChanged: () => Promise<void>;
}

const DEFAULT_WINDOW = 30;

function StatsPanel({ stats, sources, agents, stale }: { stats: OpsStats; sources: OpsSource[]; agents: OpsAgent[]; stale: boolean }) {
  const talked = talkedRows(stats.talkedWith);
  return (
    <div className="ops__stats">
      <dl className="details">
        <dt>Runs</dt>
        <dd>
          <Figure count={stats.runs} stale={stale} />
        </dd>
        <dt>Average cost</dt>
        <dd>
          {formatCost(stats.avgCostUsd)}{" "}
          <span className="muted small">
            over <Figure count={stats.pricedRuns} stale={stale} /> priced runs
          </span>
        </dd>
        <dt>Total cost</dt>
        <dd>{formatCost(stats.totalCostUsd)}</dd>
        <dt>Priced runs</dt>
        <dd>
          <Figure count={stats.pricedRuns} stale={stale} /> priced, <Figure count={stats.unpricedRuns} stale={stale} /> unpriced
        </dd>
        <dt>Average tokens</dt>
        <dd>{formatTokens(stats.avgTokensIn, stats.avgTokensOut)}</dd>
        <dt>Average duration</dt>
        <dd>{formatDuration(stats.avgDurationMs)}</dd>
      </dl>
      <div>
        <h4 className="ops__subhead">Sources used per run</h4>
        {stats.sourcesUsed.length === 0 ? (
          <p className="hint">No source use recorded in this window.</p>
        ) : (
          <ul className="ops__plain">
            {stats.sourcesUsed.map((used) => (
              <li key={used.sourceId}>
                {sourceName(sources, used.sourceId)}{" "}
                <span className="muted small">
                  in <Figure count={used.runs} stale={stale} /> runs
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4 className="ops__subhead">Talked with</h4>
        {talked.length === 0 ? (
          <p className="hint">This agent did not talk with other agents in this window.</p>
        ) : (
          <ul className="ops__plain" aria-label="Talked with">
            {talked.map((row) => (
              <li key={row.agentId}>
                {agentName(agents, row.agentId)}{" "}
                <span className="muted small">
                  asked <Figure count={row.asked} stale={stale} />, answered <Figure count={row.answered} stale={stale} />
                </span>
              </li>
            ))}
          </ul>
        )}
        <small className="hint">Asked is what this agent asked them. Answered is what it answered for them.</small>
      </div>
    </div>
  );
}

export function AgentDetail({ agent, agents, sources, projects, version, onBack, onEdit, onChanged }: Props) {
  const [askProject, setAskProject] = useState("");
  const [days, setDays] = useState(DEFAULT_WINDOW);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const detail = useRemote(() => fetchOpsAgent(agent.id), `agent-detail|${agent.id}`, version, "Could not load the revisions.");
  const runs = useRemote(() => fetchOpsRuns(agent.id), `agent-runs|${agent.id}`, version, "Could not load the runs.");
  const stats = useRemote(() => fetchOpsStats(agent.id, days), `agent-stats|${agent.id}|${days}`, version, "Could not load the stats.");

  const act = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChanged();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const started = await runOpsAgent(agent.id);
      setNotice(isQueued(started.queued, started.run.status) ? "Queued behind another run. It starts when the hub is free." : "Run started.");
      await onChanged();
    } catch (err) {
      setError(errorText(err, "Could not start the run."));
    } finally {
      setBusy(false);
    }
  };

  const changeState = (state: OpsAgentState) => void act(() => setOpsAgentState(agent.id, state), "Could not change the agent.");

  const config = agent.config;
  const permissions = config.permissions ?? { level: "read" as const, consults: [] };
  const archived = agent.state === "archived";

  return (
    <div className="ops__stack">
      {onBack !== null && <BackBar onBack={onBack} label="Back to agents" />}
      <div className="ops__cardhead">
        <h2 className="ops__title">{agent.name}</h2>
        <StateChip label={AGENT_STATE_LABEL[agent.state]} tone={AGENT_STATE_TONE[agent.state]} />
        <span className="muted small">Revision {agent.currentRevision}</span>
        <span className="spacer" />
        {(agent.state === "draft" || agent.state === "paused") && (
          <button type="button" className="act act--focus" disabled={busy} onClick={() => changeState("active")}>
            Activate
          </button>
        )}
        {agent.state === "active" && (
          <button type="button" className="act" disabled={busy} onClick={() => changeState("paused")}>
            Pause
          </button>
        )}
        {!archived && (
          <>
            <button type="button" className="act" disabled={busy} onClick={() => void runNow()}>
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
      </div>
      {archived && <p className="hint">This agent is archived and read-only. Its runs, stats and revisions are kept.</p>}
      <ErrorLine text={error} />
      {notice !== null && (
        <p className="hint" role="status">
          {notice}
        </p>
      )}

      <p className="ops__objective">{config.objective}</p>
      <p className="ops__meta">
        {config.schedule === null ? "No schedule" : describeSchedule(config.schedule)} · {config.sources.length} sources · Output {config.outputFormat}
        {config.audience !== null && <> · For {config.audience}</>}
      </p>
      {config.triggers !== undefined && config.triggers.onSourceChange.length > 0 && (
        <p className="ops__meta">
          Also runs when {config.triggers.onSourceChange.map((id) => sourceName(sources, id)).join(", ")} changes
          {config.triggers.debounceHours > 0 ? `, at most once every ${config.triggers.debounceHours} h.` : ", with no wait between runs."}
        </p>
      )}
      {config.triggers?.onBreach === true && (
        <p className="ops__meta">
          Also runs when a limit on a pinned number of its projects is crossed{config.triggers.debounceHours > 0 ? `, at most once every ${config.triggers.debounceHours} h.` : ", with no wait between runs."}
        </p>
      )}
      {config.area !== undefined && config.area !== null && config.area.length > 0 && (
        <p className="ops__meta">
          Area: <strong>{config.area}</strong>
        </p>
      )}
      <p className="ops__meta">
        Permissions: <strong>{PERMISSION_LABEL[permissions.level]}</strong>
        {permissions.consults.length === 0 ? " · Asks no other agent" : ` · May ask ${permissions.consults.map((id) => agentName(agents, id)).join(", ")}`}
      </p>
      <p className="hint">Schedules run through Routines; they fire only while the Delegated plugin is on.</p>

      {!archived && (
        <Section title="Ask">
          <QuestionBox
            label="Ask this agent a question"
            placeholder="What would you like to know?"
            submitLabel="Ask"
            failure="Could not ask the agent."
            success="Question sent. The answer arrives as a report that starts with your question."
            onAsk={async (question) => {
              await askOpsAgent(agent.id, question, askProject === "" ? undefined : askProject);
              await onChanged();
            }}
            extra={
              config.projects.length > 0 ? (
                <label className="field">
                  <span>About</span>
                  <select className="select" value={askProject} onChange={(event) => setAskProject(event.target.value)}>
                    <option value="">All projects</option>
                    {config.projects.map((id) => (
                      <option key={id} value={id}>
                        {projectName(projects, id)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null
            }
          />
        </Section>
      )}

      <Section
        title="Stats"
        actions={
          <div className="runs-origin" role="group" aria-label="Stats window">
            {STATS_WINDOWS.map((size) => (
              <button key={size} type="button" className={`runs-origin__btn ${days === size ? "runs-origin__btn--on" : ""}`} aria-pressed={days === size} onClick={() => setDays(size)}>
                {size} days
              </button>
            ))}
          </div>
        }
      >
        <LoadableBlock value={stats.value} since={stats.since} loading="Loading the stats...">
          {(data, stale) => <StatsPanel stats={data} sources={sources} agents={agents} stale={stale} />}
        </LoadableBlock>
      </Section>

      <Section title="Runs">
        <LoadableBlock value={runs.value} since={runs.since} loading="Loading the runs...">
          {(list) =>
            list.length === 0 ? (
              <p className="hint">No runs yet. Use Run now to start the first one.</p>
            ) : (
              <div className="ops__tablewrap">
                <table className="ops__table">
                  <thead>
                    <tr>
                      <th>Started</th>
                      <th>Trigger</th>
                      <th>Status</th>
                      <th>Duration</th>
                      <th>Stop reason</th>
                      <th>Tokens</th>
                      <th>Cost</th>
                      <th>Sources</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((run) => (
                      <tr key={run.id}>
                        <td>{relativeTime(run.startedAt)}</td>
                        <td>{TRIGGER_LABEL[run.trigger]}</td>
                        <td>
                          <StateChip label={RUN_STATUS_LABEL[run.status]} tone={RUN_STATUS_TONE[run.status]} />
                        </td>
                        <td>{formatDuration(run.durationMs)}</td>
                        <td>{stopReasonLabel(run.stopReason)}</td>
                        <td>
                          {formatTokens(run.tokensIn, run.tokensOut)}
                          {formatCounted(run.tokensCounted) !== null && (
                            <span className="muted small ops__tokencounted" title="Tokens that count toward the limit per run: new input, cache writes and output">
                              {formatCounted(run.tokensCounted)}
                            </span>
                          )}
                        </td>
                        <td>{formatCost(run.costUsd)}</td>
                        <td>{run.sourcesUsed.length === 0 ? "-" : run.sourcesUsed.map((id) => sourceName(sources, id)).join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </LoadableBlock>
      </Section>

      <DeferredQuestions toId={agent.id} toName={agent.name} names={new Map(agents.map((item) => [item.id, item.name]))} version={version} title="Questions waiting for this agent" hideEmpty onChanged={() => void onChanged()} />

      <AgentMemory agent={agent} version={version} />

      <Section title="Revisions">
        <LoadableBlock value={detail.value} since={detail.since} loading="Loading the revisions...">
          {(loaded) =>
            loaded.revisions.length === 0 ? (
              <p className="hint">No revisions recorded.</p>
            ) : (
              <ul className="ops__rows">
                {loaded.revisions.map((revision) => (
                  <li key={revision.revision} className="ops__row">
                    <strong>Revision {revision.revision}</strong>
                    {revision.revision === agent.currentRevision && <span className="tag tag--go">Current</span>}
                    <span className="muted small ops__clip">{revision.config.objective}</span>
                    <span className="spacer" />
                    <time className="muted small">{relativeTime(revision.createdAt)}</time>
                  </li>
                ))}
              </ul>
            )
          }
        </LoadableBlock>
      </Section>

      {archiving && (
        <ConfirmDialog
          title={`Archive "${agent.name}"?`}
          body="The agent stops running and its schedule is removed. Its reports and run history stay."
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
