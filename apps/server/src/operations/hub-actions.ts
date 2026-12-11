import { randomUUID } from "node:crypto";
import { db } from "../db.js";
import { delegateTask, NotFoundError, resolveWorkspaceTarget } from "../delegation-launch.js";
import type { TaskDetail } from "../delegation-types.js";
import { desktopNotifier, type DesktopNotifyResult, type DesktopNotifyStatus } from "../desktop-notify.js";
import { broadcast } from "../sse.js";
import type { ApprovalInput } from "./approved-actions.js";
import { raiseDecision, type RaiseResult } from "./decision-store.js";
import { opsProposalCreatedBy } from "./profile.js";
import { isGitRoot, NotRepoRootError, REPO_ROOT_PROBLEM } from "./repo-root.js";
import { MONITOR_AGENT_ID, type DecisionAction, type NotificationApproval, type NotificationRecord, type NotifySeverity, type ProposalRecord, type ProposalStatus } from "./types.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_notifications (
    id             TEXT PRIMARY KEY,
    agent_id       TEXT NOT NULL,
    run_id         TEXT,
    title          TEXT NOT NULL,
    body           TEXT NOT NULL,
    severity       TEXT NOT NULL,
    desktop        TEXT NOT NULL,
    desktop_reason TEXT,
    created_at     INTEGER NOT NULL,
    read_at        INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_ops_notifications_created ON ops_notifications(created_at);
  CREATE TABLE IF NOT EXISTS ops_proposals (
    id         TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL,
    run_id     TEXT,
    workspace  TEXT NOT NULL,
    repo       TEXT,
    title      TEXT NOT NULL,
    prompt     TEXT NOT NULL,
    status     TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    task_id    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ops_proposals_status ON ops_proposals(status, created_at);
`);

const notificationTableColumns = new Set((db.prepare(`PRAGMA table_info(ops_notifications)`).all() as { name: string }[]).map((column) => column.name));
if (!notificationTableColumns.has("project_id")) db.exec(`ALTER TABLE ops_notifications ADD COLUMN project_id TEXT`);
if (!notificationTableColumns.has("decision_id")) db.exec(`ALTER TABLE ops_notifications ADD COLUMN decision_id TEXT`);
if (!notificationTableColumns.has("report_id")) db.exec(`ALTER TABLE ops_notifications ADD COLUMN report_id TEXT`);
if (!notificationTableColumns.has("pin_key")) db.exec(`ALTER TABLE ops_notifications ADD COLUMN pin_key TEXT`);
if (!notificationTableColumns.has("off_budget")) db.exec(`ALTER TABLE ops_notifications ADD COLUMN off_budget INTEGER NOT NULL DEFAULT 0`);
if (!notificationTableColumns.has("read_approval")) db.exec(`ALTER TABLE ops_notifications ADD COLUMN read_approval TEXT`);

const LIST_DEFAULT = 50;
const LIST_MAX = 500;

export class OpsConflictError extends Error {
  readonly status = 409;
}

export interface OpsNotifier {
  status(force?: boolean): Promise<DesktopNotifyStatus>;
  show(title: string, body: string): Promise<DesktopNotifyResult>;
}

let notifier: OpsNotifier = desktopNotifier;

export function useOpsNotifier(next: OpsNotifier): () => void {
  const previous = notifier;
  notifier = next;
  return () => {
    notifier = previous;
  };
}

const notifyChanged = (): void => broadcast("operations", { changedAt: Date.now() });
const clamp = (value: number | undefined): number => Math.min(Math.max(Math.trunc(value ?? LIST_DEFAULT) || LIST_DEFAULT, 1), LIST_MAX);

interface NotificationRow {
  id: string;
  agent_id: string;
  project_id: string | null;
  decision_id: string | null;
  report_id: string | null;
  run_id: string | null;
  title: string;
  body: string;
  severity: NotifySeverity;
  desktop: NotificationRecord["desktop"];
  desktop_reason: string | null;
  created_at: number;
  read_at: number | null;
  pin_key: string | null;
  read_approval: string | null;
}

const toNotification = (row: NotificationRow): NotificationRecord => ({
  id: row.id,
  agentId: row.agent_id === MONITOR_AGENT_ID ? null : row.agent_id,
  projectId: row.project_id,
  decisionId: row.decision_id,
  reportId: row.report_id,
  runId: row.run_id,
  pinKey: row.pin_key,
  title: row.title,
  body: row.body,
  severity: row.severity,
  desktop: row.desktop,
  desktopReason: row.desktop_reason,
  createdAt: row.created_at,
  readAt: row.read_at,
  readApproval: row.read_approval === null ? null : (JSON.parse(row.read_approval) as NotificationApproval),
});

const notificationColumns = `id, agent_id, project_id, decision_id, report_id, run_id, title, body, severity, desktop, desktop_reason, created_at, read_at, pin_key, read_approval`;

export function getNotification(id: string): NotificationRecord | null {
  const row = db.prepare(`SELECT ${notificationColumns} FROM ops_notifications WHERE id = ?`).get(id) as NotificationRow | undefined;
  return row ? toNotification(row) : null;
}

export function listNotifications(filter: { unread?: boolean; severity?: NotifySeverity; limit?: number } = {}): NotificationRecord[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.unread) where.push("read_at IS NULL");
  if (filter.severity) {
    where.push("severity = ?");
    params.push(filter.severity);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT ${notificationColumns} FROM ops_notifications ${clause} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...params, clamp(filter.limit)) as NotificationRow[];
  return rows.map(toNotification);
}

export function markNotificationRead(id: string, now: number = Date.now(), approval: ApprovalInput | null = null): NotificationRecord {
  if (!getNotification(id)) throw new NotFoundError("notification not found");
  const audit = approval === null ? null : JSON.stringify({ at: now, tool: approval.tool, text: approval.text } satisfies NotificationApproval);
  db.transaction((): void => {
    db.prepare(`UPDATE ops_notifications SET read_approval = CASE WHEN read_at IS NULL THEN ? ELSE read_approval END, read_at = COALESCE(read_at, ?) WHERE id = ?`).run(audit, now, id);
    const found = getNotification(id) as NotificationRecord;
    if (found.pinKey !== null) db.prepare(`UPDATE ops_notifications SET read_approval = CASE WHEN read_at IS NULL THEN ? ELSE read_approval END, read_at = COALESCE(read_at, ?) WHERE pin_key = ? AND project_id IS ?`).run(audit, now, found.pinKey, found.projectId);
  })();
  return getNotification(id) as NotificationRecord;
}

export const factKey = (record: Pick<NotificationRecord, "projectId" | "pinKey">): string | null => (record.pinKey === null ? null : `${record.projectId ?? ""}|${record.pinKey}`);

export function collapseByFact<T extends Pick<NotificationRecord, "projectId" | "pinKey">>(records: readonly T[]): T[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    const key = factKey(record);
    if (key === null) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function countAgentNotificationsSince(agentId: string, since: number): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ops_notifications WHERE agent_id = ? AND created_at >= ? AND off_budget = 0`).get(agentId, since) as { total: number }).total;
}

export type MonitorCapScope = "critical" | "other";

export function countMonitorNotificationsSince(since: number, scope: MonitorCapScope, title: string | null = null): number {
  const severity = scope === "critical" ? "severity = 'critical'" : "severity != 'critical'";
  return title === null
    ? (db.prepare(`SELECT COUNT(*) AS total FROM ops_notifications WHERE agent_id = ? AND created_at >= ? AND ${severity}`).get(MONITOR_AGENT_ID, since) as { total: number }).total
    : (db.prepare(`SELECT COUNT(*) AS total FROM ops_notifications WHERE agent_id = ? AND created_at >= ? AND ${severity} AND title = ?`).get(MONITOR_AGENT_ID, since, title) as { total: number }).total;
}

export function countRunNotifications(runId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ops_notifications WHERE run_id = ? AND off_budget = 0`).get(runId) as { total: number }).total;
}

function setDesktop(id: string, desktop: NotificationRecord["desktop"], reason: string | null): void {
  db.prepare(`UPDATE ops_notifications SET desktop = ?, desktop_reason = ? WHERE id = ?`).run(desktop, reason, id);
}

export function desktopBlock(status: DesktopNotifyStatus): string | null {
  if (!status.supported) return "desktop notifications are not supported on this system";
  if (status.toastsEnabled === false) return "desktop notifications are turned off in the system settings";
  if (status.appEnabled === false) return "desktop notifications are turned off for the hub app";
  return null;
}

export async function deliverDesktop(record: NotificationRecord): Promise<NotificationRecord> {
  try {
    const blocked = desktopBlock(await notifier.status());
    if (blocked) {
      setDesktop(record.id, "skipped", blocked);
    } else {
      const result = await notifier.show(record.title, record.body);
      setDesktop(record.id, result.ok ? "sent" : "failed", result.ok ? null : result.reason);
    }
  } catch (err) {
    setDesktop(record.id, "failed", err instanceof Error ? err.message : String(err));
  }
  notifyChanged();
  return getNotification(record.id) as NotificationRecord;
}

export interface NewNotification {
  agentId: string | null;
  runId: string | null;
  projectId?: string | null;
  decisionId?: string | null;
  reportId?: string | null;
  pinKey?: string | null;
  offBudget?: boolean;
  title: string;
  body: string;
  severity: NotifySeverity;
  now?: number;
}

export function createNotification(input: NewNotification): { record: NotificationRecord; delivery: Promise<NotificationRecord> } {
  const id = randomUUID();
  db.prepare(`INSERT INTO ops_notifications (${notificationColumns}, off_budget) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL, ?, NULL, ?)`).run(
    id,
    input.agentId ?? MONITOR_AGENT_ID,
    input.projectId ?? null,
    input.decisionId ?? null,
    input.reportId ?? null,
    input.runId,
    input.title,
    input.body,
    input.severity,
    input.now ?? Date.now(),
    input.pinKey ?? null,
    input.offBudget === true ? 1 : 0,
  );
  const record = getNotification(id) as NotificationRecord;
  notifyChanged();
  return { record, delivery: deliverDesktop(record) };
}

export interface NewAgentDecision {
  agentId: string;
  runId: string;
  question: string;
  options: string[];
  projects: string[];
  owner: string | null;
  due: string | null;
  topic?: string | null;
  decisionId?: string | null;
  actions?: DecisionAction[];
  distinct?: boolean;
  now?: number;
}

export function createAgentDecision(input: NewAgentDecision): RaiseResult | null {
  const result = raiseDecision({
    reportId: input.runId,
    agentId: input.agentId,
    projects: input.projects,
    question: input.question,
    options: input.options,
    owner: input.owner,
    due: input.due,
    topic: input.topic,
    decisionId: input.decisionId,
    actions: input.actions,
    distinct: input.distinct,
    now: input.now,
  });
  if (result && result.outcome !== "similar") notifyChanged();
  return result;
}

export function relinkRunDecisions(runId: string, reportId: string): number {
  return db.prepare(`UPDATE ops_decisions SET report_id = ?, updated_at = MAX(?, updated_at + 1) WHERE report_id = ?`).run(reportId, Date.now(), runId).changes;
}

export function countRunDecisions(runId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ops_decisions WHERE report_id = ?`).get(runId) as { total: number }).total;
}

interface ProposalRow {
  id: string;
  agent_id: string;
  run_id: string | null;
  workspace: string;
  repo: string | null;
  title: string;
  prompt: string;
  status: ProposalStatus;
  created_at: number;
  decided_at: number | null;
  task_id: string | null;
}

const toProposal = (row: ProposalRow): ProposalRecord => ({
  id: row.id,
  agentId: row.agent_id,
  runId: row.run_id,
  workspace: row.workspace,
  repo: row.repo,
  title: row.title,
  prompt: row.prompt,
  status: row.status,
  createdAt: row.created_at,
  decidedAt: row.decided_at,
  taskId: row.task_id,
});

const proposalColumns = `id, agent_id, run_id, workspace, repo, title, prompt, status, created_at, decided_at, task_id`;

export function getProposal(id: string): ProposalRecord | null {
  const row = db.prepare(`SELECT ${proposalColumns} FROM ops_proposals WHERE id = ?`).get(id) as ProposalRow | undefined;
  return row ? toProposal(row) : null;
}

export function listProposals(filter: { status?: ProposalStatus | null; limit?: number } = {}): ProposalRecord[] {
  const rows = filter.status
    ? db.prepare(`SELECT ${proposalColumns} FROM ops_proposals WHERE status = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(filter.status, clamp(filter.limit))
    : db.prepare(`SELECT ${proposalColumns} FROM ops_proposals ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(clamp(filter.limit));
  return (rows as ProposalRow[]).map(toProposal);
}

export function countRunProposals(runId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS total FROM ops_proposals WHERE run_id = ?`).get(runId) as { total: number }).total;
}

export interface NewProposal {
  agentId: string;
  runId: string | null;
  workspace: string;
  repo: string | null;
  title: string;
  prompt: string;
  now?: number;
}

export function createProposal(input: NewProposal): ProposalRecord {
  const id = randomUUID();
  db.prepare(`INSERT INTO ops_proposals (${proposalColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL)`).run(
    id,
    input.agentId,
    input.runId,
    input.workspace,
    input.repo,
    input.title,
    input.prompt,
    input.now ?? Date.now(),
  );
  notifyChanged();
  return getProposal(id) as ProposalRecord;
}

function pendingProposal(id: string): ProposalRecord {
  const proposal = getProposal(id);
  if (!proposal) throw new NotFoundError("proposal not found");
  if (proposal.status !== "pending") throw new OpsConflictError(`the proposal is already ${proposal.status}`);
  return proposal;
}

export interface OpsTaskInput {
  prompt: string;
  workspace: string;
  repo: string | null;
  title: string;
  source: string;
}

export function startOpsTask(input: OpsTaskInput): TaskDetail {
  if (input.repo) {
    const target = resolveWorkspaceTarget(input.workspace, input.repo);
    if (target.repoPath !== null && !isGitRoot(target.repoPath)) throw new NotRepoRootError(REPO_ROOT_PROBLEM);
  }
  return delegateTask({
    prompt: input.prompt,
    workspace: input.workspace,
    repo: input.repo,
    runner: null,
    model: null,
    permissionMode: null,
    sandbox: null,
    title: input.title,
    source: input.source,
    isolation: input.repo ? "worktree" : null,
  });
}

export function approveProposal(id: string, options: { repo?: string | null; now?: number } = {}): ProposalRecord {
  const proposal = pendingProposal(id);
  const repo = options.repo === undefined ? proposal.repo : options.repo;
  const detail = startOpsTask({ prompt: proposal.prompt, workspace: proposal.workspace, repo, title: proposal.title, source: opsProposalCreatedBy(proposal.id) });
  db.prepare(`UPDATE ops_proposals SET status = 'approved', repo = ?, decided_at = ?, task_id = ? WHERE id = ?`).run(repo, options.now ?? Date.now(), detail.task.id, id);
  notifyChanged();
  return getProposal(id) as ProposalRecord;
}

export function rejectProposal(id: string, now: number = Date.now()): ProposalRecord {
  pendingProposal(id);
  db.prepare(`UPDATE ops_proposals SET status = 'rejected', decided_at = ? WHERE id = ?`).run(now, id);
  notifyChanged();
  return getProposal(id) as ProposalRecord;
}
