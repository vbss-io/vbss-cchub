import { useEffect, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { WorkspaceRecord } from "../delegation";
import { usePauseControls, useOperations } from "../operations-hooks";
import { dataOf, isStale } from "../operations-model";
import {
  agentAt,
  AREAS,
  gapsAt,
  investigationAt,
  needsAt,
  placeLabel,
  projectAt,
  reportAt,
  samePlace,
  showArea,
  showHomeView,
  showSetup,
  sourcesAt,
  START,
  type Area,
  type Place,
} from "../operations-nav";
import { needsYouCount } from "../operations-needs";
import type { OpsSubscribe } from "../operations-types";
import { HomeTab } from "./operations/HomeTab";
import { BackBar, ErrorLine, Figure } from "./operations/parts";
import { ProjectsTab } from "./operations/ProjectsTab";
import { SetupArea } from "./operations/SetupArea";
import { PausedBanner, StatusLine } from "./operations/StatusLine";
import "../operations.css";

interface Props {
  workspaces: WorkspaceRecord[];
  subscribe: OpsSubscribe;
  enabled: boolean;
}

const NOW_TICK_MS = 60_000;

export function OperationsView({ workspaces, subscribe, enabled }: Props) {
  const state = useOperations(subscribe, enabled);
  const pause = usePauseControls(dataOf(state.overview)?.paused ?? null, state.reload);
  const [place, setPlace] = useState<Place>(START);
  const [trail, setTrail] = useState<readonly Place[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  if (!enabled) return <p className="empty">The hub is not running, so Operations is unavailable. It needs a live hub and is not shown with sample data.</p>;

  const needs = needsYouCount(dataOf(state.decisions), dataOf(state.proposals), dataOf(state.notifications));
  const needsStale = isStale(state.decisions) || isStale(state.proposals) || isStale(state.notifications);
  const origin = trail[trail.length - 1];
  const go = (next: Place) => {
    if (samePlace(place, next)) return;
    setTrail([...trail, place]);
    setPlace(next);
  };
  const goBack = () => {
    if (origin === undefined) return;
    setPlace(origin);
    setTrail(trail.slice(0, -1));
  };
  const pickArea = (area: Area) => {
    setTrail([]);
    setPlace(showArea(place, area));
  };

  return (
    <div className="view ops">
      <div className="ops__tabs" role="tablist" aria-label="Operations sections">
        {AREAS.map((item) => (
          <button key={item.key} type="button" role="tab" id={`ops-tab-${item.key}`} aria-selected={place.area === item.key} aria-controls="ops-panel" className={`pill ${place.area === item.key ? "pill--on" : ""}`} onClick={() => pickArea(item.key)}>
            {item.label}
            {item.key === "home" && (needs === null || needs > 0) && (
              <span className="pill__count">
                <Figure count={needs} stale={needsStale} />
              </span>
            )}
          </button>
        ))}
      </div>
      <StatusLine state={state} onOpenSources={(filter) => go(sourcesAt(place, filter))} />
      {state.overview.status === "failed" && state.overview.last === null && <ErrorLine text={state.overview.error} />}
      <PausedBanner pause={pause} />
      <ErrorLine text={pause.error} />
      <div id="ops-panel" role="tabpanel" aria-labelledby={`ops-tab-${place.area}`} className="ops__panel">
        {origin !== undefined && <BackBar onBack={goBack} label={`Back to ${placeLabel(origin)}`} />}
        {place.area === "home" && (
          <HomeTab
            state={state}
            now={now}
            view={place.home}
            reportId={place.reportId}
            onView={(view) => setPlace(showHomeView(place, view))}
            inlineBack={origin === undefined}
            onBack={() => setPlace(showHomeView(place, "main"))}
            onOpenReport={(id) => go(reportAt(place, id))}
            onOpenAgent={(id) => go(agentAt(place, id))}
            onOpenProject={(id) => go(projectAt(place, id))}
            onOpenSources={() => go(sourcesAt(place, null))}
            onOpenGaps={() => go(gapsAt(place))}
          />
        )}
        {place.area === "projects" && (
          <ProjectsTab state={state} now={now} selectedId={place.projectId} inlineBack={origin === undefined} onSelect={(id) => setPlace({ ...place, projectId: id })} onOpenReport={(id) => go(reportAt(place, id))} />
        )}
        {place.area === "setup" && (
          <SetupArea
            state={state}
            workspaces={workspaces}
            now={now}
            pause={pause}
            tab={place.setup}
            inlineBack={origin === undefined}
            sourceFilter={place.sourceFilter}
            agentId={place.agentId}
            investigationId={place.investigationId}
            onTab={(tab) => setPlace(showSetup(place, tab))}
            onShowAllSources={() => setPlace({ ...place, sourceFilter: null })}
            onSelectAgent={(id) => setPlace(agentAt(place, id))}
            onSelectInvestigation={(id) => setPlace(investigationAt(place, id))}
            onOpenReport={(id) => go(reportAt(place, id))}
            onOpenProposals={() => go(needsAt(place))}
          />
        )}
      </div>
      {pause.confirming && (
        <ConfirmDialog
          title="Pause all agents?"
          body="No new runs start until you resume. Runs already in progress finish unless you choose to cancel them."
          confirmLabel="Pause all"
          checkbox={{ label: "Also cancel running" }}
          onCancel={pause.cancel}
          onConfirm={(cancelActive) => void pause.pause(cancelActive)}
        />
      )}
    </div>
  );
}
