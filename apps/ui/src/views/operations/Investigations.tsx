import { fetchOpsInvestigation, fetchOpsInvestigations } from "../../operations-api";
import {
  INVESTIGATION_STATUS_LABEL,
  INVESTIGATION_STATUS_TONE,
  linkedReportIds,
  linkedRunIds,
  MESSAGE_KIND_LABEL,
  shortId,
  statusLabel,
  statusTone,
} from "../../operations-collab";
import { useRemote } from "../../operations-hooks";
import { agentName } from "../../operations-model";
import type { OpsAgent, OpsInvestigation, OpsInvestigationDetail, OpsMessage } from "../../operations-types";
import { relativeTime } from "../../time";
import { LoadableBlock, Section, StateChip } from "./parts";

interface ListProps {
  agents: OpsAgent[];
  agentId: string;
  version: number;
  onOpen: (id: string) => void;
}

interface DetailProps {
  id: string;
  agents: OpsAgent[];
  version: number;
  onBack: () => void;
  onOpenReport: (id: string) => void;
}

const LIST_LIMIT = 50;

const party = (agents: readonly OpsAgent[], id: string | null): string => (id === null ? "Hub" : agentName(agents, id));

export const orderedMessages = (messages: readonly OpsMessage[]): OpsMessage[] => [...messages].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

function InvestigationRow({ item, agents, onOpen }: { item: OpsInvestigation; agents: OpsAgent[]; onOpen: (id: string) => void }) {
  return (
    <li className="ops__row ops__row--wrap">
      <button type="button" className="act act--ghost ops__link" onClick={() => onOpen(item.id)}>
        {item.question}
      </button>
      <StateChip label={INVESTIGATION_STATUS_LABEL[item.status]} tone={INVESTIGATION_STATUS_TONE[item.status]} />
      <span className="muted small">{party(agents, item.agentId)}</span>
      <span className="muted small">
        {item.requests} {item.requests === 1 ? "request" : "requests"}
      </span>
      {item.status === "partial" && item.reason !== null && <span className="muted small">{item.reason}</span>}
      <span className="spacer" />
      <time className="muted small">{relativeTime(item.createdAt)}</time>
    </li>
  );
}

export function InvestigationList({ agents, agentId, version, onOpen }: ListProps) {
  const { value, since } = useRemote(
    () => fetchOpsInvestigations({ limit: LIST_LIMIT, ...(agentId === "" ? {} : { agentId }) }),
    `investigations|${agentId}`,
    version,
    "Could not load the investigations.",
  );
  return (
    <LoadableBlock value={value} since={since} loading="Loading the investigations...">
      {(list) =>
        list.length === 0 ? (
          <p className="empty">{agentId === "" ? "No investigations yet. One starts when an agent asks another agent a question." : "This agent has no investigations."}</p>
        ) : (
          <ul className="ops__rows" aria-label="Investigations">
            {list.map((item) => (
              <InvestigationRow key={item.id} item={item} agents={agents} onOpen={onOpen} />
            ))}
          </ul>
        )
      }
    </LoadableBlock>
  );
}

function MessageItem({ message, agents }: { message: OpsMessage; agents: OpsAgent[] }) {
  return (
    <li className="ops__message" aria-label={`${MESSAGE_KIND_LABEL[message.kind]} from ${party(agents, message.fromAgent)} to ${party(agents, message.toAgent)}`}>
      <div className="ops__cardhead">
        <strong className="ops__name">
          {party(agents, message.fromAgent)} to {party(agents, message.toAgent)}
        </strong>
        <span className="tag tag--muted">{MESSAGE_KIND_LABEL[message.kind]}</span>
        {message.status !== null && <StateChip label={statusLabel(message.status)} tone={statusTone(message.status)} />}
        <span className="spacer" />
        <time className="muted small">{relativeTime(message.createdAt)}</time>
      </div>
      <p className="ops__text ops__preline">{message.body}</p>
      {message.error !== null && <p className="ops__meta">Problem: {message.error}</p>}
    </li>
  );
}

function InvestigationBody({ detail, agents, onOpenReport }: { detail: OpsInvestigationDetail; agents: OpsAgent[]; onOpenReport: (id: string) => void }) {
  const messages = orderedMessages(detail.messages);
  const runs = linkedRunIds(detail.rootRunId, messages);
  const reports = linkedReportIds(messages);
  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h2 className="ops__title">{detail.question}</h2>
        <StateChip label={INVESTIGATION_STATUS_LABEL[detail.status]} tone={INVESTIGATION_STATUS_TONE[detail.status]} />
      </div>
      <p className="ops__meta">
        Opened by {party(agents, detail.agentId)} {relativeTime(detail.createdAt)} · {detail.requests} {detail.requests === 1 ? "request" : "requests"} · Depth {detail.depth}
        {detail.closedAt !== null && <> · Closed {relativeTime(detail.closedAt)}</>}
      </p>
      {detail.status === "partial" && (
        <p className="callout callout--warn" role="status">
          Partial result: {detail.reason ?? "no reason was recorded"}.
        </p>
      )}
      <Section title="Messages">
        {messages.length === 0 ? (
          <p className="hint">No messages yet. The first one appears when the asking agent finishes its run.</p>
        ) : (
          <ol className="ops__messages" aria-label="Messages in order">
            {messages.map((message) => (
              <MessageItem key={message.id} message={message} agents={agents} />
            ))}
          </ol>
        )}
      </Section>
      <Section title="Linked runs and reports">
        {runs.length === 0 && reports.length === 0 ? (
          <p className="hint">Nothing is linked to this investigation yet.</p>
        ) : (
          <ul className="ops__rows">
            {runs.map((id) => (
              <li key={id} className="ops__row">
                <span className="chip" title={id}>
                  {id === detail.rootRunId ? "Root run" : "Run"} {shortId(id)}
                </span>
              </li>
            ))}
            {reports.map((id) => (
              <li key={id} className="ops__row">
                <button type="button" className="act act--ghost ops__link" onClick={() => onOpenReport(id)}>
                  Open report {shortId(id)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

export function InvestigationDetail({ id, agents, version, onBack, onOpenReport }: DetailProps) {
  const { value, since } = useRemote(() => fetchOpsInvestigation(id), `investigation|${id}`, version, "Could not load the investigation.");
  return (
    <div className="ops__stack">
      <div className="ops__crumbs">
        <button type="button" className="act act--ghost" onClick={onBack}>
          Back to activity
        </button>
      </div>
      <LoadableBlock value={value} since={since} loading="Loading the investigation...">
        {(detail) => <InvestigationBody detail={detail} agents={agents} onOpenReport={onOpenReport} />}
      </LoadableBlock>
    </div>
  );
}
