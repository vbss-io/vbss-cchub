import { pendingProposals, unreadNotifications } from "./operations-collab";
import { decisionsWithStatus } from "./operations-decisions";
import type { OpsDecision, OpsNotification, OpsProposal } from "./operations-types";

export const NEEDS_PREVIEW = 3;

export type NeedsItem =
  | { kind: "decision"; key: string; at: number; decision: OpsDecision }
  | { kind: "proposal"; key: string; at: number; proposal: OpsProposal }
  | { kind: "notification"; key: string; at: number; notification: OpsNotification };

export function needsYouItems(decisions: readonly OpsDecision[] | null, proposals: readonly OpsProposal[] | null, notifications: readonly OpsNotification[] | null): NeedsItem[] {
  const items: NeedsItem[] = [
    ...decisionsWithStatus(decisions ?? [], "open").map((decision): NeedsItem => ({ kind: "decision", key: `decision:${decision.id}`, at: decision.createdAt, decision })),
    ...pendingProposals(proposals ?? []).map((proposal): NeedsItem => ({ kind: "proposal", key: `proposal:${proposal.id}`, at: proposal.createdAt, proposal })),
    ...unreadNotifications(notifications ?? []).map((notification): NeedsItem => ({ kind: "notification", key: `notification:${notification.id}`, at: notification.createdAt, notification })),
  ];
  return items.sort((a, b) => b.at - a.at);
}

export function needsYouCount(decisions: readonly OpsDecision[] | null, proposals: readonly OpsProposal[] | null, notifications: readonly OpsNotification[] | null): number | null {
  if (decisions === null || proposals === null || notifications === null) return null;
  return needsYouItems(decisions, proposals, notifications).length;
}
