import { useCallback, useEffect, useMemo, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { WorkspaceRecord } from "../delegation";
import { updateOpsDecision } from "../operations-api";
import { reopenPatch } from "../operations-decisions";
import { usePauseControls, useOperations } from "../operations-hooks";
import { dataOf, isStale } from "../operations-model";
import {
  agentAt,
  chainsAt,
  dashboardAt,
  flowAt,
  investigationAt,
  MANAGE_AREAS,
  needsAt,
  normalizePlace,
  OPS_NEEDS_EVENT,
  placeLabel,
  projectAt,
  reportAt,
  samePlace,
  sectionOf,
  SECTIONS,
  showArea,
  showHomeView,
  showSection,
  showSetup,
  sourcesAt,
  START,
  type ManageArea,
  type Place,
  type PlaceNames,
  type Section,
} from "../operations-nav";
import { needsYouCount } from "../operations-needs";
import { RemoteProvider, RemoteStore } from "../operations-remote";
import { TaskLinkProvider } from "../operations-task-link";
import { DecisionUndoProvider } from "../operations-undo";
import type { DashNeedTarget } from "../operations-dashboard";
import type { OpsSubscribe } from "../operations-types";
import { DashboardTab } from "./operations/DashboardTab";
import { HomeTab } from "./operations/HomeTab";
import { BackBar, ErrorLine, Figure } from "./operations/parts";
import { EVERYTHING } from "../operations-flow-model";
import { FlowTab } from "./operations/FlowTab";
import { ProjectsTab } from "./operations/ProjectsTab";
import { SetupArea } from "./operations/SetupArea";
import { PausedBanner, StatusLine } from "./operations/StatusLine";
import "../operations.css";

interface Props {
  workspaces: WorkspaceRecord[];
  subscribe: OpsSubscribe;
  enabled: boolean;
  onOpenTask?: (taskId: string) => void;
  onToast?: (text: string, action: { label: string; run: () => void }, title?: string) => void;
}

export const UNDO_STARTED_TEXT = "Decided and started · Undo decision";
export const UNDO_PLAIN_TEXT = "Decided.";
export const UNDO_STARTED_TITLE = "Undo only reopens the decision. It does not cancel the run that was started.";

const NOW_TICK_MS = 60_000;

interface Step {
  place: Place;
  crossed: boolean;
}

export function OperationsView({ workspaces, subscribe, enabled, onOpenTask, onToast }: Props) {
  const state = useOperations(subscribe, enabled);
  const reload = state.reload;
  const offerUndo = useCallback(
    (decisionId: string, started: boolean) => {
      if (onToast === undefined) return;
      const undo = () => void updateOpsDecision(decisionId, reopenPatch()).then(() => reload(), () => reload());
      onToast(started ? UNDO_STARTED_TEXT : UNDO_PLAIN_TEXT, { label: "Undo", run: undo }, started ? UNDO_STARTED_TITLE : undefined);
    },
    [onToast, reload],
  );
  const pause = usePauseControls(dataOf(state.overview)?.paused ?? null, state.reload);
  const [current, setPlace] = useState<Place>(START);
  const place = normalizePlace(current);
  const [trail, setTrail] = useState<readonly Step[]>([]);
  const [crossed, setCrossed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [flowView, setFlowView] = useState<string>(EVERYTHING);
  const remotes = useMemo(() => new RemoteStore(), []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const show = () => {
      setTrail([]);
      setPlace((current) => needsAt(current));
      setCrossed(false);
    };
    window.addEventListener(OPS_NEEDS_EVENT, show);
    return () => window.removeEventListener(OPS_NEEDS_EVENT, show);
  }, []);

  if (!enabled) return <p className="empty">The hub is not running, so Operations is unavailable. It needs a live hub and is not shown with sample data.</p>;

  const needs = needsYouCount(dataOf(state.decisions), dataOf(state.proposals), dataOf(state.notifications));
  const needsStale = isStale(state.decisions) || isStale(state.proposals) || isStale(state.notifications);
  const origin = trail[trail.length - 1]?.place;
  const go = (next: Place) => {
    if (samePlace(place, next)) return;
    setTrail([...trail, { place, crossed }]);
    setPlace(next);
    setCrossed(true);
  };
  const move = (next: Place) => {
    setPlace(next);
    setCrossed(false);
  };
  const goBack = () => {
    const step = trail[trail.length - 1];
    if (step === undefined) return;
    setPlace(step.place);
    setTrail(trail.slice(0, -1));
    setCrossed(step.crossed);
  };
  const pickSection = (section: Section) => {
    setTrail([]);
    move(showSection(place, section));
  };
  const pickManage = (area: ManageArea) => {
    setTrail([]);
    move(showArea(place, area));
  };
  const openTarget = (target: DashNeedTarget) => go(target.kind === "project" ? projectAt(place, target.id) : needsAt(place));
  const section = sectionOf(place);
  const names: PlaceNames = {
    report: (id) => (dataOf(state.reports) ?? []).find((item) => item.id === id)?.title ?? null,
    project: (id) => (dataOf(state.projectOverviews) ?? []).find((item) => item.project.id === id)?.project.name ?? (dataOf(state.projects) ?? []).find((item) => item.id === id)?.name ?? null,
    agent: (id) => (dataOf(state.agents) ?? []).find((item) => item.id === id)?.name ?? null,
    chain: () => null,
  };
  const inlineBack = !crossed;

  return (
    <RemoteProvider value={remotes}>
    <TaskLinkProvider value={onOpenTask ?? null}>
    <DecisionUndoProvider value={onToast === undefined ? null : offerUndo}>
    <div className="view ops">
      <div className="ops__tabs" role="tablist" aria-label="Operations sections">
        {SECTIONS.map((item) => (
          <button key={item.key} type="button" role="tab" id={`ops-tab-${item.key}`} aria-selected={section === item.key} aria-controls="ops-panel" className={`pill ${section === item.key ? "pill--on" : ""}`} onClick={() => pickSection(item.key)}>
            {item.label}
            {item.key === "needs" && needs !== null && needs > 0 && (
              <span className="pill__count">
                <Figure count={needs} stale={needsStale} />
              </span>
            )}
          </button>
        ))}
      </div>
      {section === "manage" && (
        <div className="ops__tabs ops__tabs--sub" role="tablist" aria-label="Manage sections">
          {MANAGE_AREAS.map((item) => (
            <button key={item.key} type="button" role="tab" aria-selected={place.area === item.key} className={`pill ${place.area === item.key ? "pill--on" : ""}`} onClick={() => pickManage(item.key)}>
              {item.label}
            </button>
          ))}
        </div>
      )}
      {place.area !== "dashboard" && <StatusLine state={state} onOpenSources={(filter) => go(sourcesAt(place, filter))} />}
      {state.overview.status === "failed" && state.overview.last === null && <ErrorLine text={state.overview.error} />}
      <PausedBanner pause={pause} />
      <ErrorLine text={pause.error} />
      <div id="ops-panel" role="tabpanel" aria-labelledby={`ops-tab-${section}`} className="ops__panel">
        {origin !== undefined && place.area !== "setup" && <BackBar onBack={goBack} label={`Back to ${placeLabel(origin, names)}`} />}
        {place.area === "dashboard" && (
          <DashboardTab state={state} now={now} pageId={place.dashboardPage} onPage={(id) => move(dashboardAt(place, id))} onOpenTarget={openTarget} onUnavailable={() => move(needsAt(place))} />
        )}
        {place.area === "home" && (
          <HomeTab
            state={state}
            now={now}
            view={place.home}
            reportId={place.reportId}
            inlineBack={inlineBack}
            onBack={() => move(showHomeView(place, place.home))}
            onOpenReport={(id) => go(reportAt(place, id))}
            onOpenAgent={(id) => go(agentAt(place, id))}
            onOpenProject={(id) => go(projectAt(place, id))}
          />
        )}
        {place.area === "projects" && (
          <ProjectsTab state={state} now={now} selectedId={place.projectId} inlineBack={inlineBack} onSelect={(id) => move({ ...place, projectId: id })} onOpenReport={(id) => go(reportAt(place, id))} />
        )}
        {place.area === "flow" && (
          <FlowTab
            state={state}
            actions={{
              onOpenAgent: (id) => go(agentAt(place, id)),
              onOpenSources: () => go(sourcesAt(place, null)),
              onOpenNeeds: () => go(needsAt(place)),
              onOpenChain: (id) => go(chainsAt(place, id)),
            }}
            onOpenSetup={() => go(sourcesAt(place, null))}
            view={flowView}
            onViewChange={setFlowView}
          />
        )}
        {place.area === "setup" && (
          <SetupArea
            state={state}
            workspaces={workspaces}
            now={now}
            pause={pause}
            tab={place.setup}
            inlineBack={inlineBack}
            sourceFilter={place.sourceFilter}
            agentId={place.agentId}
            chainId={place.chainId}
            investigationId={place.investigationId}
            onTab={(tab) => move(showSetup(place, tab))}
            onShowAllSources={() => move({ ...place, sourceFilter: null })}
            onSelectAgent={(id) => move(agentAt(place, id))}
            onSelectChain={(id) => move(chainsAt(place, id))}
            onOpenFlow={() => go(flowAt(place))}
            onSelectInvestigation={(id) => move(investigationAt(place, id))}
            onOpenReport={(id) => go(reportAt(place, id))}
            onOpenProposals={() => go(needsAt(place))}
            back={origin !== undefined ? <BackBar onBack={goBack} label={`Back to ${placeLabel(origin, names)}`} /> : undefined}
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
    </DecisionUndoProvider>
    </TaskLinkProvider>
    </RemoteProvider>
  );
}
