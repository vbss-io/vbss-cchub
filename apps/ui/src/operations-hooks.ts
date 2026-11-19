import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "./hub-request";
import {
  fetchOpsAgents,
  fetchOpsDecisions,
  fetchOpsOverview,
  fetchOpsProjects,
  fetchOpsProjectsOverview,
  fetchOpsReports,
  fetchOpsSettings,
  fetchOpsSources,
} from "./operations-api";
import type { OpsAgent, OpsDecision, OpsOverview, OpsProject, OpsProjectOverview, OpsReport, OpsSettings, OpsSource, OpsSubscribe } from "./operations-types";

const COALESCE_MS = 150;

export interface OperationsState {
  overview: OpsOverview | null;
  settings: OpsSettings | null;
  agents: OpsAgent[];
  sources: OpsSource[];
  projects: OpsProject[];
  reports: OpsReport[];
  projectOverviews: OpsProjectOverview[];
  decisions: OpsDecision[] | null;
  projectsError: string | null;
  decisionsError: string | null;
  error: string | null;
  loaded: boolean;
  version: number;
  reload: () => Promise<void>;
}

type Section<T> = { ok: true; value: T } | { ok: false; error: string };

async function section<T>(load: () => Promise<T>, message: string): Promise<Section<T>> {
  try {
    return { ok: true, value: await load() };
  } catch (err) {
    return { ok: false, error: errorText(err, message) };
  }
}

export function useOperations(subscribe: OpsSubscribe, enabled: boolean): OperationsState {
  const [overview, setOverview] = useState<OpsOverview | null>(null);
  const [settings, setSettings] = useState<OpsSettings | null>(null);
  const [agents, setAgents] = useState<OpsAgent[]>([]);
  const [sources, setSources] = useState<OpsSource[]>([]);
  const [projects, setProjects] = useState<OpsProject[]>([]);
  const [reports, setReports] = useState<OpsReport[]>([]);
  const [projectOverviews, setProjectOverviews] = useState<OpsProjectOverview[]>([]);
  const [decisions, setDecisions] = useState<OpsDecision[] | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [decisionsError, setDecisionsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [version, setVersion] = useState(0);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = (seq.current += 1);
    try {
      const [nextOverview, nextSettings, nextAgents, nextSources, nextProjects, nextReports, nextProjectOverviews, nextDecisions] = await Promise.all([
        fetchOpsOverview(),
        fetchOpsSettings(),
        fetchOpsAgents(true),
        fetchOpsSources(),
        fetchOpsProjects(),
        fetchOpsReports(),
        section(() => fetchOpsProjectsOverview(), "Could not load the project overview."),
        section(() => fetchOpsDecisions({ status: "open" }), "Could not load the decisions."),
      ]);
      if (mine !== seq.current) return;
      setOverview(nextOverview);
      setSettings(nextSettings);
      setAgents(nextAgents);
      setSources(nextSources);
      setProjects(nextProjects);
      setReports(nextReports);
      if (nextProjectOverviews.ok) setProjectOverviews(nextProjectOverviews.value);
      setProjectsError(nextProjectOverviews.ok ? null : nextProjectOverviews.error);
      setDecisions(nextDecisions.ok ? nextDecisions.value : null);
      setDecisionsError(nextDecisions.ok ? null : nextDecisions.error);
      setError(null);
      setLoaded(true);
      setVersion((current) => current + 1);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(errorText(err, "Could not load Operations."));
      setLoaded(true);
    }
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

  return { overview, settings, agents, sources, projects, reports, projectOverviews, decisions, projectsError, decisionsError, error, loaded, version, reload };
}
