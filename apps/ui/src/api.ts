import type {
  AgentRecord,
  CodexSessionRecord,
  GroupRecord,
  HistoryIndexStatus,
  HooksStatus,
  LiveAgent,
  OpenSessionResult,
  PermissionRequestRecord,
  PermissionRequestSummary,
  PermissionResolved,
  RunEventMessage,
  RoutineRunEvent,
  RuntimeSnapshot,
  SessionLive,
  SessionLiveSummary,
  SessionRecord,
  TranscriptEntry,
} from "./types";

export interface ClaimRecord {
  id: string;
  sessionId: string | null;
  sessionTitle: string | null;
  repoPath: string;
  paths: string[];
  note: string | null;
  createdAt: number;
  expiresAt: number;
}

const envUrl = import.meta.env.VITE_HUB_URL as string | undefined;
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const host = inTauri ? "127.0.0.1" : location.hostname || "localhost";
const base = envUrl ?? `http://${host}:4317`;

export const hubBase = base;

export type { HooksStatus, WslHookStatus } from "./types";
import type { DelegationSettings, ShareRequestRecord, TunnelStatus, UiPrefs } from "./delegation";
import type { MeetingEvent } from "./meetings-types";
import { normalizeUiPrefs } from "./plugins/ui-prefs";
import type { NativeSubject, NotifEventKind } from "./notifications";

export type ShareRequestEvent = ShareRequestRecord;

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${base}${path}`);
  if (!res.ok) throw new Error(`${path} failed (${res.status})`);
  return (await res.json()) as T;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json: unknown = text.length > 0 ? JSON.parse(text) : null;
  if (!res.ok) throw new Error((json as { error?: string } | null)?.error ?? `${path} failed (${res.status})`);
  return json as T;
}

export const fetchHealth = (): Promise<{ ok: boolean; hostname: string | null }> => getJson("/api/health");

export async function probeHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

export const fetchSessions = (): Promise<SessionRecord[]> => getJson("/api/sessions");

export const fetchRuntimes = (): Promise<RuntimeSnapshot> => getJson("/api/runtimes");

export const fetchCodexSessions = (): Promise<CodexSessionRecord[]> => getJson("/api/codex/sessions");

export const fetchCodexLive = (id: string, limit = 40): Promise<{ entries: TranscriptEntry[] }> =>
  getJson(`/api/codex/${encodeURIComponent(id)}/live?limit=${limit}`);

export const renameCodexThread = (id: string, title: string): Promise<void> =>
  send("PATCH", `/api/codex/${encodeURIComponent(id)}`, { title });

export const archiveCodexThread = (id: string): Promise<void> =>
  send("POST", `/api/codex/${encodeURIComponent(id)}/archive`);

export const unarchiveCodexThread = (id: string): Promise<void> =>
  send("POST", `/api/codex/${encodeURIComponent(id)}/unarchive`);

export const deleteCodexThread = (id: string): Promise<void> =>
  send("DELETE", `/api/codex/${encodeURIComponent(id)}`);

export const fetchAgents = (sessionId: string): Promise<AgentRecord[]> =>
  getJson(`/api/sessions/${encodeURIComponent(sessionId)}/agents`);

export const fetchSessionLive = (sessionId: string, limit = 40): Promise<SessionLive> =>
  getJson(`/api/sessions/${encodeURIComponent(sessionId)}/live?limit=${limit}`);

export const fetchSessionLiveSummary = (sessionId: string, limit = 40): Promise<SessionLiveSummary> =>
  getJson(`/api/sessions/${encodeURIComponent(sessionId)}/live?limit=${limit}&subagents=summary`);

export const fetchSubagentLive = (sessionId: string, agentId: string): Promise<{ agent: LiveAgent }> =>
  getJson(`/api/sessions/${encodeURIComponent(sessionId)}/live?subagent=${encodeURIComponent(agentId)}`);

export const getHooks = (): Promise<HooksStatus> => getJson("/api/hooks");

export const setHooks = (install: boolean): Promise<HooksStatus> =>
  send("POST", `/api/hooks/${install ? "install" : "uninstall"}`);

export interface FocusResult {
  ok: boolean;
  reason?: string;
}

export const focusSession = (sessionId: string): Promise<FocusResult> =>
  send("POST", `/api/sessions/${encodeURIComponent(sessionId)}/focus`);

export const markSessionSeen = (sessionId: string): Promise<void> =>
  send<unknown>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/seen`).then(
    () => undefined,
    () => undefined,
  );

export const focusCodexApp = (): Promise<FocusResult> => send("POST", "/api/codex/focus");

export const openSession = (sessionId: string): Promise<OpenSessionResult> =>
  openResult(`/api/sessions/${encodeURIComponent(sessionId)}/open`);

export const openCodexSession = (id: string): Promise<OpenSessionResult> => openResult(`/api/codex/${encodeURIComponent(id)}/open`);

function safeJson(text: string): unknown {
  try {
    return text.length > 0 ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

async function openResult(path: string): Promise<OpenSessionResult> {
  const res = await fetch(`${base}${path}`, { method: "POST" });
  const json = safeJson(await res.text()) as (Partial<OpenSessionResult> & { error?: string }) | null;
  if (json && typeof json.ok === "boolean") return { ok: json.ok, method: json.method ?? "focus", ...(json.url ? { url: json.url } : {}), ...(json.reason ? { reason: json.reason } : {}), ...(json.focused !== undefined ? { focused: json.focused } : {}) };
  return { ok: false, method: "focus", reason: json?.error ?? `request failed (${res.status})` };
}

export const fetchPermissions = (): Promise<PermissionRequestRecord[]> => getJson("/api/permissions");

export type DecisionOutcome = "done" | "gone";

export async function decidePermission(id: string, body: { behavior: "allow" | "deny"; message?: string; answers?: Record<string, string> }): Promise<DecisionOutcome> {
  const res = await fetch(`${base}/api/permissions/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return decisionOutcome(res, "decision");
}

export async function releasePermission(id: string): Promise<DecisionOutcome> {
  const res = await fetch(`${base}/api/permissions/${encodeURIComponent(id)}/release`, { method: "POST" });
  return decisionOutcome(res, "release");
}

async function decisionOutcome(res: Response, step: string): Promise<DecisionOutcome> {
  if (res.status === 404) return "gone";
  if (res.ok) return "done";
  const json = safeJson(await res.text()) as { error?: string } | null;
  throw new Error(json?.error ?? `${step} failed (${res.status})`);
}

export interface DesktopNotifyStatus {
  supported: boolean;
  appId: string;
  toastsEnabled: boolean | null;
  appEnabled: boolean | null;
  registered: boolean | null;
  error: string | null;
}

export interface DesktopNotifyResult {
  ok: boolean;
  via: "windows-toast" | null;
  reason: string | null;
}

export const getDesktopNotifyStatus = (force = false): Promise<DesktopNotifyStatus> => send("GET", `/api/notify/status${force ? "?force=1" : ""}`);

export const sendDesktopNotification = async (title: string, body: string, subject: NativeSubject | null = null): Promise<DesktopNotifyResult> => {
  const res = await fetch(`${base}/api/notify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(subject ? { title, body, subject } : { title, body }) });
  return (await res.json()) as DesktopNotifyResult;
};

export const archiveSession = (sessionId: string): Promise<void> =>
  send("POST", `/api/sessions/${encodeURIComponent(sessionId)}/archive`);

export const setSessionFavorite = (sessionId: string, favorite: boolean): Promise<void> =>
  send("POST", `/api/sessions/${encodeURIComponent(sessionId)}/favorite`, { favorite });

export const deleteSession = (sessionId: string): Promise<void> =>
  send("DELETE", `/api/sessions/${encodeURIComponent(sessionId)}`);

export const renameSession = (sessionId: string, title: string): Promise<void> =>
  send("PATCH", `/api/sessions/${encodeURIComponent(sessionId)}`, { title });

export const fetchGroups = (): Promise<GroupRecord[]> => getJson("/api/groups");

export const createGroup = (name: string, match: string): Promise<GroupRecord> =>
  send("POST", "/api/groups", { name, match });

export const updateGroup = (id: string, fields: { name?: string; match?: string }): Promise<GroupRecord> =>
  send("PATCH", `/api/groups/${encodeURIComponent(id)}`, fields);

export const deleteGroup = (id: string): Promise<void> => send("DELETE", `/api/groups/${encodeURIComponent(id)}`);

export const reorderGroups = (ids: string[]): Promise<void> => send("POST", "/api/groups/reorder", { ids });

export const fetchClaims = (repoPath?: string): Promise<ClaimRecord[]> =>
  getJson(`/api/claims${repoPath ? `?repoPath=${encodeURIComponent(repoPath)}` : ""}`);

export const releaseClaim = (id: string): Promise<void> => send("DELETE", `/api/claims/${encodeURIComponent(id)}`);

export interface HubEvents {
  onOpen?: () => void;
  onError?: () => void;
  onSession: (session: SessionRecord) => void;
  onCodex?: (sessions: CodexSessionRecord[]) => void;
  onRemoved?: (sessionId: string) => void;
  onGroups?: (groups: GroupRecord[]) => void;
  onHooks?: (hooks: HooksStatus) => void;
  onDelegation?: (taskId: string) => void;
  onReport?: () => void;
  onRunEvent?: (event: RunEventMessage) => void;
  onShareRequest?: (request: ShareRequestEvent) => void;
  onTunnel?: (status: TunnelStatus) => void;
  onShareStream?: (event: ShareStreamEvent) => void;
  onNavigate?: (hash: string) => void;
  onToast?: (card: ToastCard) => void;
  onPermissionRequest?: (record: PermissionRequestSummary) => void;
  onPermissionResolved?: (event: PermissionResolved) => void;
  onClaims?: (claims: ClaimRecord[]) => void;
  onDaily?: (event: DailyStreamEvent) => void;
  onTasksBoard?: (event: TasksBoardStreamEvent) => void;
  onTrail?: (event: TrailStreamEvent) => void;
  onSettings?: (settings: DelegationSettings) => void;
  onLimits?: () => void;
  onUsage?: () => void;
  onHistory?: (status: HistoryIndexStatus) => void;
  onRoutines?: () => void;
  onOperations?: () => void;
  onMeetings?: (event: MeetingEvent) => void;
  onRoutineRun?: (event: RoutineRunEvent) => void;
  onRoutinesInbox?: (unread: number) => void;
  onUiPrefs?: (prefs: UiPrefs) => void;
}

export interface TrailStreamEvent {
  date: string;
  sessionId: string;
  bullets: number;
}

export interface DailyStreamEvent {
  date: string;
  updatedAt: number | null;
  source: "disk" | "hub";
  writeId: string | null;
  recovered?: boolean;
}

export interface TasksBoardStreamEvent {
  source: "disk" | "hub";
  projectId: string;
}

export interface ToastCard {
  kind: NotifEventKind;
  id: string;
  title: string;
  body: string;
  at: number;
}

export interface ShareStreamEvent {
  requestId: string;
  shareId: string;
  kind: "text" | "tool" | "status";
  text: string;
}

export interface SessionAsks {
  forks: { shareId: string; asker: string; sessionId: string; parentSessionId: string | null; createdAt: number; lastUsedAt: number; questions: number }[];
  asks: ShareRequestRecord[];
}

export const fetchSessionAsks = (sessionId: string): Promise<SessionAsks> => getJson(`/api/sessions/${encodeURIComponent(sessionId)}/asks`);

export function subscribe(handlers: HubEvents): () => void {
  const source = new EventSource(`${base}/api/events`);
  const data = <T>(event: Event): T => JSON.parse((event as MessageEvent<string>).data) as T;
  source.onopen = () => handlers.onOpen?.();
  source.onerror = () => handlers.onError?.();
  source.addEventListener("session", (event) => handlers.onSession(data<SessionRecord>(event)));
  source.addEventListener("codex", (event) => handlers.onCodex?.(data<CodexSessionRecord[]>(event)));
  source.addEventListener("removed", (event) => handlers.onRemoved?.(data<{ sessionId: string }>(event).sessionId));
  source.addEventListener("groups", (event) => handlers.onGroups?.(data<GroupRecord[]>(event)));
  source.addEventListener("hooks", (event) => handlers.onHooks?.(data<HooksStatus>(event)));
  source.addEventListener("delegation", (event) => handlers.onDelegation?.(data<{ taskId: string }>(event).taskId));
  source.addEventListener("report", () => handlers.onReport?.());
  source.addEventListener("run-event", (event) => handlers.onRunEvent?.(data<RunEventMessage>(event)));
  source.addEventListener("share-request", (event) => handlers.onShareRequest?.(data<ShareRequestEvent>(event)));
  source.addEventListener("tunnel", (event) => handlers.onTunnel?.(data<TunnelStatus>(event)));
  source.addEventListener("share-stream", (event) => handlers.onShareStream?.(data<ShareStreamEvent>(event)));
  source.addEventListener("ui-navigate", (event) => handlers.onNavigate?.(data<{ hash: string }>(event).hash));
  source.addEventListener("toast", (event) => handlers.onToast?.(data<ToastCard>(event)));
  source.addEventListener("permission-request", (event) => handlers.onPermissionRequest?.(data<PermissionRequestSummary>(event)));
  source.addEventListener("permission-resolved", (event) => handlers.onPermissionResolved?.(data<PermissionResolved>(event)));
  source.addEventListener("claims", (event) => handlers.onClaims?.(data<ClaimRecord[]>(event)));
  source.addEventListener("daily", (event) => handlers.onDaily?.(data<DailyStreamEvent>(event)));
  source.addEventListener("tasks", (event) => handlers.onTasksBoard?.(data<TasksBoardStreamEvent>(event)));
  source.addEventListener("trail", (event) => handlers.onTrail?.(data<TrailStreamEvent>(event)));
  source.addEventListener("settings", (event) => handlers.onSettings?.(data<DelegationSettings>(event)));
  source.addEventListener("limits", () => handlers.onLimits?.());
  source.addEventListener("usage", () => handlers.onUsage?.());
  source.addEventListener("history", (event) => handlers.onHistory?.(data<HistoryIndexStatus>(event)));
  source.addEventListener("routines", () => handlers.onRoutines?.());
  source.addEventListener("operations", () => handlers.onOperations?.());
  source.addEventListener("meetings", (event) => handlers.onMeetings?.(data<MeetingEvent>(event)));
  source.addEventListener("routine-run", (event) => handlers.onRoutineRun?.(data<RoutineRunEvent>(event)));
  source.addEventListener("routines-inbox", (event) => handlers.onRoutinesInbox?.(data<{ unread: number }>(event).unread));
  source.addEventListener("ui-prefs", (event) => handlers.onUiPrefs?.(normalizeUiPrefs(data<unknown>(event))));
  return () => source.close();
}

export const sendToast = (card: Omit<ToastCard, "at"> & { at?: number }): Promise<void> =>
  fetch(`${base}/api/toast`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(card) })
    .then(() => undefined)
    .catch(() => undefined);

export const reportUiDiag = (payload: Record<string, unknown>): Promise<void> =>
  fetch(`${base}/api/ui/diag`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
    .then(() => undefined)
    .catch(() => undefined);

export const requestNavigate = (hash: string): Promise<void> =>
  fetch(`${base}/api/ui/navigate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash }) })
    .then(() => undefined)
    .catch(() => undefined);

export const reportUiError = (view: string, error: Error, componentStack: string | null): Promise<void> =>
  fetch(`${hubBase}/api/ui-error`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ view, message: error.message, stack: error.stack ?? "", componentStack: componentStack ?? "" }),
  })
    .then(() => undefined)
    .catch(() => undefined);
