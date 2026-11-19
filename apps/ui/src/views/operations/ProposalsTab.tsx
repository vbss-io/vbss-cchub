import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { approveOpsProposal, rejectOpsProposal } from "../../operations-api";
import { pendingProposals, promptPreview, PROPOSAL_APPROVAL_WARNING, PROPOSAL_STATUS_LABEL, PROPOSAL_STATUS_TONE, shortId, sortProposals } from "../../operations-collab";
import type { OperationsState } from "../../operations-hooks";
import { agentName, dataOf, isStale } from "../../operations-model";
import type { OpsAgent, OpsProposal } from "../../operations-types";
import { relativeTime } from "../../time";
import { ErrorLine, Figure, LoadableBlock, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  onOpenAgent: (id: string) => void;
}

interface CardProps {
  proposal: OpsProposal;
  agents: OpsAgent[];
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onOpenAgent: (id: string) => void;
}

function ProposalCard({ proposal, agents, busy, onApprove, onReject, onOpenAgent }: CardProps) {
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

export function ProposalsTab({ state, onOpenAgent }: Props) {
  const { proposals, agents, since, reload } = state;
  const agentList = dataOf(agents) ?? [];
  const [confirming, setConfirming] = useState<OpsProposal | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (proposal: OpsProposal, action: (id: string) => Promise<unknown>, fallback: string) => {
    setBusy(proposal.id);
    setError(null);
    try {
      await action(proposal.id);
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      await reload();
      setBusy(null);
    }
  };

  const list = dataOf(proposals);
  const pending = list === null ? null : pendingProposals(list).length;

  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h2 className="ops__title">Proposals</h2>
        <span className="muted small">
          Pending: <Figure count={pending} stale={isStale(proposals)} />
        </span>
      </div>
      <p className="hint">Agents with Hub actions can propose a task for a workspace. Nothing runs until you approve it here.</p>
      <ErrorLine text={error} />
      <LoadableBlock value={proposals} since={since.proposals} loading="Loading the proposals...">
        {(items) =>
          items.length === 0 ? (
            <p className="empty">No proposals yet. They appear when an agent with Hub actions proposes a delegated task.</p>
          ) : (
            <ul className="ops__cards" aria-label="Proposals">
              {sortProposals(items).map((proposal) => (
                <ProposalCard key={proposal.id} proposal={proposal} agents={agentList} busy={busy !== null} onApprove={() => setConfirming(proposal)} onReject={() => void decide(proposal, rejectOpsProposal, "Could not reject the proposal.")} onOpenAgent={onOpenAgent} />
              ))}
            </ul>
          )
        }
      </LoadableBlock>
      {confirming !== null && (
        <ConfirmDialog
          title={`Approve "${confirming.title}"?`}
          body={PROPOSAL_APPROVAL_WARNING(confirming.workspace)}
          confirmLabel="Approve and start"
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const proposal = confirming;
            setConfirming(null);
            void decide(proposal, approveOpsProposal, "Could not approve the proposal.");
          }}
        />
      )}
    </div>
  );
}
