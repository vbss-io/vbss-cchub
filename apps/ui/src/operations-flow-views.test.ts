import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { agentBoxId, layoutOf, layoutOpsFlow, sourceBoxId, talkLinks, TALK_GUTTER, YOU_BOX_ID, type FlowBox, type FlowLayout } from "./operations-flow-layout";
import { EVERYTHING, flowViews, resolveView, shortStatus, shownFlow, talkLines, talkTitle } from "./operations-flow-model";
import type { OpsFlowConversation } from "./operations-types";
import { NOW } from "./test-support/operations-fixtures";
import { bigFlow, flowAgent, flowChain, flowFixture } from "./test-support/operations-flow-fixtures";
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
    expect(links.find((link) => link.id === "talk:a9>a1")?.lines).toEqual(["2 questions for next run"]);
    expect(links.find((link) => link.id === "talk:a9>a2")?.lines).toEqual(["answering now", "1 question for next run"]);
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

  test("the gutter before the agents that ask others is wide enough for the widest label", () => {
    const asker = box(layout, agentBoxId("a8"));
    const answered = box(layout, agentBoxId("a0"));
    expect(asker.x - (answered.x + answered.w)).toBe(TALK_GUTTER);
    expect(TALK_GUTTER).toBeGreaterThanOrEqual(Math.ceil("3 questions for next run".length * 7.2 + 16) + 24);
  });

  test("labels walk along their own line first, starting from the asked agent's side", () => {
    const [near] = talkLinks(layout, [talk("a8", "a0", "asking")]);
    const asked = box(layout, agentBoxId("a0"));
    const asker = box(layout, agentBoxId("a8"));
    expect(near!.mx).toBeGreaterThan(asked.x + asked.w);
    expect(near!.mx).toBeLessThan(asker.x);
    expect(near!.my).toBeGreaterThan(Math.min(asked.y, asker.y) - 1);
    expect(near!.my).toBeLessThan(Math.max(asked.y + asked.h, asker.y + asker.h) + 1);
  });

  test("when the line has no free spot the label goes to the middle of the gutter at the line's height", () => {
    const crowded = flowFixture({
      agents: [
        flowAgent({ id: "t0", name: "Asked", area: null }),
        flowAgent({ id: "t1", name: "Asker one", area: null, consults: ["t0"] }),
        flowAgent({ id: "t2", name: "Asker two", area: null, consults: ["t0"] }),
        flowAgent({ id: "t3", name: "Asker three", area: null, consults: ["t0"] }),
      ],
    });
    const tight = layoutOpsFlow(crowded);
    const many = talkLinks(tight, [talk("t1", "t0", "deferred"), talk("t2", "t0", "deferred"), talk("t3", "t0", "deferred")]);
    const rects = many.map((link) => ({ x: link.mx - link.w / 2, y: link.my - link.h / 2, w: link.w, h: link.h }));
    expect(pairs(rects).filter(([a, b]) => overlap(grow(a, 12), b))).toEqual([]);
    for (const rect of rects) expect(tight.boxes.filter((item) => overlap(grow(item, 12), rect))).toEqual([]);
  });

  test("labels that cannot be placed anywhere still come back, at the middle of the line", () => {
    const walled = flowFixture({ agents: [flowAgent({ id: "w0", name: "Asked", area: null }), flowAgent({ id: "w1", name: "Asker", area: null, consults: ["w0"] })] });
    const base = layoutOpsFlow(walled);
    const blocker: FlowBox = { id: "blocker", kind: "source", refId: "x", x: -5000, y: -5000, w: 20000, h: 20000, column: null, chainId: null, stage: null };
    const [only] = talkLinks({ ...base, boxes: [...base.boxes, blocker], height: 30 }, [talk("w1", "w0", "asking")]);
    expect(only).toBeDefined();
    expect(Number.isFinite(only!.mx)).toBe(true);
  });

  test("a label for agents in the same column goes to the gutter on their left", () => {
    const loop = flowFixture({
      agents: [
        flowAgent({ id: "l0", name: "Plain", area: null }),
        flowAgent({ id: "l1", name: "Asker one", area: null, consults: ["l0"] }),
        flowAgent({ id: "l2", name: "Asker two", area: null, consults: ["l1"] }),
      ],
    });
    const layoutLoop = layoutOpsFlow(loop);
    const [link] = talkLinks(layoutLoop, [talk("l2", "l1", "asking")]);
    const asker = box(layoutLoop, agentBoxId("l2"));
    expect(link!.mx + link!.w / 2).toBeLessThanOrEqual(asker.x);
    expect(layoutLoop.boxes.filter((item) => overlap(grow(item, 12), { x: link!.mx - link!.w / 2, y: link!.my - link!.h / 2, w: link!.w, h: link!.h }))).toEqual([]);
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
