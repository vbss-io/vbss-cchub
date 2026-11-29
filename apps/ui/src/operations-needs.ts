import { pendingProposals, unreadNotifications } from "./operations-collab";
import { decisionsWithStatus, followUpsDue } from "./operations-decisions";
import { parseDue } from "./operations-due";
import type { OpsDecision, OpsNotification, OpsProposal } from "./operations-types";

export const NEEDS_PREVIEW = 3;

export type NeedsItem =
  | { kind: "decision"; key: string; at: number; decision: OpsDecision }
  | { kind: "followup"; key: string; at: number; decision: OpsDecision }
  | { kind: "proposal"; key: string; at: number; proposal: OpsProposal }
  | { kind: "notification"; key: string; at: number; notification: OpsNotification };

const isCritical = (item: NeedsItem): boolean => item.kind === "notification" && item.notification.severity === "critical";

const rankOf = (item: NeedsItem): number => (isCritical(item) ? 0 : item.kind === "decision" ? 1 : item.kind === "followup" ? 2 : 3);

const dueOf = (item: NeedsItem): number | null => (item.kind === "decision" ? parseDue(item.decision.due) : null);

function compareNeeds(a: NeedsItem, b: NeedsItem): number {
  const rank = rankOf(a) - rankOf(b);
  if (rank !== 0) return rank;
  const aDue = dueOf(a);
  const bDue = dueOf(b);
  if (aDue !== null && bDue !== null && aDue !== bDue) return aDue - bDue;
  if (aDue !== null && bDue === null) return -1;
  if (aDue === null && bDue !== null) return 1;
  return b.at - a.at;
}

type ByFollowUps = WeakMap<object, NeedsItem[]>;

type ByNotifications = WeakMap<object, ByFollowUps>;

const ordered = new WeakMap<object, WeakMap<object, ByNotifications>>();

const NO_FOLLOW_UPS: readonly OpsDecision[] = [];

export function needsYouItems(decisions: readonly OpsDecision[] | null, proposals: readonly OpsProposal[] | null, notifications: readonly OpsNotification[] | null, followUps: readonly OpsDecision[] | null = null, now: number = Date.now()): NeedsItem[] {
  if (decisions === null || proposals === null || notifications === null) return computeNeeds(decisions, proposals, notifications, followUps, now);
  let byProposals = ordered.get(decisions);
  if (byProposals === undefined) {
    byProposals = new WeakMap();
    ordered.set(decisions, byProposals);
  }
  let byNotifications = byProposals.get(proposals);
  if (byNotifications === undefined) {
    byNotifications = new WeakMap();
    byProposals.set(proposals, byNotifications);
  }
  let byFollowUps = byNotifications.get(notifications);
  if (byFollowUps === undefined) {
    byFollowUps = new WeakMap();
    byNotifications.set(notifications, byFollowUps);
  }
  const followKey = followUps ?? NO_FOLLOW_UPS;
  let items = byFollowUps.get(followKey);
  if (items === undefined) {
    items = computeNeeds(decisions, proposals, notifications, followUps, now);
    byFollowUps.set(followKey, items);
  }
  return items;
}

function computeNeeds(decisions: readonly OpsDecision[] | null, proposals: readonly OpsProposal[] | null, notifications: readonly OpsNotification[] | null, followUps: readonly OpsDecision[] | null, now: number): NeedsItem[] {
  const items: NeedsItem[] = [
    ...decisionsWithStatus(decisions ?? [], "open").map((decision): NeedsItem => ({ kind: "decision", key: `decision:${decision.id}`, at: decision.createdAt, decision })),
    ...followUpsDue(followUps, now).map((decision): NeedsItem => ({ kind: "followup", key: `followup:${decision.id}`, at: decision.followUpAt ?? decision.updatedAt, decision })),
    ...pendingProposals(proposals ?? []).map((proposal): NeedsItem => ({ kind: "proposal", key: `proposal:${proposal.id}`, at: proposal.createdAt, proposal })),
    ...unreadNotifications(notifications ?? []).map((notification): NeedsItem => ({ kind: "notification", key: `notification:${notification.id}`, at: notification.createdAt, notification })),
  ];
  return items.sort(compareNeeds);
}

export function needsYouCount(decisions: readonly OpsDecision[] | null, proposals: readonly OpsProposal[] | null, notifications: readonly OpsNotification[] | null): number | null {
  if (decisions === null || proposals === null || notifications === null) return null;
  return needsYouItems(decisions, proposals, notifications).length;
}
