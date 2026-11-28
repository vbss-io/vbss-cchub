import type { SourceFilter } from "./operations-model";
import { truncateLabel } from "./operations-readable";

export const OPS_NEEDS_EVENT = "cchub:operations-needs";

export const OPS_ALERTS_EVENT = "cchub:operations-alerts-changed";

export type Area = "home" | "projects" | "flow" | "setup";

export type SetupTab = "sources" | "agents" | "chains" | "activity" | "gaps" | "settings";

export type HomeView = "main" | "needs" | "history";

export const AREAS: readonly { key: Area; label: string }[] = [
  { key: "home", label: "Home" },
  { key: "projects", label: "Projects" },
  { key: "flow", label: "Flow" },
  { key: "setup", label: "Setup" },
];

export const SETUP_TABS: readonly { key: SetupTab; label: string }[] = [
  { key: "sources", label: "Sources" },
  { key: "agents", label: "Agents" },
  { key: "chains", label: "Chains" },
  { key: "activity", label: "Activity" },
  { key: "gaps", label: "Data gaps" },
  { key: "settings", label: "Settings" },
];

export interface Place {
  area: Area;
  setup: SetupTab;
  home: HomeView;
  reportId: string | null;
  projectId: string | null;
  agentId: string | null;
  chainId: string | null;
  investigationId: string | null;
  sourceFilter: SourceFilter | null;
}

export const START: Place = { area: "home", setup: "sources", home: "main", reportId: null, projectId: null, agentId: null, chainId: null, investigationId: null, sourceFilter: null };

export const samePlace = (a: Place, b: Place): boolean => JSON.stringify(a) === JSON.stringify(b);

const SETUP_LABEL: Readonly<Record<SetupTab, string>> = { sources: "Sources", agents: "Agents", chains: "Chains", activity: "Activity", gaps: "Data gaps", settings: "Settings" };

const HOME_LABEL: Readonly<Record<HomeView, string>> = { main: "Home", needs: "Needs you", history: "History" };

export interface PlaceNames {
  report?: (id: string) => string | null;
  project?: (id: string) => string | null;
  agent?: (id: string) => string | null;
  chain?: (id: string) => string | null;
}

const named = (lookup: ((id: string) => string | null) | undefined, id: string, fallback: string): string => {
  const found = lookup?.(id) ?? null;
  return found === null || found.trim().length === 0 ? fallback : truncateLabel(found.trim());
};

export function placeLabel(place: Place, names: PlaceNames = {}): string {
  if (place.area === "home") return place.reportId !== null ? named(names.report, place.reportId, "report") : HOME_LABEL[place.home];
  if (place.area === "projects") return place.projectId !== null ? named(names.project, place.projectId, "project") : "Projects";
  if (place.area === "flow") return "Flow";
  if (place.setup === "agents" && place.agentId !== null) return named(names.agent, place.agentId, "agent");
  if (place.setup === "chains" && place.chainId !== null) return named(names.chain, place.chainId, "chain");
  if (place.setup === "activity" && place.investigationId !== null) return "investigation";
  return SETUP_LABEL[place.setup];
}

export const showArea = (place: Place, area: Area): Place => (area === "home" ? { ...place, area, home: "main", reportId: null } : { ...place, area });

export const showSetup = (place: Place, setup: SetupTab): Place => ({ ...place, setup, sourceFilter: null });

export const showHomeView = (place: Place, home: HomeView): Place => ({ ...place, home, reportId: null });

export const reportAt = (place: Place, reportId: string | null): Place => ({ ...place, area: "home", reportId });

export const agentAt = (place: Place, agentId: string | null): Place => ({ ...place, area: "setup", setup: "agents", agentId });

export const projectAt = (place: Place, projectId: string | null): Place => ({ ...place, area: "projects", projectId });

export const investigationAt = (place: Place, investigationId: string | null): Place => ({ ...place, area: "setup", setup: "activity", investigationId });

export const sourcesAt = (place: Place, sourceFilter: SourceFilter | null): Place => ({ ...place, area: "setup", setup: "sources", sourceFilter });

export const gapsAt = (place: Place): Place => ({ ...place, area: "setup", setup: "gaps" });

export const needsAt = (place: Place): Place => ({ ...place, area: "home", home: "needs", reportId: null });

export const chainsAt = (place: Place, chainId: string | null): Place => ({ ...place, area: "setup", setup: "chains", chainId });

export const flowAt = (place: Place): Place => ({ ...place, area: "flow" });
