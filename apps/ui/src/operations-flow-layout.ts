import type { OpsFlow, OpsFlowAgent, OpsFlowConversation, OpsFlowSource } from "./operations-types";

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
export const HEADER_H = 64;
export const SOURCE_SIZE = { w: 196, h: 52 } as const;
export const AGENT_SIZE = { w: 248, h: 124 } as const;
export const YOU_SIZE = { w: 208, h: 124 } as const;
export const CHAIN_SIZE = { w: 236, h: 92 } as const;
export const CHIP_SIZE = { w: 168, h: 44 } as const;

const COLUMN_GAP = 128;
const SOURCE_GAP = 14;
const AGENT_GAP = 18;
const GROUP_PAD = 12;
const GROUP_LABEL_H = 28;
const GROUP_GAP = 24;
const STAGE_PAD = 12;
const STAGE_LABEL_H = 28;
const CHIP_GAP = 8;
const STAGE_GAP = 56;
const LANE_GAP = 40;
const LANES_TITLE_H = 64;
const LOOP_OFFSET = 60;
const TALK_NUDGE = 15;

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

export interface Curve {
  d: string;
  mx: number;
  my: number;
}

export function curveBetween(from: Rect, to: Rect): Curve {
  const fromMid = from.y + from.h / 2;
  const toMid = to.y + to.h / 2;
  if (to.x >= from.x + from.w) {
    const x1 = from.x + from.w;
    const x2 = to.x;
    const dx = Math.max(30, (x2 - x1) / 2);
    return { d: `M ${x1} ${fromMid} C ${x1 + dx} ${fromMid}, ${x2 - dx} ${toMid}, ${x2} ${toMid}`, mx: (x1 + x2) / 2, my: (fromMid + toMid) / 2 };
  }
  if (to.x + to.w <= from.x) {
    const x1 = from.x;
    const x2 = to.x + to.w;
    const dx = Math.max(30, (x1 - x2) / 2);
    return { d: `M ${x1} ${fromMid} C ${x1 - dx} ${fromMid}, ${x2 + dx} ${toMid}, ${x2} ${toMid}`, mx: (x1 + x2) / 2, my: (fromMid + toMid) / 2 };
  }
  const x1 = from.x;
  const x2 = to.x;
  const bulge = Math.min(x1, x2) - LOOP_OFFSET;
  return { d: `M ${x1} ${fromMid} C ${bulge} ${fromMid}, ${bulge} ${toMid}, ${x2} ${toMid}`, mx: (x1 + x2) / 2 - (LOOP_OFFSET * 3) / 4, my: (fromMid + toMid) / 2 };
}

const sourceOrder = (sources: readonly OpsFlowSource[], agentOrder: ReadonlyMap<string, number>, agents: readonly OpsFlowAgent[]): OpsFlowSource[] => {
  const positions = new Map<string, number[]>();
  for (const agent of agents) {
    const at = agentOrder.get(agent.id) ?? 0;
    for (const id of new Set(agent.sources)) positions.set(id, [...(positions.get(id) ?? []), at]);
  }
  const center = (source: OpsFlowSource): number => {
    const list = positions.get(source.id);
    return list === undefined ? Number.POSITIVE_INFINITY : list.reduce((sum, value) => sum + value, 0) / list.length;
  };
  return [...sources].sort((a, b) => {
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

const groupHeight = (group: Group): number => GROUP_LABEL_H + stackHeight(group.agents.length, AGENT_SIZE.h, AGENT_GAP) + GROUP_PAD;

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

export function layoutOpsFlow(flow: OpsFlow): FlowLayout {
  if (flow.agents.length === 0) return EMPTY_LAYOUT;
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
  if (askers.length > 0) columns.push({ key: "askers", w: AGENT_SIZE.w, h: stackHeight(askers.length, AGENT_SIZE.h, AGENT_GAP) });
  columns.push({ key: "you", w: YOU_SIZE.w, h: YOU_SIZE.h });

  const mainHeight = Math.max(...columns.map((column) => column.h));
  const top = MARGIN + HEADER_H;
  const boxes: FlowBox[] = [];
  const frames: FlowFrame[] = [];
  const headers: FlowHeader[] = [];
  const links: FlowLink[] = [];
  const rectOf = new Map<string, Rect>();
  const place = (item: FlowBox): void => {
    boxes.push(item);
    rectOf.set(item.id, item);
  };

  let cursor = MARGIN + GROUP_PAD;
  const textFor: Record<(typeof columns)[number]["key"], { label: string; hint: string }> = {
    sources: { label: "Sources", hint: "What agents read" },
    alone: { label: "Agents", hint: "Work from their own sources" },
    askers: { label: "Agents that ask others", hint: "Can ask other agents for help" },
    you: { label: "You", hint: "What needs your attention" },
  };
  columns.forEach((column, index) => {
    const x = cursor;
    const y = top + (mainHeight - column.h) / 2;
    headers.push({ id: `header:${column.key}`, x, y: MARGIN + 14, label: textFor[column.key].label, hint: textFor[column.key].hint });
    if (column.key === "sources") {
      sources.forEach((source, at) => place(box(sourceBoxId(source.id), "source", source.id, x, y + at * (SOURCE_SIZE.h + SOURCE_GAP), SOURCE_SIZE, index)));
    } else if (column.key === "alone") {
      let groupTop = y;
      groups.forEach((group, groupIndex) => {
        frames.push({ id: `area:${group.area ?? ""}:${groupIndex}`, kind: "area", label: group.area ?? NO_AREA, x: x - GROUP_PAD, y: groupTop, w: AGENT_SIZE.w + GROUP_PAD * 2, h: groupHeight(group), chainId: null });
        group.agents.forEach((agent, at) => place(box(agentBoxId(agent.id), "agent", agent.id, x, groupTop + GROUP_LABEL_H + at * (AGENT_SIZE.h + AGENT_GAP), AGENT_SIZE, index)));
        groupTop += groupHeight(group) + GROUP_GAP;
      });
    } else if (column.key === "askers") {
      askers.forEach((agent, at) => place(box(agentBoxId(agent.id), "agent", agent.id, x, y + at * (AGENT_SIZE.h + AGENT_GAP), AGENT_SIZE, index)));
    } else {
      place(box(YOU_BOX_ID, "you", YOU_BOX_ID, x, y, YOU_SIZE, index));
    }
    cursor += column.w + COLUMN_GAP;
  });

  const addLink = (kind: FlowLinkKind, from: string, to: string): void => {
    const a = rectOf.get(from);
    const b = rectOf.get(to);
    if (a === undefined || b === undefined) return;
    links.push({ id: `${kind}:${from}>${to}`, kind, from, to, path: curveBetween(a, b).d });
  };
  for (const agent of flow.agents) {
    for (const id of new Set(agent.sources)) addLink("reads", sourceBoxId(id), agentBoxId(agent.id));
    for (const id of consultsOf(agent)) addLink("consults", agentBoxId(agent.id), agentBoxId(id));
    if (agent.level === "hub-actions") addLink("raises", agentBoxId(agent.id), YOU_BOX_ID);
  }

  let bottom = top + mainHeight;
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

export interface TalkLink {
  id: string;
  from: string;
  to: string;
  path: string;
  mx: number;
  my: number;
  live: "asking" | "answering" | null;
  deferred: number;
}

export function talkLinks(layout: FlowLayout, conversations: readonly OpsFlowConversation[]): TalkLink[] {
  const rects = new Map(layout.boxes.filter((item) => item.kind === "agent").map((item) => [item.refId, item]));
  const pairs = new Map<string, OpsFlowConversation[]>();
  for (const conversation of conversations) {
    if (conversation.from === conversation.to || !rects.has(conversation.from) || !rects.has(conversation.to)) continue;
    const key = `${conversation.from}>${conversation.to}`;
    pairs.set(key, [...(pairs.get(key) ?? []), conversation]);
  }
  return [...pairs.entries()].map(([key, list]) => {
    const first = list[0]!;
    const curve = curveBetween(rects.get(first.from)!, rects.get(first.to)!);
    const live = list.some((item) => item.kind === "answering") ? "answering" : list.some((item) => item.kind === "asking") ? "asking" : null;
    const both = pairs.has(`${first.to}>${first.from}`);
    const nudge = both ? (first.from < first.to ? -TALK_NUDGE : TALK_NUDGE) : 0;
    return { id: `talk:${key}`, from: first.from, to: first.to, path: curve.d, mx: curve.mx, my: curve.my + nudge, live, deferred: list.filter((item) => item.kind === "deferred").length };
  });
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
