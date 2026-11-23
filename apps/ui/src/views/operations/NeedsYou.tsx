import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { approveOpsProposal, markOpsNotificationRead, rejectOpsProposal, updateOpsDecision } from "../../operations-api";
import { promptPreview, PROPOSAL_APPROVAL_WARNING, SEVERITY_LABEL, SEVERITY_TONE } from "../../operations-collab";
import type { OperationsState } from "../../operations-hooks";
import { NEEDS_PREVIEW, needsYouItems, type NeedsItem } from "../../operations-needs";
import { agentName, dataOf, staleInfo } from "../../operations-model";
import type { OpsDecision, OpsDecisionPatch, OpsNotification, OpsProposal } from "../../operations-types";
import { relativeTime } from "../../time";
import { DecisionCard } from "./DecisionsInbox";
import { ErrorLine, Section, StaleBanners, StateChip } from "./parts";
import { ProposalCard } from "./ProposalCard";

interface Props {
  state: OperationsState;
  now: number;
  onSeeAll: (() => void) | null;
  onOpenReport: (id: string) => void;
  onOpenAgent: (id: string) => void;
}

export function NeedsYou({ state, now, onSeeAll, onOpenReport, onOpenAgent }: Props) {
  const { decisions, proposals, notifications, agents, projects, since, reload } = state;
  const agentList = dataOf(agents) ?? [];
  const projectList = dataOf(projects) ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<readonly string[]>([]);
  const [confirming, setConfirming] = useState<OpsProposal | null>(null);

  const act = async (key: string, action: () => Promise<unknown>, fallback: string) => {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      await reload();
      setBusy(null);
    }
  };

  const items = needsYouItems(dataOf(decisions), dataOf(proposals), dataOf(notifications));
  const failures = [decisions, proposals, notifications].flatMap((value) => (value.status === "failed" && value.last === null ? [value.error] : []));
  if (items.length === 0 && failures.length === 0 && error === null) return null;
  const shown = onSeeAll === null ? items : items.slice(0, NEEDS_PREVIEW);

  const patchDecision = (decision: OpsDecision, change: OpsDecisionPatch) => void act(`decision:${decision.id}`, () => updateOpsDecision(decision.id, change), "Could not update the decision.");
  const markRead = (notification: OpsNotification) => void act(`notification:${notification.id}`, () => markOpsNotificationRead(notification.id), "Could not mark the notification as read.");
  const decide = (proposal: OpsProposal, action: (id: string) => Promise<unknown>, fallback: string) => void act(`proposal:${proposal.id}`, () => action(proposal.id), fallback);

  const render = (item: NeedsItem) => {
    if (item.kind === "decision") {
      return <DecisionCard key={item.key} decision={item.decision} agents={agentList} projects={projectList} now={now} busy={busy !== null} onPatch={(change) => patchDecision(item.decision, change)} onOpenReport={onOpenReport} />;
    }
    if (item.kind === "proposal") {
      const proposal = item.proposal;
      if (reviewing.includes(item.key)) {
        return <ProposalCard key={item.key} proposal={proposal} agents={agentList} busy={busy !== null} onApprove={() => setConfirming(proposal)} onReject={() => decide(proposal, rejectOpsProposal, "Could not reject the proposal.")} onOpenAgent={onOpenAgent} />;
      }
      return (
        <li key={item.key} className="ops__card" aria-label={proposal.title}>
          <div className="ops__cardhead">
            <strong className="ops__name">{proposal.title}</strong>
            <span className="chip">Workspace: {proposal.workspace}</span>
            <span className="muted small">{agentName(agentList, proposal.agentId)}</span>
            <span className="spacer" />
            <button type="button" className="act" onClick={() => setReviewing((current) => [...current, item.key])}>
              Review
            </button>
          </div>
          <p className="muted small ops__clip">{promptPreview(proposal.prompt, 80)}</p>
        </li>
      );
    }
    const notification = item.notification;
    return (
      <li key={item.key} className="ops__card" aria-label={notification.title}>
        <div className="ops__cardhead">
          <StateChip label={SEVERITY_LABEL[notification.severity]} tone={SEVERITY_TONE[notification.severity]} />
          <strong className="ops__name">{notification.title}</strong>
          <span className="spacer" />
          <button type="button" className="act" disabled={busy !== null} onClick={() => markRead(notification)}>
            Mark read
          </button>
        </div>
        {notification.body.length > 0 && <p className="ops__text ops__preline">{notification.body}</p>}
        <span className="muted small">
          {agentName(agentList, notification.agentId)} · {relativeTime(notification.createdAt)}
        </span>
      </li>
    );
  };

  return (
    <Section
      title="Needs you"
      actions={
        onSeeAll !== null && items.length > NEEDS_PREVIEW ? (
          <button type="button" className="act act--ghost" onClick={onSeeAll}>
            See all ({items.length})
          </button>
        ) : undefined
      }
    >
      <ErrorLine text={error} />
      {failures.map((failure) => (
        <ErrorLine key={failure} text={failure} />
      ))}
      <StaleBanners
        items={[
          { what: "the decisions", info: staleInfo(decisions, since.decisions) },
          { what: "the proposals", info: staleInfo(proposals, since.proposals) },
          { what: "the notifications", info: staleInfo(notifications, since.notifications) },
        ]}
      />
      {shown.length > 0 && (
        <ul className="ops__cards" aria-label="Needs you list">
          {shown.map(render)}
        </ul>
      )}
      {confirming !== null && (
        <ConfirmDialog
          title={`Approve "${confirming.title}"?`}
          body={PROPOSAL_APPROVAL_WARNING(confirming.workspace)}
          confirmLabel="Approve and start"
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const proposal = confirming;
            setConfirming(null);
            decide(proposal, approveOpsProposal, "Could not approve the proposal.");
          }}
        />
      )}
    </Section>
  );
}
