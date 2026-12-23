import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
import { archiveCodexThread, archiveSession, createGroup, deleteCodexThread, deleteGroup, deleteSession, fetchClaims, fetchCodexSessions, fetchGroups, fetchRuntimes, fetchSessions, focusCodexApp, focusSession, getHooks, hubBase, openCodexSession as openCodexExternal, openSession as openSessionExternal, releaseClaim, renameCodexThread, renameSession, reorderGroups, reportUiDiag, setHooks, setSessionFavorite, subscribe, unarchiveCodexThread, updateGroup, type ClaimRecord, type DailyStreamEvent, type HooksStatus, type ShareStreamEvent, type TasksBoardStreamEvent } from "./api";
import { attentionCount, codexAttentionCount, sessionsBadge, sessionsBadgeTitle } from "./attention";
import { isHubRun } from "./clients";
import { BrandMark, Wordmark } from "./components/BrandMark";
import { openOutcome } from "./act-model";
import { ApprovalsProvider, useApprovalsStore } from "./approvals-context";
import { CodexDrawer } from "./components/CodexDrawer";
import { CommandPalette } from "./components/CommandPalette";
import { copyText } from "./memory-clipboard";
import { hitOpenPlan, type HitOpenResult } from "./memory-model";
import { SessionDrawer } from "./components/SessionDrawer";
import { TaskDrawer } from "./components/TaskDrawer";
import { needsYouOnTop, parseOrigin, runsRouteOf, type Origin } from "./runs-model";
import { SessionsModeSwitch } from "./components/SessionsModeSwitch";
import { isTransientMode, mapScope, navClickMode, navCurrentKey, parseSessionsMode, resolveSessionsMode, SESSIONS_MODE_KEY, sessionsModeRouteOf, sessionsSubtitle, type SessionsMode } from "./sessions-mode";
import { RoutinesView } from "./views/RoutinesView";
import { routineFailureNotice, sessionsBadgeWithRoutines, shouldNotifyTask } from "./routine-model";
import { useCriticalAlerts } from "./operations-hooks";
import { OPS_NEEDS_EVENT } from "./operations-nav";
import { useRoutineUnread } from "./use-routines";
import type { RoutineStreamEvent } from "./routines-api";
import { StatusBar } from "./components/StatusBar";
import { WhatsNew } from "./components/WhatsNew";
import { addCapture, configureCodexHooks, configureMcp, configureShell, createBackup, DelegationDisabledError, getConnect, getSettings, getUiPrefs, putUiPrefs, UiPrefsUnavailableError, type UiPrefs, type UiPrefsPatch, getTask, getTasksBoard, listReports, listTasks, listWorkspaces, openWorkspace, updateSettings, type BoardPayload, type ConnectStatus, type DelegationSettings, type McpClient, type ReportRecord, type SettingsPatch, type ShellKind, type TaskRecord, type TaskStatus, type WorkspaceRecord, getTunnel, updateTunnelSettings, type TunnelStatus, getAutostart, setAutostart, type AutostartStatus, fetchLimits, type LimitsSnapshot } from "./delegation";
import { IconChevron, IconClose, IconMore, IconSearch, IconSettings, IconSidebar } from "./icons";
import { isMock, MOCK_GROUPS, MOCK_SESSIONS } from "./mock";
import { unlockAudio } from "./notify";
import { buildCaptureItems, buildCommandItems, buildSessionItems, buildTaskItems, buildViewItems, buildWorkspaceItems, CAPTURE_PREFILL } from "./palette-items";
import { disabledTarget } from "./plugins/nav-guard";
import { isPluginEnabled, isViewEnabled, navViews, parseView, pluginCommandActions, sidebarModel, viewItem } from "./plugins/registry";
import type { View } from "./plugins/types";
import { applyUiPrefsPatch, emptyUiPrefs } from "./plugins/ui-prefs";
import { UiPrefsProvider, type UiPrefsContextValue } from "./ui-prefs-context";
import { parseSidebarHint, railItemTitle, resolveSidebarCollapsed, SIDEBAR_HINT_KEY, SIDEBAR_RAIL_QUERY, SIDEBAR_TOGGLE_COMBO, sidebarHintValue, sidebarToggleLabel, withSidebarCollapsed } from "./shell-sidebar";
import { localDayKey } from "./timeline-model";
import { useHotkeys } from "./use-hotkeys";
import { CriticalAlertBanner } from "./components/CriticalAlertBanner";
import { HubOfflineBanner } from "./components/HubOfflineBanner";
import { useHubConnection } from "./use-hub-connection";
import { DEFAULT_NOTIF_EVENTS, firedEvents, notifyEvent, resetFired, setNotifConfig } from "./notifications";
import { isEmpty, isStale } from "./stale";
import type { CodexSessionRecord, GroupRecord, HistoryHit, HistoryIndexStatus, RunEventMessage, RuntimeSnapshot, SessionRecord, SessionClient } from "./types";
import { BoardView } from "./views/BoardView";
import { TodayView } from "./views/TodayView";
import { FlowView } from "./views/FlowView";
import { HistorySearchView } from "./views/HistorySearchView";
import { MeetingsView } from "./views/MeetingsView";
import type { MeetingMessage } from "./meetings-types";
import { OperationsView } from "./views/OperationsView";
import { ReportsView } from "./views/ReportsView";
import { SessionsView } from "./views/SessionsView";
import { settingsTabs } from "./settings-sections";
import { SettingsView, type NotifSettings, type SettingsSection, type ThemeName } from "./views/SettingsView";
import { ShareView } from "./views/ShareView";
import { UsageView, type UsageEvent } from "./views/UsageView";
import { WorkspacesView } from "./views/WorkspacesView";
import { canToggleWidget, toggleWidgetWindow } from "./widget-toggle";
import { workspaceOf } from "./wsmatch";

interface ToastAction {
  label: string;
  run: () => void;
}

interface Route {
  view: View;
  param: string | null;
}

const SETTINGS_HEAD = { label: "Settings", subtitle: "Plugins, appearance, connections, notifications and more" };

const LIMITS_REFRESH_MS = 300_000;

const NOTIF_VERSION = 3;

const DEFAULT_NOTIF: NotifSettings = {
  version: NOTIF_VERSION,
  enabled: true,
  desktop: true,
  sound: true,
  style: "cchub",
  events: { ...DEFAULT_NOTIF_EVENTS },
  clients: { terminal: true, vscode: true, wsl: true, "claude-desktop": false, headless: false, hub: false, share: false },
};

function loadNotif(): NotifSettings {
  try {
    const stored = JSON.parse(localStorage.getItem("hub.notifications") ?? "{}") as Partial<NotifSettings>;
    const storedEvents = stored.events ?? {};
    const events = stored.version === NOTIF_VERSION ? storedEvents : { ...storedEvents, sessionIdle: true, sessionFinished: true };
    return {
      ...DEFAULT_NOTIF,
      ...stored,
      version: NOTIF_VERSION,
      events: { ...DEFAULT_NOTIF.events, ...events },
      clients: { ...DEFAULT_NOTIF.clients, ...(stored.clients ?? {}) },
    };
  } catch {
    return DEFAULT_NOTIF;
  }
}

const SESSIONS_ORIGIN_KEY = "hub.sessions.origin";

function loadSessionsOrigin(): Origin {
  try {
    return parseOrigin(localStorage.getItem(SESSIONS_ORIGIN_KEY));
  } catch {
    return "all";
  }
}

function saveSessionsOrigin(origin: Origin): void {
  try {
    localStorage.setItem(SESSIONS_ORIGIN_KEY, origin);
  } catch {
    void 0;
  }
}

function loadSidebarHint(): boolean {
  try {
    return parseSidebarHint(localStorage.getItem(SIDEBAR_HINT_KEY));
  } catch {
    return false;
  }
}

function saveSidebarHint(collapsed: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_HINT_KEY, sidebarHintValue(collapsed));
  } catch {
    void 0;
  }
}

const railAvailable = (): boolean => typeof window.matchMedia === "function" && window.matchMedia(SIDEBAR_RAIL_QUERY).matches;

const subscribeRailQuery = (onChange: () => void): (() => void) => {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(SIDEBAR_RAIL_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

function loadSessionsMode(): SessionsMode {
  try {
    return parseSessionsMode(localStorage.getItem(SESSIONS_MODE_KEY));
  } catch {
    return "list";
  }
}

function saveSessionsMode(mode: SessionsMode): void {
  try {
    localStorage.setItem(SESSIONS_MODE_KEY, mode);
  } catch {
    void 0;
  }
}

function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const view = parseView(parts[0]) ?? "sessions";
  return { view, param: parts[1] ?? null };
}

const projectOf = (session: SessionRecord): string => {
  if (!session.cwd) return session.sessionId.slice(0, 8);
  const parts = session.cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] ?? session.cwd;
};

interface NavMoreItem {
  key: View;
  label: string;
  icon: ReactElement;
  badge: number;
  title: string;
}

function NavMore({ items, activeKey, onPick, rail }: { items: NavMoreItem[]; activeKey: string; onPick: (key: View) => void; rail: boolean }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLLIElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<"first" | "last" | null>(null);
  const menuId = useId();
  const activeItem = items.find((item) => item.key === activeKey) ?? null;
  const collapsedBadge = items.reduce((total, item) => total + item.badge, 0);
  const moreTitle = activeItem ? `More: ${activeItem.label}` : "More";

  const menuItems = () => Array.from(rootRef.current?.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!open) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    const list = menuItems();
    if (target === "first") list[0]?.focus();
    if (target === "last") list[list.length - 1]?.focus();
    const onDown = (event: MouseEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLLIElement>) => {
    const onButton = event.target === buttonRef.current;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    if (onButton && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const target = event.key === "ArrowDown" ? "first" : "last";
      if (open) {
        const list = menuItems();
        (target === "first" ? list[0] : list[list.length - 1])?.focus();
      } else {
        pendingFocus.current = target;
        setOpen(true);
      }
      return;
    }
    if (onButton || !open) return;
    const list = menuItems();
    const index = list.findIndex((node) => node === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      list[(index + 1) % list.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      list[(index - 1 + list.length) % list.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      list[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      list[list.length - 1]?.focus();
    } else if (event.key === " ") {
      event.preventDefault();
      list[index]?.click();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <li className="nav__more" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className={`nav__item nav__item--button ${activeItem && !open ? "nav__item--on" : ""} ${open ? "nav__item--open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={rail ? undefined : moreTitle}
        aria-label={rail ? railItemTitle(moreTitle, open ? 0 : collapsedBadge) : undefined}
        data-tip={rail && !open ? railItemTitle(moreTitle, collapsedBadge) : undefined}
        onClick={(event) => {
          pendingFocus.current = !open && event.detail === 0 ? "first" : null;
          setOpen((value) => !value);
        }}
      >
        <span className="nav__icon">
          <IconMore size={20} />
        </span>
        <span className="nav__label nav__label--stack">
          <span>More</span>
          {activeItem && !open && <span className="nav__sub">{activeItem.label}</span>}
        </span>
        {!open && collapsedBadge > 0 && <span className="nav__badge">{collapsedBadge}</span>}
        <span className={`nav__chev ${open ? "nav__chev--open" : ""}`} aria-hidden="true">
          <IconChevron />
        </span>
      </button>
      {open && (
        <ul className="nav__menu" id={menuId} role="menu" aria-label="More views">
          {items.map((item) => (
            <li key={item.key} role="none">
              <a
                role="menuitem"
                tabIndex={-1}
                className={`nav__item nav__item--sub ${activeKey === item.key ? "nav__item--on" : ""}`}
                href={`#/${item.key}`}
                title={item.badge > 0 ? item.title : undefined}
                aria-current={activeKey === item.key ? "page" : undefined}
                onClick={() => {
                  onPick(item.key);
                  setOpen(false);
                }}
              >
                <span className="nav__icon">{item.icon}</span>
                <span className="nav__label">{item.label}</span>
                {item.badge > 0 && <span className="nav__badge">{item.badge}</span>}
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));
  const [sessions, setSessions] = useState<Record<string, SessionRecord>>({});
  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [hooks, setHooksState] = useState<HooksStatus | null>(null);
  const [hooksBusy, setHooksBusy] = useState(false);
  const [runtimes, setRuntimes] = useState<RuntimeSnapshot | null>(null);
  const [codexSessions, setCodexSessions] = useState<CodexSessionRecord[]>([]);
  const approvalsStore = useApprovalsStore();
  const approvalHandlers = approvalsStore.handlers;
  const [hubEnabled, setHubEnabled] = useState(true);
  const [settings, setSettings] = useState<DelegationSettings | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [reports, setReports] = useState<ReportRecord[]>([]);
  const [connect, setConnect] = useState<ConnectStatus | null>(null);
  const [tick, setTick] = useState(0);
  const [hubTick, setHubTick] = useState(0);
  const [notifSettings, setNotifSettings] = useState<NotifSettings>(loadNotif);
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  const [seenVersion, setSeenVersion] = useState(() => localStorage.getItem("hub.seenVersion"));
  const [drawer, setDrawer] = useState<string | null>(null);
  const [codexDrawer, setCodexDrawer] = useState<string | null>(null);
  const [taskDrawer, setTaskDrawer] = useState<string | null>(null);
  const [sessionsOrigin, setSessionsOriginState] = useState<Origin>(loadSessionsOrigin);
  const [sessionsMode, setSessionsModeState] = useState<SessionsMode>(loadSessionsMode);
  const [shareTick, setShareTick] = useState(0);
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null);
  const [autostart, setAutostartState] = useState<AutostartStatus | null>(null);
  const [limits, setLimits] = useState<LimitsSnapshot | null>(null);
  const [theme, setTheme] = useState<ThemeName>(() => (localStorage.getItem("hub.theme") === "midnight" ? "midnight" : "dracula"));
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteSeed, setPaletteSeed] = useState({ key: 0, query: "" });
  const [paletteBoard, setPaletteBoard] = useState<BoardPayload | null>(null);
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(emptyUiPrefs);
  const [uiPrefsLoaded, setUiPrefsLoaded] = useState(isMock);
  const [sidebarHint, setSidebarHint] = useState(loadSidebarHint);
  const uiPrefsSeq = useRef(0);
  const uiPrefsPending = useRef(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("hub.theme", theme);
  }, [theme]);
  const [toasts, setToasts] = useState<{ id: number; kind: "ok" | "error"; text: string; action?: ToastAction; title?: string }[]>([]);
  const toastSeq = useRef(0);
  const [slotEl, setSlotEl] = useState<HTMLDivElement | null>(null);
  const notifRef = useRef(notifSettings);
  const runListeners = useRef(new Set<(event: RunEventMessage) => void>());
  const shareListeners = useRef(new Set<(event: ShareStreamEvent) => void>());
  const dailyListeners = useRef(new Set<(event: DailyStreamEvent) => void>());
  const boardListeners = useRef(new Set<(event: TasksBoardStreamEvent) => void>());
  const usageListeners = useRef(new Set<(event: UsageEvent) => void>());
  const historyListeners = useRef(new Set<(status: HistoryIndexStatus) => void>());
  const routineListeners = useRef(new Set<(event: RoutineStreamEvent) => void>());
  const operationsListeners = useRef(new Set<() => void>());
  const meetingsListeners = useRef(new Set<(message: MeetingMessage) => void>());
  const taskStatusRef = useRef(new Map<string, TaskStatus>());

  const goToHash = useCallback((hash: string) => {
    if (location.hash === hash) setRoute(parseRoute(hash));
    else location.hash = hash;
  }, []);

  const navigate = useCallback(
    (view: View, param?: string | null) => goToHash(param ? `#/${view}/${param}` : `#/${view}`),
    [goToHash],
  );

  useEffect(() => {
    const onGoto = (event: Event) => {
      const hash = (event as CustomEvent<string>).detail;
      if (typeof hash === "string" && hash.startsWith("#/")) goToHash(hash);
    };
    window.addEventListener("cchub:goto-hash", onGoto);
    return () => window.removeEventListener("cchub:goto-hash", onGoto);
  }, [goToHash]);

  const setSessionsOrigin = useCallback((origin: Origin) => {
    setSessionsOriginState(origin);
    saveSessionsOrigin(origin);
  }, []);

  const setSessionsMode = useCallback((mode: SessionsMode) => {
    setSessionsModeState(mode);
    if (!isTransientMode(mode)) saveSessionsMode(mode);
  }, []);

  const openTask = useCallback((id: string) => {
    setDrawer(null);
    setCodexDrawer(null);
    setTaskDrawer(id);
  }, []);

  const openSession = useCallback((id: string) => {
    setCodexDrawer(null);
    setTaskDrawer(null);
    setDrawer(id);
  }, []);

  const openCodex = useCallback((id: string) => {
    setDrawer(null);
    setTaskDrawer(null);
    setCodexDrawer(id);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    notifRef.current = notifSettings;
    localStorage.setItem("hub.notifications", JSON.stringify(notifSettings));
    setNotifConfig({ enabled: notifSettings.enabled, desktop: notifSettings.desktop, sound: notifSettings.sound, style: notifSettings.style, events: notifSettings.events });
    void reportUiDiag({ window: "main", notif: { enabled: notifSettings.enabled, desktop: notifSettings.desktop, sound: notifSettings.sound, style: notifSettings.style, events: notifSettings.events, clients: notifSettings.clients } });
  }, [notifSettings]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __cchubNotifications: unknown }).__cchubNotifications = {
      fired: firedEvents,
      reset: resetFired,
      setEnabled: (value: boolean) => setNotifSettings((prev) => ({ ...prev, enabled: value })),
      setEvent: (kind: keyof NotifSettings["events"], value: boolean) =>
        setNotifSettings((prev) => ({ ...prev, events: { ...prev.events, [kind]: value } })),
    };
  }, []);

  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setTick((value) => value + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const loadHub = useCallback(async () => {
    try {
      const [nextSettings, nextWorkspaces, nextTasks, nextReports] = await Promise.all([getSettings(), listWorkspaces(), listTasks(), listReports()]);
      setSettings(nextSettings);
      setWorkspaces(nextWorkspaces);
      setTasks(nextTasks);
      setReports(nextReports);
      setHubEnabled(true);
    } catch (err) {
      if (err instanceof DelegationDisabledError) setHubEnabled(false);
    }
  }, []);

  const refreshAfterOutage = useCallback(() => {
    void loadHub();
    for (const listener of boardListeners.current) listener({ source: "hub", projectId: "" });
    for (const listener of dailyListeners.current) listener({ date: "", updatedAt: null, source: "hub", writeId: null, recovered: true });
    for (const listener of usageListeners.current) {
      listener("usage");
      listener("limits");
    }
  }, [loadHub]);
  const connection = useHubConnection(refreshAfterOutage);

  const loadUiPrefs = useCallback(() => {
    if (isMock) return;
    const seq = uiPrefsSeq.current;
    void getUiPrefs()
      .then((next) => {
        if (seq !== uiPrefsSeq.current) return;
        setUiPrefs(next);
        setUiPrefsLoaded(true);
      })
      .catch(() => undefined);
  }, []);

  const loadConnect = useCallback(async () => {
    try {
      setConnect(await getConnect());
    } catch {
      setConnect(null);
    }
  }, []);

  useEffect(() => {
    if (isMock) {
      setHooksState({ installed: true, events: [], wsl: [{ distro: "Ubuntu-24.04", installed: true }] });
      setHubEnabled(false);
      return;
    }
    void getHooks()
      .then(setHooksState)
      .catch(() => setHooksState({ installed: false, events: [] }));
    void loadHub();
    loadUiPrefs();
  }, [loadHub, loadUiPrefs]);

  useEffect(() => {
    if (isMock) return;
    void loadHub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hubTick]);

  useEffect(() => {
    const seen = taskStatusRef.current;
    for (const task of tasks) {
      const before = seen.get(task.id);
      seen.set(task.id, task.status);
      if (before === undefined || before === task.status) continue;
      if (!shouldNotifyTask(task)) continue;
      if (task.status === "completed") {
        void getTask(task.id)
          .then((detail) => {
            const result = [...detail.runs].reverse().find((run) => run.result)?.result ?? null;
            const detailText =
              detail.task.isolation === "worktree" && detail.task.mergedAt == null
                ? `Worktree ready to merge${result ? ` · ${result}` : ""}`
                : result;
            notifyEvent("taskCompleted", { id: task.id, title: task.title, detail: detailText });
          })
          .catch(() => notifyEvent("taskCompleted", { id: task.id, title: task.title, detail: null }));
      } else if (task.status === "failed") {
        notifyEvent("taskFailed", { id: task.id, title: task.title, detail: task.lastError });
      } else if (task.status === "attention") {
        notifyEvent("taskNeedsYou", { id: task.id, title: task.title, detail: task.lastError });
      }
    }
  }, [tasks]);

  useEffect(() => {
    if (isMock || route.view !== "settings" || !hubEnabled) return;
    void getAutostart()
      .then(setAutostartState)
      .catch(() => setAutostartState(null));
    void loadConnect();
  }, [route.view, hubEnabled, loadConnect]);

  useEffect(() => {
    if (isMock) return;
    let mounted = true;
    const poll = () => {
      void fetchRuntimes()
        .then((snapshot) => {
          if (mounted) setRuntimes(snapshot);
        })
        .catch(() => undefined);
      void fetchCodexSessions()
        .then((list) => {
          if (mounted) setCodexSessions(list);
        })
        .catch(() => undefined);
    };
    poll();
    const id = setInterval(poll, 10_000);
    return () => {
      mounted = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (isMock) {
      setSessions(Object.fromEntries(MOCK_SESSIONS.map((s) => [s.sessionId, s])));
      setGroups(MOCK_GROUPS);
      return;
    }
    let mounted = true;
    const loadCore = () => {
      void fetchSessions()
        .then((list) => {
          if (mounted) setSessions(Object.fromEntries(list.map((session) => [session.sessionId, session])));
        })
        .catch(() => undefined);
      void fetchGroups()
        .then((list) => {
          if (mounted) setGroups(list);
        })
        .catch(() => undefined);
      void fetchClaims()
        .then((list) => {
          if (mounted) setClaims(list);
        })
        .catch(() => undefined);
    };
    loadCore();
    const unsubscribe = subscribe({
      onError: () => {
        if (mounted) connection.streamError();
      },
      onOpen: () => {
        if (!mounted) return;
        connection.streamOpen();
        for (const listener of meetingsListeners.current) listener({ kind: "reconnect" });
        approvalHandlers.reload();
        loadCore();
        void loadHub();
        loadUiPrefs();
        void loadConnect();
        for (const listener of routineListeners.current) listener({ kind: "routines" });
        void getHooks()
          .then((next) => {
            if (mounted) setHooksState(next);
          })
          .catch(() => undefined);
      },
      onSession: (session) => {
        setSessions((prev) => {
          const before = prev[session.sessionId];
          const cfg = notifRef.current;
          const quiet = !(cfg.clients[(session.client ?? "terminal") as SessionClient] ?? true) || session.archivedAt != null;
          if (!quiet && (!before || before.status !== session.status)) {
            const label = session.customTitle ?? session.title ?? projectOf(session);
            if (session.status === "waiting") {
              notifyEvent("sessionNeedsYou", { id: session.sessionId, name: label, detail: session.lastMessage ?? "needs a decision", sound: "attention" });
            } else if (session.status === "idle") {
              notifyEvent("sessionIdle", { id: session.sessionId, name: label, detail: session.lastMessage ?? "finished answering", sound: "idle" });
            } else if (session.status === "ended" && before) {
              notifyEvent("sessionFinished", { id: session.sessionId, name: label });
            }
          }
          return { ...prev, [session.sessionId]: session };
        });
      },
      onCodex: (list) => {
        if (mounted) setCodexSessions(list);
      },
      onPermissionRequest: (record) => {
        if (mounted) approvalHandlers.onPermissionRequest(record);
      },
      onPermissionResolved: (event) => {
        if (mounted) approvalHandlers.onPermissionResolved(event);
      },
      onRemoved: (sessionId) =>
        setSessions((prev) => {
          const next = { ...prev };
          delete next[sessionId];
          return next;
        }),
      onGroups: (nextGroups) => {
        if (mounted) setGroups(nextGroups);
      },
      onHooks: (nextHooks) => {
        if (mounted) setHooksState(nextHooks);
      },
      onDelegation: () => {
        if (mounted) setHubTick((value) => value + 1);
      },
      onReport: () => {
        if (mounted) setHubTick((value) => value + 1);
      },
      onRunEvent: (event) => {
        for (const listener of runListeners.current) listener(event);
      },
      onNavigate: (hash) => {
        goToHash(hash);
        if (!("__TAURI_INTERNALS__" in window)) return;
        void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
          const current = getCurrentWindow();
          await current.show();
          await current.unminimize();
          await current.setFocus();
        }).catch(() => undefined);
      },
      onShareRequest: (request) => {
        if (mounted) setShareTick((value) => value + 1);
        if (request.status !== "running") return;
        notifyEvent(request.kind === "ask" ? "shareAsk" : "shareImplement", {
          id: request.id,
          label: request.label,
          asker: request.asker,
          detail: request.prompt,
        });
      },
      onTunnel: (status) => {
        if (mounted) setTunnel(status);
      },
      onShareStream: (event) => {
        for (const listener of shareListeners.current) listener(event);
      },
      onClaims: (list) => {
        if (mounted) setClaims(list);
      },
      onDaily: (event) => {
        for (const listener of dailyListeners.current) listener(event);
      },
      onTasksBoard: (event) => {
        for (const listener of boardListeners.current) listener(event);
      },
      onUsage: () => {
        for (const listener of usageListeners.current) listener("usage");
      },
      onSettings: (next) => {
        if (mounted) setSettings(next);
      },
      onLimits: () => {
        for (const listener of usageListeners.current) listener("limits");
      },
      onHistory: (status) => {
        for (const listener of historyListeners.current) listener(status);
      },
      onRoutines: () => {
        for (const listener of routineListeners.current) listener({ kind: "routines" });
      },
      onRoutineRun: (run) => {
        const failure = routineFailureNotice(run);
        if (failure) notifyEvent("taskFailed", failure);
        for (const listener of routineListeners.current) listener({ kind: "routine-run", run });
      },
      onOperations: () => {
        for (const listener of operationsListeners.current) listener();
      },
      onMeetings: (event) => {
        for (const listener of meetingsListeners.current) listener(event);
      },
      onRoutinesInbox: (unread) => {
        for (const listener of routineListeners.current) listener({ kind: "routines-inbox", unread });
      },
      onUiPrefs: (next) => {
        if (!mounted || uiPrefsPending.current !== 0) return;
        setUiPrefs(next);
        setUiPrefsLoaded(true);
      },
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [goToHash, approvalHandlers]);

  useEffect(() => {
    if (!hubEnabled || isMock) return;
    void getTunnel()
      .then(setTunnel)
      .catch(() => setTunnel(null));
  }, [hubEnabled, shareTick]);

  const subscribeShareStream = useCallback((listener: (event: ShareStreamEvent) => void) => {
    shareListeners.current.add(listener);
    return () => {
      shareListeners.current.delete(listener);
    };
  }, []);

  const subscribeRunEvents = useCallback((listener: (event: RunEventMessage) => void) => {
    runListeners.current.add(listener);
    return () => {
      runListeners.current.delete(listener);
    };
  }, []);

  const subscribeDaily = useCallback((listener: (event: DailyStreamEvent) => void) => {
    dailyListeners.current.add(listener);
    return () => {
      dailyListeners.current.delete(listener);
    };
  }, []);

  const subscribeBoard = useCallback((listener: (event: TasksBoardStreamEvent) => void) => {
    boardListeners.current.add(listener);
    return () => {
      boardListeners.current.delete(listener);
    };
  }, []);

  const subscribeUsage = useCallback((listener: (event: UsageEvent) => void) => {
    usageListeners.current.add(listener);
    return () => {
      usageListeners.current.delete(listener);
    };
  }, []);

  const subscribeHistory = useCallback((listener: (status: HistoryIndexStatus) => void) => {
    historyListeners.current.add(listener);
    return () => {
      historyListeners.current.delete(listener);
    };
  }, []);

  const subscribeRoutines = useCallback((listener: (event: RoutineStreamEvent) => void) => {
    routineListeners.current.add(listener);
    return () => {
      routineListeners.current.delete(listener);
    };
  }, []);

  const subscribeOperations = useCallback(
    (listener: () => void) => {
      operationsListeners.current.add(listener);
      const stopRoutines = subscribeRoutines((event) => {
        if (event.kind === "routines") listener();
      });
      return () => {
        operationsListeners.current.delete(listener);
        stopRoutines();
      };
    },
    [subscribeRoutines],
  );

  const subscribeMeetings = useCallback((listener: (message: MeetingMessage) => void) => {
    meetingsListeners.current.add(listener);
    return () => {
      meetingsListeners.current.delete(listener);
    };
  }, []);

  const liveSessions = useMemo(
    () => Object.values(sessions).filter((s) => s.archivedAt == null && s.status !== "ended" && !isStale(s) && !isEmpty(s) && !isHubRun(s.client)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessions, tick],
  );
  const codexWaiting = codexAttentionCount(codexSessions);
  const attention = attentionCount(liveSessions) + codexWaiting;
  const hubRunning = tasks.filter((t) => t.status === "running" || t.status === "pending").length;
  const hubAttention = tasks.filter((t) => t.status === "attention" || t.status === "failed" || t.status === "interrupted").length;

  useEffect(() => {
    document.title = attention > 0 ? `(${attention}) VBSS CCHUB` : "VBSS CCHUB";
    const nav = navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (attention > 0) nav.setAppBadge?.(attention)?.catch(() => {});
    else nav.clearAppBadge?.()?.catch(() => {});
  }, [attention]);

  const toggleHooks = async () => {
    if (!hooks || hooksBusy) return;
    setHooksBusy(true);
    try {
      setHooksState(await setHooks(!hooks.installed));
    } finally {
      setHooksBusy(false);
    }
  };

  const pushToast = useCallback((kind: "ok" | "error", text: string, action?: ToastAction, title?: string) => {
    const id = (toastSeq.current += 1);
    setToasts((current) => [...current, { id, kind, text, ...(action ? { action } : {}), ...(title ? { title } : {}) }]);
    window.setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), kind === "error" || action ? 8_000 : 4_000);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);
  const ok = useCallback((text: string) => pushToast("ok", text), [pushToast]);
  const fail = useCallback((text: string) => pushToast("error", text), [pushToast]);

  const updateUiPrefs = useCallback(
    async (patch: UiPrefsPatch) => {
      setUiPrefs((previous) => applyUiPrefsPatch(previous, patch));
      if (isMock) return;
      const seq = (uiPrefsSeq.current += 1);
      uiPrefsPending.current += 1;
      try {
        const next = await putUiPrefs(patch);
        if (seq === uiPrefsSeq.current) setUiPrefs(next);
        setUiPrefsLoaded(true);
      } catch (err) {
        if (err instanceof UiPrefsUnavailableError) return;
        fail(err instanceof Error ? err.message : "could not save the layout");
        if (seq === uiPrefsSeq.current) loadUiPrefs();
      } finally {
        uiPrefsPending.current -= 1;
      }
    },
    [fail, loadUiPrefs],
  );
  const uiPrefsValue = useMemo<UiPrefsContextValue>(() => ({ uiPrefs, loaded: uiPrefsLoaded, updateUiPrefs }), [uiPrefs, uiPrefsLoaded, updateUiPrefs]);

  const saveSettings = async (patch: SettingsPatch) => {
    try {
      setSettings(await updateSettings(patch));
      if (patch.approvals) void getHooks().then(setHooksState).catch(() => undefined);
      await loadHub();
      setConnect(null);
      await loadConnect();
      ok("Settings saved.");
    } catch (err) {
      fail(err instanceof Error ? err.message : "could not save");
    }
  };

  const shell = async (kind: ShellKind, action: "install" | "uninstall") => {
    try {
      await configureShell(kind, action);
      await loadConnect();
      ok(action === "install" ? "Alias installed. Reopen the terminal." : "Alias removed.");
    } catch (err) {
      fail(err instanceof Error ? err.message : "could not change the alias");
    }
  };

  const mcp = async (client: McpClient, action: "install" | "uninstall") => {
    try {
      await configureMcp(client, action);
      await loadConnect();
      ok(action === "install" ? "Connected. Restart the client so it loads the hub tools." : "Disconnected.");
    } catch (err) {
      fail(err instanceof Error ? err.message : "could not change the connection");
    }
  };

  const codexHooks = async (action: "install" | "uninstall") => {
    try {
      await configureCodexHooks(action);
      await loadConnect();
      ok(action === "install" ? "Codex hooks written. Review and trust them in Codex (/hooks in the CLI, Settings > Hooks in the app)." : "Codex hooks removed.");
    } catch (err) {
      fail(err instanceof Error ? err.message : "could not change the Codex hooks");
    }
  };

  const openExternally = useCallback(
    async (open: () => Promise<Parameters<typeof openOutcome>[0]>) => {
      try {
        const outcome = openOutcome(await open());
        if (outcome.kind === "opened") ok(outcome.text);
        else fail(outcome.text);
      } catch (err) {
        fail(err instanceof Error ? err.message : "could not open the session");
      }
    },
    [ok, fail],
  );
  const openClaudeExternally = useCallback((id: string) => void openExternally(() => openSessionExternal(id)), [openExternally]);
  const openCodexExternally = useCallback((id: string) => void openExternally(() => openCodexExternal(id)), [openExternally]);

  const openHistoryHit = useCallback(
    async (hit: HistoryHit): Promise<HitOpenResult> => {
      const plan = hitOpenPlan(hit, { claude: (id) => Object.hasOwn(sessions, id), codex: (id) => codexSessions.some((thread) => thread.id === id) });
      if (plan.kind === "none") return { ok: false, reason: "This match has no session to open." };
      if (plan.kind === "claude-drawer") {
        openSession(plan.sessionId);
        return { ok: true };
      }
      if (plan.kind === "codex-drawer") {
        openCodex(plan.sessionId);
        return { ok: true };
      }
      try {
        const outcome = openOutcome(plan.kind === "claude-open" ? await openSessionExternal(plan.sessionId) : await openCodexExternal(plan.sessionId));
        if (outcome.kind !== "opened") return { ok: false, reason: outcome.text };
        ok(outcome.text);
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : "Could not open the session." };
      }
    },
    [sessions, codexSessions, openSession, openCodex, ok],
  );

  const openHitFromPalette = useCallback(
    (hit: HistoryHit) => {
      void openHistoryHit(hit).then((result) => {
        if (result.ok) return;
        const id = hit.sessionId;
        pushToast("error", id ? `${result.reason} Session id: ${id}` : result.reason, id ? { label: "Copy session id", run: () => void copyText(id) } : undefined);
      });
    },
    [openHistoryHit, pushToast],
  );

  const moveGroup = (id: string, direction: -1 | 1) => {
    const index = groups.findIndex((group) => group.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= groups.length) return;
    const ids = groups.map((group) => group.id);
    const moved = ids[index];
    const swap = ids[target];
    if (moved === undefined || swap === undefined) return;
    ids[index] = swap;
    ids[target] = moved;
    void reorderGroups(ids);
  };

  const features = settings?.features ?? null;
  const dailyEnabled = isPluginEnabled("today", features);
  const usageEnabled = isPluginEnabled("usage", features);
  const limitsEnabled = isPluginEnabled("limits", features);
  const boardEnabled = isPluginEnabled("tasks", features);
  const delegatedEnabled = isPluginEnabled("delegated", features);
  const flowEnabled = isPluginEnabled("flow", features);
  const operationsEnabled = isPluginEnabled("operations", features);
  const meetingsEnabled = isPluginEnabled("meetings", features);
  const runsMode = resolveSessionsMode(sessionsMode, flowEnabled, delegatedEnabled);
  const routineUnread = useRoutineUnread(subscribeRoutines, delegatedEnabled && hubEnabled && !isMock);
  const criticalAlerts = useCriticalAlerts(subscribeOperations, operationsEnabled && hubEnabled && !isMock);
  const announceDelegated = (taskId: string, title: string) =>
    pushToast("ok", `Delegated "${title}".`, delegatedEnabled ? { label: "Open task", run: () => navigate("tasks", taskId) } : undefined);
  const routedView: View = (route.view === "tasks" && delegatedEnabled) || (route.view === "flow" && flowEnabled) ? "sessions" : route.view;
  const effectiveView: View = isViewEnabled(routedView, features) ? routedView : "sessions";
  const needsYouTop = needsYouOnTop(uiPrefs.layout);
  const featuresRef = useRef(features);
  featuresRef.current = features;
  const settingsLoaded = settings !== null;
  const noticedRoute = useRef<Route | null>(null);
  useEffect(() => {
    if (!settingsLoaded || noticedRoute.current === route) return;
    noticedRoute.current = route;
    const name = disabledTarget(route.view, featuresRef.current);
    if (name === null) return;
    pushToast("error", `${name} is off.`, { label: "Turn on in Settings", run: () => navigate("settings", "plugins") });
  }, [route, settingsLoaded, pushToast, navigate]);
  const currentItem = viewItem(effectiveView);
  const current = currentItem ? { ...currentItem, subtitle: effectiveView === "sessions" ? sessionsSubtitle(delegatedEnabled) : currentItem.subtitle } : SETTINGS_HEAD;
  const drawerSession = drawer ? (sessions[drawer] ?? null) : null;
  const codexDrawerThread = codexDrawer ? (codexSessions.find((thread) => thread.id === codexDrawer) ?? null) : null;
  const headRef = useRef<HTMLElement | null>(null);
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const bannerShown = criticalAlerts.alerts.length > 0;
  useEffect(() => {
    const head = headRef.current;
    if (!head) return;
    const banner = bannerShown ? bannerRef.current : null;
    const apply = () => {
      const above = banner?.offsetHeight ?? 0;
      document.documentElement.style.setProperty("--banner-h", `${above}px`);
      document.documentElement.style.setProperty("--head-h", `${above + head.offsetHeight}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(head);
    if (banner !== null) observer.observe(banner);
    return () => observer.disconnect();
  }, [bannerShown]);

  useEffect(() => {
    if (isMock || !limitsEnabled) {
      setLimits(null);
      return;
    }
    let alive = true;
    const load = () => {
      void fetchLimits()
        .then((snapshot) => {
          if (alive) setLimits(snapshot);
        })
        .catch(() => undefined);
    };
    load();
    const id = setInterval(load, LIMITS_REFRESH_MS);
    const unsubscribe = subscribeUsage((event) => {
      if (event === "limits") load();
    });
    return () => {
      alive = false;
      clearInterval(id);
      unsubscribe();
    };
  }, [limitsEnabled, subscribeUsage]);

  const sharePanel = route.view === "share" && route.param != null;
  const sidebar = useMemo(() => sidebarModel(features, uiPrefs.sidebar), [features, uiPrefs.sidebar]);
  const sidebarCollapsed = resolveSidebarCollapsed(uiPrefs.layout, sidebarHint);
  const layoutRef = useRef(uiPrefs.layout);
  layoutRef.current = uiPrefs.layout;
  const railWide = useSyncExternalStore(subscribeRailQuery, railAvailable);
  const rail = sidebarCollapsed && railWide;
  const collapsedRef = useRef(sidebarCollapsed);
  collapsedRef.current = sidebarCollapsed;
  const toggleSidebar = useCallback(() => {
    const next = !collapsedRef.current;
    collapsedRef.current = next;
    setSidebarHint(next);
    void updateUiPrefs(withSidebarCollapsed(layoutRef.current, next));
  }, [updateUiPrefs]);
  useEffect(() => {
    saveSidebarHint(sidebarCollapsed);
  }, [sidebarCollapsed]);
  const sessionsNavBadge = sessionsBadge(liveSessions, tasks, delegatedEnabled, codexWaiting);
  const sessionsBadgeOf = (label: string) => sessionsBadgeWithRoutines(sessionsBadgeTitle(label, sessionsNavBadge), sessionsNavBadge.count, routineUnread);
  const badgeOf = (key: View): number => (key === "sessions" ? sessionsBadgeOf("Sessions").count : 0);
  const navTitle = (key: View, label: string): string => (key === "sessions" ? sessionsBadgeOf(label).title : railItemTitle(label, badgeOf(key)));
  const navCurrent = navCurrentKey(effectiveView, runsMode, flowEnabled);
  const railTip = (tip: string, title: string = tip): { title?: string; "data-tip"?: string } => (rail ? { "data-tip": tip } : { title });
  const pickNav = (key: View): void => {
    const mode = navClickMode(key, flowEnabled);
    if (mode) setSessionsMode(mode);
  };
  const moreItems = sidebar.more.map((item) => ({
    key: item.key,
    label: item.label,
    icon: item.icon,
    badge: badgeOf(item.key),
    title: navTitle(item.key, item.label),
  }));

  const viewRef = useRef<View>(effectiveView);
  const pendingEvent = useRef<{ view: View; name: string } | null>(null);

  useEffect(() => {
    setDrawer(null);
    setCodexDrawer(null);
    setTaskDrawer(null);
  }, [effectiveView]);

  const runsReady = settingsLoaded || !hubEnabled || isMock;
  useEffect(() => {
    if (!runsReady || !delegatedEnabled) return;
    const target = runsRouteOf(route.view, route.param);
    if (!target) return;
    if (target.origin) setSessionsOrigin(target.origin);
    if (target.taskId) openTask(target.taskId);
    else setTaskDrawer(null);
    history.replaceState(null, "", "#/sessions");
    setRoute({ view: "sessions", param: null });
  }, [route, runsReady, delegatedEnabled, setSessionsOrigin, openTask]);

  useEffect(() => {
    if (!runsReady) return;
    const mode = sessionsModeRouteOf(route.view, flowEnabled);
    if (!mode) return;
    setSessionsMode(mode);
    history.replaceState(null, "", "#/sessions");
    setRoute({ view: "sessions", param: null });
  }, [route, runsReady, flowEnabled, setSessionsMode]);

  useEffect(() => {
    viewRef.current = effectiveView;
    const pending = pendingEvent.current;
    pendingEvent.current = null;
    if (pending && pending.view === effectiveView) window.dispatchEvent(new CustomEvent(pending.name));
  }, [effectiveView]);

  const goThenDispatch = useCallback(
    (view: View, name: string) => {
      if (viewRef.current === view) {
        window.dispatchEvent(new CustomEvent(name));
        return;
      }
      pendingEvent.current = { view, name };
      navigate(view);
    },
    [navigate],
  );

  const consumeBoardParam = useCallback(() => {
    history.replaceState(null, "", "#/board");
    setRoute({ view: "board", param: null });
  }, []);

  const closePalette = useCallback(() => setPaletteOpen(false), []);

  useEffect(() => {
    if (!paletteOpen) setPaletteSeed((previous) => (previous.query ? { ...previous, query: "" } : previous));
  }, [paletteOpen]);

  useHotkeys([
    { combo: "ctrl+k", allowInInputs: true, handler: () => setPaletteOpen((open) => !open) },
    { combo: "ctrl+1", handler: () => isViewEnabled("sessions", features) && navigate("sessions") },
    { combo: "ctrl+2", handler: () => isViewEnabled("daily", features) && navigate("daily") },
    { combo: "ctrl+3", handler: () => isViewEnabled("board", features) && navigate("board") },
    { combo: "ctrl+4", handler: () => isViewEnabled("flow", features) && navigate("flow") },
    { combo: "ctrl+,", handler: () => navigate("settings") },
    { combo: SIDEBAR_TOGGLE_COMBO, enabled: railAvailable, handler: toggleSidebar },
  ]);

  useEffect(() => {
    if (!paletteOpen || !boardEnabled || isMock) return;
    let alive = true;
    void getTasksBoard()
      .then((payload) => {
        if (alive) setPaletteBoard(payload);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [paletteOpen, boardEnabled]);

  const backupNow = useCallback(async () => {
    try {
      const { backup } = await createBackup();
      ok(`Backup created: ${backup.file.split(/[\\/]/).pop() ?? backup.file}`);
    } catch (err) {
      fail(err instanceof Error ? err.message : "could not back up");
    }
  }, [ok, fail]);

  const openWorkspaceInEditor = useCallback(
    async (name: string) => {
      try {
        const outcome = await openWorkspace(name);
        if (!outcome.ok) throw new Error(outcome.error ?? "could not open");
        ok(`Opening ${name} with ${outcome.command}.`);
      } catch (err) {
        fail(err instanceof Error ? err.message : "could not open the workspace");
      }
    },
    [ok, fail],
  );

  const captureFromPalette = useCallback(
    async (text: string) => {
      try {
        await addCapture(localDayKey(new Date()), text);
        pushToast("ok", "Captured", { label: "Open Today", run: () => navigate("daily") });
      } catch (err) {
        fail(err instanceof Error ? err.message : "could not capture");
      }
    },
    [pushToast, navigate, fail],
  );

  const startCapture = useCallback(() => {
    setPaletteSeed((previous) => ({ key: previous.key + 1, query: CAPTURE_PREFILL }));
    setPaletteOpen(true);
  }, []);

  const captureQueryItems = useCallback(
    (query: string) => (dailyEnabled ? buildCaptureItems(query, (text) => void captureFromPalette(text)) : []),
    [dailyEnabled, captureFromPalette],
  );

  const focusFromPalette = useCallback(
    async (focus: () => Promise<{ ok: boolean; reason?: string }>) => {
      try {
        const result = await focus();
        if (!result.ok) fail(result.reason ?? "could not focus the window");
      } catch (err) {
        fail(err instanceof Error ? err.message : "could not focus the window");
      }
    },
    [fail],
  );

  const paletteItems = useMemo(() => {
    if (!paletteOpen) return [];
    const views = [
      ...navViews(features).map((item) => ({ key: item.key, label: item.label, subtitle: item.key === "sessions" ? sessionsSubtitle(delegatedEnabled) : item.subtitle, enabled: true })),
      { key: "settings", label: SETTINGS_HEAD.label, subtitle: SETTINGS_HEAD.subtitle, enabled: true },
    ];
    const toggleWidget = canToggleWidget()
      ? () => void toggleWidgetWindow().catch((err: unknown) => fail(err instanceof Error ? err.message : "could not toggle the widget"))
      : null;
    const items = [
      ...buildCommandItems({
        ...pluginCommandActions(features, { dispatch: goThenDispatch, startCapture, toggleWidget, openDelegated: () => navigate("tasks") }),
        ...(railWide ? { sidebar: { toggle: toggleSidebar, collapsed: sidebarCollapsed } } : {}),
        backupNow: () => void backupNow(),
        toggleTheme: () => setTheme((previous) => (previous === "midnight" ? "dracula" : "midnight")),
        themeHint: theme === "midnight" ? "Switch to Dracula" : "Switch to Midnight",
        installHooks: () => navigate("settings", "hooks"),
      }),
      ...buildViewItems(views, (view, param) => navigate(view as View, param), settingsTabs(features)),
      ...buildSessionItems(Object.values(sessions), codexSessions, workspaces, {
        classify: (session) => {
          if (session.archivedAt != null || session.helperOf || isHubRun(session.client) || isEmpty(session)) return null;
          return session.status !== "ended" && !isStale(session) ? "live" : "recent";
        },
        focus: (id) => void focusFromPalette(() => focusSession(id)),
        open: openSession,
        focusCodex: () => void focusFromPalette(focusCodexApp),
        openCodex,
      }),
      ...buildWorkspaceItems(workspaces, {
        open: (name) => void openWorkspaceInEditor(name),
        show: (name) => navigate("workspaces", encodeURIComponent(name)),
      }),
      ...(boardEnabled && paletteBoard ? buildTaskItems(paletteBoard.tasks, paletteBoard.projects, (id) => navigate("board", encodeURIComponent(id))) : []),
    ];
    return items;
  }, [paletteOpen, sessions, codexSessions, workspaces, paletteBoard, boardEnabled, features, delegatedEnabled, theme, tick, navigate, toggleSidebar, sidebarCollapsed, railWide, goThenDispatch, backupNow, openWorkspaceInEditor, focusFromPalette, startCapture, openSession, openCodex, fail]);

  return (
    <UiPrefsProvider value={uiPrefsValue}>
      <ApprovalsProvider store={approvalsStore}>
      <div className={`shell ${drawerSession || codexDrawerThread || taskDrawer || sharePanel ? "shell--panel" : ""} ${rail ? "shell--rail" : ""}`}>
        {connection.offline && !isMock && <HubOfflineBanner />}
        <nav className="nav" aria-label="Main">
          <div className="nav__brand">
            <BrandMark size={30} />
            <span className="nav__wm">
              <Wordmark />
              <span className="nav__slogan">Run many. Forget none.</span>
            </span>
          </div>
          <div className="nav__search-slot">
            <button type="button" className="nav__search" onClick={() => setPaletteOpen(true)} aria-label="Search" aria-keyshortcuts="Control+K" {...railTip("Search (Ctrl K)")}>
              <IconSearch size={16} />
              <span className="nav__search-label">Search</span>
              <kbd className="nav__search-key">Ctrl K</kbd>
            </button>
          </div>
          <ul className="nav__list">
            {sidebar.pinned.map((item) => {
              const badge = badgeOf(item.key);
              return (
                <li key={item.key}>
                  <a
                    className={`nav__item ${navCurrent === item.key ? "nav__item--on" : ""}`}
                    href={`#/${item.key}`}
                    {...railTip(navTitle(item.key, item.label), badge > 0 ? navTitle(item.key, item.label) : item.label)}
                    aria-label={rail ? navTitle(item.key, item.label) : undefined}
                    aria-current={navCurrent === item.key ? "page" : undefined}
                    onClick={() => pickNav(item.key)}
                  >
                    <span className="nav__icon">{item.icon}</span>
                    <span className="nav__label">{item.label}</span>
                    {badge > 0 && <span className={item.key === "sessions" && sessionsNavBadge.count > 0 ? "nav__badge nav__badge--attn" : "nav__badge"}>{badge}</span>}
                  </a>
                </li>
              );
            })}
            {moreItems.length > 0 && <NavMore items={moreItems} activeKey={navCurrent} onPick={pickNav} rail={rail} />}
          </ul>
          <div className="nav__foot">
            <a
              className={`nav__item nav__item--foot ${effectiveView === "settings" ? "nav__item--on" : ""}`}
              href="#/settings"
              {...railTip("Settings")}
              aria-label={rail ? "Settings" : undefined}
              aria-current={effectiveView === "settings" ? "page" : undefined}
            >
              <span className="nav__icon">
                <IconSettings />
              </span>
              <span className="nav__label">Settings</span>
            </a>
            <button
              type="button"
              className="nav__toggle"
              onClick={toggleSidebar}
              aria-label={sidebarToggleLabel(sidebarCollapsed)}
              aria-expanded={!sidebarCollapsed}
              aria-keyshortcuts="Control+B"
              {...railTip(`${sidebarToggleLabel(sidebarCollapsed)} (Ctrl B)`)}
            >
              <IconSidebar />
            </button>
            <button
              className={`version ${seenVersion !== __APP_VERSION__ ? "version--new" : ""}`}
              onClick={() => {
                localStorage.setItem("hub.seenVersion", __APP_VERSION__);
                setSeenVersion(__APP_VERSION__);
                setShowWhatsNew(true);
              }}
              {...railTip(`What's new · v${__APP_VERSION__}`, "What's new")}
            >
              v{__APP_VERSION__}
            </button>
          </div>
        </nav>

        <div className="main">
          {bannerShown && (
            <div className="critical-sticky" ref={bannerRef}>
              <CriticalAlertBanner
                alerts={criticalAlerts.alerts}
                agentNames={criticalAlerts.agentNames}
                busy={criticalAlerts.busy}
                error={criticalAlerts.error}
                onOpen={() => goThenDispatch("operations", OPS_NEEDS_EVENT)}
                onMarkRead={(id) => void criticalAlerts.markRead(id)}
              />
            </div>
          )}
          <header className="head" ref={headRef}>
            <div className="head__title">
              <h1>{current.label}</h1>
              <p className="head__sub">{current.subtitle}</p>
            </div>
          </header>

          <div className="content">
            {effectiveView === "sessions" && (
              <SessionsView
                sessions={sessions}
                claims={claims}
                groups={groups}
                workspaces={workspaces}
                codexSessions={codexSessions}
                codexAppRunning={runtimes?.codexApp.running ?? false}
                tick={tick}
                onOpen={openSession}
                onFocus={(id) => void focusSession(id)}
                onOpenSession={openClaudeExternally}
                onOpenCodexSession={openCodexExternally}
                onArchive={(id) => void archiveSession(id)}
                onDelete={(id) => void deleteSession(id)}
                onRename={(id, title) => void renameSession(id, title)}
                onFavorite={(id, favorite) => {
                  setSessions((prev) => {
                    const before = prev[id];
                    if (!before) return prev;
                    return { ...prev, [id]: { ...before, favoriteAt: favorite ? Date.now() : null } };
                  });
                  void setSessionFavorite(id, favorite);
                }}
                onOpenCodex={openCodex}
                onRenameCodex={(id, title) => void renameCodexThread(id, title)}
                onArchiveCodex={(id) => void archiveCodexThread(id)}
                onUnarchiveCodex={(id) => void unarchiveCodexThread(id)}
                onDeleteCodex={(id) => void deleteCodexThread(id)}
                tasks={tasks}
                delegatedEnabled={delegatedEnabled}
                hubEnabled={hubEnabled}
                hubTick={hubTick}
                origin={sessionsOrigin}
                onOrigin={setSessionsOrigin}
                needsYouTop={needsYouTop}
                mode={runsMode}
                modeSwitch={<SessionsModeSwitch mode={runsMode} flowOn={flowEnabled} delegatedOn={delegatedEnabled} routineUnread={routineUnread} onMode={setSessionsMode} />}
                renderRoutines={() => <RoutinesView workspaces={workspaces} subscribe={subscribeRoutines} enabled={delegatedEnabled && hubEnabled} onOpenTask={openTask} onError={fail} />}
                renderSearch={() => <HistorySearchView workspaces={workspaces} subscribeHistory={subscribeHistory} onOpenHit={openHistoryHit} onOpenSettings={() => navigate("settings", "memory")} />}
                renderMap={
                  flowEnabled
                    ? (controls) => (
                        <FlowView
                          sessions={sessions}
                          codexSessions={codexSessions}
                          tasks={tasks}
                          workspaces={workspaces}
                          groups={groups}
                          onOpenSession={openSession}
                          onOpenTask={(id) => navigate("tasks", id)}
                          onOpenCodex={openCodex}
                          onFocus={(id) => void focusSession(id)}
                          onOpenWorkspace={(name) => void openWorkspace(name)}
                          query={controls.query}
                          onQuery={controls.onQuery}
                          scope={mapScope(controls.origin, delegatedEnabled)}
                          delegatedEnabled={delegatedEnabled}
                        />
                      )
                    : undefined
                }
                selectedTaskId={taskDrawer}
                onOpenTask={openTask}
                onTasksChanged={loadHub}
                onOpenSettings={() => navigate("settings", "connect")}
                onError={fail}
              />
            )}
            {effectiveView === "daily" && dailyEnabled && (
              <TodayView
                settings={settings}
                workspaces={workspaces}
                onOpenSession={openSession}
                onOpenTask={(id) => navigate("tasks", id)}
                subscribeDaily={subscribeDaily}
                subscribeBoard={subscribeBoard}
                onDelegated={announceDelegated}
                onNotice={ok}
                onError={fail}
                onOpenOperations={operationsEnabled ? () => navigate("operations") : undefined}
              />
            )}
            {effectiveView === "board" && boardEnabled && (
              <BoardView
                workspaces={workspaces}
                settings={settings}
                subscribeBoard={subscribeBoard}
                subscribeDaily={subscribeDaily}
                onOpenSettings={() => navigate("settings", "tasks")}
                openTaskId={route.param}
                onOpenTaskHandled={consumeBoardParam}
                onDelegated={announceDelegated}
                onNotice={ok}
                onError={fail}
              />
            )}
            {effectiveView === "usage" && usageEnabled && (
              <UsageView settings={settings} sessions={sessions} onOpenSession={openSession} subscribeUsage={subscribeUsage} />
            )}
            {effectiveView === "workspaces" && (
              <WorkspacesView
                workspaces={workspaces}
                settings={settings}
                enabled={hubEnabled}
                focusName={route.param}
                onChanged={loadHub}
                onOpenSettings={() => navigate("settings", "paths")}
                onNotice={ok}
                onError={fail}
              />
            )}
            {effectiveView === "reports" && <ReportsView reports={reports} enabled={hubEnabled} onOpenTask={(id) => navigate("tasks", id)} />}
            {effectiveView === "operations" && operationsEnabled && <OperationsView workspaces={workspaces} subscribe={subscribeOperations} enabled={hubEnabled && !isMock} onOpenTask={delegatedEnabled ? (id) => navigate("tasks", id) : undefined} onToast={(text, action, title) => pushToast("ok", text, action, title)} />}
            {effectiveView === "meetings" && meetingsEnabled && <MeetingsView workspaces={workspaces} sessions={sessions} subscribe={subscribeMeetings} enabled={hubEnabled && !isMock} param={route.param} onShow={(id) => navigate("meetings", id)} />}
            {effectiveView === "share" && (
              <ShareView
                enabled={hubEnabled}
                workspaces={workspaces}
                sessions={sessions}
                param={route.param}
                tick={shareTick}
                tunnel={tunnel}
                onTunnelChanged={setTunnel}
                subscribeShareStream={subscribeShareStream}
                onOpenSettings={() => navigate("settings", "sharing")}
                onOpenTask={(id) => navigate("tasks", id)}
                onNotice={ok}
                onError={fail}
                panelHost={slotEl}
              />
            )}
            {effectiveView === "settings" && (
              <SettingsView
                enabled={hubEnabled}
                hubUrl={hubBase}
                version={__APP_VERSION__}
                section={(route.param as SettingsSection | null) ?? null}
                settings={settings}
                connect={connect}
                hooks={hooks}
                hooksBusy={hooksBusy}
                notif={notifSettings}
                groups={groups}
                subscribeHistory={subscribeHistory}
                onToggleHooks={() => void toggleHooks()}
                onSaveSettings={saveSettings}
                onShell={shell}
                onMcp={mcp}
                onCodexHooks={codexHooks}
                autostart={autostart}
                onAutostart={async (enabled) => {
                  try {
                    const status = await setAutostart(enabled);
                    setAutostartState(status);
                    if (status.error) fail(status.error);
                    else ok(enabled ? "The hub will start with Windows." : "Autostart removed.");
                  } catch (err) {
                    fail(err instanceof Error ? err.message : "could not change autostart");
                  }
                }}
                theme={theme}
                onTheme={setTheme}
                tunnel={tunnel}
                onTunnelSettings={async (patch) => {
                  try {
                    setTunnel(await updateTunnelSettings(patch));
                    ok("ngrok settings saved");
                  } catch (err) {
                    fail(err instanceof Error ? err.message : "could not save");
                  }
                }}
                onNotif={setNotifSettings}
                onWhatsNew={() => setShowWhatsNew(true)}
                onCreateGroup={(name, match) => void createGroup(name, match)}
                onUpdateGroup={(id, fields) => void updateGroup(id, fields)}
                onDeleteGroup={(id) => void deleteGroup(id)}
                onMoveGroup={moveGroup}
              />
            )}
          </div>

          {!isMock && (
            <StatusBar
              runtimes={runtimes}
              claudeSessions={liveSessions.length}
              codexSessions={codexSessions.filter((session) => session.status !== "ended").length}
              hubRunning={hubRunning}
              hubAttention={hubAttention}
              delegatedOn={delegatedEnabled}
              onOpenHub={delegatedEnabled ? () => navigate("tasks") : undefined}
              limits={limits}
              limitsEnabled={limitsEnabled}
              onOpenUsage={usageEnabled ? () => navigate("usage") : undefined}
            />
          )}
        </div>

        <div className="shell__slot" ref={setSlotEl} />

        {drawerSession && (
          <SessionDrawer
            session={drawerSession}
            sessions={sessions}
            workspace={workspaceOf(workspaces, drawerSession.cwd)}
            claims={claims.filter((claim) => claim.sessionId === drawerSession.sessionId)}
            delegatedEnabled={delegatedEnabled}
            onReleaseClaim={(id) => void releaseClaim(id)}
            onClose={() => setDrawer(null)}
            onArchive={(id) => {
              setDrawer(null);
              void archiveSession(id);
            }}
            onShare={(id) => {
              setDrawer(null);
              navigate("share", `new:${id}`);
            }}
            onOpenTask={(id) => {
              setDrawer(null);
              navigate("tasks", id);
            }}
            onOpenSession={openClaudeExternally}
          />
        )}
        {codexDrawerThread && (
          <CodexDrawer
            thread={codexDrawerThread}
            workspace={workspaceOf(workspaces, codexDrawerThread.cwd)}
            delegatedEnabled={delegatedEnabled}
            codexAppRunning={runtimes?.codexApp.running ?? false}
            onFocusApp={() => void focusFromPalette(focusCodexApp)}
            onOpenSession={openCodexExternally}
            onArchive={(id) => void archiveCodexThread(id)}
            onUnarchive={(id) => void unarchiveCodexThread(id)}
            onClose={() => setCodexDrawer(null)}
            onOpenTask={(id) => {
              setCodexDrawer(null);
              navigate("tasks", id);
            }}
          />
        )}
        {taskDrawer && delegatedEnabled && (
          <TaskDrawer
            key={taskDrawer}
            taskId={taskDrawer}
            tasks={tasks}
            sessions={sessions}
            codexSessions={codexSessions}
            workspace={workspaceOf(workspaces, tasks.find((task) => task.id === taskDrawer)?.cwd ?? null)}
            tick={hubTick}
            subscribeRunEvents={subscribeRunEvents}
            onRefresh={loadHub}
            onError={fail}
            onClose={() => setTaskDrawer(null)}
            onOpenSession={openSession}
            onOpenCodex={openCodex}
            onOpenTask={openTask}
          />
        )}
        {showWhatsNew && <WhatsNew onClose={() => setShowWhatsNew(false)} />}
        <CommandPalette key={paletteSeed.key} open={paletteOpen} items={paletteItems} onClose={closePalette} initialQuery={paletteSeed.query} queryItems={captureQueryItems} workspaces={workspaces} onOpenHit={openHitFromPalette} />

        {toasts.length > 0 && (
          <div className="toasts" aria-live="polite">
            {toasts.map((toast) => (
              <div key={toast.id} className={`toast toast--${toast.kind}`} role="status" title={toast.title}>
                <span className="toast__text">{toast.text}</span>
                {toast.action && (
                  <button
                    className="act"
                    onClick={() => {
                      toast.action?.run();
                      dismissToast(toast.id);
                    }}
                  >
                    {toast.action.label}
                  </button>
                )}
                <button className="toast__close" onClick={() => dismissToast(toast.id)} aria-label="Dismiss">
                  <IconClose />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      </ApprovalsProvider>
    </UiPrefsProvider>
  );
}
