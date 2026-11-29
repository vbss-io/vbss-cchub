import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import {
  agentBoxId,
  neighbours,
  parseTalkId,
  TAG_LINE_H,
  TAG_PX,
  withTalks,
  type FlowBox,
  type FlowFrame,
  type FlowLayout,
  type FlowLink,
  type TalkLink,
  wrapTitle,
} from "../../operations-flow-layout";
import { agentLines, agentView, attentionLines, chainNext, LIMITS_TAG_GAP, LIMITS_TAG_TITLE, LIMITS_TAG_W, chainNextAts, memberships, shortStatus, sourceView, stageSummary, stepLabel as stepLabelOf, stepOf, stepTone, talkLabel, talkTitle, waitingForAnswers, type Membership } from "../../operations-flow-model";
import type { OpsFlow, OpsFlowAgent, OpsFlowChain, OpsFlowSource } from "../../operations-types";

interface Props {
  flow: OpsFlow;
  layout: FlowLayout;
  now: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  ref?: Ref<FlowMapHandle>;
}

export interface FlowMapHandle {
  fit: () => void;
  zoom: (factor: number) => void;
}

interface View {
  x: number;
  y: number;
  k: number;
}

export const FLOW_TEXT_PX = { title: 7.6, sub: 6, chip: 7.6, frame: 8.4, tag: TAG_PX } as const;

export const STATUS_DOT_ROOM = 14;
const TITLE_PX = FLOW_TEXT_PX.title;
const SUB_PX = FLOW_TEXT_PX.sub;
const MIN_ZOOM = 0.2;
export const START_VIEW = { x: 16, y: 8, k: 1 } as const;

export function clampPan(view: View, size: { w: number; h: number }, layout: { width: number; height: number }): View {
  const minX = Math.min(START_VIEW.x, size.w - layout.width * view.k - START_VIEW.x);
  const minY = Math.min(START_VIEW.y, size.h - layout.height * view.k - 24);
  return { ...view, x: Math.min(START_VIEW.x, Math.max(minX, view.x)), y: Math.min(START_VIEW.y, Math.max(minY, view.y)) };
}
const MAX_ZOOM = 2.5;

export const FIT_MIN_ZOOM = 0.7;

export function startViewFor(size: { w: number; h: number } | null, layout: { width: number; height: number }): View {
  if (size === null || size.w === 0 || size.h === 0 || layout.width === 0 || layout.height === 0) return { ...START_VIEW };
  const wanted = (size.w - START_VIEW.x * 2) / layout.width;
  return { x: START_VIEW.x, y: START_VIEW.y, k: wanted >= 1 ? 1 : wanted >= FIT_MIN_ZOOM ? wanted : 1 };
}

const clip = (text: string, room: number, px: number): string => {
  const chars = Math.max(4, Math.floor(room / px));
  return text.length > chars ? `${text.slice(0, chars - 1).trimEnd()}…` : text;
};

const onActivate = (act: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    act();
  }
};

interface NodeShell {
  box: FlowBox;
  label: string;
  dim: boolean;
  selected: boolean;
  className: string;
  onPick: (event: MouseEvent) => void;
  onKey: (event: KeyboardEvent) => void;
  onEnter: () => void;
  onLeave: () => void;
  children: ReactNode;
}

function Shell({ box, label, dim, selected, className, onPick, onKey, onEnter, onLeave, children }: NodeShell) {
  return (
    <g
      className={`ops-flow__node ${className} ${selected ? "ops-flow__node--sel" : ""} ${dim ? "ops-flow__node--dim" : ""}`}
      transform={`translate(${box.x} ${box.y})`}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      onClick={onPick}
      onKeyDown={onKey}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <title>{label}</title>
      <rect className="ops-flow__halo" x={-4} y={-4} width={box.w + 8} height={box.h + 8} rx={14} />
      <rect className="ops-flow__body" width={box.w} height={box.h} rx={10} />
      <rect className="ops-flow__stripe" width={4} height={box.h} rx={2} />
      {children}
    </g>
  );
}

function AgentNode({ box, agent, now, chains, waiting, viaChain, ...rest }: { box: FlowBox; agent: OpsFlowAgent; now: number; chains: readonly Membership[]; waiting: boolean; viaChain: number | null } & Pick<NodeShell, "dim" | "selected" | "onPick" | "onKey" | "onEnter" | "onLeave">) {
  const view = agentView(agent, now, waiting, viaChain);
  const lines = agentLines(agent, now, waiting, viaChain);
  const short = shortStatus(agent, now, waiting, viaChain);
  const title = wrapTitle(agent.name);
  const room = box.w - 24;
  const secondY = title.length > 1 ? 54 : 38;
  const badges = chains.slice(0, 3);
  const label = `${agent.name}. ${lines.second}. ${lines.third}.${agent.memoryNotes > 0 ? ` ${agent.memoryNotes} ${agent.memoryNotes === 1 ? "note" : "notes"} remembered.` : ""}${agent.onBreach === true ? ` ${LIMITS_TAG_TITLE}.` : ""}`;
  const tagRoom = agent.onBreach === true ? LIMITS_TAG_W + LIMITS_TAG_GAP : 0;
  const live = view.live === null ? "" : `ops-flow__node--${view.live}`;
  return (
    <Shell box={box} label={label} className={`ops-flow__node--agent ops-flow__node--${view.tone} ${live}`} {...rest}>
      <text className="ops-flow__title" x={16} y={20}>
        {title.map((line, index) => (
          <tspan key={index} x={16} dy={index === 0 ? 0 : 16}>
            {line}
          </tspan>
        ))}
      </text>
      {view.live !== null ? <circle className="ops-flow__live" cx={box.w - 10} cy={10} r={4} /> : null}
      <text className="ops-flow__sub" x={16} y={secondY}>
        {clip(lines.second, room - badges.length * 22 - (chains.length > 3 ? 20 : 0), SUB_PX)}
      </text>
      {short.dot !== null && <circle className={`ops-flow__dot ops-flow__dot--${short.dot}`} cx={20} cy={secondY + 14} r={3.5} />}
      <text className={`ops-flow__status ops-flow__status--${view.tone}`} x={short.dot === null ? 16 : 16 + STATUS_DOT_ROOM} y={secondY + 18}>
        {clip(short.text, (short.dot === null ? room : room - STATUS_DOT_ROOM) - tagRoom, SUB_PX)}
      </text>
      {agent.onBreach === true && (
        <g className="ops-flow__limits" transform={`translate(${box.w - 12 - LIMITS_TAG_W} ${secondY + 9})`}>
          <title>{LIMITS_TAG_TITLE}</title>
          <rect width={LIMITS_TAG_W} height={14} rx={7} />
          <text x={LIMITS_TAG_W / 2} y={10.5} textAnchor="middle">
            limits
          </text>
        </g>
      )}
      {badges.map((item, index) => (
        <g key={item.chainId} className={`ops-flow__badge ops-flow__chain--c${item.color}`} transform={`translate(${box.w - 20 - index * 22} ${secondY - 4})`}>
          <title>{`${item.chainName}, stage ${item.stage}`}</title>
          <circle r={9} />
          <text textAnchor="middle" y={4}>
            {item.stage}
          </text>
        </g>
      ))}
      {chains.length > 3 && (
        <text className="ops-flow__sub" x={box.w - 20 - 3 * 22 + 8} y={secondY} textAnchor="end">
          +{chains.length - 3}
        </text>
      )}
    </Shell>
  );
}

function SourceNode({ box, source, ...rest }: { box: FlowBox; source: OpsFlowSource } & Pick<NodeShell, "dim" | "selected" | "onPick" | "onKey" | "onEnter" | "onLeave">) {
  const view = sourceView(source);
  return (
    <Shell box={box} label={`${source.name}. ${view.subtitle}`} className={`ops-flow__node--source ops-flow__node--${view.tone}`} {...rest}>
      <circle className={`ops-flow__dot ops-flow__dot--${view.tone}`} cx={14} cy={box.h / 2} r={4.5} />
      <text className="ops-flow__title" x={28} y={box.h / 2 + 4.5}>
        {clip(source.name, box.w - 40, TITLE_PX)}
      </text>
    </Shell>
  );
}

function YouNode({ box, flow, ...rest }: { box: FlowBox; flow: OpsFlow } & Pick<NodeShell, "dim" | "selected" | "onPick" | "onKey" | "onEnter" | "onLeave">) {
  const lines = attentionLines(flow.attention);
  const total = lines.reduce((sum, line) => sum + line.count, 0);
  return (
    <Shell box={box} label={`You. ${lines.map((line) => `${line.count} ${line.label}`).join(", ")}`} className={`ops-flow__node--you ${total > 0 ? "ops-flow__node--pend" : "ops-flow__node--muted"}`} {...rest}>
      <text className="ops-flow__title" x={16} y={24}>
        You
      </text>
      {lines.map((line, index) => (
        <text key={line.label} className={line.count > 0 ? "ops-flow__status ops-flow__status--pend" : "ops-flow__sub"} x={16} y={48 + index * 20}>
          {clip(`${line.count} ${line.label}`, box.w - 32, SUB_PX)}
        </text>
      ))}
    </Shell>
  );
}

function ChainNode({ box, chain, color, now, ...rest }: { box: FlowBox; chain: OpsFlowChain; color: number; now: number } & Pick<NodeShell, "dim" | "selected" | "onPick" | "onKey" | "onEnter" | "onLeave">) {
  const run = chain.activeRun;
  const stage = stageSummary(run);
  const state = chain.state === "paused" ? "Paused" : "Active";
  return (
    <Shell box={box} label={`Chain ${chain.name}. ${state}. ${chainNext(chain, now)}${stage === null ? "" : `. Running, ${stage.toLowerCase()} of ${chain.stages.length}`}`} className={`ops-flow__node--chain ops-flow__chain--c${color} ${stage === null ? "" : "ops-flow__node--analyzing"}`} {...rest}>
      <text className="ops-flow__title" x={16} y={24}>
        {clip(chain.name, box.w - 44, TITLE_PX)}
      </text>
      <text className="ops-flow__sub" x={16} y={44}>
        {clip(`${state} · ${chain.stages.length} ${chain.stages.length === 1 ? "stage" : "stages"}`, box.w - 28, SUB_PX)}
      </text>
      <text className="ops-flow__sub" x={16} y={62}>
        {clip(chainNext(chain, now), box.w - 28, SUB_PX)}
      </text>
      {stage !== null && (
        <text className="ops-flow__status ops-flow__status--pend" x={16} y={80}>
          {clip(`Running · ${stage} of ${chain.stages.length}`, box.w - 28, SUB_PX)}
        </text>
      )}
    </Shell>
  );
}

function ChipNode({ box, agent, chain, waiting, ...rest }: { box: FlowBox; agent: OpsFlowAgent | null; chain: OpsFlowChain; waiting: boolean } & Pick<NodeShell, "dim" | "selected" | "onPick" | "onKey" | "onEnter" | "onLeave">) {
  const step = stepOf(chain.activeRun, box.stage ?? 0, box.refId);
  const name = agent?.name ?? "Unknown agent";
  const askingAround = waiting && step?.status === "running";
  const tone = step === null ? "muted" : stepTone(step.status);
  const stepLabel = step === null ? null : stepLabelOf(step.status, waiting);
  return (
    <Shell box={box} label={`${name}, stage ${(box.stage ?? 0) + 1} of ${chain.name}${stepLabel === null ? "" : `, ${stepLabel.toLowerCase()}`}`} className={`ops-flow__node--chip ops-flow__node--${tone} ${step?.status === "running" && !askingAround ? "ops-flow__node--analyzing" : ""}`} {...rest}>
      <text className="ops-flow__title ops-flow__title--chip" x={14} y={stepLabel === null ? 27 : 19}>
        {clip(name, box.w - 28, FLOW_TEXT_PX.chip)}
      </text>
      {stepLabel !== null && (
        <text className={`ops-flow__status ops-flow__status--${tone}`} x={14} y={35}>
          {step?.note ? clip(`${stepLabel} · ${step.note}`, box.w - 28, SUB_PX) : stepLabel}
        </text>
      )}
    </Shell>
  );
}

interface TalkProps {
  link: TalkLink;
  dim: boolean;
  from: string;
  to: string;
  selected: boolean;
  onPick: (event: MouseEvent) => void;
  onKey: (event: KeyboardEvent) => void;
  onEnter: () => void;
  onLeave: () => void;
}

function Talk({ link, dim, from, to, selected, onPick, onKey, onEnter, onLeave }: TalkProps) {
  const title = talkTitle(from, to, link.live, link.deferred);
  return (
    <g className={`ops-flow__talk ${link.live === null ? "ops-flow__talk--deferred" : `ops-flow__talk--${link.live}`} ${dim ? "ops-flow__link--dim" : ""}`}>
      <path className="ops-flow__talkline" d={link.path} markerEnd="url(#ops-flow-arrow-live)" />
      <g
        className={`ops-flow__tagbtn ${selected ? "ops-flow__tagbtn--sel" : ""}`}
        transform={`translate(${link.mx} ${link.my})`}
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        aria-label={`${talkLabel(link.live, link.deferred)}. ${title} Open details.`}
        onClick={onPick}
        onKeyDown={onKey}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
      >
        <title>{title}</title>
        <rect className="ops-flow__tagring" x={-link.w / 2 - 4} y={-link.h / 2 - 4} width={link.w + 8} height={link.h + 8} rx={Math.min(14, link.h / 2 + 3)} />
        <rect className="ops-flow__tag" x={-link.w / 2} y={-link.h / 2} width={link.w} height={link.h} rx={Math.min(11, link.h / 2)} />
        {link.lines.map((line, index) => (
          <text key={line} className="ops-flow__tagtext" textAnchor="middle" y={4 + (index - (link.lines.length - 1) / 2) * TAG_LINE_H}>
            {line}
          </text>
        ))}
      </g>
    </g>
  );
}

const LINK_MARKER: Readonly<Record<FlowLink["kind"], string | undefined>> = {
  reads: undefined,
  consults: "url(#ops-flow-arrow)",
  raises: "url(#ops-flow-arrow)",
  order: "url(#ops-flow-arrow)",
};

export function FlowMap({ flow, layout, now, selected, onSelect, ref }: Props) {
  const [view, setView] = useState<View>({ ...START_VIEW });
  const [hovered, setHovered] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);
  const touched = useRef(false);
  const suppress = useRef(false);

  const agents = useMemo(() => new Map(flow.agents.map((agent) => [agent.id, agent])), [flow.agents]);
  const sources = useMemo(() => new Map(flow.sources.map((source) => [source.id, source])), [flow.sources]);
  const chains = useMemo(() => new Map(flow.chains.map((chain, index) => [chain.id, { chain, color: index % 6 }])), [flow.chains]);
  const member = useMemo(() => memberships(flow.chains), [flow.chains]);
  const waiting = useMemo(() => waitingForAnswers(flow), [flow]);
  const viaChain = useMemo(() => chainNextAts(flow), [flow]);
  const placed = useMemo(() => withTalks(layout, flow.conversations), [layout, flow.conversations]);
  const talks = placed.talks;
  const sized = placed.layout;
  const lit = useMemo(() => {
    if (selected === null) return null;
    const pair = parseTalkId(selected);
    return pair === null ? neighbours(layout, selected) : new Set([agentBoxId(pair.from), agentBoxId(pair.to)]);
  }, [layout, selected]);

  const startView = useCallback(() => {
    const rect = svgRef.current?.getBoundingClientRect();
    setView(startViewFor(rect === undefined ? null : { w: rect.width, h: rect.height }, sized));
  }, [sized]);

  const fitAll = useCallback(() => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0 || sized.width === 0) return;
    const k = Math.min(1.2, Math.max(MIN_ZOOM, Math.min(rect.width / sized.width, rect.height / sized.height) * 0.94));
    setView({ x: Math.max(8, (rect.width - sized.width * k) / 2), y: 8, k });
  }, [sized.width, sized.height]);

  useEffect(() => {
    if (!touched.current) startView();
  }, [startView]);

  useEffect(() => {
    const svg = svgRef.current;
    if (svg === null || typeof ResizeObserver === "undefined") return;
    const watcher = new ResizeObserver(() => {
      if (!touched.current) startView();
    });
    watcher.observe(svg);
    return () => watcher.disconnect();
  }, [startView]);

  const zoomAt = (clientX: number, clientY: number, factor: number) => {
    touched.current = true;
    const rect = svgRef.current?.getBoundingClientRect();
    const px = clientX - (rect?.left ?? 0);
    const py = clientY - (rect?.top ?? 0);
    setView((current) => {
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.k * factor));
      return { x: px - (px - current.x) * (k / current.k), y: py - (py - current.y) * (k / current.k), k };
    });
  };

  const zoomCenter = (factor: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    zoomAt((rect?.left ?? 0) + (rect?.width ?? 0) / 2, (rect?.top ?? 0) + (rect?.height ?? 0) / 2, factor);
  };

  useImperativeHandle(
    ref,
    () => ({
      fit: () => {
        touched.current = true;
        fitAll();
      },
      zoom: zoomCenter,
    }),
    [fitAll],
  );

  const zoomRef = useRef(zoomAt);
  zoomRef.current = zoomAt;
  const viewRef = useRef(view);
  viewRef.current = view;
  const sizeRef = useRef(sized);
  sizeRef.current = sized;

  useEffect(() => {
    const svg = svgRef.current;
    if (svg === null) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomRef.current(event.clientX, event.clientY, event.deltaY < 0 ? 1.12 : 0.89);
        return;
      }
      const lines = event.deltaMode === 1 ? 16 : 1;
      const rect = svg.getBoundingClientRect();
      const current = viewRef.current;
      const next = clampPan({ ...current, x: current.x - event.deltaX * lines, y: current.y - event.deltaY * lines }, { w: rect.width, h: rect.height }, sizeRef.current);
      if (next.x === current.x && next.y === current.y) return;
      event.preventDefault();
      touched.current = true;
      setView(next);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, []);

  const onMouseMove = (event: MouseEvent<SVGSVGElement>) => {
    const active = drag.current;
    if (active === null) return;
    const dx = event.clientX - active.x;
    const dy = event.clientY - active.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      active.moved = true;
      touched.current = true;
    }
    setView((current) => ({ ...current, x: active.ox + dx, y: active.oy + dy }));
  };

  const pick = (id: string | null) => (event: MouseEvent) => {
    event.stopPropagation();
    if (!suppress.current) onSelect(id);
  };

  const shared = (box: FlowBox, target: string | null) => ({
    dim: lit !== null && !lit.has(box.id),
    selected: selected !== null && selected === box.id,
    onPick: pick(target),
    onKey: onActivate(() => onSelect(target)),
    onEnter: () => setHovered(box.id),
    onLeave: () => setHovered(null),
  });

  const dimmed = (from: string, to: string): boolean => lit !== null && !(lit.has(from) && lit.has(to));

  const linkState = (link: FlowLink): string => {
    if (selected !== null) return dimmed(link.from, link.to) ? "ops-flow__link--dim" : "ops-flow__link--lit";
    return hovered !== null && (link.from === hovered || link.to === hovered) ? "ops-flow__link--lit" : "";
  };

  const node = (box: FlowBox): ReactNode => {
    if (box.kind === "agent") {
      const agent = agents.get(box.refId);
      return agent === undefined ? null : <AgentNode key={box.id} box={box} agent={agent} now={now} chains={member.get(agent.id) ?? []} waiting={waiting.has(agent.id)} viaChain={viaChain.get(agent.id) ?? null} {...shared(box, box.id)} />;
    }
    if (box.kind === "source") {
      const source = sources.get(box.refId);
      return source === undefined ? null : <SourceNode key={box.id} box={box} source={source} {...shared(box, box.id)} />;
    }
    if (box.kind === "you") return <YouNode key={box.id} box={box} flow={flow} {...shared(box, box.id)} />;
    const entry = chains.get(box.chainId ?? "");
    if (entry === undefined) return null;
    if (box.kind === "chain") return <ChainNode key={box.id} box={box} chain={entry.chain} color={entry.color} now={now} {...shared(box, box.id)} />;
    const agent = agents.get(box.refId) ?? null;
    return <ChipNode key={box.id} box={box} agent={agent} chain={entry.chain} waiting={agent !== null && waiting.has(agent.id)} {...shared(box, agent === null ? null : agentBoxId(agent.id))} />;
  };

  const frameClass = (frame: FlowFrame): string => {
    if (frame.kind === "area") return "ops-flow__frame ops-flow__frame--area";
    const entry = chains.get(frame.chainId ?? "");
    const stage = Number(frame.label) - 1;
    const current = entry?.chain.activeRun?.status === "running" && entry.chain.activeRun.stage === stage;
    return `ops-flow__frame ops-flow__frame--stage ops-flow__chain--c${entry?.color ?? 0} ${current ? "ops-flow__frame--current" : ""}`;
  };

  return (
    <div className="ops-flow">
      <svg
        ref={svgRef}
        className="ops-flow__svg"
        role="group"
        aria-label="Map of your agents, sources and chains"
        onMouseDown={(event) => {
          if (event.button === 0) drag.current = { x: event.clientX, y: event.clientY, ox: view.x, oy: view.y, moved: false };
        }}
        onMouseMove={onMouseMove}
        onMouseUp={() => {
          suppress.current = drag.current?.moved === true;
          drag.current = null;
          setTimeout(() => (suppress.current = false), 0);
        }}
        onMouseLeave={() => (drag.current = null)}
        onClick={() => {
          if (!suppress.current) onSelect(null);
        }}
      >
        <defs>
          <marker id="ops-flow-arrow" viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
            <path className="ops-flow__arrow" d="M 0 0 L 10 5 L 0 10 z" />
          </marker>
          <marker id="ops-flow-arrow-live" viewBox="0 0 10 10" refX={9} refY={5} markerWidth={8} markerHeight={8} orient="auto-start-reverse">
            <path className="ops-flow__arrow ops-flow__arrow--live" d="M 0 0 L 10 5 L 0 10 z" />
          </marker>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {layout.headers.map((header) => (
            <g key={header.id} transform={`translate(${header.x} ${header.y})`}>
              <text className="ops-flow__header" y={14}>
                {header.label}
              </text>
              <text className="ops-flow__headerhint" y={32}>
                {header.hint}
              </text>
            </g>
          ))}
          {layout.frames.map((frame) => (
            <g key={frame.id} className={frameClass(frame)}>
              <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} rx={12} />
              {frame.kind === "stage" ? (
                <text className="ops-flow__framelabel" x={frame.x + 12} y={frame.y + 19}>
                  {`Stage ${frame.label}`}
                </text>
              ) : (
                <>
                  <rect className="ops-flow__framemask" x={frame.x + 10} y={frame.y - 8} width={Math.min(frame.w - 20, clip(frame.label, frame.w - 40, FLOW_TEXT_PX.frame).length * FLOW_TEXT_PX.frame + 12)} height={16} />
                  <text className="ops-flow__framelabel" x={frame.x + 16} y={frame.y + 4}>
                    {clip(frame.label, frame.w - 40, FLOW_TEXT_PX.frame)}
                  </text>
                </>
              )}
            </g>
          ))}
          {layout.links.map((link) => (
            <path key={link.id} className={`ops-flow__link ops-flow__link--${link.kind} ${linkState(link)}`} d={link.path} markerEnd={LINK_MARKER[link.kind]} />
          ))}
          {talks.map((link) => (
            <Talk
              key={link.id}
              link={link}
              from={agents.get(link.from)?.name ?? "An agent"}
              to={agents.get(link.to)?.name ?? "an agent"}
              dim={lit !== null && !(lit.has(agentBoxId(link.from)) && lit.has(agentBoxId(link.to)))}
              selected={selected === link.id}
              onPick={pick(link.id)}
              onKey={onActivate(() => onSelect(link.id))}
              onEnter={() => setHovered(link.id)}
              onLeave={() => setHovered(null)}
            />
          ))}
          {layout.boxes.map(node)}
        </g>
      </svg>
    </div>
  );
}
