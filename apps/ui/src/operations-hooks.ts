import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "./hub-request";
import {
  fetchOpsAgents,
  fetchOpsAlerts,
  fetchOpsCollections,
  fetchOpsDecisions,
  fetchOpsNotifications,
  fetchOpsOverview,
  fetchOpsProjects,
  fetchOpsProjectsOverview,
  fetchOpsProposals,
  fetchOpsReports,
  fetchOpsSettings,
  fetchOpsSources,
  markOpsNotificationRead,
  pauseOperations,
  resumeOperations,
} from "./operations-api";
import { OPS_ALERTS_EVENT } from "./operations-nav";
import { dataOf, failedOf, LOADING, loadedOf, settle } from "./operations-model";
import type { Loadable, OpsAgent, OpsCollectionRun, OpsDecision, OpsNotification, OpsOverview, OpsProject, OpsProjectOverview, OpsProposal, OpsReport, OpsSettings, OpsSource, OpsSubscribe } from "./operations-types";

const COALESCE_MS = 150;

const PROPOSALS_LIMIT = 100;

const NOTIFICATIONS_LIMIT = 100;

export interface OperationsSections {
  overview: Loadable<OpsOverview>;
  settings: Loadable<OpsSettings>;
  agents: Loadable<OpsAgent[]>;
  sources: Loadable<OpsSource[]>;
  projects: Loadable<OpsProject[]>;
  reports: Loadable<OpsReport[]>;
  projectOverviews: Loadable<OpsProjectOverview[]>;
  decisions: Loadable<OpsDecision[]>;
  proposals: Loadable<OpsProposal[]>;
  notifications: Loadable<OpsNotification[]>;
}

export type OperationsSection = keyof OperationsSections;

export type OperationsSince = Record<OperationsSection, number | null>;

export interface OperationsState extends OperationsSections {
  since: OperationsSince;
  version: number;
  reload: () => Promise<void>;
}

export interface Remote<T> {
  value: Loadable<T>;
  since: number | null;
}

type Section<T> = { ok: true; value: T } | { ok: false; error: string };

async function section<T>(load: () => Promise<T>, message: string): Promise<Section<T>> {
  try {
    return { ok: true, value: await load() };
  } catch (err) {
    return { ok: false, error: errorText(err, message) };
  }
}

const INITIAL_SECTIONS: OperationsSections = {
  overview: LOADING,
  settings: LOADING,
  agents: LOADING,
  sources: LOADING,
  projects: LOADING,
  reports: LOADING,
  projectOverviews: LOADING,
  decisions: LOADING,
  proposals: LOADING,
  notifications: LOADING,
};

const INITIAL_SINCE: OperationsSince = {
  overview: null,
  settings: null,
  agents: null,
  sources: null,
  projects: null,
  reports: null,
  projectOverviews: null,
  decisions: null,
  proposals: null,
  notifications: null,
};

const stamp = <T>(result: Section<T>, previous: number | null, at: number): number | null => (result.ok ? at : previous);

export function useOperations(subscribe: OpsSubscribe, enabled: boolean): OperationsState {
  const [sections, setSections] = useState<OperationsSections>(INITIAL_SECTIONS);
  const [since, setSince] = useState<OperationsSince>(INITIAL_SINCE);
  const [version, setVersion] = useState(0);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = (seq.current += 1);
    const [overview, settings, agents, sources, projects, reports, projectOverviews, decisions, proposals, notifications] = await Promise.all([
      section(() => fetchOpsOverview(), "Could not load Operations."),
      section(() => fetchOpsSettings(), "Could not load the settings."),
      section(() => fetchOpsAgents(true), "Could not load the agents."),
      section(() => fetchOpsSources(), "Could not load the sources."),
      section(() => fetchOpsProjects(), "Could not load the projects."),
      section(() => fetchOpsReports(), "Could not load the reports."),
      section(() => fetchOpsProjectsOverview(), "Could not load the project overview."),
      section(() => fetchOpsDecisions({ status: "open" }), "Could not load the decisions."),
      section(() => fetchOpsProposals({ limit: PROPOSALS_LIMIT }), "Could not load the proposals."),
      section(() => fetchOpsNotifications({ unread: true, limit: NOTIFICATIONS_LIMIT }), "Could not load the notifications."),
    ]);
    if (mine !== seq.current) return;
    const at = Date.now();
    setSections((current) => ({
      overview: settle(current.overview, overview),
      settings: settle(current.settings, settings),
      agents: settle(current.agents, agents),
      sources: settle(current.sources, sources),
      projects: settle(current.projects, projects),
      reports: settle(current.reports, reports),
      projectOverviews: settle(current.projectOverviews, projectOverviews),
      decisions: settle(current.decisions, decisions),
      proposals: settle(current.proposals, proposals),
      notifications: settle(current.notifications, notifications),
    }));
    setSince((current) => ({
      overview: stamp(overview, current.overview, at),
      settings: stamp(settings, current.settings, at),
      agents: stamp(agents, current.agents, at),
      sources: stamp(sources, current.sources, at),
      projects: stamp(projects, current.projects, at),
      reports: stamp(reports, current.reports, at),
      projectOverviews: stamp(projectOverviews, current.projectOverviews, at),
      decisions: stamp(decisions, current.decisions, at),
      proposals: stamp(proposals, current.proposals, at),
      notifications: stamp(notifications, current.notifications, at),
    }));
    setVersion((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribe(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void reload();
      }, COALESCE_MS);
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [enabled, subscribe, reload]);

  return { ...sections, since, version, reload };
}

interface RemoteState<T> extends Remote<T> {
  key: string;
}

export function useRemote<T>(load: () => Promise<T>, key: string, refresh: number | string, message: string): Remote<T> {
  const [state, setState] = useState<RemoteState<T>>({ key, value: LOADING, since: null });

  useEffect(() => {
    let alive = true;
    load().then(
      (data) => {
        if (alive) setState({ key, value: loadedOf(data), since: Date.now() });
      },
      (err: unknown) => {
        if (!alive) return;
        const error = errorText(err, message);
        setState((current) => (current.key === key ? { key, value: failedOf(error, dataOf(current.value)), since: current.since } : { key, value: failedOf(error), since: null }));
      },
    );
    return () => {
      alive = false;
    };
  }, [key, refresh]);

  return state.key === key ? { value: state.value, since: state.since } : { value: LOADING, since: null };
}

export interface PauseControls {
  paused: boolean | null;
  busy: boolean;
  error: string | null;
  confirming: boolean;
  ask: () => void;
  cancel: () => void;
  pause: (cancelActive: boolean) => Promise<void>;
  resume: () => Promise<void>;
}

export function usePauseControls(paused: boolean | null, reload: () => Promise<void>): PauseControls {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  return {
    paused,
    busy,
    error,
    confirming,
    ask: () => setConfirming(true),
    cancel: () => setConfirming(false),
    pause: async (cancelActive) => {
      setConfirming(false);
      await run(() => pauseOperations(cancelActive), "Could not pause Operations.");
    },
    resume: () => run(() => resumeOperations(), "Could not resume Operations."),
  };
}

export interface CriticalAlerts {
  alerts: OpsNotification[];
  agentNames: Readonly<Record<string, string>>;
  busy: boolean;
  error: string | null;
  markRead: (id: string) => Promise<void>;
}

const nameMap = (agents: readonly OpsAgent[]): Record<string, string> => Object.fromEntries(agents.map((agent) => [agent.id, agent.name]));

export function useCriticalAlerts(subscribe: OpsSubscribe, enabled: boolean): CriticalAlerts {
  const [alerts, setAlerts] = useState<OpsNotification[]>([]);
  const [agentNames, setAgentNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = (seq.current += 1);
    try {
      const answer = await fetchOpsAlerts();
      const found = Array.isArray(answer?.critical) ? answer.critical : [];
      if (mine !== seq.current) return;
      setAlerts(found);
      if (found.length === 0) return;
      const agents = await fetchOpsAgents(true).catch(() => null);
      if (mine === seq.current && agents !== null) setAgentNames(nameMap(agents));
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      seq.current += 1;
      setAlerts([]);
      return;
    }
    void reload();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribe(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void reload();
      }, COALESCE_MS);
    });
    window.addEventListener(OPS_ALERTS_EVENT, reload);
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
      window.removeEventListener(OPS_ALERTS_EVENT, reload);
    };
  }, [enabled, subscribe, reload]);

  const markRead = useCallback(
    async (id: string) => {
      setBusy(true);
      setError(null);
      try {
        await markOpsNotificationRead(id);
        await reload();
      } catch (err) {
        setError(errorText(err, "Could not mark the alert as read."));
      } finally {
        setBusy(false);
      }
    },
    [reload],
  );

  return { alerts, agentNames, busy, error, markRead };
}

export const COLLECT_POLL_MS = 3000;

export const COLLECT_POLL_MAX = 60;

export const COLLECT_CLOCK_SKEW_MS = 2000;

export interface CollectClick {
  at: number;
  baselineId: string | null;
}

export interface CollectingControls {
  collecting: ReadonlySet<string>;
  gaveUp: ReadonlySet<string>;
  start: (sourceId: string, click: CollectClick) => void;
}

const isFromClick = (run: OpsCollectionRun, click: CollectClick): boolean =>
  run.startedAt >= click.at - COLLECT_CLOCK_SKEW_MS || (click.baselineId !== null && run.id !== click.baselineId);

const without = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => new Set([...set].filter((item) => item !== id));

export function useCollecting(onSettled: () => Promise<void>): CollectingControls {
  const [collecting, setCollecting] = useState<ReadonlySet<string>>(new Set());
  const [gaveUp, setGaveUp] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, number>());
  const settled = useRef(onSettled);
  settled.current = onSettled;

  const finish = useCallback((sourceId: string, capped: boolean) => {
    timers.current.delete(sourceId);
    setCollecting((current) => without(current, sourceId));
    if (capped) setGaveUp((current) => new Set(current).add(sourceId));
    void settled.current();
  }, []);

  const start = useCallback(
    (sourceId: string, click: CollectClick) => {
      setCollecting((current) => new Set(current).add(sourceId));
      setGaveUp((current) => without(current, sourceId));
      const existing = timers.current.get(sourceId);
      if (existing !== undefined) window.clearTimeout(existing);
      const next = (attempt: number, done: boolean) => {
        if (done) finish(sourceId, false);
        else if (attempt >= COLLECT_POLL_MAX) finish(sourceId, true);
        else poll(attempt + 1);
      };
      const poll = (attempt: number) => {
        timers.current.set(
          sourceId,
          window.setTimeout(() => {
            void fetchOpsCollections(sourceId, 1).then(
              (runs) => {
                if (!timers.current.has(sourceId)) return;
                const run = runs[0];
                next(attempt, run !== undefined && isFromClick(run, click) && run.finishedAt !== null);
              },
              () => {
                if (timers.current.has(sourceId)) next(attempt, false);
              },
            );
          }, COLLECT_POLL_MS),
        );
      };
      poll(1);
    },
    [finish],
  );

  useEffect(() => {
    const active = timers.current;
    return () => {
      for (const timer of active.values()) window.clearTimeout(timer);
      active.clear();
    };
  }, []);

  return { collecting, gaveUp, start };
}
