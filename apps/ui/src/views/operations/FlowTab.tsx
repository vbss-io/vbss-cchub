import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { errorText } from "../../hub-request";
import { fetchOpsChainRuns, fetchOpsFlow, runOpsChain } from "../../operations-api";
import { layoutOf, talkLinks } from "../../operations-flow-layout";
import { chainNext, chainRunLabel, FLOW_POLL_MS, FLOW_TICK_MS, flowViews, isRunningNow, resolveView, shownFlow, stageSummary } from "../../operations-flow-model";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf, errorOf } from "../../operations-model";
import type { OpsChainRun, OpsFlow, OpsFlowChain } from "../../operations-types";
import { describeSchedule } from "../../routine-model";
import { relativeTime } from "../../time";
import { FlowDetails, type FlowActions } from "./FlowDetails";
import { FlowMap, type FlowMapHandle } from "./FlowMap";
import { ErrorLine, StaleBanner } from "./parts";

interface Props {
  state: OperationsState;
  actions: Omit<FlowActions, "onChanged">;
  onOpenSetup: () => void;
  view: string;
  onViewChange: (key: string) => void;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export function flowSummary(flow: OpsFlow): string {
  const live = flow.agents.flatMap((agent) => (agent.running === null ? [] : [agent.running]));
  const analyzing = live.filter((item) => item.status === "analyzing").length;
  const queued = live.length - analyzing;
  const running = analyzing === 0 && queued === 0 ? "Nothing running right now" : `${plural(analyzing, "agent is", "agents are")} analyzing${queued > 0 ? `, ${queued} queued` : ""}`;
  return `${plural(flow.agents.length, "agent", "agents")}, ${plural(flow.sources.length, "source", "sources")}, ${plural(flow.chains.length, "chain", "chains")}. ${running}.`;
}

export function chainSummary(chain: OpsFlowChain, last: OpsChainRun | null, now: number): string {
  const schedule = chain.schedule === null ? "No schedule" : describeSchedule(chain.schedule);
  const stage = stageSummary(chain.activeRun);
  const lastText = stage !== null ? `Running now, ${stage.toLowerCase()} of ${chain.stages.length}` : last === null ? "Has not run yet" : `Last run: ${chainRunLabel(last.status).toLowerCase()}${last.finishedAt === null ? "" : ` ${relativeTime(last.finishedAt)}`}`;
  return `Chain ${chain.name}. ${schedule}. ${chainNext(chain, now)}. ${lastText}.`;
}

export const CANVAS_MIN_HEIGHT = 520;

export const CANVAS_BOTTOM_GAP = 48;

export function canvasHeight(top: number, viewport: number): number {
  return Math.max(CANVAS_MIN_HEIGHT, Math.floor(viewport - top - CANVAS_BOTTOM_GAP));
}

export function FlowTab({ state, actions, onOpenSetup, view, onViewChange }: Props) {
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [picked, setPicked] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [runBusy, setRunBusy] = useState(false);
  const [runNotice, setRunNotice] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const mapRef = useRef<FlowMapHandle>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const flow = useRemote(fetchOpsFlow, "flow", `${state.version}:${tick}`, "Could not load the flow.");
  const data = dataOf(flow.value);
  const running = isRunningNow(data);

  useEffect(() => {
    if (!running) return;
    let seconds = 0;
    const timer = setInterval(() => {
      seconds += 1;
      setNow(Date.now());
      if (seconds % Math.round(FLOW_POLL_MS / FLOW_TICK_MS) === 0) setTick((current) => current + 1);
    }, FLOW_TICK_MS);
    return () => clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (data !== null) setNow(Date.now());
  }, [data]);

  const viewKey = data === null ? "all" : resolveView(data, view);
  const shown = useMemo(() => (data === null ? null : shownFlow(data, viewKey)), [data, viewKey]);
  const viewChain = shown?.chain ?? null;
  const lastRun = useRemote(() => (viewChain === null ? Promise.resolve([]) : fetchOpsChainRuns(viewChain.id, 1)), `flow-chain-last|${viewChain?.id ?? ""}`, `${state.version}:${tick}`, "Could not load the last run of the chain.");
  const layout = useMemo(() => (shown === null ? null : layoutOf(shown.flow, shown.chain?.id ?? null)), [shown]);
  const hasMap = layout !== null && layout.boxes.length > 0;

  useLayoutEffect(() => {
    const measure = () => {
      const canvas = canvasRef.current;
      if (canvas === null) return;
      setHeight(canvasHeight(canvas.getBoundingClientRect().top + window.scrollY, window.innerHeight));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [hasMap, helpOpen, flow.value.status]);
  const runChain = async (chainId: string) => {
    setRunBusy(true);
    setRunNotice(null);
    setRunError(null);
    try {
      await runOpsChain(chainId);
      setRunNotice("Started.");
      setTick((current) => current + 1);
    } catch (err) {
      setRunError(errorText(err, "Could not start the chain."));
    } finally {
      setRunBusy(false);
    }
  };
  const talkIds = useMemo(() => (shown === null || layout === null ? new Set<string>() : new Set(talkLinks(layout, shown.flow.conversations).map((link) => link.id))), [shown, layout]);
  const selected = picked !== null && layout !== null && (layout.boxes.some((box) => box.id === picked) || talkIds.has(picked)) ? picked : null;

  if (flow.value.status === "loading") return <p className="hint">Loading the flow...</p>;
  if (data === null) {
    return flow.value.status === "failed" ? (
      <ErrorLine text={errorOf(flow.value)} />
    ) : (
      <p className="hint">The live map is not available in this version of CC Hub. Update CC Hub to see it.</p>
    );
  }

  return (
    <div className="ops__stack ops-flow-tab">
      {flow.value.status === "failed" && <StaleBanner since={flow.since} error={flow.value.error} what="the map" />}
      {layout === null || layout.boxes.length === 0 ? (
        <>
          <div className="ops__cardhead">
            <h2 className="ops__title">Flow</h2>
          </div>
          <div className="ops-flow__empty">
            <p className="empty">No agents yet. An agent reads your sources and leaves a report; once you add some, this map shows who reads what, who can ask whom, and what is running.</p>
            <button type="button" className="act act--focus" onClick={onOpenSetup}>
              Go to Setup
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="ops-flow__toolbar">
            <h2 className="ops__title">Flow</h2>
            <label className="ops-flow__show">
              <span className="muted small">Show</span>
              <select aria-label="Show" value={viewKey} onChange={(event) => onViewChange(event.target.value)}>
                {flowViews(data).map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="hint ops-flow__summary" role="status">
              {viewChain === null ? flowSummary(shown?.flow ?? data) : chainSummary(viewChain, (dataOf(lastRun.value) ?? [])[0] ?? null, now)}
            </p>
            <span className="spacer" />
            {viewChain !== null && (
              <button type="button" className="act act--focus" disabled={runBusy || viewChain.state === "archived"} onClick={() => void runChain(viewChain.id)}>
                Run now
              </button>
            )}
            {running && <span className="muted small">Updating live</span>}
            <button type="button" className="act" onClick={() => mapRef.current?.fit()}>
              Fit
            </button>
            <button type="button" className="act act--icon" aria-label="Zoom out" onClick={() => mapRef.current?.zoom(0.89)}>
              −
            </button>
            <button type="button" className="act act--icon" aria-label="Zoom in" onClick={() => mapRef.current?.zoom(1.12)}>
              +
            </button>
            <button type="button" className={`act act--icon ${helpOpen ? "act--focus" : ""}`} aria-label="How to read this map" aria-expanded={helpOpen} onClick={() => setHelpOpen(!helpOpen)}>
              ?
            </button>
          </div>
          {runNotice !== null && (
            <p className="hint" role="status">
              {runNotice}
            </p>
          )}
          <ErrorLine text={runError} />
          {helpOpen && (
            <div className="ops-flow__legend" role="note">
              <ul className="ops__plain">
                <li>Sources are on the left. A line from a source to an agent means the agent reads it.</li>
                <li>An arrow from one agent to another means the first can ask the second for help.</li>
                <li>A glowing outline means it is running now. Queued agents wait their turn.</li>
                <li>Numbered circles show an agent&apos;s stage in a chain. The lanes below the map show the order each chain runs in.</li>
                <li>The last column is you: decisions, alerts and proposals waiting for you.</li>
                <li>On a line between two agents, &quot;asking now&quot; means one agent has asked the other for help and waits for the answer.</li>
                <li>&quot;Answering now&quot; means the asked agent is working on that question right now.</li>
                <li>&quot;1 question for next run&quot; means an agent left a question for another; that agent answers it in its next run.</li>
                <li>Use Show to look at one chain, with its stages as numbered columns in the order they run, or at one area.</li>
              </ul>
            </div>
          )}
          <div className={`ops-flow__layout ${selected !== null ? "ops-flow__layout--panel" : ""}`} style={height === null ? undefined : ({ "--flow-height": `${height}px` } as CSSProperties)}>
            <div className="ops-flow__canvas" ref={canvasRef}>
              <FlowMap ref={mapRef} flow={shown?.flow ?? data} layout={layout} now={now} selected={selected} onSelect={setPicked} />
            </div>
            {selected !== null && <FlowDetails flow={data} selected={selected} now={now} onClose={() => setPicked(null)} onChanged={() => setTick((current) => current + 1)} {...actions} />}
          </div>
        </>
      )}
    </div>
  );
}
