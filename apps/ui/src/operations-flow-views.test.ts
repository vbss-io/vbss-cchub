import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { agentBoxId, layoutOf, layoutOpsFlow, sourceBoxId, tagSize, talkLinks, TALK_GUTTER, withTalks, YOU_BOX_ID, type FlowBox, type FlowLayout } from "./operations-flow-layout";
import { startViewFor } from "./views/operations/FlowMap";
import { EVERYTHING, flowViews, resolveView, shortStatus, shownFlow, talkLines, talkTagLines, talkTitle } from "./operations-flow-model";
import type { OpsFlowConversation } from "./operations-types";
import { NOW } from "./test-support/operations-fixtures";
import { bigFlow, flowAgent, flowChain, flowFixture, flowSource } from "./test-support/operations-flow-fixtures";
import { formatLocalTime } from "./routine-model";

type Rect = { x: number; y: number; w: number; h: number };

const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const grow = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, w: rect.w + by * 2, h: rect.h + by * 2 });

const pairs = <T>(items: readonly T[]): [T, T][] => items.flatMap((item, index) => items.slice(index + 1).map((other): [T, T] => [item, other]));

const box = (layout: FlowLayout, id: string): FlowBox => {
  const found = layout.boxes.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no box ${id}`);
  return found;
};

const talk = (from: string, to: string, kind: OpsFlowConversation["kind"]): OpsFlowConversation => ({ from, to, kind, since: 1 });

const SIX: OpsFlowConversation[] = [
  talk("a8", "a0", "deferred"),
  talk("a8", "a1", "asking"),
  talk("a9", "a1", "deferred"),
  talk("a9", "a1", "deferred"),
  talk("a9", "a2", "answering"),
  talk("a9", "a2", "deferred"),
  talk("a10", "a2", "deferred"),
  talk("a11", "a3", "deferred"),
];

describe("conversation labels in the 20 sources, 12 agents, 2 chains fixture", () => {
  const layout = layoutOpsFlow(bigFlow());
  const links = talkLinks(layout, SIX);
  const rectOf = (link: (typeof links)[number]): Rect => ({ x: link.mx - link.w / 2, y: link.my - link.h / 2, w: link.w, h: link.h });

  test("there is one label per pair of agents", () => {
    expect(links.map((link) => link.id)).toEqual(["talk:a8>a0", "talk:a8>a1", "talk:a9>a1", "talk:a9>a2", "talk:a10>a2", "talk:a11>a3"]);
    expect(links.find((link) => link.id === "talk:a9>a1")?.lines).toEqual(["2 questions", "for next run"]);
    expect(links.find((link) => link.id === "talk:a9>a2")?.lines).toEqual(["answering now", "1 question", "for next run"]);
  });

  test("no label touches a node box: at least 12px stay free all round", () => {
    const clashes = links.flatMap((link) => layout.boxes.filter((item) => overlap(grow(item, 12), rectOf(link))).map((item) => `${link.id} x ${item.id}`));
    expect(clashes).toEqual([]);
  });

  test("no label is closer than 12px to another label", () => {
    const clashes = pairs(links).filter(([a, b]) => overlap(grow(rectOf(a), 12), rectOf(b)));
    expect(clashes.map(([a, b]) => `${a.id} x ${b.id}`)).toEqual([]);
  });

  test("every label sits in the gutter between the two columns it joins", () => {
    for (const link of links) {
      const from = box(layout, agentBoxId(link.from));
      const to = box(layout, agentBoxId(link.to));
      expect(rectOf(link).x).toBeGreaterThanOrEqual(to.x + to.w);
      expect(rectOf(link).x + link.w).toBeLessThanOrEqual(from.x);
    }
  });

  test("the gutter before the agents that ask others is 150px and holds the widest label with 12px to spare each side", () => {
    const asker = box(layout, agentBoxId("a8"));
    const answered = box(layout, agentBoxId("a0"));
    expect(asker.x - (answered.x + answered.w)).toBe(TALK_GUTTER);
    expect(TALK_GUTTER).toBe(150);
    const widest = tagSize(talkTagLines("answering", 3));
    expect(TALK_GUTTER).toBeGreaterThanOrEqual(widest.w + 24);
  });

  test("each label sits within 24px of the arrow head of its own line, on the gutter side", () => {
    for (const link of links) {
      const asked = box(layout, agentBoxId(link.to));
      const head = asked.x + asked.w;
      const left = rectOf(link).x;
      expect(left - head, link.id).toBeGreaterThanOrEqual(6);
      expect(left - head, link.id).toBeLessThanOrEqual(24);
    }
  });

  test("a single label is centered vertically on its asked agent's card, never beside another agent", () => {
    const [one] = talkLinks(layout, [talk("a8", "a1", "asking")]);
    const asked = box(layout, agentBoxId("a1"));
    expect(one!.my).toBe(asked.y + asked.h / 2);
    for (const link of links) {
      const card = box(layout, agentBoxId(link.to));
      const others = layout.boxes.filter((item) => item.kind === "agent" && item.id !== card.id && item.x === card.x);
      const rect = rectOf(link);
      const nearest = [card, ...others].reduce((best, item) => (Math.abs(item.y + item.h / 2 - link.my) < Math.abs(best.y + best.h / 2 - link.my) ? item : best));
      expect(nearest.id, link.id).toBe(card.id);
      expect(rect.y).toBeGreaterThanOrEqual(8);
    }
  });

  test("two labels for the same agent are stacked vertically, 12px apart, centered on its card", () => {
    const pair = talkLinks(layout, [talk("a8", "a1", "asking"), talk("a9", "a1", "deferred")]);
    const asked = box(layout, agentBoxId("a1"));
    const [first, second] = pair.map(rectOf) as [Rect, Rect];
    expect(second.y - (first.y + first.h)).toBe(12);
    expect(first.x).toBe(second.x);
    expect((first.y + second.y + second.h) / 2).toBeCloseTo(asked.y + asked.h / 2, 5);
  });

  test("a label for agents in the same column goes next to the arrow head on the gutter at their left", () => {
    const loop = flowFixture({
      agents: [
        flowAgent({ id: "l0", name: "Plain", area: null }),
        flowAgent({ id: "l1", name: "Asker one", area: null, consults: ["l0"] }),
        flowAgent({ id: "l2", name: "Asker two", area: null, consults: ["l1"] }),
      ],
    });
    const layoutLoop = layoutOpsFlow(loop);
    const [link] = talkLinks(layoutLoop, [talk("l2", "l1", "asking")]);
    const asked = box(layoutLoop, agentBoxId("l1"));
    const rect = { x: link!.mx - link!.w / 2, y: link!.my - link!.h / 2, w: link!.w, h: link!.h };
    expect(asked.x - (rect.x + rect.w)).toBeGreaterThanOrEqual(6);
    expect(asked.x - (rect.x + rect.w)).toBeLessThanOrEqual(24);
    expect(layoutLoop.boxes.filter((item) => overlap(grow(item, 6), rect))).toEqual([]);
  });

  test("labels of different agents that would collide are pushed apart, never overlapping", () => {
    const crowded = flowFixture({
      agents: [
        flowAgent({ id: "t0", name: "Asked one", area: null }),
        flowAgent({ id: "t1", name: "Asked two", area: null }),
        flowAgent({ id: "t2", name: "Asker one", area: null, consults: ["t0", "t1"] }),
        flowAgent({ id: "t3", name: "Asker two", area: null, consults: ["t0", "t1"] }),
        flowAgent({ id: "t4", name: "Asker three", area: null, consults: ["t0", "t1"] }),
      ],
    });
    const tight = layoutOpsFlow(crowded);
    const many = talkLinks(tight, ["t2", "t3", "t4"].flatMap((from) => [talk(from, "t0", "answering"), talk(from, "t1", "deferred")]));
    const rects = many.map((link) => ({ x: link.mx - link.w / 2, y: link.my - link.h / 2, w: link.w, h: link.h }));
    expect(pairs(rects).filter(([a, b]) => overlap(grow(a, 12), b))).toEqual([]);
    expect(rects.every((rect) => rect.y >= 8)).toBe(true);
  });

  test("the canvas grows to hold labels that do not fit, and never starts them above the top", () => {
    const eight = flowFixture({
      agents: [flowAgent({ id: "g0", name: "Asked", area: null }), ...Array.from({ length: 8 }, (_, index) => flowAgent({ id: `g${index + 1}`, name: `Asker ${index}`, area: null, consults: ["g0"] }))],
    });
    const base = layoutOpsFlow(eight);
    const placed = withTalks(base, Array.from({ length: 8 }, (_, index) => talk(`g${index + 1}`, "g0", "answering")));
    for (const link of placed.talks) {
      expect(link.my - link.h / 2).toBeGreaterThanOrEqual(8);
      expect(link.my + link.h / 2).toBeLessThanOrEqual(placed.layout.height);
      expect(link.mx + link.w / 2).toBeLessThanOrEqual(placed.layout.width);
    }
    expect(placed.layout.height).toBeGreaterThanOrEqual(Math.max(...placed.talks.map((link) => link.my + link.h / 2)) + 40);
    expect(withTalks(base, []).layout).toBe(base);
  });
});

describe("room for labels at the left edge", () => {
  test("when the agents that ask others are the first column, the loop labels still start inside the canvas", () => {
    const flow = flowFixture({ agents: [flowAgent({ id: "k1", name: "One", area: null, consults: ["k2"] }), flowAgent({ id: "k2", name: "Two", area: null, consults: ["k1"] })] });
    const placed = withTalks(layoutOpsFlow(flow), [talk("k1", "k2", "asking"), talk("k2", "k1", "deferred")]);
    for (const link of placed.talks) expect(link.mx - link.w / 2, link.id).toBeGreaterThanOrEqual(8);
  });
});

describe("conversation labels in chain views", () => {
  const inside = (layout: FlowLayout, links: ReturnType<typeof talkLinks>): void => {
    const rects = links.map((link) => ({ id: link.id, x: link.mx - link.w / 2, y: link.my - link.h / 2, w: link.w, h: link.h }));
    for (const rect of rects) {
      expect(rect.x, rect.id).toBeGreaterThanOrEqual(0);
      expect(rect.y, rect.id).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.w, rect.id).toBeLessThanOrEqual(layout.width);
      expect(rect.y + rect.h, rect.id).toBeLessThanOrEqual(layout.height);
      expect(layout.boxes.filter((item) => overlap(grow(item, 6), rect)).map((item) => item.id), rect.id).toEqual([]);
    }
    expect(pairs(rects).filter(([a, b]) => overlap(grow(a, 12), b)).map(([a, b]) => `${a.id} x ${b.id}`)).toEqual([]);
  };

  const stageFlow = (stages: string[][], consults: Record<string, string[]>) =>
    flowFixture({
      agents: stages.flat().map((id) => flowAgent({ id, name: `Agent ${id}`, area: null, consults: consults[id] ?? [] })),
      chains: [flowChain({ id: "cx", name: "Round", stages: stages.map((agents) => ({ agents })) })],
    });

  test("eight conversations inside one stage stay inside the canvas, clear of the cards and of each other", () => {
    const ids = ["s1", "s2", "s3", "s4", "s5"];
    const flow = stageFlow([ids], { s2: ["s1"], s3: ["s1", "s2"], s4: ["s1", "s2"], s5: ["s1", "s3"] });
    const view = shownFlow(flow, "chain:cx");
    const base = layoutOpsFlow(view.flow, "cx");
    const conversations = [talk("s2", "s1", "asking"), talk("s3", "s1", "deferred"), talk("s3", "s2", "deferred"), talk("s4", "s1", "answering"), talk("s4", "s2", "deferred"), talk("s5", "s1", "deferred"), talk("s5", "s3", "asking"), talk("s2", "s1", "deferred")];
    const placed = withTalks(base, conversations);
    expect(placed.talks).toHaveLength(7);
    inside(placed.layout, placed.talks);
  });

  test("eight conversations across stages stay inside the canvas, clear of the cards and of each other", () => {
    const flow = stageFlow([["a1", "a2", "a3", "a4"], ["b1", "b2", "b3", "b4"]], { b1: ["a1", "a2"], b2: ["a1", "a3"], b3: ["a1", "a4"], b4: ["a2", "a3", "a1"] });
    const view = shownFlow(flow, "chain:cx");
    const base = layoutOpsFlow(view.flow, "cx");
    const conversations = [talk("b1", "a1", "asking"), talk("b1", "a2", "deferred"), talk("b2", "a1", "deferred"), talk("b2", "a3", "answering"), talk("b3", "a1", "deferred"), talk("b3", "a4", "asking"), talk("b4", "a2", "deferred"), talk("b4", "a1", "asking")];
    const placed = withTalks(base, conversations);
    expect(placed.talks).toHaveLength(8);
    inside(placed.layout, placed.talks);
    const frame = placed.layout.frames[1]!;
    for (const link of placed.talks) expect(link.mx - link.w / 2, link.id).toBeGreaterThan(placed.layout.frames[0]!.x);
    expect(frame.x).toBeGreaterThan(placed.layout.frames[0]!.x + placed.layout.frames[0]!.w);
  });

  test("a label next to a stage card starts outside the stage frame", () => {
    const flow = stageFlow([["a1"], ["b1"]], { b1: ["a1"] });
    const base = layoutOpsFlow(shownFlow(flow, "chain:cx").flow, "cx");
    const [link] = talkLinks(base, [talk("b1", "a1", "deferred")]);
    const frame = base.frames[0]!;
    expect(link!.mx - link!.w / 2).toBeGreaterThanOrEqual(frame.x + frame.w);
    expect(link!.mx - link!.w / 2 - (frame.x + frame.w)).toBeLessThanOrEqual(12);
  });
});

describe("the default map fits a 1,136px canvas", () => {
  test("18 sources, 7 agents, 1 chain and 2 deferred questions open at 0.7 or more with the You column in view", () => {
    const sources = Array.from({ length: 18 }, (_, index) => flowSource({ id: `s${index}`, name: `Source ${index}` }));
    const agents = Array.from({ length: 7 }, (_, index) => flowAgent({ id: `a${index}`, name: `Agent ${index}`, area: index % 2 === 0 ? "Finance" : null, level: index === 0 ? "hub-actions" : "read", sources: [`s${index}`, `s${index + 7}`], consults: index >= 4 ? [`a${index - 4}`] : [] }));
    const flow = flowFixture({ agents, sources, chains: [flowChain({ id: "c1", stages: [{ agents: ["a0", "a1"] }, { agents: ["a4"] }, { agents: ["a5", "a6"] }] })], conversations: [talk("a4", "a0", "deferred"), talk("a5", "a1", "deferred")] });
    const placed = withTalks(layoutOpsFlow(flow), flow.conversations);
    const view = startViewFor({ w: 1136, h: 700 }, placed.layout);
    expect(view.k).toBeGreaterThanOrEqual(0.7);
    const you = box(placed.layout, YOU_BOX_ID);
    expect(16 + (you.x + you.w) * view.k).toBeLessThanOrEqual(1136);
  });
});

describe("conversation wording", () => {
  test("live conversations say now and waiting questions say they are for the next run", () => {
    expect(talkLines("asking", 0)).toEqual(["asking now"]);
    expect(talkLines("answering", 3)).toEqual(["answering now", "3 questions for next run"]);
    expect(talkLines(null, 1)).toEqual(["1 question for next run"]);
    expect(talkLines(null, 0)).toEqual([]);
  });

  test("the tooltip names both agents and says when the answer comes", () => {
    expect(talkTitle("Release helper", "Cost watcher", null, 1)).toBe("Release helper left 1 question for Cost watcher. Cost watcher answers in its next run.");
    expect(talkTitle("Release helper", "Cost watcher", null, 2)).toBe("Release helper left 2 questions for Cost watcher. Cost watcher answers in its next run.");
    expect(talkTitle("A", "B", "asking", 0)).toBe("A is asking B now.");
    expect(talkTitle("A", "B", "answering", 1)).toBe("B is answering A now. A left 1 question for B. B answers in its next run.");
  });
});

describe("the short status line of an agent node", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const room = Math.floor((280 - 24 - 14) / 6);
  const day = 86_400_000;

  test("is the last run with a mark, then the next run, without the words that made it long", () => {
    const completed = flowAgent({ lastRun: { status: "completed", finishedAt: NOW - 3_600_000, trigger: "schedule" }, nextRunAt: NOW + 3_600_000 });
    expect(shortStatus(completed, NOW)).toEqual({ dot: "go", text: `Last 1h ago ✓ · Next ${formatLocalTime(NOW + 3_600_000, NOW)}` });
    expect(shortStatus(flowAgent({ lastRun: { status: "failed", finishedAt: NOW - 120_000, trigger: "manual" } }), NOW)).toEqual({ dot: "hold", text: "Last 2m ago ✗ · Not scheduled" });
    expect(shortStatus(flowAgent({ lastRun: { status: "partial", finishedAt: NOW - day, trigger: "manual" }, state: "paused" }), NOW).text).toBe("Last 1d ago ~ · Paused");
    expect(shortStatus(flowAgent({ lastRun: { status: "failed", finishedAt: null, trigger: "manual" }, state: "draft" }), NOW).text).toBe("Last ✗ · Draft");
    expect(shortStatus(flowAgent({ lastRun: { status: "weird-state", finishedAt: NOW, trigger: "manual" } }), NOW).text).toBe("Last now weird state · Not scheduled");
    expect(shortStatus(flowAgent(), NOW, false, NOW + 3_600_000).text).toBe(`Never ran · Next ${formatLocalTime(NOW + 3_600_000, NOW)}`);
    expect(shortStatus(flowAgent({ state: "paused" }), NOW, false, NOW + 3_600_000).text).toBe("Never ran · Paused");
  });

  test("shows what is live instead, with no dot", () => {
    expect(shortStatus(flowAgent({ running: { runId: "r", status: "analyzing", trigger: "manual", startedAt: NOW - 65_000 } }), NOW)).toEqual({ dot: null, text: "Analyzing · 1m 05s" });
    expect(shortStatus(flowAgent(), NOW, true)).toEqual({ dot: null, text: "Waiting for answers" });
  });

  test("always fits the room of a 280px node, whatever the longest realistic values are", () => {
    for (const status of ["completed", "failed", "cancelled", "partial"]) {
      for (const next of [NOW + day, NOW + 3 * day, NOW + 40 * day]) {
        for (const age of [NOW - 59 * 60_000, NOW - 23 * 3_600_000, NOW - 364 * day]) {
          const text = shortStatus(flowAgent({ lastRun: { status, finishedAt: age, trigger: "schedule" }, nextRunAt: next }), NOW).text;
          expect(text.length, text).toBeLessThanOrEqual(room);
        }
      }
    }
  });
});

describe("views of the flow", () => {
  const flow = bigFlow();

  test("lists Everything, then each chain that is not archived, then each area", () => {
    expect(flowViews(flow).map((option) => option.label)).toEqual(["Everything", "Chain: Morning round", "Chain: Weekly wrap-up", "Area: Finance", "Area: Growth", "Area: Security"]);
    const archived = { ...flow, chains: [{ ...flow.chains[0]!, state: "archived" }, flow.chains[1]!] };
    expect(flowViews(archived).filter((option) => option.key.startsWith("chain:")).map((option) => option.key)).toEqual(["chain:c2"]);
    expect(flowViews(flowFixture()).map((option) => option.key)).toEqual([EVERYTHING]);
  });

  test("a choice that is gone falls back to Everything", () => {
    expect(resolveView(flow, "chain:c1")).toBe("chain:c1");
    expect(resolveView(flow, "chain:gone")).toBe(EVERYTHING);
    expect(resolveView(flow, "area:Nowhere")).toBe(EVERYTHING);
    expect(shownFlow(flow, "chain:gone")).toEqual({ flow, chain: null });
    expect(shownFlow(flow, EVERYTHING).flow).toBe(flow);
  });

  test("a chain view keeps its agents, the agents they consult, and the sources its agents read", () => {
    const shown = shownFlow({ ...flow, conversations: [talk("a10", "a2", "deferred"), talk("a8", "a0", "asking"), talk("a8", "a4", "asking")] }, "chain:c2");
    expect(shown.chain?.id).toBe("c2");
    expect(shown.flow.chains.map((chain) => chain.id)).toEqual(["c2"]);
    expect(shown.flow.agents.map((agent) => agent.id)).toEqual(["a2", "a3", "a4", "a5", "a10", "a11"]);
    const read = new Set(["a4", "a5", "a10", "a11"].flatMap((id) => flow.agents.find((agent) => agent.id === id)!.sources));
    expect(shown.flow.sources.map((source) => source.id).sort()).toEqual([...read].sort());
    expect(shown.flow.conversations).toEqual([talk("a10", "a2", "deferred")]);
  });

  test("an area view keeps the area's agents, the agents they talk to either way, and the area's sources", () => {
    const shown = shownFlow(flow, "area:Finance");
    expect(shown.chain).toBeNull();
    expect(shown.flow.agents.map((agent) => agent.id)).toEqual(["a0", "a1", "a4", "a8", "a11"]);
    const read = new Set(["a0", "a4", "a8"].flatMap((id) => flow.agents.find((agent) => agent.id === id)!.sources));
    expect(shown.flow.sources.map((source) => source.id).sort()).toEqual([...read].sort());
    expect(shown.flow.chains).toEqual([]);
  });

  test("an unknown consulted id and the area of an agent whose consulted agent is missing are ignored", () => {
    const odd = flowFixture({ agents: [flowAgent({ id: "x1", area: "Ops", consults: ["ghost"] })], chains: [flowChain({ id: "cx", stages: [{ agents: ["x1", "ghost"] }] })] });
    expect(shownFlow(odd, "area:Ops").flow.agents.map((agent) => agent.id)).toEqual(["x1"]);
    expect(shownFlow(odd, "chain:cx").flow.agents.map((agent) => agent.id)).toEqual(["x1"]);
  });
});

describe("the layout of a chain view", () => {
  const flow = bigFlow();
  const shown = shownFlow(flow, "chain:c1");
  const layout = layoutOf(shown.flow, "c1");

  test("draws the stages as numbered columns from left to right, in stage order", () => {
    const frames = layout.frames.filter((item) => item.kind === "stage");
    expect(frames.map((item) => item.label)).toEqual(["1", "2", "3"]);
    expect(frames.every((item, index) => index === 0 || frames[index - 1]!.x + frames[index - 1]!.w < item.x)).toBe(true);
    const stages = [["a0", "a1", "a2"], ["a3"], ["a8", "a9"]];
    stages.forEach((ids, index) => {
      const frame = frames[index]!;
      for (const id of ids) {
        const card = box(layout, agentBoxId(id));
        expect(card.x).toBeGreaterThanOrEqual(frame.x);
        expect(card.x + card.w).toBeLessThanOrEqual(frame.x + frame.w);
        expect(card.y).toBeGreaterThanOrEqual(frame.y);
        expect(card.y + card.h).toBeLessThanOrEqual(frame.y + frame.h);
      }
    });
    expect(box(layout, agentBoxId("a0")).y).toBeLessThan(box(layout, agentBoxId("a1")).y);
    expect(box(layout, agentBoxId("a1")).y).toBeLessThan(box(layout, agentBoxId("a2")).y);
  });

  test("has sources on the left and you on the right, with no chain lanes below", () => {
    const stage1 = layout.frames[0]!;
    const stage3 = layout.frames[2]!;
    for (const item of layout.boxes.filter((candidate) => candidate.kind === "source")) expect(item.x + item.w).toBeLessThan(stage1.x);
    expect(box(layout, YOU_BOX_ID).x).toBeGreaterThan(stage3.x + stage3.w);
    expect(layout.boxes.some((item) => item.kind === "chain" || item.kind === "chip")).toBe(false);
    expect(layout.headers.map((header) => header.label)).toEqual(["Sources", "You"]);
  });

  test("nothing overlaps: no two boxes, no two frames", () => {
    expect(pairs(layout.boxes).filter(([a, b]) => overlap(a, b)).map(([a, b]) => `${a.id} x ${b.id}`)).toEqual([]);
    expect(pairs(layout.frames).filter(([a, b]) => overlap(a, b)).map(([a, b]) => `${a.id} x ${b.id}`)).toEqual([]);
    for (const item of layout.boxes) {
      expect(item.x + item.w).toBeLessThanOrEqual(layout.width);
      expect(item.y + item.h).toBeLessThanOrEqual(layout.height);
    }
  });

  test("joins the stages with order arrows and routes a consult that skips a stage under the columns", () => {
    expect(layout.links.filter((item) => item.kind === "order").map((item) => item.id)).toEqual(["order:c1:1", "order:c1:2"]);
    const skip = layout.links.find((item) => item.id === `consults:${agentBoxId("a8")}>${agentBoxId("a0")}`)!;
    expect(skip.path).toMatch(/^M [\d.]+ [\d.]+ H [\d.-]+ V [\d.]+ H [\d.-]+ V [\d.]+ H [\d.]+$/);
    const adjacent = layout.links.find((item) => item.id === `consults:${agentBoxId("a9")}>${agentBoxId("a2")}`)!;
    expect(adjacent.path.startsWith("M ")).toBe(true);
    expect(layout.links.some((item) => item.kind === "reads")).toBe(true);
    expect(layout.links.filter((item) => item.kind === "raises").length).toBe(3);
  });

  test("a chain whose agents consult agents outside it shows them in their own column after the stages", () => {
    const other = shownFlow(flow, "chain:c2");
    const view = layoutOpsFlow(other.flow, "c2");
    const asked = box(view, agentBoxId("a2"));
    const lastStage = view.frames[view.frames.length - 1]!;
    expect(asked.x).toBeGreaterThan(lastStage.x + lastStage.w);
    expect(view.headers.map((header) => header.label)).toEqual(["Sources", "Asked for help", "You"]);
    expect(pairs(view.boxes).filter(([a, b]) => overlap(a, b))).toEqual([]);
    const back = view.links.find((item) => item.id === `consults:${agentBoxId("a10")}>${agentBoxId("a2")}`)!;
    expect(back.path.startsWith("M ")).toBe(true);
  });

  test("a stage whose agents are unknown still gets its column, and a chain id that does not exist gives the usual map", () => {
    const odd = flowFixture({ agents: [flowAgent({ id: "k1", name: "Known" })], chains: [flowChain({ id: "cx", stages: [{ agents: ["ghost"] }, { agents: ["k1"] }] })] });
    const view = layoutOpsFlow(odd, "cx");
    expect(view.frames.map((item) => item.label)).toEqual(["1", "2"]);
    expect(view.boxes.filter((item) => item.kind === "agent").map((item) => item.refId)).toEqual(["k1"]);
    expect(layoutOpsFlow(odd, "ghost")).toEqual(layoutOpsFlow(odd));
    expect(layoutOf(odd, null)).toBe(layoutOf(odd));
    expect(layoutOf(odd, "cx")).not.toBe(layoutOf(odd, "cx"));
  });

  test("a chain without any source or agent that is consulted still lays out", () => {
    const plain = flowFixture({ agents: [flowAgent({ id: "p1" })], chains: [flowChain({ id: "cp", stages: [{ agents: ["p1"] }] })] });
    const view = layoutOpsFlow(plain, "cp");
    expect(view.headers.map((header) => header.label)).toEqual(["You"]);
    expect(view.boxes.map((item) => item.id)).toEqual([agentBoxId("p1"), YOU_BOX_ID]);
  });
});

describe("the layout of an area view", () => {
  const shown = shownFlow(bigFlow(), "area:Finance");
  const layout = layoutOf(shown.flow);

  test("shows the area's agents, their sources and the agents they talk to, with nothing overlapping", () => {
    expect(layout.boxes.filter((item) => item.kind === "agent").map((item) => item.refId).sort()).toEqual(["a0", "a1", "a11", "a4", "a8"]);
    expect(layout.boxes.some((item) => item.id === sourceBoxId("s0"))).toBe(true);
    expect(layout.boxes.some((item) => item.kind === "chain" || item.kind === "chip")).toBe(false);
    expect(pairs(layout.boxes).filter(([a, b]) => overlap(a, b))).toEqual([]);
    expect(pairs(layout.frames).filter(([a, b]) => overlap(a, b))).toEqual([]);
  });

  test("keeps the conversation labels clear of the cards here too", () => {
    const links = talkLinks(layout, [talk("a8", "a0", "deferred"), talk("a8", "a1", "asking"), talk("a11", "a4", "deferred")]);
    for (const link of links) {
      const rect = { x: link.mx - link.w / 2, y: link.my - link.h / 2, w: link.w, h: link.h };
      expect(layout.boxes.filter((item) => overlap(grow(item, 12), rect))).toEqual([]);
    }
  });
});
