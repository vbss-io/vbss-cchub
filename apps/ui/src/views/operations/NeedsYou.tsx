import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { actOnOpsDecision, approveOpsProposal, fetchOpsDecisions, markOpsNotificationRead, mergeOpsDecision, rejectOpsProposal, updateOpsDecision } from "../../operations-api";
import { monitorProject, notificationAuthor, pastProposals, pendingProposals, promptPreview, PROPOSAL_APPROVAL_WARNING, SEVERITY_LABEL, SEVERITY_TONE, unreadNotifications } from "../../operations-collab";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { canActOn, similarQuestion } from "../../operations-decisions";
import { NEEDS_PREVIEW, needsYouItems, type NeedsItem } from "../../operations-needs";
import { agentName, dataOf, staleInfo } from "../../operations-model";
import type { OpsActBody, OpsAgent, OpsDecision, OpsDecisionPatch, OpsNotification, OpsProject, OpsProposal } from "../../operations-types";
import { relativeTime } from "../../time";
import { useActSupport } from "./ActOnThis";
import { DecisionCard, DecisionsInbox } from "./DecisionsInbox";
import { FollowUpCard } from "./FollowUpCard";
import { ErrorLine, LoadableBlock, Section, StaleBanners, StateChip } from "./parts";
import { ProposalCard } from "./ProposalCard";

interface PreviewProps {
  state: OperationsState;
  now: number;
  onSeeAll: () => void;
  onOpenReport: (id: string) => void;
  onOpenAgent: (id: string) => void;
  onOpenProject?: (id: string) => void;
}

interface AllProps {
  state: OperationsState;
  now: number;
  onOpenReport: (id: string) => void;
  onOpenAgent: (id: string) => void;
  onOpenProject?: (id: string) => void;
}

export const FOLLOW_UPS_KEY = "followups-due|";

export function useFollowUps(state: OperationsState): readonly OpsDecision[] | null {
  const found = useRemote(() => fetchOpsDecisions({ followUp: "due" }), FOLLOW_UPS_KEY, state.version, "Could not load the follow-ups.");
  return dataOf(found.value);
}

function useNeedsActions(reload: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  return {
    busy: busy !== null,
    error,
    confirming,
    ask: setConfirming,
    patchDecision: (decision: OpsDecision, change: OpsDecisionPatch) => void act(`decision:${decision.id}`, () => updateOpsDecision(decision.id, change), "Could not update the decision."),
    patchDecisionStrict: async (decision: OpsDecision, change: OpsDecisionPatch): Promise<void> => {
      setBusy(`decision:${decision.id}`);
      setError(null);
      try {
        await updateOpsDecision(decision.id, change);
      } finally {
        await reload();
        setBusy(null);
      }
    },
    actOnDecision: async (decision: OpsDecision, body: OpsActBody): Promise<void> => {
      setBusy(`decision:${decision.id}`);
      setError(null);
      try {
        await actOnOpsDecision(decision.id, body);
      } finally {
        await reload();
        setBusy(null);
      }
    },
    mergeDecision: (decision: OpsDecision, into: string) => void act(`decision:${decision.id}`, () => mergeOpsDecision(decision.id, into), "Could not merge the decision."),
    markRead: (notification: OpsNotification) => void act(`notification:${notification.id}`, () => markOpsNotificationRead(notification.id), "Could not mark the notification as read."),
    approve: (proposal: OpsProposal) => void act(`proposal:${proposal.id}`, () => approveOpsProposal(proposal.id), "Could not approve the proposal."),
    reject: (proposal: OpsProposal) => void act(`proposal:${proposal.id}`, () => rejectOpsProposal(proposal.id), "Could not reject the proposal."),
  };
}

type Actions = ReturnType<typeof useNeedsActions>;

function ApproveDialog({ actions }: { actions: Actions }) {
  const proposal = actions.confirming;
  if (proposal === null) return null;
  return (
    <ConfirmDialog
      title={`Approve "${proposal.title}"?`}
      body={PROPOSAL_APPROVAL_WARNING(proposal.workspace)}
      confirmLabel="Approve and start"
      onCancel={() => actions.ask(null)}
      onConfirm={() => {
        actions.ask(null);
        actions.approve(proposal);
      }}
    />
  );
}

interface NotificationProps {
  notification: OpsNotification;
  agents: OpsAgent[];
  projects: OpsProject[];
  busy: boolean;
  onMarkRead: () => void;
  onOpenProject?: (id: string) => void;
  onOpenReport?: (id: string) => void;
  onGoToDecision?: () => void;
}

function NotificationCard({ notification, agents, projects, busy, onMarkRead, onOpenProject, onOpenReport, onGoToDecision }: NotificationProps) {
  const about = onOpenProject === undefined ? null : monitorProject(notification, projects);
  return (
    <li className="ops__card" aria-label={notification.title}>
      <div className="ops__cardhead">
        <StateChip label={SEVERITY_LABEL[notification.severity]} tone={SEVERITY_TONE[notification.severity]} />
        <strong className="ops__name">{notification.title}</strong>
        <span className="spacer" />
        {onOpenReport !== undefined && typeof notification.reportId === "string" && (
          <button type="button" className="act act--focus" onClick={() => onOpenReport(notification.reportId as string)}>
            Open result
          </button>
        )}
        {onGoToDecision !== undefined && typeof notification.decisionId === "string" && (
          <button type="button" className="act" onClick={onGoToDecision}>
            Go to decision
          </button>
        )}
        {about !== null && onOpenProject !== undefined && (
          <button type="button" className="act" aria-label={`Open project ${about.name}`} onClick={() => onOpenProject(about.id)}>
            Open project
          </button>
        )}
        <button type="button" className="act" disabled={busy} onClick={onMarkRead}>
          Mark read
        </button>
      </div>
      {notification.body.length > 0 && <p className="ops__text ops__preline">{notification.body}</p>}
      <span className="muted small">
        {notificationAuthor(agents, notification)} · {relativeTime(notification.createdAt)}
      </span>
    </li>
  );
}

const criticalNotifications = (items: readonly OpsNotification[]): OpsNotification[] =>
  unreadNotifications(items)
    .filter((notification) => notification.severity === "critical")
    .sort((a, b) => b.createdAt - a.createdAt);

const otherNotifications = (items: readonly OpsNotification[]): OpsNotification[] =>
  unreadNotifications(items)
    .filter((notification) => notification.severity !== "critical")
    .sort((a, b) => b.createdAt - a.createdAt);

const failuresOf = (state: OperationsState): string[] => [state.decisions, state.proposals, state.notifications].flatMap((value) => (value.status === "failed" && value.last === null ? [value.error] : []));

export const needsHidden = (state: OperationsState, followUps: readonly OpsDecision[] | null = null, now: number = Date.now()): boolean =>
  needsYouItems(dataOf(state.decisions), dataOf(state.proposals), dataOf(state.notifications), followUps, now).length === 0 && failuresOf(state).length === 0;

export function NeedsYou({ state, now, onSeeAll, onOpenReport, onOpenAgent, onOpenProject }: PreviewProps) {
  const { decisions, proposals, notifications, agents, projects, since } = state;
  const agentList = dataOf(agents) ?? [];
  const projectList = dataOf(projects) ?? [];
  const actions = useNeedsActions(state.reload);
  const [reviewing, setReviewing] = useState<readonly string[]>([]);

  const followUps = useFollowUps(state);
  const items = needsYouItems(dataOf(decisions), dataOf(proposals), dataOf(notifications), followUps, now);
  const failures = failuresOf(state);
  const canAct = useActSupport(items.flatMap((item) => ((item.kind === "decision" || item.kind === "followup") && canActOn(item.decision) ? [item.decision.id] : []))[0] ?? null);
  if (needsHidden(state, followUps, now) && actions.error === null) return null;

  const render = (item: NeedsItem) => {
    if (item.kind === "decision") {
      return <DecisionCard key={item.key} decision={item.decision} agents={agentList} projects={projectList} now={now} busy={actions.busy} similarQuestion={similarQuestion(item.decision, dataOf(decisions) ?? [])} onPatch={(change) => actions.patchDecision(item.decision, change)} onPatchStrict={(change) => actions.patchDecisionStrict(item.decision, change)} canAct={canAct} onAct={(body) => actions.actOnDecision(item.decision, body)} onMerge={(into) => actions.mergeDecision(item.decision, into)} onOpenReport={onOpenReport} />;
    }
    if (item.kind === "followup") {
      return <FollowUpCard key={item.key} decision={item.decision} agents={agentList} projects={projectList} now={now} busy={actions.busy} canAct={canAct} onAct={(body) => actions.actOnDecision(item.decision, body)} onPatch={(change) => actions.patchDecision(item.decision, change)} onOpenReport={onOpenReport} />;
    }
    if (item.kind === "proposal") {
      const proposal = item.proposal;
      if (reviewing.includes(item.key)) {
        return <ProposalCard key={item.key} proposal={proposal} agents={agentList} busy={actions.busy} onApprove={() => actions.ask(proposal)} onReject={() => actions.reject(proposal)} onOpenAgent={onOpenAgent} />;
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
    return <NotificationCard key={item.key} notification={item.notification} agents={agentList} projects={projectList} busy={actions.busy} onMarkRead={() => actions.markRead(item.notification)} onOpenProject={onOpenProject} onOpenReport={onOpenReport} onGoToDecision={onSeeAll} />;
  };

  return (
    <Section
      title="Needs you"
      actions={
        <button type="button" className="act act--ghost" onClick={onSeeAll}>
          See all ({items.length})
        </button>
      }
    >
      <ErrorLine text={actions.error} />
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
      {items.length > 0 && (
        <ul className="ops__cards" aria-label="Needs you list">
          {items.slice(0, NEEDS_PREVIEW).map(render)}
        </ul>
      )}
      <ApproveDialog actions={actions} />
    </Section>
  );
}

export function NeedsAll({ state, now, onOpenReport, onOpenAgent, onOpenProject }: AllProps) {
  const { proposals, notifications, agents, projects, since, version, reload } = state;
  const agentList = dataOf(agents) ?? [];
  const projectList = dataOf(projects) ?? [];
  const actions = useNeedsActions(reload);
  const critical = criticalNotifications(dataOf(notifications) ?? []);

  return (
    <div className="ops__stack">
      <h2 className="ops__title">Needs you</h2>
      <ErrorLine text={actions.error} />

      {critical.length > 0 && (
        <Section title="Critical alerts">
          <ul className="ops__cards" aria-label="Critical alerts">
            {critical.map((notification) => (
              <NotificationCard key={notification.id} notification={notification} agents={agentList} projects={projectList} busy={actions.busy} onMarkRead={() => actions.markRead(notification)} onOpenProject={onOpenProject} onOpenReport={onOpenReport} />
            ))}
          </ul>
        </Section>
      )}

      <Section title="Decisions">
        <DecisionsInbox agents={agentList} projects={projectList} now={now} version={version} onChanged={reload} onOpenReport={onOpenReport} />
      </Section>

      <Section title="Proposals">
        <LoadableBlock value={proposals} since={since.proposals} loading="Loading the proposals...">
          {(items) => {
            const pending = [...pendingProposals(items)].sort((a, b) => b.createdAt - a.createdAt);
            const past = pastProposals(items);
            return (
              <>
                {pending.length === 0 ? (
                  <p className="hint">No proposals waiting for approval.</p>
                ) : (
                  <ul className="ops__cards" aria-label="Pending proposals">
                    {pending.map((proposal) => (
                      <ProposalCard key={proposal.id} proposal={proposal} agents={agentList} busy={actions.busy} onApprove={() => actions.ask(proposal)} onReject={() => actions.reject(proposal)} onOpenAgent={onOpenAgent} />
                    ))}
                  </ul>
                )}
                {past.length > 0 && (
                  <details className="ops__details">
                    <summary>Past proposals ({past.length})</summary>
                    <ul className="ops__cards" aria-label="Past proposals">
                      {past.map((proposal) => (
                        <ProposalCard key={proposal.id} proposal={proposal} agents={agentList} busy={actions.busy} onApprove={() => actions.ask(proposal)} onReject={() => actions.reject(proposal)} onOpenAgent={onOpenAgent} />
                      ))}
                    </ul>
                  </details>
                )}
              </>
            );
          }}
        </LoadableBlock>
      </Section>

      <Section title="Notifications">
        <LoadableBlock value={notifications} since={since.notifications} loading="Loading the notifications...">
          {(items) => {
            const unread = otherNotifications(items);
            return unread.length === 0 ? (
              <p className="hint">{criticalNotifications(items).length > 0 ? "No other unread notifications." : "No unread notifications."}</p>
            ) : (
              <ul className="ops__cards" aria-label="Unread notifications">
                {unread.map((notification) => (
                  <NotificationCard key={notification.id} notification={notification} agents={agentList} projects={projectList} busy={actions.busy} onMarkRead={() => actions.markRead(notification)} onOpenProject={onOpenProject} onOpenReport={onOpenReport} />
                ))}
              </ul>
            );
          }}
        </LoadableBlock>
      </Section>
      <ApproveDialog actions={actions} />
    </div>
  );
}
