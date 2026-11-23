import type { SourceFilter } from "./operations-model";

export type Area = "home" | "projects" | "setup";

export type SetupTab = "sources" | "agents" | "activity" | "gaps" | "settings";

export type HomeView = "main" | "needs" | "history";

export const AREAS: readonly { key: Area; label: string }[] = [
  { key: "home", label: "Home" },
  { key: "projects", label: "Projects" },
  { key: "setup", label: "Setup" },
];

export const SETUP_TABS: readonly { key: SetupTab; label: string }[] = [
  { key: "sources", label: "Sources" },
  { key: "agents", label: "Agents" },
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
  investigationId: string | null;
  sourceFilter: SourceFilter | null;
}

export const START: Place = { area: "home", setup: "sources", home: "main", reportId: null, projectId: null, agentId: null, investigationId: null, sourceFilter: null };

export const hasOwnBack = (place: Place): boolean => place.area === "home" && (place.home !== "main" || place.reportId !== null);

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
