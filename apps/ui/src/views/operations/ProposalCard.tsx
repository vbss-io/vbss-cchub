import { promptPreview, PROPOSAL_STATUS_LABEL, PROPOSAL_STATUS_TONE, shortId } from "../../operations-collab";
import { agentName } from "../../operations-model";
import type { OpsAgent, OpsProposal } from "../../operations-types";
import { relativeTime } from "../../time";
import { StateChip } from "./parts";

export interface ProposalCardProps {
  proposal: OpsProposal;
  agents: OpsAgent[];
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onOpenAgent: (id: string) => void;
}

export function ProposalCard({ proposal, agents, busy, onApprove, onReject, onOpenAgent }: ProposalCardProps) {
  const preview = promptPreview(proposal.prompt);
  return (
    <li className="ops__card" aria-label={proposal.title}>
      <div className="ops__cardhead">
        <strong className="ops__name">{proposal.title}</strong>
        <StateChip label={PROPOSAL_STATUS_LABEL[proposal.status]} tone={PROPOSAL_STATUS_TONE[proposal.status]} />
        <span className="chip">Workspace: {proposal.workspace}</span>
        <span className="spacer" />
        {proposal.status === "pending" && (
          <>
            <button type="button" className="act act--ghost" disabled={busy} onClick={onReject}>
              Reject
            </button>
            <button type="button" className="act act--focus" disabled={busy} onClick={onApprove}>
              Approve
            </button>
          </>
        )}
      </div>
      <p className="ops__text">{preview}</p>
      {preview !== proposal.prompt && (
        <details className="ops__details">
          <summary>Full prompt</summary>
          <pre className="ops__pre">{proposal.prompt}</pre>
        </details>
      )}
      <p className="ops__meta">
        Proposed by{" "}
        <button type="button" className="act act--ghost ops__link" onClick={() => onOpenAgent(proposal.agentId)}>
          {agentName(agents, proposal.agentId)}
        </button>{" "}
        {relativeTime(proposal.createdAt)}
        {proposal.runId !== null && <> · Run {shortId(proposal.runId)}</>}
      </p>
      {proposal.status === "approved" && (
        <p className="ops__meta">
          Approved {proposal.decidedAt === null ? "" : relativeTime(proposal.decidedAt)} · Task <span className="chip">{proposal.taskId ?? "not recorded"}</span>
        </p>
      )}
      {proposal.status === "rejected" && <p className="ops__meta">Rejected {proposal.decidedAt === null ? "" : relativeTime(proposal.decidedAt)}. Nothing was started.</p>}
    </li>
  );
}
