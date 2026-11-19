import { useState } from "react";
import { errorText } from "../../hub-request";
import { markOpsNotificationRead } from "../../operations-api";
import { pendingProposals, promptPreview, SEVERITY_LABEL, SEVERITY_TONE, unreadNotifications } from "../../operations-collab";
import { agentName } from "../../operations-model";
import type { Loadable, OpsAgent, OpsNotification, OpsProposal } from "../../operations-types";
import { relativeTime } from "../../time";
import { ErrorLine, Figure, LoadableBlock, StateChip } from "./parts";

const PROPOSAL_PREVIEW_LIMIT = 5;

interface ProposalsProps {
  proposals: Loadable<OpsProposal[]>;
  since: number | null;
  agents: OpsAgent[];
  onOpenProposals: () => void;
}

interface NotificationsProps {
  notifications: Loadable<OpsNotification[]>;
  since: number | null;
  agents: OpsAgent[];
  onChanged: () => Promise<void>;
}

export function PendingProposalsPreview({ proposals, since, agents, onOpenProposals }: ProposalsProps) {
  return (
    <LoadableBlock value={proposals} since={since} loading="Loading the proposals...">
      {(items, stale) => {
        const pending = pendingProposals(items);
        return pending.length === 0 ? (
          <p className="hint">No proposals waiting for approval.</p>
        ) : (
          <>
            <ul className="ops__rows" aria-label="Pending proposals">
              {pending.slice(0, PROPOSAL_PREVIEW_LIMIT).map((proposal) => (
                <li key={proposal.id} className="ops__row ops__row--wrap">
                  <strong className="ops__name">{proposal.title}</strong>
                  <span className="chip">Workspace: {proposal.workspace}</span>
                  <span className="muted small">{agentName(agents, proposal.agentId)}</span>
                  <span className="muted small ops__clip">{promptPreview(proposal.prompt, 80)}</span>
                  <span className="spacer" />
                  <button type="button" className="act" onClick={onOpenProposals}>
                    Review
                  </button>
                </li>
              ))}
            </ul>
            {pending.length > PROPOSAL_PREVIEW_LIMIT && (
              <p className="hint">
                <Figure count={pending.length - PROPOSAL_PREVIEW_LIMIT} stale={stale} /> more in Proposals.
              </p>
            )}
          </>
        );
      }}
    </LoadableBlock>
  );
}

export function UnreadNotifications({ notifications, since, agents, onChanged }: NotificationsProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const markRead = async (notification: OpsNotification) => {
    setBusy(notification.id);
    setError(null);
    try {
      await markOpsNotificationRead(notification.id);
      await onChanged();
    } catch (err) {
      setError(errorText(err, "Could not mark the notification as read."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <ErrorLine text={error} />
      <LoadableBlock value={notifications} since={since} loading="Loading the notifications...">
        {(items) => {
          const unread = unreadNotifications(items);
          return unread.length === 0 ? (
            <p className="hint">No unread notifications.</p>
          ) : (
            <ul className="ops__rows" aria-label="Unread notifications">
              {unread.map((notification) => (
                <li key={notification.id} className="ops__row ops__row--col" aria-label={notification.title}>
                  <div className="ops__cardhead">
                    <StateChip label={SEVERITY_LABEL[notification.severity]} tone={SEVERITY_TONE[notification.severity]} />
                    <strong className="ops__name">{notification.title}</strong>
                    <span className="spacer" />
                    <button type="button" className="act" disabled={busy !== null} onClick={() => void markRead(notification)}>
                      Mark read
                    </button>
                  </div>
                  {notification.body.length > 0 && <p className="ops__text ops__preline">{notification.body}</p>}
                  <span className="muted small">
                    {agentName(agents, notification.agentId)} · {relativeTime(notification.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          );
        }}
      </LoadableBlock>
    </>
  );
}
