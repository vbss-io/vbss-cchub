import { useEffect, useMemo, useState } from "react";
import { fetchOpsFlow } from "../../operations-api";
import { layoutOpsFlow } from "../../operations-flow-layout";
import { FLOW_POLL_MS, FLOW_TICK_MS, isRunningNow } from "../../operations-flow-model";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf, errorOf } from "../../operations-model";
import type { OpsFlow } from "../../operations-types";
import { FlowDetails, type FlowActions } from "./FlowDetails";
import { FlowMap } from "./FlowMap";
import { ErrorLine, StaleBanner } from "./parts";

interface Props {
  state: OperationsState;
  actions: Omit<FlowActions, "onChanged">;
  onOpenSetup: () => void;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export function flowSummary(flow: OpsFlow): string {
  const live = flow.agents.flatMap((agent) => (agent.running === null ? [] : [agent.running]));
  const analyzing = live.filter((item) => item.status === "analyzing").length;
  const queued = live.length - analyzing;
  const running = analyzing === 0 && queued === 0 ? "Nothing running right now" : `${plural(analyzing, "agent is", "agents are")} analyzing${queued > 0 ? `, ${queued} queued` : ""}`;
  return `${plural(flow.agents.length, "agent", "agents")}, ${plural(flow.sources.length, "source", "sources")}, ${plural(flow.chains.length, "chain", "chains")}. ${running}.`;
}

export function FlowTab({ state, actions, onOpenSetup }: Props) {
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [picked, setPicked] = useState<string | null>(null);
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

  const layout = useMemo(() => (data === null ? null : layoutOpsFlow(data)), [data]);
  const selected = picked !== null && layout !== null && (layout.boxes.some((box) => box.id === picked)) ? picked : null;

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
      <div className="ops__cardhead">
        <h2 className="ops__title">Flow</h2>
        <span className="spacer" />
        {running && <span className="muted small">Updating live</span>}
      </div>
      {flow.value.status === "failed" && <StaleBanner since={flow.since} error={flow.value.error} what="the map" />}
      {layout === null || layout.boxes.length === 0 ? (
        <div className="ops-flow__empty">
          <p className="empty">No agents yet. An agent reads your sources and leaves a report; once you add some, this map shows who reads what, who can ask whom, and what is running.</p>
          <button type="button" className="act act--focus" onClick={onOpenSetup}>
            Go to Setup
          </button>
        </div>
      ) : (
        <>
          <p className="hint" role="status">
            {flowSummary(data)}
          </p>
          <details className="ops-flow__legend">
            <summary>How to read this map</summary>
            <ul className="ops__plain">
              <li>Sources are on the left. A line from a source to an agent means the agent reads it.</li>
              <li>An arrow from one agent to another means the first can ask the second for help.</li>
              <li>A glowing outline means it is running now. Queued agents wait their turn.</li>
              <li>Numbered circles show an agent&apos;s stage in a chain. The lanes below the map show the order each chain runs in.</li>
              <li>The last column is you: decisions, alerts and proposals waiting for you.</li>
            </ul>
          </details>
          <div className={`ops-flow__layout ${selected !== null ? "ops-flow__layout--panel" : ""}`}>
            <div className="ops-flow__canvas">
              <FlowMap flow={data} layout={layout} now={now} selected={selected} onSelect={setPicked} />
            </div>
            {selected !== null && <FlowDetails flow={data} selected={selected} now={now} onClose={() => setPicked(null)} onChanged={() => setTick((current) => current + 1)} {...actions} />}
          </div>
        </>
      )}
    </div>
  );
}
