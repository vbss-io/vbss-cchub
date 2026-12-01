import type { Tone } from "./operations-model";
import type {
  OpsActivityKind,
  OpsAgent,
  OpsInvestigationStatus,
  OpsMessageKind,
  OpsNotification,
  OpsNotifySeverity,
  OpsPermissionLevel,
  OpsProposal,
  OpsProposalStatus,
  OpsTalkedWith,
} from "./operations-types";

export const ACTIVITY_KINDS: readonly OpsActivityKind[] = ["run", "collection", "message", "decision", "notification", "proposal", "chain"];

export const ACTIVITY_KIND_LABEL: Readonly<Record<OpsActivityKind, string>> = {
  run: "Run",
  collection: "Collection",
  message: "Message",
  decision: "Decision",
  notification: "Notification",
  proposal: "Proposal",
  chain: "Chain",
};

const STATUS_LABEL: Readonly<Record<string, string>> = {
  waiting: "Queued",
  ok: "New data",
  unchanged: "No change",
};

const STATUS_TONE: Readonly<Record<string, Tone>> = {
  completed: "go",
  ok: "go",
  answered: "go",
  approved: "go",
  resolved: "go",
  read: "muted",
  unchanged: "muted",
  closed: "muted",
  cancelled: "muted",
  analyzing: "pend",
  waiting: "pend",
  pending: "pend",
  queued: "pend",
  running: "pend",
  open: "pend",
  acknowledged: "pend",
  snoozed: "pend",
  partial: "pend",
  unread: "hold",
  failed: "hold",
  limited: "hold",
  rejected: "hold",
};

export const MONITOR_NAME = "Monitor";

export const notificationAuthor = (agents: readonly OpsAgent[], notification: Pick<OpsNotification, "agentId">): string =>
  notification.agentId === null ? MONITOR_NAME : (agents.find((agent) => agent.id === notification.agentId)?.name ?? "Unknown agent");

export function monitorProject<T extends { id: string; name: string }>(notification: Pick<OpsNotification, "agentId" | "title" | "projectId">, projects: readonly T[]): T | null {
  if (notification.agentId !== null) return null;
  if (notification.projectId !== undefined && notification.projectId !== null) return projects.find((project) => project.id === notification.projectId) ?? null;
  const matches = projects.filter((project) => notification.title.startsWith(`${project.name}:`));
  return matches.sort((a, b) => b.name.length - a.name.length)[0] ?? null;
}

export const statusLabel = (status: string): string => {
  const known = STATUS_LABEL[status];
  if (known !== undefined) return known;
  const text = status.replace(/-/g, " ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
};

export const statusTone = (status: string | null): Tone => (status === null ? "muted" : (STATUS_TONE[status] ?? "muted"));

export const INVESTIGATION_STATUS_LABEL: Readonly<Record<OpsInvestigationStatus, string>> = {
  open: "Open",
  answered: "Answered",
  partial: "Partial",
  closed: "Closed",
};

export const INVESTIGATION_STATUS_TONE: Readonly<Record<OpsInvestigationStatus, Tone>> = {
  open: "pend",
  answered: "go",
  partial: "hold",
  closed: "muted",
};

export const MESSAGE_KIND_LABEL: Readonly<Record<OpsMessageKind, string>> = {
  request: "Request",
  answer: "Answer",
  finding: "Finding",
  "decision-request": "Decision request",
  resolution: "Resolution",
  notify: "Notification",
};

export const PROPOSAL_STATUS_LABEL: Readonly<Record<OpsProposalStatus, string>> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

export const PROPOSAL_STATUS_TONE: Readonly<Record<OpsProposalStatus, Tone>> = {
  pending: "pend",
  approved: "go",
  rejected: "muted",
};

export const SEVERITY_LABEL: Readonly<Record<OpsNotifySeverity, string>> = {
  info: "Info",
  warning: "Warning",
  critical: "Critical",
};

export const SEVERITY_TONE: Readonly<Record<OpsNotifySeverity, Tone>> = {
  info: "muted",
  warning: "pend",
  critical: "hold",
};

export const PERMISSION_LEVELS: readonly OpsPermissionLevel[] = ["read", "hub-actions"];

export const PERMISSION_LABEL: Readonly<Record<OpsPermissionLevel, string>> = {
  read: "Read only",
  "hub-actions": "Hub actions",
};

export const PERMISSION_EXPLANATION: Readonly<Record<OpsPermissionLevel, string>> = {
  read: "Reads the overview, reports and numbers it has access to, and can ask the agents it consults. It cannot change anything in the Hub.",
  "hub-actions": "Everything Read only can do, plus: create decisions, notify you, open investigations and propose delegations that you approve before anything runs.",
};

export const PROPOSAL_APPROVAL_WARNING = (workspace: string): string =>
  `Approving starts a delegated task in the workspace "${workspace}" with the prompt shown. Nothing runs until you approve.`;

const PREVIEW_MAX = 160;

export function promptPreview(text: string, max: number = PREVIEW_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export const pastProposals = (proposals: readonly OpsProposal[]): OpsProposal[] =>
  proposals.filter((proposal) => proposal.status !== "pending").sort((a, b) => (b.decidedAt ?? b.createdAt) - (a.decidedAt ?? a.createdAt));

export const pendingProposals = (proposals: readonly OpsProposal[]): OpsProposal[] => proposals.filter((proposal) => proposal.status === "pending");

export function unreadNotifications(notifications: readonly OpsNotification[]): OpsNotification[] {
  const seen = new Set<string>();
  return [...notifications]
    .filter((notification) => notification.readAt === null)
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter((notification) => {
      if (notification.pinKey === undefined || notification.pinKey === null) return true;
      const fact = `${notification.projectId ?? ""}|${notification.pinKey}`;
      if (seen.has(fact)) return false;
      seen.add(fact);
      return true;
    });
}

export const isQueued = (queued: boolean | undefined, status: string): boolean => queued === true || status === "waiting";

export interface ConsultOption {
  id: string;
  label: string;
}

export function consultOptions(agents: readonly OpsAgent[], selfId: string | null, selected: readonly string[]): ConsultOption[] {
  return agents
    .filter((agent) => agent.id !== selfId && (agent.state !== "archived" || selected.includes(agent.id)))
    .map((agent) => ({ id: agent.id, label: agent.state === "archived" ? `${agent.name} (archived)` : agent.name }));
}

export interface TalkedRow {
  agentId: string;
  asked: number;
  answered: number;
}

export const talkedRows = (talked: readonly OpsTalkedWith[] | undefined): TalkedRow[] =>
  [...(talked ?? [])].sort((a, b) => b.asked + b.answered - (a.asked + a.answered) || a.agentId.localeCompare(b.agentId));

export function linkedRunIds(rootRunId: string | null, messages: readonly { runId: string | null }[]): string[] {
  const ids = [...(rootRunId === null ? [] : [rootRunId]), ...messages.flatMap((message) => (message.runId === null ? [] : [message.runId]))];
  return [...new Set(ids)];
}

export function linkedReportIds(messages: readonly { refs: Record<string, string | null> }[]): string[] {
  return [...new Set(messages.flatMap((message) => (message.refs.reportId === undefined || message.refs.reportId === null ? [] : [message.refs.reportId])))];
}

export const shortId = (id: string): string => id.slice(0, 8);
