import { describe, expect, test } from "vitest";
import {
  AGENT_SIZE,
  AGENT_TALL_H,
  agentBoxId,
  chainBoxId,
  CHAIN_SIZE,
  CHIP_SIZE,
  curveBetween,
  EMPTY_LAYOUT,
  layoutOf,
  layoutOpsFlow,
  deferredCount,
  parseTalkId,
  talkId,
  neighbours,
  NO_AREA,
  sourceBoxId,
  talkLinks,
  wrapTitle,
  YOU_BOX_ID,
  type FlowBox,
  type FlowFrame,
  type FlowLayout,
} from "./operations-flow-layout";
import { bigFlow, flowAgent, flowChain, flowFixture, flowSource } from "./test-support/operations-flow-fixtures";

const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const pairs = <T>(items: readonly T[]): [T, T][] => items.flatMap((item, index) => items.slice(index + 1).map((other): [T, T] => [item, other]));

const box = (layout: FlowLayout, id: string): FlowBox => {
  const found = layout.boxes.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no box ${id}`);
  return found;
};

describe("layoutOpsFlow with 20 sources, 12 agents in 4 areas and 2 chains", () => {
  const layout = layoutOpsFlow(bigFlow());

  test("no two node boxes overlap", () => {
    expect(layout.boxes).toHaveLength(20 + 12 + 1 + 2 + 10);
    const clashes = pairs(layout.boxes).filter(([a, b]) => overlap(a, b));
    expect(clashes.map(([a, b]) => `${a.id} x ${b.id}`)).toEqual([]);
  });

  test("no two frames overlap and every chip sits inside its stage frame", () => {
    const frames = layout.frames;
    expect(pairs(frames).filter(([a, b]) => overlap(a, b)).map(([a, b]) => `${a.id} x ${b.id}`)).toEqual([]);
    for (const chip of layout.boxes.filter((item) => item.kind === "chip")) {
      const frame = frames.find((item) => item.id === `stage:${chip.chainId}:${chip.stage}`) as FlowFrame;
      expect(chip.x).toBeGreaterThanOrEqual(frame.x);
      expect(chip.x + chip.w).toBeLessThanOrEqual(frame.x + frame.w);
      expect(chip.y).toBeGreaterThanOrEqual(frame.y);
      expect(chip.y + chip.h).toBeLessThanOrEqual(frame.y + frame.h);
    }
  });

  test("every agent that asks nobody sits inside an area frame, and the frames do not touch other boxes", () => {
    const areaFrames = layout.frames.filter((item) => item.kind === "area");
    expect(areaFrames.map((item) => item.label)).toEqual(["Finance", "Growth", "Security", NO_AREA]);
    const aloneColumn = box(layout, agentBoxId("a0")).column;
    for (const item of layout.boxes.filter((candidate) => candidate.kind === "agent" && candidate.column === aloneColumn)) {
      const frame = areaFrames.find((candidate) => item.x >= candidate.x && item.x + item.w <= candidate.x + candidate.w && item.y >= candidate.y && item.y + item.h <= candidate.y + candidate.h);
      expect(frame).toBeDefined();
    }
    const others = layout.boxes.filter((item) => item.column !== aloneColumn);
    for (const frame of areaFrames) for (const other of others) expect(overlap(frame, other)).toBe(false);
  });

  test("columns run sources, agents that ask nobody, agents that ask others, then you, left to right", () => {
    const source = box(layout, sourceBoxId("s0"));
    const alone = box(layout, agentBoxId("a0"));
    const asker = box(layout, agentBoxId("a8"));
    const you = box(layout, YOU_BOX_ID);
    expect(source.x + source.w).toBeLessThan(alone.x);
    expect(alone.x + alone.w).toBeLessThan(asker.x);
    expect(asker.x + asker.w).toBeLessThan(you.x);
    expect(layout.headers.map((item) => item.label).slice(0, 4)).toEqual(["Sources", "Agents", "Agents that ask others", "You"]);
  });

  test("the chain lanes sit below the map and list their stages left to right", () => {
    const mainBottom = Math.max(...layout.boxes.filter((item) => item.kind !== "chain" && item.kind !== "chip").map((item) => item.y + item.h));
    const first = box(layout, chainBoxId("c1"));
    const second = box(layout, chainBoxId("c2"));
    expect(first.y).toBeGreaterThan(mainBottom);
    expect(second.y).toBeGreaterThan(first.y + first.h);
    expect(first.w).toBe(CHAIN_SIZE.w);
    const stages = layout.frames.filter((item) => item.chainId === "c1");
    expect(stages.map((item) => item.label)).toEqual(["1", "2", "3"]);
    expect(stages[0]!.x + stages[0]!.w).toBeLessThan(stages[1]!.x);
    const chips = layout.boxes.filter((item) => item.chainId === "c1" && item.kind === "chip");
    expect(chips.map((item) => [item.refId, item.stage])).toEqual([["a0", 0], ["a1", 0], ["a2", 0], ["a3", 1], ["a8", 2], ["a9", 2]]);
    expect(chips[0]!.w).toBe(CHIP_SIZE.w);
  });

  test("sources are single-line pills about 28px tall, so 20 of them stay shorter than the agents beside them", () => {
    const sources = layout.boxes.filter((item) => item.kind === "source");
    expect(new Set(sources.map((item) => item.h))).toEqual(new Set([28]));
    const bottom = Math.max(...sources.map((item) => item.y + item.h));
    const top = Math.min(...sources.map((item) => item.y));
    expect(bottom - top).toBe(20 * 28 + 19 * 8);
  });

  test("everything fits inside the reported size", () => {
    for (const item of [...layout.boxes, ...layout.frames]) {
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.y).toBeGreaterThanOrEqual(0);
      expect(item.x + item.w).toBeLessThanOrEqual(layout.width);
      expect(item.y + item.h).toBeLessThanOrEqual(layout.height);
    }
  });

  test("it draws reads, consults, raises and run-order links, each between boxes that exist", () => {
    expect([...new Set(layout.links.map((item) => item.kind))].sort()).toEqual(["consults", "order", "raises", "reads"]);
    const ids = new Set([...layout.boxes.map((item) => item.id), ...layout.frames.map((item) => item.id)]);
    for (const link of layout.links) {
      expect(ids.has(link.from)).toBe(true);
      expect(ids.has(link.to)).toBe(true);
      expect(link.path.startsWith("M ")).toBe(true);
    }
    expect(layout.links.filter((item) => item.kind === "reads")).toHaveLength(36);
    expect(layout.links.filter((item) => item.kind === "consults")).toHaveLength(8);
    expect(layout.links.filter((item) => item.kind === "raises")).toHaveLength(4);
    expect(layout.links.filter((item) => item.kind === "order")).toHaveLength(5);
  });

  test("it is deterministic", () => {
    expect(layoutOpsFlow(bigFlow())).toEqual(layout);
  });
});

describe("wrapTitle", () => {
  test("a title that fits stays on one line, up to about 32 characters", () => {
    expect(wrapTitle("Acessos e aquisição (observador)")).toEqual(["Acessos e aquisição (observador)"]);
    expect(wrapTitle("  Cost watcher ")).toEqual(["Cost watcher"]);
  });

  test("a longer title wraps at a space onto a second line instead of being cut", () => {
    expect(wrapTitle("Acessos e aquisição (observador) do portal")).toEqual(["Acessos e aquisição (observador)", "do portal"]);
  });

  test("a very long title is cut with an ellipsis on the second line only", () => {
    const lines = wrapTitle(`${"word ".repeat(30)}end`);
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith("…")).toBe(true);
    expect(lines.every((line) => line.length <= 32)).toBe(true);
  });

  test("a single long word is cut hard at the line width", () => {
    expect(wrapTitle("x".repeat(40))).toEqual(["x".repeat(32), "x".repeat(8)]);
  });
});

describe("agent heights, area frames and column tops", () => {
  const flow = flowFixture({
    agents: [
      flowAgent({ id: "a1", name: "Short one", area: "Finance", sources: ["s3", "s1"] }),
      flowAgent({ id: "a2", name: "A much longer agent name that has to wrap around", area: "Finance", sources: ["s2", "s3"] }),
      flowAgent({ id: "a3", name: "Asker", area: "Growth", consults: ["a1"] }),
    ],
    sources: [flowSource({ id: "s1", name: "B one" }), flowSource({ id: "s2", name: "C two" }), flowSource({ id: "s3", name: "A three" }), flowSource({ id: "s4", name: "D unused" })],
  });
  const layout = layoutOpsFlow(flow);
  const at = (id: string) => layout.boxes.find((item) => item.id === id)!;

  test("an agent is about 70px tall and a wrapped title makes it 86px", () => {
    expect(AGENT_SIZE.h).toBe(70);
    expect(at("agent:a1").h).toBe(70);
    expect(at("agent:a2").h).toBe(AGENT_TALL_H);
    expect(at("agent:a3").h).toBe(70);
  });

  test("agents in a column are 12px apart and the area frame has 8px padding", () => {
    const first = at("agent:a2");
    const second = at("agent:a1");
    expect(second.y - (first.y + first.h)).toBe(12);
    const frame = layout.frames.find((item) => item.label === "Finance")!;
    expect(first.x - frame.x).toBe(8);
    expect(frame.x + frame.w - (first.x + first.w)).toBe(8);
    expect(frame.y + frame.h - (second.y + second.h)).toBe(8);
  });

  test("the sources, the asking column and You start level with the first agent", () => {
    const top = at("agent:a2").y;
    expect(Math.min(...layout.boxes.filter((item) => item.kind === "source").map((item) => item.y))).toBe(top);
    expect(at("agent:a3").y).toBe(top);
    expect(at("you").y).toBe(top);
  });

  test("sources that feed the same agent sit together, those nobody reads come last", () => {
    expect(layout.boxes.filter((item) => item.kind === "source").map((item) => item.refId)).toEqual(["s2", "s3", "s1", "s4"]);
  });
});

describe("layoutOf", () => {
  test("lays a loaded flow out once and returns the same layout for the same object", () => {
    const flow = bigFlow();
    expect(layoutOf(flow)).toBe(layoutOf(flow));
    expect(layoutOf(flow)).toEqual(layoutOpsFlow(flow));
    expect(layoutOf(bigFlow())).not.toBe(layoutOf(flow));
  });
});

describe("column headers", () => {
  const layout = layoutOpsFlow(bigFlow());
  const columns = layout.headers.filter((item) => item.id !== "header:chains");

  test("there are 24px or more between the bottom of every column subtitle and the top of what starts the column, the frame label for areas", () => {
    expect(columns).toHaveLength(4);
    columns.forEach((header, index) => {
      const own = layout.boxes.filter((item) => item.column === index);
      const frames = layout.frames.filter((item) => item.kind === "area" && item.x - 8 <= header.x && header.x <= item.x + 8 + 8);
      const start = Math.min(...own.map((item) => item.y), ...frames.map((item) => item.y - 8));
      expect(start - (header.y + 36), header.id).toBeGreaterThanOrEqual(24);
    });
  });

  test("the first area frame starts below the header block with room for its label", () => {
    const frame = layout.frames.find((item) => item.kind === "area")!;
    expect(frame.y - 8 - (columns[0]!.y + 36)).toBe(24);
    for (const item of layout.boxes.filter((box) => box.kind !== "chain" && box.kind !== "chip")) expect(item.y).toBeGreaterThanOrEqual(frame.y);
  });
});

const segmentsOf = (path: string): [number, number, number, number][] => {
  const tokens = path.match(/[MHVC]|-?\d+(?:\.\d+)?/g) ?? [];
  const segments: [number, number, number, number][] = [];
  let x = 0;
  let y = 0;
  let at = 0;
  const num = () => Number(tokens[at++]);
  while (at < tokens.length) {
    const command = tokens[at++];
    if (command === "M") {
      x = num();
      y = num();
    } else if (command === "H") {
      const nx = num();
      segments.push([x, y, nx, y]);
      x = nx;
    } else if (command === "V") {
      const ny = num();
      segments.push([x, y, x, ny]);
      y = ny;
    } else {
      const [x1, y1, x2, y2, x3, y3] = [num(), num(), num(), num(), num(), num()];
      let px = x;
      let py = y;
      for (let step = 1; step <= 40; step += 1) {
        const t = step / 40;
        const u = 1 - t;
        const nx = u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const ny = u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        segments.push([px, py, nx, ny]);
        px = nx;
        py = ny;
      }
      x = x3;
      y = y3;
    }
  }
  return segments;
};

const crosses = (segment: [number, number, number, number], rect: { x: number; y: number; w: number; h: number }, shrink = 1): boolean => {
  const left = rect.x + shrink;
  const right = rect.x + rect.w - shrink;
  const top = rect.y + shrink;
  const bottom = rect.y + rect.h - shrink;
  const [x1, y1, x2, y2] = segment;
  for (let step = 0; step <= 20; step += 1) {
    const t = step / 20;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    if (x > left && x < right && y > top && y < bottom) return true;
  }
  return false;
};

describe("edges stay out of the cards they do not connect", () => {
  const layout = layoutOpsFlow(bigFlow());

  test("no reads or raises edge passes through an agent card it does not connect", () => {
    const agents = layout.boxes.filter((item) => item.kind === "agent");
    const checked = layout.links.filter((item) => item.kind === "reads" || item.kind === "raises");
    expect(checked.length).toBeGreaterThan(30);
    for (const link of checked) {
      const others = agents.filter((item) => item.id !== link.from && item.id !== link.to);
      for (const segment of segmentsOf(link.path)) for (const card of others) expect(crosses(segment, card), `${link.id} through ${card.id}`).toBe(false);
    }
  });

  test("an edge that skips a column goes around under it and never behind an area frame or a card of the skipped column", () => {
    const frames = layout.frames.filter((item) => item.kind === "area");
    const detours = layout.links.filter((item) => item.path.includes(" H ") && item.path.includes(" V "));
    expect(detours.length).toBeGreaterThan(0);
    for (const link of detours) {
      expect(["reads", "raises"]).toContain(link.kind);
      const ends = layout.boxes.filter((item) => item.id === link.from || item.id === link.to);
      const foreign = frames.filter((frame) => !ends.some((end) => end.x >= frame.x && end.x + end.w <= frame.x + frame.w && end.y >= frame.y && end.y + end.h <= frame.y + frame.h));
      for (const segment of segmentsOf(link.path)) for (const frame of foreign) expect(crosses(segment, frame), `${link.id} through frame ${frame.label}`).toBe(false);
    }
  });

  test("the detours fit inside the reported height", () => {
    const lowest = Math.max(...segmentsOf(layout.links.filter((item) => item.path.includes(" V "))[0]!.path).map((segment) => Math.max(segment[1], segment[3])));
    expect(lowest).toBeLessThan(layout.height);
  });

  test("with no skipped column the edges stay curves", () => {
    const flat = layoutOpsFlow(flowFixture({ agents: [flowAgent({ id: "a1", sources: ["s1"] })], sources: [flowSource()] }));
    expect(flat.links.find((item) => item.kind === "reads")!.path).toMatch(/^M [\d.]+ [\d.]+ C /);
  });
});

describe("layoutOpsFlow edge cases", () => {
  test("no agents means an empty layout, even with sources and chains", () => {
    expect(layoutOpsFlow(flowFixture({ sources: [flowSource()], chains: [flowChain()] }))).toBe(EMPTY_LAYOUT);
  });

  test("a single agent still has the You column and leaves out the columns with nobody in them", () => {
    const layout = layoutOpsFlow(flowFixture({ agents: [flowAgent()] }));
    expect(layout.boxes.map((item) => item.id)).toEqual(["agent:a1", "you"]);
    expect(layout.headers.map((item) => item.label)).toEqual(["Agents", "You"]);
    expect(layout.links).toEqual([]);
  });

  test("agents with a blank area go under No area, after the named ones", () => {
    const layout = layoutOpsFlow(flowFixture({ agents: [flowAgent({ id: "a1", name: "B", area: "  " }), flowAgent({ id: "a2", name: "A", area: "Zeta" }), flowAgent({ id: "a3", name: "C", area: null })] }));
    expect(layout.frames.map((item) => item.label)).toEqual(["Zeta", NO_AREA]);
    expect(layout.boxes.filter((item) => item.kind === "agent").map((item) => item.refId)).toEqual(["a2", "a1", "a3"]);
  });

  test("agents sort by area then name then id", () => {
    const layout = layoutOpsFlow(flowFixture({ agents: [flowAgent({ id: "b", name: "Same", area: "X" }), flowAgent({ id: "a", name: "Same", area: "X" })] }));
    expect(layout.boxes.filter((item) => item.kind === "agent").map((item) => item.refId)).toEqual(["a", "b"]);
  });

  test("a consult to an unknown agent or to itself does not make an agent an asker", () => {
    const layout = layoutOpsFlow(flowFixture({ agents: [flowAgent({ id: "a1", consults: ["gone", "a1"] })] }));
    expect(layout.links).toEqual([]);
    expect(layout.headers.map((item) => item.label)).toEqual(["Agents", "You"]);
  });

  test("sources are ordered by the agents that read them, with unused ones last", () => {
    const layout = layoutOpsFlow(
      flowFixture({
        agents: [flowAgent({ id: "a1", name: "A", sources: ["s2", "gone"] }), flowAgent({ id: "a2", name: "B", sources: ["s1", "s2"] })],
        sources: [flowSource({ id: "s0", name: "Unused" }), flowSource({ id: "s1", name: "One" }), flowSource({ id: "s2", name: "Two" }), flowSource({ id: "s3", name: "Another unused" })],
      }),
    );
    expect(layout.boxes.filter((item) => item.kind === "source").map((item) => item.refId)).toEqual(["s2", "s1", "s3", "s0"]);
  });

  test("sources read by agents at equal positions fall back to name then id", () => {
    const layout = layoutOpsFlow(flowFixture({ agents: [flowAgent({ sources: ["s1", "s2", "s3"] })], sources: [flowSource({ id: "s2", name: "Same" }), flowSource({ id: "s1", name: "Same" }), flowSource({ id: "s3", name: "Alpha" })] }));
    expect(layout.boxes.filter((item) => item.kind === "source").map((item) => item.refId)).toEqual(["s3", "s1", "s2"]);
  });

  test("a chain that names an agent the map no longer has still gets a chip, and a chain with no stages only a header", () => {
    const layout = layoutOpsFlow(flowFixture({ agents: [flowAgent()], chains: [flowChain({ id: "c1", stages: [{ agents: ["gone"] }] }), flowChain({ id: "c2", stages: [] })] }));
    expect(layout.boxes.filter((item) => item.kind === "chip").map((item) => item.refId)).toEqual(["gone"]);
    expect(layout.boxes.filter((item) => item.kind === "chain")).toHaveLength(2);
    expect(layout.frames.filter((item) => item.chainId === "c2")).toEqual([]);
  });
});

describe("curveBetween", () => {
  const a = { x: 0, y: 0, w: 100, h: 40 };

  test("forward, backward and same-column links start and end on the right sides", () => {
    expect(curveBetween(a, { x: 300, y: 100, w: 100, h: 40 }).d).toBe("M 100 20 C 200 20, 200 120, 300 120");
    expect(curveBetween({ x: 300, y: 100, w: 100, h: 40 }, a).d).toBe("M 300 120 C 200 120, 200 20, 100 20");
    const loop = curveBetween(a, { x: 0, y: 200, w: 100, h: 40 });
    expect(loop.d).toBe("M 0 20 C -60 20, -60 220, 0 220");
    expect(loop.mx).toBeLessThan(0);
    expect(loop.my).toBe(120);
  });

  test("the label point of a forward link is its middle", () => {
    const curve = curveBetween(a, { x: 300, y: 100, w: 100, h: 40 });
    expect([curve.mx, curve.my]).toEqual([200, 70]);
  });
});

describe("talkLinks", () => {
  const layout = layoutOpsFlow(flowFixture({ agents: [flowAgent({ id: "a1", name: "A" }), flowAgent({ id: "a2", name: "B", consults: ["a1"] }), flowAgent({ id: "a3", name: "C", consults: ["a1"] })] }));

  test("folds the conversations of one pair into one link, answering beating asking", () => {
    const links = talkLinks(layout, [
      { from: "a2", to: "a1", kind: "asking", since: 1 },
      { from: "a2", to: "a1", kind: "answering", since: 2 },
      { from: "a2", to: "a1", kind: "deferred", since: 3 },
      { from: "a2", to: "a1", kind: "deferred", since: 4 },
    ]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ id: "talk:a2>a1", live: "answering", deferred: 2 });
    expect(links[0]!.path.startsWith("M ")).toBe(true);
  });

  test("entries of one pair that each carry the pair's count are not added up", () => {
    const entry = (id: string) => ({ from: "a2", to: "a1", kind: "deferred" as const, since: 1, count: 2, items: [{ id, question: "q", createdAt: 1 }] });
    expect(talkLinks(layout, [entry("q1"), entry("q2")])[0]!.deferred).toBe(2);
    expect(deferredCount([])).toBe(0);
    expect(deferredCount([{ from: "a2", to: "a1", kind: "asking", since: 1 }])).toBe(0);
    expect(deferredCount([{ from: "a2", to: "a1", kind: "deferred", since: 1 }, { from: "a2", to: "a1", kind: "deferred", since: 2 }])).toBe(2);
  });

  test("a deferred entry that carries a count stands for that many questions, and the pill keeps its size", () => {
    const plain = talkLinks(layout, [{ from: "a2", to: "a1", kind: "deferred", since: 1 }])[0]!;
    const counted = talkLinks(layout, [{ from: "a2", to: "a1", kind: "deferred", since: 1, count: 4, items: [{ id: "q", question: "q", createdAt: 1 }] }])[0]!;
    expect(counted.deferred).toBe(4);
    expect(counted.lines[0]).toBe("4 questions");
    expect(plain.deferred).toBe(1);
    expect(plain.h).toBe(counted.h);
  });

  test("a talk id round-trips and anything else is not one", () => {
    expect(talkId("a2", "a1")).toBe("talk:a2>a1");
    expect(parseTalkId("talk:a2>a1")).toEqual({ from: "a2", to: "a1" });
    expect(parseTalkId("agent:a1")).toBeNull();
    expect(parseTalkId("talk:a2")).toBeNull();
    expect(parseTalkId("talk:>a1")).toBeNull();
    expect(parseTalkId("talk:a2>")).toBeNull();
  });

  test("asking alone, deferred alone, and conversations with agents the map lacks or with themselves", () => {
    const links = talkLinks(layout, [
      { from: "a3", to: "a1", kind: "asking", since: 1 },
      { from: "a2", to: "a1", kind: "deferred", since: 2 },
      { from: "a2", to: "gone", kind: "asking", since: 3 },
      { from: "a2", to: "a2", kind: "asking", since: 4 },
    ]);
    expect(links.map((item) => [item.id, item.live, item.deferred])).toEqual([
      ["talk:a3>a1", "asking", 0],
      ["talk:a2>a1", null, 1],
    ]);
  });

  test("two conversations between the same pair get their labels apart", () => {
    const links = talkLinks(layout, [
      { from: "a2", to: "a1", kind: "asking", since: 1 },
      { from: "a1", to: "a2", kind: "answering", since: 2 },
    ]);
    const asking = links.find((item) => item.id === "talk:a2>a1")!;
    const answering = links.find((item) => item.id === "talk:a1>a2")!;
    const a = { x: asking.mx - asking.w / 2, y: asking.my - asking.h / 2, w: asking.w, h: asking.h };
    const b = { x: answering.mx - answering.w / 2, y: answering.my - answering.h / 2, w: answering.w, h: answering.h };
    expect(overlap({ x: a.x - 12, y: a.y - 12, w: a.w + 24, h: a.h + 24 }, b)).toBe(false);
  });

  test("a label is as wide as its longest line and a line taller for each thing it says", () => {
    const [both] = talkLinks(layout, [{ from: "a2", to: "a1", kind: "answering", since: 1 }, { from: "a2", to: "a1", kind: "deferred", since: 2 }]);
    expect(both!.lines).toEqual(["answering now", "1 question", "for next run"]);
    expect(both!.w).toBe(Math.ceil("answering now".length * 7.2 + 16));
    expect(both!.h).toBe(50);
    const [one] = talkLinks(layout, [{ from: "a2", to: "a1", kind: "asking", since: 1 }]);
    expect(one!.h).toBe(22);
  });

  test("no conversations, no links", () => {
    expect(talkLinks(layout, [])).toEqual([]);
  });
});

describe("neighbours", () => {
  const layout = layoutOpsFlow(
    flowFixture({
      agents: [flowAgent({ id: "a1", name: "A", sources: ["s1"] }), flowAgent({ id: "a2", name: "B", consults: ["a1"], sources: ["s2"] }), flowAgent({ id: "a3", name: "C", sources: ["s2"] })],
      sources: [flowSource({ id: "s1" }), flowSource({ id: "s2", name: "Other" })],
      chains: [flowChain({ id: "c1", stages: [{ agents: ["a1"] }, { agents: ["a2"] }] }), flowChain({ id: "c2", name: "Other chain", stages: [{ agents: ["a3"] }] })],
    }),
  );

  test("an agent lights its sources, the agents it asks or is asked by, and its chain rows", () => {
    const lit = neighbours(layout, agentBoxId("a1"));
    expect(lit.has("source:s1")).toBe(true);
    expect(lit.has("agent:a2")).toBe(true);
    expect(lit.has("source:s2")).toBe(false);
    expect(lit.has("agent:a3")).toBe(false);
    expect(lit.has(chainBoxId("c1"))).toBe(true);
    expect(lit.has("chip:c1:0:a1")).toBe(true);
    expect(lit.has("chip:c1:1:a2")).toBe(true);
    expect(lit.has(chainBoxId("c2"))).toBe(false);
  });

  test("a source lights the agents that read it", () => {
    const lit = neighbours(layout, sourceBoxId("s2"));
    expect([...lit].filter((id) => id.startsWith("agent:")).sort()).toEqual(["agent:a2", "agent:a3"]);
  });

  test("a chain lights its own chips and the agents in them", () => {
    const lit = neighbours(layout, chainBoxId("c2"));
    expect(lit.has("chip:c2:0:a3")).toBe(true);
    expect(lit.has("chip:c1:0:a1")).toBe(false);
  });
});
