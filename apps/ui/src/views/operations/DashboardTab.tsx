import { useEffect, useState } from "react";
import { errorText } from "../../hub-request";
import { applyOpsDashboardProposal, collectOpsSource, discardOpsDashboardProposal, fetchOpsDashboard, fetchOpsDashboardRender, markOpsNotificationRead } from "../../operations-api";
import { agoText, type DashNeedTarget, type DashRender, type DashRenderedPage, type DashView } from "../../operations-dashboard";
import { isCollectSource } from "../../operations-format";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import { DashboardCustomize } from "./DashboardCustomize";
import { DashboardFreshness } from "./DashboardFreshness";
import { DashboardWidget } from "./DashboardWidgets";
import { ErrorLine } from "./parts";

interface Props {
  state: OperationsState;
  now: number;
  pageId: string | null;
  onPage: (id: string) => void;
  onOpenTarget: (target: DashNeedTarget) => void;
  onUnavailable: () => void;
}

export const DASHBOARD_KEY = "dashboard-view|";

export const dashboardRenderKey = (page: string | null, proposal: string | null): string => `dashboard-render|${page ?? ""}|${proposal ?? ""}`;

export const COLLECT_SETTLE_MS = 4000;

function Skeleton() {
  return (
    <div className="ops-dash__grid ops-dash__grid--c3" aria-busy="true" aria-label="Loading the dashboard">
      {[0, 1, 2].map((index) => (
        <div key={index} className="ops-dash__card ops-dash__skeleton" />
      ))}
    </div>
  );
}

function PageBody({ page, onOpenTarget, onMarkRead }: { page: DashRenderedPage; onOpenTarget: (target: DashNeedTarget) => void; onMarkRead: (id: string) => void }) {
  return (
    <div className="ops__stack">
      {page.sections.map((section, index) => (
        <section key={`${section.title}:${index}`} className="ops__section" aria-label={section.title}>
          <div className="ops__sectionhead">
            <h2>{section.title}</h2>
          </div>
          {section.note !== undefined && <p className="muted small">{section.note}</p>}
          <div className={`ops-dash__grid ops-dash__grid--c${section.columns ?? 3}`}>
            {section.widgets.map((widget, at) => (
              <DashboardWidget key={at} widget={widget} actions={{ onOpenTarget, onMarkRead }} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

interface BannerProps {
  view: DashView;
  previewing: string | null;
  busy: boolean;
  onPreview: (id: string) => void;
  onStop: () => void;
  onApply: (id: string) => void;
  onDiscard: (id: string) => void;
}

function Banner({ view, previewing, busy, onPreview, onStop, onApply, onDiscard }: BannerProps) {
  const proposal = view.proposals.find((item) => item.id === previewing) ?? view.proposals[0];
  if (proposal === undefined) return null;
  const isPreview = previewing === proposal.id;
  return (
    <div className="ops-dash__banner" role="status">
      <span>
        A new layout was proposed{proposal.agentName === null ? "" : ` by ${proposal.agentName}`}
        {proposal.note === null ? "" : `: ${proposal.note}`}
        {proposal.warnings.length > 0 ? ` (${proposal.warnings.length} warnings)` : ""}
      </span>
      <span className="ops-dash__bannerbtns">
        {isPreview ? (
          <button type="button" className="act act--ghost" onClick={onStop}>
            Stop previewing
          </button>
        ) : (
          <button type="button" className="act act--ghost" onClick={() => onPreview(proposal.id)}>
            Preview
          </button>
        )}
        <button type="button" className="act" disabled={busy} onClick={() => onApply(proposal.id)}>
          Apply
        </button>
        <button type="button" className="act act--ghost" disabled={busy} onClick={() => onDiscard(proposal.id)}>
          Discard
        </button>
      </span>
    </div>
  );
}

export function DashboardTab({ state, now, pageId, onPage, onOpenTarget, onUnavailable }: Props) {
  const view = useRemote(fetchOpsDashboard, DASHBOARD_KEY, state.version, "Could not load the dashboard.");
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collecting, setCollecting] = useState(false);
  const loaded = dataOf(view.value);
  const unavailable = view.value.status === "loaded" && view.value.data === null;
  const render = useRemote(() => fetchOpsDashboardRender(pageId, previewing), dashboardRenderKey(pageId, previewing), state.version, "Could not render the dashboard.");
  const rendered: DashRender | null = dataOf(render.value);

  useEffect(() => {
    if (unavailable) onUnavailable();
  }, [unavailable, onUnavailable]);

  if (unavailable) return <p className="hint">This Hub version has no dashboard yet. The Needs you tab has what needs you.</p>;

  const act = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      after?.();
      await state.reload();
    } catch (err) {
      setError(errorText(err, "The change could not be applied."));
    } finally {
      setBusy(false);
    }
  };

  const sources = (dataOf(state.sources) ?? []).filter((source) => isCollectSource(source) && source.archivedAt === null);

  const collectNow = async () => {
    setCollecting(true);
    setError(null);
    const results = await Promise.allSettled(sources.map((source) => collectOpsSource(source.id)));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed !== undefined) setError(errorText(failed.reason, "A source could not be collected."));
    setTimeout(() => {
      setCollecting(false);
      void state.reload();
    }, COLLECT_SETTLE_MS);
  };

  const pages = rendered?.pages ?? [];
  const current = rendered?.page ?? null;

  return (
    <div className="ops__stack ops-dash">
      <div className="ops-dash__switcher">
        <div className="ops-dash__chips" role="tablist" aria-label="Dashboard pages">
          {pages.map((page) => (
            <button key={page.id} type="button" role="tab" aria-selected={current?.id === page.id} className={`pill ${current?.id === page.id ? "pill--on" : ""}`} onClick={() => onPage(page.id)}>
              {page.title}
              {page.needs > 0 && (
                <>
                  {" "}
                  <span className="pill__count">{page.needs}</span>
                </>
              )}
            </button>
          ))}
        </div>
        <button type="button" className="act act--ghost" aria-expanded={customizing} onClick={() => setCustomizing(!customizing)}>
          Customize
        </button>
      </div>
      {rendered?.freshness === undefined ? (
        <p className="muted small ops-dash__collected">
          Collected {agoText(rendered?.collectedAt ?? null, now)}
          {sources.length > 0 && (
            <>
              {" · "}
              <button type="button" className="ops-dash__link" disabled={collecting} onClick={() => void collectNow()}>
                {collecting ? "Collecting" : "Collect now"}
              </button>
            </>
          )}
        </p>
      ) : (
        <DashboardFreshness freshness={rendered.freshness} now={now} canCollect={sources.length > 0} collecting={collecting} onCollect={() => void collectNow()} />
      )}
      <ErrorLine text={error} />
      {view.value.status === "failed" && view.value.last === null && <ErrorLine text={view.value.error} />}
      {loaded !== null && (
        <Banner
          view={loaded}
          previewing={previewing}
          busy={busy}
          onPreview={(id) => setPreviewing(id)}
          onStop={() => setPreviewing(null)}
          onApply={(id) => void act(() => applyOpsDashboardProposal(id), () => setPreviewing(null))}
          onDiscard={(id) => void act(() => discardOpsDashboardProposal(id), () => setPreviewing(null))}
        />
      )}
      {customizing && loaded !== null && <DashboardCustomize view={loaded} agents={dataOf(state.agents) ?? []} onChanged={state.reload} onClose={() => setCustomizing(false)} />}
      {render.value.status === "failed" && rendered === null && <ErrorLine text={render.value.error} />}
      {rendered === null && render.value.status !== "failed" ? <Skeleton /> : current !== null && <PageBody page={current} onOpenTarget={onOpenTarget} onMarkRead={(id) => void act(() => markOpsNotificationRead(id))} />}
    </div>
  );
}
