import { talkTagLines } from "./operations-flow-model";
import type { OpsFlow, OpsFlowAgent, OpsFlowChain, OpsFlowConversation, OpsFlowSource } from "./operations-types";

export type FlowBoxKind = "source" | "agent" | "you" | "chain" | "chip";

export interface FlowBox {
  id: string;
  kind: FlowBoxKind;
  refId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  column: number | null;
  chainId: string | null;
  stage: number | null;
}

export interface FlowFrame {
  id: string;
  kind: "area" | "stage";
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  chainId: string | null;
}

export interface FlowHeader {
  id: string;
  x: number;
  y: number;
  label: string;
  hint: string;
}

export type FlowLinkKind = "reads" | "consults" | "raises" | "order";

export interface FlowLink {
  id: string;
  kind: FlowLinkKind;
  from: string;
  to: string;
  path: string;
}

export interface FlowLayout {
  boxes: FlowBox[];
  frames: FlowFrame[];
  headers: FlowHeader[];
  links: FlowLink[];
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MARGIN = 40;
export const HEADER_Y = MARGIN + 14;
export const SUBTITLE_BOTTOM = HEADER_Y + 36;
export const HEADER_CLEARANCE = 24;
export const LABEL_OVERHANG = 8;
export const SOURCE_SIZE = { w: 200, h: 28 } as const;
export const AGENT_SIZE = { w: 280, h: 70 } as const;
export const AGENT_TALL_H = 86;
export const TITLE_ROOM = AGENT_SIZE.w - 32;
export const TITLE_CHAR_PX = 7.6;
export const YOU_SIZE = { w: 180, h: 124 } as const;
export const CHAIN_SIZE = { w: 236, h: 92 } as const;
export const CHIP_SIZE = { w: 168, h: 44 } as const;

const COLUMN_GAP = 72;
const DETOUR_LANES = 8;
const SOURCE_GAP = 8;
const AGENT_GAP = 12;
const GROUP_PAD = 8;
const GROUP_LABEL_H = 14;
const GROUP_GAP = 24;
const STAGE_PAD = 12;
const STAGE_LABEL_H = 28;
const CHIP_GAP = 8;
const STAGE_GAP = 56;
const LANE_GAP = 40;
const LANES_TITLE_H = 64;
const LOOP_OFFSET = 60;
export const TAG_PX = 7.2;
export const TAG_PAD = 16;
export const TAG_LINE_H = 14;
export const TAG_V_PAD = 8;
export const LABEL_CLEARANCE = 12;
export const TALK_GUTTER = 150;
export const ANCHOR_GAP = 12;
export const STACK_GAP = 12;
const FRAME_ANCHOR_GAP = 6;
const NUDGE_STEP = 6;
const EDGE_MARGIN = 8;

export const NO_AREA = "No area";

export const EMPTY_LAYOUT: FlowLayout = { boxes: [], frames: [], headers: [], links: [], width: 0, height: 0 };

const byText = (a: string, b: string): number => a.localeCompare(b);

const areaOf = (agent: OpsFlowAgent): string | null => {
  const text = (agent.area ?? "").trim();
  return text.length === 0 ? null : text;
};

const compareAgents = (a: OpsFlowAgent, b: OpsFlowAgent): number => {
  const left = areaOf(a);
  const right = areaOf(b);
  if (left !== right) return left === null ? 1 : right === null ? -1 : byText(left, right);
  return byText(a.name, b.name) || byText(a.id, b.id);
};

export interface Point {
  x: number;
  y: number;
}

export interface Curve {
  d: string;
  mx: number;
  my: number;
  points: [Point, Point, Point, Point];
}

const curveOf = (points: Curve["points"], mx: number, my: number): Curve => {
  const [p0, c1, c2, p3] = points;
  return { d: `M ${p0.x} ${p0.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p3.x} ${p3.y}`, mx, my, points };
};

export function curveBetween(from: Rect, to: Rect): Curve {
  const fromMid = from.y + from.h / 2;
  const toMid = to.y + to.h / 2;
  if (to.x >= from.x + from.w) {
    const x1 = from.x + from.w;
    const x2 = to.x;
    const dx = Math.max(30, (x2 - x1) / 2);
    return curveOf([{ x: x1, y: fromMid }, { x: x1 + dx, y: fromMid }, { x: x2 - dx, y: toMid }, { x: x2, y: toMid }], (x1 + x2) / 2, (fromMid + toMid) / 2);
  }
  if (to.x + to.w <= from.x) {
    const x1 = from.x;
    const x2 = to.x + to.w;
    const dx = Math.max(30, (x1 - x2) / 2);
    return curveOf([{ x: x1, y: fromMid }, { x: x1 - dx, y: fromMid }, { x: x2 + dx, y: toMid }, { x: x2, y: toMid }], (x1 + x2) / 2, (fromMid + toMid) / 2);
  }
  const x1 = from.x;
  const x2 = to.x;
  const bulge = Math.min(x1, x2) - LOOP_OFFSET;
  return curveOf([{ x: x1, y: fromMid }, { x: bulge, y: fromMid }, { x: bulge, y: toMid }, { x: x2, y: toMid }], (x1 + x2) / 2 - (LOOP_OFFSET * 3) / 4, (fromMid + toMid) / 2);
}

export function wrapTitle(name: string, room: number = TITLE_ROOM, px: number = TITLE_CHAR_PX): string[] {
  const per = Math.max(4, Math.floor(room / px));
  const text = name.trim();
  if (text.length <= per) return [text];
  const cut = text.lastIndexOf(" ", per);
  const first = cut > 0 ? text.slice(0, cut) : text.slice(0, per);
  const rest = text.slice(first.length).trim();
  return [first, rest.length <= per ? rest : `${rest.slice(0, per - 1).trimEnd()}…`];
}

const agentHeight = (agent: OpsFlowAgent): number => (wrapTitle(agent.name).length > 1 ? AGENT_TALL_H : AGENT_SIZE.h);

const sourceOrder = (sources: readonly OpsFlowSource[], agentOrder: ReadonlyMap<string, number>, agents: readonly OpsFlowAgent[]): OpsFlowSource[] => {
  const positions = new Map<string, number[]>();
  for (const agent of agents) {
    const at = agentOrder.get(agent.id) ?? 0;
    for (const id of new Set(agent.sources)) positions.set(id, [...(positions.get(id) ?? []), at]);
  }
  const first = (source: OpsFlowSource): number => Math.min(...(positions.get(source.id) ?? [Number.POSITIVE_INFINITY]));
  const center = (source: OpsFlowSource): number => {
    const list = positions.get(source.id);
    return list === undefined ? Number.POSITIVE_INFINITY : list.reduce((sum, value) => sum + value, 0) / list.length;
  };
  return [...sources].sort((a, b) => {
    const firstA = first(a);
    const firstB = first(b);
    if (firstA !== firstB) return firstA < firstB ? -1 : 1;
    const left = center(a);
    const right = center(b);
    if (left !== right) return left < right ? -1 : 1;
    return byText(a.name, b.name) || byText(a.id, b.id);
  });
};

interface Group {
  area: string | null;
  agents: OpsFlowAgent[];
}

const groupByArea = (agents: readonly OpsFlowAgent[]): Group[] => {
  const groups: Group[] = [];
  for (const agent of agents) {
    const area = areaOf(agent);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.area === area) last.agents.push(agent);
    else groups.push({ area, agents: [agent] });
  }
  return groups;
};

const stackHeight = (count: number, item: number, gap: number): number => (count === 0 ? 0 : count * item + (count - 1) * gap);

const agentsHeight = (agents: readonly OpsFlowAgent[]): number => agents.reduce((sum, agent) => sum + agentHeight(agent), 0) + Math.max(0, agents.length - 1) * AGENT_GAP;

const groupHeight = (group: Group): number => GROUP_LABEL_H + agentsHeight(group.agents) + GROUP_PAD;

const groupsHeight = (groups: readonly Group[]): number => groups.reduce((sum, group) => sum + groupHeight(group), 0) + Math.max(0, groups.length - 1) * GROUP_GAP;

const box = (id: string, kind: FlowBoxKind, refId: string, x: number, y: number, size: { w: number; h: number }, column: number | null = null): FlowBox => ({
  id,
  kind,
  refId,
  x,
  y,
  w: size.w,
  h: size.h,
  column,
  chainId: null,
  stage: null,
});

export const agentBoxId = (id: string): string => `agent:${id}`;

export const sourceBoxId = (id: string): string => `source:${id}`;

export const YOU_BOX_ID = "you";

export const chainBoxId = (id: string): string => `chain:${id}`;

function routeAgentLinks(
  flow: OpsFlow,
  boxes: readonly FlowBox[],
  columnBottom: (index: number) => number,
  consultsOf: (agent: OpsFlowAgent) => string[],
  detourConsults: boolean,
): { links: FlowLink[]; detourBottom: number } {
  const boxOf = new Map(boxes.map((item) => [item.id, item]));
  const links: FlowLink[] = [];
  let lane = 0;
  let detourBottom = 0;
  const addLink = (kind: FlowLinkKind, from: string, to: string): void => {
    const a = boxOf.get(from);
    const b = boxOf.get(to);
    if (a === undefined || b === undefined) return;
    const span = a.column !== null && b.column !== null ? b.column - a.column : 0;
    const rightwards = span >= 2 && (kind === "reads" || kind === "raises" || (detourConsults && kind === "consults"));
    const leftwards = detourConsults && kind === "consults" && span <= -2;
    if (!rightwards && !leftwards) {
      links.push({ id: `${kind}:${from}>${to}`, kind, from, to, path: curveBetween(a, b).d });
      return;
    }
    const slot = lane % DETOUR_LANES;
    lane += 1;
    const first = Math.min(a.column!, b.column!);
    const under = Math.max(...Array.from({ length: Math.abs(span) - 1 }, (_, at) => columnBottom(first + 1 + at)));
    const sink = under + 14 + slot * 5;
    detourBottom = Math.max(detourBottom, sink);
    const sign = rightwards ? 1 : -1;
    const x1 = rightwards ? a.x + a.w : a.x;
    const x2 = rightwards ? b.x : b.x + b.w;
    const near = x1 + sign * (12 + slot * 4);
    const far = x2 - sign * (12 + slot * 4);
    links.push({ id: `${kind}:${from}>${to}`, kind, from, to, path: `M ${x1} ${a.y + a.h / 2} H ${near} V ${sink} H ${far} V ${b.y + b.h / 2} H ${x2}` });
  };
  for (const agent of flow.agents) {
    for (const id of new Set(agent.sources)) addLink("reads", sourceBoxId(id), agentBoxId(agent.id));
    for (const id of consultsOf(agent)) addLink("consults", agentBoxId(agent.id), agentBoxId(id));
    if (agent.level === "hub-actions") addLink("raises", agentBoxId(agent.id), YOU_BOX_ID);
  }
  return { links, detourBottom };
}

const layouts = new WeakMap<OpsFlow, FlowLayout>();

export function layoutOf(flow: OpsFlow, chainId: string | null = null): FlowLayout {
  if (chainId !== null) return layoutOpsFlow(flow, chainId);
  let found = layouts.get(flow);
  if (found === undefined) {
    found = layoutOpsFlow(flow);
    layouts.set(flow, found);
  }
  return found;
}

export function layoutOpsFlow(flow: OpsFlow, chainId: string | null = null): FlowLayout {
  if (flow.agents.length === 0) return EMPTY_LAYOUT;
  const chain = chainId === null ? undefined : flow.chains.find((item) => item.id === chainId);
  if (chain !== undefined) return layoutChainView(flow, chain);
  const known = new Set(flow.agents.map((agent) => agent.id));
  const consultsOf = (agent: OpsFlowAgent): string[] => [...new Set(agent.consults)].filter((id) => known.has(id) && id !== agent.id);
  const sorted = [...flow.agents].sort(compareAgents);
  const alone = sorted.filter((agent) => consultsOf(agent).length === 0);
  const askers = sorted.filter((agent) => consultsOf(agent).length > 0);
  const agentOrder = new Map([...alone, ...askers].map((agent, index) => [agent.id, index]));
  const sources = sourceOrder(flow.sources, agentOrder, flow.agents);
  const groups = groupByArea(alone);

  const columns: { key: "sources" | "alone" | "askers" | "you"; w: number; h: number }[] = [];
  if (sources.length > 0) columns.push({ key: "sources", w: SOURCE_SIZE.w, h: stackHeight(sources.length, SOURCE_SIZE.h, SOURCE_GAP) });
  if (alone.length > 0) columns.push({ key: "alone", w: AGENT_SIZE.w, h: groupsHeight(groups) });
  if (askers.length > 0) columns.push({ key: "askers", w: AGENT_SIZE.w, h: agentsHeight(askers) });
  columns.push({ key: "you", w: YOU_SIZE.w, h: YOU_SIZE.h });

  const mainHeight = Math.max(...columns.map((column) => (column.key === "alone" ? column.h : GROUP_LABEL_H + column.h)));
  const top = SUBTITLE_BOTTOM + HEADER_CLEARANCE + LABEL_OVERHANG;
  const boxes: FlowBox[] = [];
  const frames: FlowFrame[] = [];
  const headers: FlowHeader[] = [];
  const links: FlowLink[] = [];
  const rectOf = new Map<string, Rect>();
  const place = (item: FlowBox): void => {
    boxes.push(item);
    rectOf.set(item.id, item);
  };

  let cursor = MARGIN + GROUP_PAD + (columns[0]?.key === "askers" ? TALK_GUTTER - GROUP_PAD : 0);
  const textFor: Record<(typeof columns)[number]["key"], { label: string; hint: string }> = {
    sources: { label: "Sources", hint: "What agents read" },
    alone: { label: "Agents", hint: "Work from their own sources" },
    askers: { label: "Agents that ask others", hint: "Can ask other agents for help" },
    you: { label: "You", hint: "What needs your attention" },
  };
  columns.forEach((column, index) => {
    const x = cursor;
    const y = top + GROUP_LABEL_H;
    headers.push({ id: `header:${column.key}`, x, y: HEADER_Y, label: textFor[column.key].label, hint: textFor[column.key].hint });
    if (column.key === "sources") {
      sources.forEach((source, at) => place(box(sourceBoxId(source.id), "source", source.id, x, y + at * (SOURCE_SIZE.h + SOURCE_GAP), SOURCE_SIZE, index)));
    } else if (column.key === "alone") {
      let groupTop = top;
      groups.forEach((group, groupIndex) => {
        frames.push({ id: `area:${group.area ?? ""}:${groupIndex}`, kind: "area", label: group.area ?? NO_AREA, x: x - GROUP_PAD, y: groupTop, w: AGENT_SIZE.w + GROUP_PAD * 2, h: groupHeight(group), chainId: null });
        let agentTop = groupTop + GROUP_LABEL_H;
        for (const agent of group.agents) {
          place(box(agentBoxId(agent.id), "agent", agent.id, x, agentTop, { w: AGENT_SIZE.w, h: agentHeight(agent) }, index));
          agentTop += agentHeight(agent) + AGENT_GAP;
        }
        groupTop += groupHeight(group) + GROUP_GAP;
      });
    } else if (column.key === "askers") {
      let agentTop = y;
      for (const agent of askers) {
        place(box(agentBoxId(agent.id), "agent", agent.id, x, agentTop, { w: AGENT_SIZE.w, h: agentHeight(agent) }, index));
        agentTop += agentHeight(agent) + AGENT_GAP;
      }
    } else {
      place(box(YOU_BOX_ID, "you", YOU_BOX_ID, x, y, YOU_SIZE, index));
    }
    cursor += column.w + (columns[index + 1]?.key === "askers" ? TALK_GUTTER : COLUMN_GAP);
  });

  const aloneIndex = columns.findIndex((column) => column.key === "alone");
  const columnBottom = (index: number): number => {
    const own = boxes.filter((item) => item.column === index).map((item) => item.y + item.h);
    const framed = index === aloneIndex ? frames.filter((item) => item.kind === "area").map((item) => item.y + item.h) : [];
    return Math.max(top, ...own, ...framed);
  };
  const routed = routeAgentLinks(flow, boxes, columnBottom, consultsOf, false);
  links.push(...routed.links);

  let bottom = Math.max(top + mainHeight, routed.detourBottom + 12);
  let right = cursor - COLUMN_GAP;

  if (flow.chains.length > 0) {
    headers.push({ id: "header:chains", x: MARGIN + GROUP_PAD, y: bottom + LANE_GAP, label: "Run order", hint: "Chains run their stages left to right" });
    let laneTop = bottom + LANE_GAP + LANES_TITLE_H;
    for (const chain of flow.chains) {
      const laneX = MARGIN + GROUP_PAD;
      const stageHeights = chain.stages.map((stage) => STAGE_LABEL_H + stackHeight(stage.agents.length, CHIP_SIZE.h, CHIP_GAP) + STAGE_PAD);
      const laneHeight = Math.max(CHAIN_SIZE.h, ...stageHeights);
      const head = { ...box(chainBoxId(chain.id), "chain", chain.id, laneX, laneTop, CHAIN_SIZE), chainId: chain.id };
      place(head);
      let stageX = laneX + CHAIN_SIZE.w + STAGE_GAP;
      let previous: string = head.id;
      chain.stages.forEach((stage, index) => {
        const frame: FlowFrame = {
          id: `stage:${chain.id}:${index}`,
          kind: "stage",
          label: `${index + 1}`,
          x: stageX,
          y: laneTop,
          w: CHIP_SIZE.w + STAGE_PAD * 2,
          h: stageHeights[index] ?? laneHeight,
          chainId: chain.id,
        };
        frames.push(frame);
        rectOf.set(frame.id, frame);
        stage.agents.forEach((agentId, at) => {
          place({
            ...box(`chip:${chain.id}:${index}:${agentId}`, "chip", agentId, stageX + STAGE_PAD, laneTop + STAGE_LABEL_H + at * (CHIP_SIZE.h + CHIP_GAP), CHIP_SIZE),
            chainId: chain.id,
            stage: index,
          });
        });
        const from = rectOf.get(previous);
        if (from !== undefined) links.push({ id: `order:${chain.id}:${index}`, kind: "order", from: previous, to: frame.id, path: curveBetween(from, frame).d });
        previous = frame.id;
        stageX += frame.w + STAGE_GAP;
      });
      right = Math.max(right, stageX - STAGE_GAP, laneX + CHAIN_SIZE.w);
      laneTop += laneHeight + LANE_GAP;
    }
    bottom = laneTop - LANE_GAP;
  }

  return { boxes, frames, headers, links, width: right + MARGIN, height: bottom + MARGIN };
}

export const deferredCount = (list: readonly OpsFlowConversation[]): number => {
  const entries = list.filter((item) => item.kind === "deferred");
  return entries.length === 0 ? 0 : (entries[0] as OpsFlowConversation).count ?? entries.length;
};

export const talkId = (from: string, to: string): string => `talk:${from}>${to}`;

export const parseTalkId = (id: string): { from: string; to: string } | null => {
  if (!id.startsWith("talk:")) return null;
  const rest = id.slice(5);
  const at = rest.indexOf(">");
  return at <= 0 || at === rest.length - 1 ? null : { from: rest.slice(0, at), to: rest.slice(at + 1) };
};

export interface TalkLink {
  id: string;
  from: string;
  to: string;
  path: string;
  mx: number;
  my: number;
  w: number;
  h: number;
  lines: string[];
  live: "asking" | "answering" | null;
  deferred: number;
}

const inflate = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, w: rect.w + by * 2, h: rect.h + by * 2 });

const intersects = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const tagSize = (lines: readonly string[]): { w: number; h: number } => ({
  w: Math.ceil(Math.max(...lines.map((line) => line.length)) * TAG_PX + TAG_PAD),
  h: lines.length * TAG_LINE_H + TAG_V_PAD,
});

interface Pending {
  key: string;
  from: string;
  to: string;
  path: string;
  live: TalkLink["live"];
  deferred: number;
  lines: string[];
  size: { w: number; h: number };
  side: "left" | "right";
}

const frameAround = (layout: FlowLayout, item: Rect): FlowFrame | undefined =>
  layout.frames.find((frame) => frame.x <= item.x && frame.x + frame.w >= item.x + item.w && frame.y <= item.y && frame.y + frame.h >= item.y + item.h);

export function talkLinks(layout: FlowLayout, conversations: readonly OpsFlowConversation[]): TalkLink[] {
  const rects = new Map(layout.boxes.filter((item) => item.kind === "agent").map((item) => [item.refId, item]));
  const pairs = new Map<string, OpsFlowConversation[]>();
  for (const conversation of conversations) {
    if (conversation.from === conversation.to || !rects.has(conversation.from) || !rects.has(conversation.to)) continue;
    const key = `${conversation.from}>${conversation.to}`;
    pairs.set(key, [...(pairs.get(key) ?? []), conversation]);
  }
  const pending: Pending[] = [...pairs.entries()].map(([key, list]) => {
    const first = list[0]!;
    const curve = curveBetween(rects.get(first.from)!, rects.get(first.to)!);
    const live = list.some((item) => item.kind === "answering") ? "answering" : list.some((item) => item.kind === "asking") ? "asking" : null;
    const deferred = deferredCount(list);
    const lines = talkTagLines(live, deferred);
    return { key, from: first.from, to: first.to, path: curve.d, live, deferred, lines, size: tagSize(lines), side: curve.points[2].x > curve.points[3].x ? "right" : "left" };
  });
  const targets = [...new Set(pending.map((item) => item.to))].sort((a, b) => rects.get(a)!.y - rects.get(b)!.y || rects.get(a)!.x - rects.get(b)!.x);
  const placed: Rect[] = [];
  const spot = new Map<string, Rect>();
  for (const target of targets) {
    const card = rects.get(target)!;
    const group = pending.filter((item) => item.to === target);
    const sides = [...new Set(group.map((item) => item.side))];
    for (const side of sides) {
      const members = group.filter((item) => item.side === side);
      const frame = frameAround(layout, card);
      const edge = side === "right" ? Math.max(card.x + card.w, frame === undefined ? 0 : frame.x + frame.w) : Math.min(card.x, frame === undefined ? Number.POSITIVE_INFINITY : frame.x);
      const gap = frame === undefined ? ANCHOR_GAP : FRAME_ANCHOR_GAP;
      const total = members.reduce((sum, item) => sum + item.size.h, 0) + STACK_GAP * (members.length - 1);
      let top = Math.max(card.y + card.h / 2 - total / 2, EDGE_MARGIN);
      const rectsOf = (from: number): Rect[] => {
        let y = from;
        return members.map((item) => {
          const rect = { x: side === "right" ? edge + gap : edge - gap - item.size.w, y, w: item.size.w, h: item.size.h };
          y += item.size.h + STACK_GAP;
          return rect;
        });
      };
      while (rectsOf(top).some((rect) => placed.some((other) => intersects(inflate(other, STACK_GAP), rect))) && top < layout.height + 4000) top += NUDGE_STEP;
      rectsOf(top).forEach((rect, index) => {
        placed.push(rect);
        spot.set(members[index]!.key, rect);
      });
    }
  }
  return pending.map((item) => {
    const rect = spot.get(item.key)!;
    return { id: talkId(item.from, item.to), from: item.from, to: item.to, path: item.path, mx: rect.x + rect.w / 2, my: rect.y + rect.h / 2, w: rect.w, h: rect.h, lines: item.lines, live: item.live, deferred: item.deferred };
  });
}

export function withTalks(layout: FlowLayout, conversations: readonly OpsFlowConversation[]): { layout: FlowLayout; talks: TalkLink[] } {
  const talks = talkLinks(layout, conversations);
  const bottom = Math.max(0, ...talks.map((item) => item.my + item.h / 2));
  const right = Math.max(0, ...talks.map((item) => item.mx + item.w / 2));
  const height = Math.max(layout.height, bottom + MARGIN);
  const width = Math.max(layout.width, right + MARGIN);
  return { layout: height === layout.height && width === layout.width ? layout : { ...layout, width, height }, talks };
}

export function neighbours(layout: FlowLayout, selected: string): ReadonlySet<string> {
  const start = new Set<string>([selected]);
  const keep = new Set<string>(start);
  for (const link of layout.links) {
    if (link.kind === "order") continue;
    if (start.has(link.from) || start.has(link.to)) {
      keep.add(link.from);
      keep.add(link.to);
    }
  }
  const chains = new Set<string>(selected.startsWith("chain:") ? [selected] : []);
  for (const item of layout.boxes) if (item.kind === "chip" && keep.has(agentBoxId(item.refId))) chains.add(chainBoxId(item.chainId ?? ""));
  for (const item of layout.boxes) {
    if (item.kind === "chain" && chains.has(item.id)) keep.add(item.id);
    if (item.kind === "chip" && chains.has(chainBoxId(item.chainId ?? ""))) {
      keep.add(item.id);
      if (selected.startsWith("chain:")) keep.add(agentBoxId(item.refId));
    }
  }
  return keep;
}

function layoutChainView(flow: OpsFlow, chain: OpsFlowChain): FlowLayout {
  const known = new Map(flow.agents.map((agent) => [agent.id, agent]));
  const stages = chain.stages.map((stage) => [...new Set(stage.agents)].flatMap((id) => known.get(id) ?? []));
  const members = new Set(stages.flat().map((agent) => agent.id));
  const consulted = flow.agents.filter((agent) => !members.has(agent.id)).sort(compareAgents);
  const consultsOf = (agent: OpsFlowAgent): string[] => [...new Set(agent.consults)].filter((id) => known.has(id) && id !== agent.id);
  const agentOrder = new Map([...stages.flat(), ...consulted].map((agent, index) => [agent.id, index]));
  const sources = sourceOrder(flow.sources, agentOrder, flow.agents);
  const stageHeight = (agents: readonly OpsFlowAgent[]): number => STAGE_LABEL_H + agentsHeight(agents) + STAGE_PAD;

  type Column = { key: string; w: number; h: number; stage: number | null };
  const columns: Column[] = [];
  if (sources.length > 0) columns.push({ key: "sources", w: SOURCE_SIZE.w, h: GROUP_LABEL_H + stackHeight(sources.length, SOURCE_SIZE.h, SOURCE_GAP), stage: null });
  stages.forEach((agents, index) => columns.push({ key: `stage:${index}`, w: AGENT_SIZE.w, h: stageHeight(agents), stage: index }));
  if (consulted.length > 0) columns.push({ key: "consulted", w: AGENT_SIZE.w, h: GROUP_LABEL_H + agentsHeight(consulted), stage: null });
  columns.push({ key: "you", w: YOU_SIZE.w, h: GROUP_LABEL_H + YOU_SIZE.h, stage: null });

  const top = SUBTITLE_BOTTOM + HEADER_CLEARANCE + LABEL_OVERHANG;
  const boxes: FlowBox[] = [];
  const frames: FlowFrame[] = [];
  const headers: FlowHeader[] = [];
  const text: Record<string, { label: string; hint: string }> = {
    sources: { label: "Sources", hint: "What the chain's agents read" },
    consulted: { label: "Asked for help", hint: "Not in the chain, asked by its agents" },
    you: { label: "You", hint: "What needs your attention" },
  };
  let cursor = MARGIN + GROUP_PAD + STAGE_PAD + (sources.length === 0 ? TALK_GUTTER - STAGE_PAD : 0);
  columns.forEach((column, index) => {
    const x = cursor;
    const y = top + GROUP_LABEL_H;
    if (column.stage !== null) {
      const agents = stages[column.stage] ?? [];
      frames.push({ id: `stage:${chain.id}:${column.stage}`, kind: "stage", label: `${column.stage + 1}`, x: x - STAGE_PAD, y: top, w: AGENT_SIZE.w + STAGE_PAD * 2, h: column.h, chainId: chain.id });
      let agentTop = top + STAGE_LABEL_H;
      for (const agent of agents) {
        boxes.push({ id: agentBoxId(agent.id), kind: "agent", refId: agent.id, x, y: agentTop, w: AGENT_SIZE.w, h: agentHeight(agent), column: index, chainId: null, stage: null });
        agentTop += agentHeight(agent) + AGENT_GAP;
      }
    } else {
      headers.push({ id: `header:${column.key}`, x, y: HEADER_Y, label: text[column.key]!.label, hint: text[column.key]!.hint });
      if (column.key === "sources") {
        sources.forEach((source, at) => boxes.push(box(sourceBoxId(source.id), "source", source.id, x, y + at * (SOURCE_SIZE.h + SOURCE_GAP), SOURCE_SIZE, index)));
      } else if (column.key === "consulted") {
        let agentTop = y;
        for (const agent of consulted) {
          boxes.push(box(agentBoxId(agent.id), "agent", agent.id, x, agentTop, { w: AGENT_SIZE.w, h: agentHeight(agent) }, index));
          agentTop += agentHeight(agent) + AGENT_GAP;
        }
      } else {
        boxes.push(box(YOU_BOX_ID, "you", YOU_BOX_ID, x, y, YOU_SIZE, index));
      }
    }
    cursor += column.w + (column.stage !== null ? STAGE_PAD * 2 : 0) + TALK_GUTTER;
  });

  const columnBottom = (index: number): number => {
    const column = columns[index];
    const own = boxes.filter((item) => item.column === index).map((item) => item.y + item.h);
    const framed = column?.stage === null || column === undefined ? [] : frames.filter((item) => item.id === `stage:${chain.id}:${column.stage}`).map((item) => item.y + item.h);
    return Math.max(top, ...own, ...framed);
  };
  const routed = routeAgentLinks(flow, boxes, columnBottom, consultsOf, true);
  const links = [...routed.links];
  frames.forEach((frame, index) => {
    const before = frames[index - 1];
    if (before !== undefined) links.push({ id: `order:${chain.id}:${index}`, kind: "order", from: before.id, to: frame.id, path: curveBetween(before, frame).d });
  });
  const mainBottom = top + Math.max(...columns.map((column) => column.h));
  return { boxes, frames, headers, links, width: cursor - TALK_GUTTER + MARGIN, height: Math.max(mainBottom, routed.detourBottom + 12) + MARGIN };
}
