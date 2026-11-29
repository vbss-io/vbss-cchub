import { useState, type ReactNode } from "react";
import { IconClose } from "../../icons";
import { errorText } from "../../hub-request";
import { runOpsAgent, runOpsChain } from "../../operations-api";
import { isQueued, statusLabel } from "../../operations-collab";
import { agentStateLabel, agentView, attentionLines, chainNext, chainNextAts, chainRunLabel, LEVEL_LABEL, memberships, sourceView, stageSummary, stepLabel, stepTone, waitingForAnswers } from "../../operations-flow-model";
import { AGENT_STATE_TONE } from "../../operations-model";
import type { OpsFlow } from "../../operations-types";
import { describeSchedule } from "../../routine-model";
import { relativeTime } from "../../time";
import { parseTalkId } from "../../operations-flow-layout";
import { DeferredQuestions } from "./DeferredQuestions";
import { StateChip } from "./parts";

export interface FlowActions {
  onOpenAgent: (id: string) => void;
  onOpenSources: () => void;
  onOpenNeeds: () => void;
  onOpenChain: (id: string) => void;
  onChanged: () => void;
}

interface Props extends FlowActions {
  flow: OpsFlow;
  selected: string;
  now: number;
  onClose: () => void;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ops-flow-inspect__row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const names = (list: readonly string[]): ReactNode =>
  list.length === 0 ? (
    <span className="muted">None</span>
  ) : (
    <ul className="ops__plain">
      {list.map((name, index) => (
        <li key={`${name}-${index}`}>{name}</li>
      ))}
    </ul>
  );

export function FlowDetails({ flow, selected, now, onClose, onOpenAgent, onOpenSources, onOpenNeeds, onOpenChain, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const agents = new Map(flow.agents.map((agent) => [agent.id, agent]));
  const sources = new Map(flow.sources.map((source) => [source.id, source]));
  const waiting = waitingForAnswers(flow);
  const agentName = (id: string): string => agents.get(id)?.name ?? "Unknown agent";
  const sourceName = (id: string): string => sources.get(id)?.name ?? "Unknown source";
  const [kind, ...rest] = selected.split(":");
  const id = rest.join(":");

  const start = async (action: () => Promise<boolean>, fallback: string) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const queued = await action();
      setNotice(queued ? "Queued behind another run. It starts when the hub is free." : "Started.");
      onChanged();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const runAgent = async (agentId: string): Promise<boolean> => {
    const started = await runOpsAgent(agentId);
    return isQueued(started.queued, started.run.status);
  };

  const runChain = async (chainId: string): Promise<boolean> => {
    await runOpsChain(chainId);
    return false;
  };

  const frame = (title: string, label: string, rows: ReactNode, actions: ReactNode, extra: ReactNode = null) => (
    <aside className="ops-flow-inspect" aria-label={`${label} details`}>
      <div className="ops-flow-inspect__head">
        <div>
          <span className="ops-flow-inspect__kind">{label}</span>
          <h3 className="ops-flow-inspect__title">{title}</h3>
        </div>
        <button type="button" className="act act--icon" aria-label="Clear selection" title="Clear selection" onClick={onClose}>
          <IconClose />
        </button>
      </div>
      <dl className="ops-flow-inspect__rows">{rows}</dl>
      {extra}
      {notice !== null && (
        <p className="hint" role="status">
          {notice}
        </p>
      )}
      {error !== null && (
        <p className="error ops__error" role="alert">
          {error}
        </p>
      )}
      <div className="ops-flow-inspect__actions">{actions}</div>
    </aside>
  );

  const pair = parseTalkId(selected);
  if (pair !== null) {
    const talk = flow.conversations.filter((item) => item.from === pair.from && item.to === pair.to);
    const fromName = agentName(pair.from);
    const toName = agentName(pair.to);
    const target = agents.get(pair.to);
    const live = talk.find((item) => item.kind === "answering") ?? talk.find((item) => item.kind === "asking") ?? null;
    const waitingCount = talk.filter((item) => item.kind === "deferred").reduce((sum, item) => sum + (item.count ?? 1), 0);
    const liveQuestion = live?.items?.[0]?.question ?? null;
    return frame(
      `${fromName} asked ${toName}`,
      "Conversation",
      <>
        {live !== null && <Row label="Right now">{live.kind === "asking" ? `${fromName} is asking ${toName} and waits for the answer.` : `${toName} is answering ${fromName}.`}</Row>}
        {live !== null && liveQuestion !== null && (
          <Row label="Question">
            <span className="ops__preline">{liveQuestion}</span>
          </Row>
        )}
        {live === null && waitingCount === 0 && <Row label="Right now">Nothing is waiting between them.</Row>}
      </>,
      <>
        <button type="button" className="act act--focus ops-flow-inspect__btn" title={`Open ${toName}`} onClick={() => onOpenAgent(pair.to)}>
          <span className="ops-flow-inspect__btntext">Open {toName}</span>
        </button>
        <button type="button" className="act ops-flow-inspect__btn" title={`Run ${toName} now`} disabled={busy || target === undefined || target.running !== null} onClick={() => void start(() => runAgent(pair.to), "Could not start the run.")}>
          <span className="ops-flow-inspect__btntext">Run {toName} now</span>
        </button>
        <button type="button" className="act ops-flow-inspect__btn" title={`Open ${fromName}`} onClick={() => onOpenAgent(pair.from)}>
          <span className="ops-flow-inspect__btntext">Open {fromName}</span>
        </button>
      </>,
      waitingCount > 0 || talk.some((item) => item.kind === "deferred") ? (
        <section className="ops-flow-inspect__questions" aria-label="Questions for next run">
          <h4 className="ops-flow-inspect__subhead">Questions for next run</h4>
          <DeferredQuestions fromId={pair.from} toId={pair.to} toName={toName} names={new Map([...agents].map(([key, value]) => [key, value.name]))} version={`${waitingCount}`} count={waitingCount} onChanged={onChanged} />
          <p className="hint">Run {toName} now answers them in that run. It costs like one run.</p>
        </section>
      ) : null,
    );
  }

  if (kind === "agent") {
    const agent = agents.get(id);
    if (agent === undefined) return null;
    const viaChain = chainNextAts(flow).get(agent.id) ?? null;
    const view = agentView(agent, now, waiting.has(agent.id), viaChain);
    const asks = flow.conversations.filter((item) => item.from === id);
    const asked = flow.conversations.filter((item) => item.to === id);
    const chains = memberships(flow.chains).get(id) ?? [];
    const askedBy = flow.agents.filter((item) => item.consults.includes(id)).map((item) => item.name);
    const talking = [
      ...asks.map((item) => `${item.kind === "deferred" ? "Left a question for" : item.kind === "answering" ? "Being answered by" : "Asking"} ${agentName(item.to)}`),
      ...asked.map((item) => `${item.kind === "deferred" ? "Has a question waiting from" : item.kind === "answering" ? "Answering" : "Being asked by"} ${agentName(item.from)}`),
    ];
    const canRun = !agent.running;
    return frame(
      agent.name,
      "Agent",
      <>
        <Row label="Area">{agent.area !== null && agent.area.trim().length > 0 ? agent.area : "No area"}</Row>
        <Row label="State">
          <StateChip label={agentStateLabel(agent.state)} tone={AGENT_STATE_TONE[agent.state as keyof typeof AGENT_STATE_TONE] ?? "muted"} />
        </Row>
        <Row label="What it can do">{LEVEL_LABEL[agent.level]}</Row>
        <Row label="Right now">{view.live === null && !waiting.has(agent.id) ? "Idle" : view.status}</Row>
        <Row label="Last run">{agent.lastRun === null ? "Has not run yet" : `${statusLabel(agent.lastRun.status)}${agent.lastRun.finishedAt === null ? "" : `, ${relativeTime(agent.lastRun.finishedAt)}`}`}</Row>
        <Row label="Schedule">{agent.schedule === null ? (agent.nextRunAt === null && viaChain !== null && agent.state !== "paused" ? view.next : "Not scheduled") : `${describeSchedule(agent.schedule)}. ${view.next}`}</Row>
        <Row label="Reads">{names(agent.sources.map(sourceName))}</Row>
        <Row label="Can ask">{names(agent.consults.map(agentName))}</Row>
        <Row label="Asked by">{names(askedBy)}</Row>
        {talking.length > 0 && <Row label="Talking">{names(talking)}</Row>}
        <Row label="In chains">{names(chains.map((item) => `${item.chainName}, stage ${item.stage}`))}</Row>
        <Row label="Memory">{agent.memoryNotes === 0 ? "No notes" : `${agent.memoryNotes} ${agent.memoryNotes === 1 ? "note" : "notes"}`}</Row>
        {agent.onBreach === true && <Row label="Limits">Runs when a pinned number crosses a limit</Row>}
      </>,
      <>
        <button type="button" className="act act--focus" onClick={() => onOpenAgent(agent.id)}>
          Open agent
        </button>
        <button type="button" className="act" disabled={busy || !canRun} onClick={() => void start(() => runAgent(agent.id), "Could not start the run.")}>
          Run now
        </button>
        <button type="button" className="act" onClick={onOpenNeeds}>
          Open decisions
        </button>
      </>,
    );
  }

  if (kind === "source") {
    const source = sources.get(id);
    if (source === undefined) return null;
    const view = sourceView(source);
    return frame(
      source.name,
      "Source",
      <>
        <Row label="Type">{`${view.kind} · ${view.mode}`}</Row>
        <Row label="State">
          <StateChip label={view.state} tone={view.tone} />
        </Row>
        <Row label="Read by">{names(flow.agents.filter((agent) => agent.sources.includes(id)).map((agent) => agent.name))}</Row>
      </>,
      <button type="button" className="act act--focus" onClick={onOpenSources}>
        Open sources
      </button>,
    );
  }

  if (kind === "chain") {
    const chain = flow.chains.find((item) => item.id === id);
    if (chain === undefined) return null;
    const run = chain.activeRun;
    return frame(
      chain.name,
      "Chain",
      <>
        <Row label="State">{chain.state === "paused" ? "Paused" : "Active"}</Row>
        <Row label="Schedule">{chain.schedule === null ? "Not scheduled" : `${describeSchedule(chain.schedule)}. ${chainNext(chain, now)}`}</Row>
        <Row label="Order">
          <ol className="ops__plain">
            {chain.stages.map((stage, index) => (
              <li key={index}>
                {index + 1}. {stage.agents.map(agentName).join(", ")}
              </li>
            ))}
          </ol>
        </Row>
        {run !== null && (
          <Row label="Right now">
            {chainRunLabel(run.status)}
            {stageSummary(run) !== null && `, ${stageSummary(run)?.toLowerCase()} of ${chain.stages.length}`}
            <ul className="ops__plain">
              {run.steps.map((step) => (
                <li key={`${step.stage}-${step.agentId}`}>
                  {agentName(step.agentId)} <StateChip label={stepLabel(step.status, waiting.has(step.agentId))} tone={stepTone(step.status)} />
                </li>
              ))}
            </ul>
          </Row>
        )}
      </>,
      <>
        <button type="button" className="act act--focus" onClick={() => onOpenChain(chain.id)}>
          Open chain
        </button>
        <button type="button" className="act" disabled={busy || run !== null || chain.state === "archived"} onClick={() => void start(() => runChain(chain.id), "Could not start the chain.")}>
          Run now
        </button>
      </>,
    );
  }

  const lines = attentionLines(flow.attention);
  return frame(
    "You",
    "You",
    <>
      {lines.map((line) => (
        <Row key={line.label} label={line.label.charAt(0).toUpperCase() + line.label.slice(1)}>
          {line.count}
        </Row>
      ))}
    </>,
    <button type="button" className="act act--focus" onClick={onOpenNeeds}>
      Open decisions
    </button>,
  );
}
