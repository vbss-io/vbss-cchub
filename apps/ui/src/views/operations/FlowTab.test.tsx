import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import type { OperationsState } from "../../operations-hooks";
import type { OpsFlow } from "../../operations-types";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { bigFlow, chainRunFixture, flowAgent, flowChain, flowFixture, flowSource } from "../../test-support/operations-flow-fixtures";
import { layoutOpsFlow } from "../../operations-flow-layout";
import { FLOW_TEXT_PX, startViewFor } from "./FlowMap";
import { canvasHeight, FlowTab } from "./FlowTab";

const api = vi.hoisted(() => ({
  fetchOpsFlow: vi.fn<() => Promise<unknown>>(),
  runOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  runOpsChain: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsFlow.mockResolvedValue(flowFixture());
  api.runOpsAgent.mockResolvedValue({ queued: false, run: { status: "analyzing" } });
  api.runOpsChain.mockResolvedValue({});
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

const small = (): OpsFlow =>
  flowFixture({
    agents: [
      flowAgent({ id: "a1", name: "Cost watcher", sources: ["s1"], schedule: { kind: "daily", time: "09:00" }, nextRunAt: NOW + 3_600_000, memoryNotes: 2, lastRun: { status: "completed", finishedAt: NOW - 3_600_000, trigger: "schedule" } }),
      flowAgent({ id: "a2", name: "Release helper", area: "Engineering", level: "hub-actions", consults: ["a1"], sources: ["s1", "s2"] }),
    ],
    sources: [flowSource({ id: "s1", name: "Billing server" }), flowSource({ id: "s2", name: "Repo folder", kind: "path", mode: "investigation", state: "degraded" })],
    chains: [flowChain({ id: "c1", name: "Weekly review", stages: [{ agents: ["a1"] }, { agents: ["a2"] }], nextRunAt: NOW + 7_200_000 })],
    attention: { openDecisions: 3, criticalAlerts: 0, pendingProposals: 1 },
  });

const noActions = { onOpenAgent: vi.fn(), onOpenSources: vi.fn(), onOpenNeeds: vi.fn(), onOpenChain: vi.fn() };

function Host({ state, actions = noActions, onOpenSetup = vi.fn() }: { state: OperationsState; actions?: typeof noActions; onOpenSetup?: () => void }) {
  const [view, setView] = useState("all");
  return <FlowTab state={state} actions={actions} onOpenSetup={onOpenSetup} view={view} onViewChange={setView} />;
}

const setup = (state: OperationsState = operationsState({ version: 1 })) => {
  const actions = { onOpenAgent: vi.fn(), onOpenSources: vi.fn(), onOpenNeeds: vi.fn(), onOpenChain: vi.fn() };
  const onOpenSetup = vi.fn();
  const rendered = render(<Host state={state} actions={actions} onOpenSetup={onOpenSetup} />);
  return { ...actions, onOpenSetup, ...rendered };
};

const map = () => screen.findByRole("group", { name: "Map of your agents, sources and chains" });

const node = (name: RegExp | string) => screen.getByRole("button", { name });

test("while the map loads it says so, and an older hub gets a plain message", async () => {
  api.fetchOpsFlow.mockResolvedValue(null);
  setup();
  expect(screen.getByText("Loading the flow...")).toBeTruthy();
  expect(await screen.findByText(/not available in this version of CC Hub/)).toBeTruthy();
});

test("a failed first load shows the error", async () => {
  api.fetchOpsFlow.mockRejectedValue(new HubRequestError("The hub fell over", 500, null));
  setup();
  expect(await screen.findByRole("alert")).toBeTruthy();
});

test("with no agents it explains what the map shows and links to Setup", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ sources: [flowSource()] }));
  const { onOpenSetup } = setup();
  expect(await screen.findByText(/No agents yet/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Go to Setup" }));
  expect(onOpenSetup).toHaveBeenCalledTimes(1);
});

test("the map shows the columns, the agents with their facts and the chain lane", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  const svg = await map();
  const text = within(svg as unknown as HTMLElement);
  for (const label of ["Sources", "Agents", "Agents that ask others", "You", "Run order", "Stage 1", "Stage 2"]) expect(text.getAllByText(label).length).toBeGreaterThan(0);
  expect(text.getByText("Finance · Active · reads only")).toBeTruthy();
  expect(text.getByText("Engineering · Active · can act")).toBeTruthy();
  expect(text.getByText("Last 1h ago \u2713 \u00b7 Next Today 13:00")).toBeTruthy();
  expect(text.getByText("Never ran \u00b7 Next Today 14:00")).toBeTruthy();
  expect(node(/^Cost watcher\..*2 notes remembered\.$/)).toBeTruthy();
  expect(node("Repo folder. Folder · Investigation · Needs attention")).toBeTruthy();
  expect(text.getByText("3 decisions to make")).toBeTruthy();
  expect(text.getByText("Next: Today 14:00")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("2 agents, 2 sources, 1 chain. Nothing running right now.");
});

test("a running agent shows its status and elapsed time, a queued one says queued, and a conversation shows on the line", async () => {
  api.fetchOpsFlow.mockResolvedValue(
    flowFixture({
      ...small(),
      agents: small().agents.map((agent) => (agent.id === "a1" ? { ...agent, running: { runId: "r1", status: "analyzing" as const, trigger: "request", startedAt: NOW - 130_000 } } : { ...agent, running: { runId: "r2", status: "waiting" as const, trigger: "schedule", startedAt: NOW } })),
      conversations: [
        { from: "a2", to: "a1", kind: "answering", since: NOW },
        { from: "a2", to: "a1", kind: "deferred", since: NOW },
        { from: "a2", to: "a1", kind: "deferred", since: NOW },
      ],
    }),
  );
  setup();
  await map();
  expect(screen.getByText("Analyzing · 2m 10s")).toBeTruthy();
  expect(screen.getByText("Queued, waiting its turn")).toBeTruthy();
  expect(screen.getByText("answering now")).toBeTruthy();
  expect(screen.getByText("2 questions")).toBeTruthy();
  expect(screen.getByText("for next run")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("1 agent is analyzing, 1 queued");
  expect(screen.getByText("Updating live")).toBeTruthy();
});

test("asking and a lone waiting question get their own labels", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), conversations: [{ from: "a2", to: "a1", kind: "asking", since: NOW }] }));
  const first = setup();
  expect(await screen.findByText("asking now")).toBeTruthy();
  first.unmount();
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), conversations: [{ from: "a2", to: "a1", kind: "deferred", since: NOW }] }));
  setup();
  expect(await screen.findByText("1 question")).toBeTruthy();
  expect(screen.getByText("for next run")).toBeTruthy();
});

test("a running chain shows the current stage and the status of each step", async () => {
  const run = chainRunFixture({ stage: 1, steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "completed", note: null }, { stage: 1, agentId: "a2", runId: "r2", status: "running", note: null }] });
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), chains: [flowChain({ id: "c1", name: "Weekly review", stages: [{ agents: ["a1"] }, { agents: ["a2"] }], activeRun: run })] }));
  setup();
  await map();
  expect(screen.getByText("Running · Stage 2 of 2")).toBeTruthy();
  expect(screen.getByText("Done")).toBeTruthy();
  expect(screen.getByText("Running")).toBeTruthy();
  expect(node("Release helper, stage 2 of Weekly review, running")).toBeTruthy();
});

test("a chain step that is still running while its agent waits for answers is labelled so, not idle", async () => {
  const user = userEvent.setup();
  const run = chainRunFixture({ stage: 0, steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "running", note: null }, { stage: 1, agentId: "a2", runId: null, status: "pending", note: null }] });
  api.fetchOpsFlow.mockResolvedValue(
    flowFixture({
      ...small(),
      agents: small().agents.map((agent) => (agent.id === "a1" ? { ...agent, lastRun: { status: "completed", finishedAt: NOW - 60_000, trigger: "chain" } } : agent)),
      chains: [flowChain({ id: "c1", name: "Weekly review", stages: [{ agents: ["a1"] }, { agents: ["a2"] }], activeRun: run })],
      conversations: [{ from: "a1", to: "a2", kind: "asking", since: NOW }],
    }),
  );
  setup();
  const svg = await map();
  expect(within(svg as unknown as HTMLElement).getAllByText("Waiting for answers")).toHaveLength(2);
  expect(node("Cost watcher, stage 1 of Weekly review, waiting for answers")).toBeTruthy();
  expect(svg.querySelector(".ops-flow__node--chip.ops-flow__node--analyzing")).toBeNull();
  await user.click(node(/^Cost watcher\./));
  const panel = within(screen.getByRole("complementary", { name: "Agent details" }));
  expect(panel.getByText("Waiting for answers")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Clear selection" }));
  await user.click(node(/^Chain Weekly review/));
  expect(within(screen.getByRole("complementary", { name: "Chain details" })).getByText("Waiting for answers")).toBeTruthy();
});

test("a step that keeps running with no question outstanding still says Running", async () => {
  const run = chainRunFixture({ stage: 0, steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "running", note: null }] });
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), chains: [flowChain({ id: "c1", name: "Weekly review", stages: [{ agents: ["a1"] }], activeRun: run })] }));
  setup();
  await map();
  expect(node("Cost watcher, stage 1 of Weekly review, running")).toBeTruthy();
  expect(screen.queryByText("Waiting for answers")).toBeNull();
});

test("a step with a note shows it, and a chip of an unknown agent does nothing", async () => {
  const run = chainRunFixture({ steps: [{ stage: 0, agentId: "a1", runId: null, status: "skipped", note: "paused" }] });
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), chains: [flowChain({ id: "c1", stages: [{ agents: ["a1", "gone"] }], activeRun: run })] }));
  const user = userEvent.setup();
  setup();
  await map();
  expect(screen.getByText("Skipped · paused")).toBeTruthy();
  await user.click(node(/^Unknown agent, stage 1/));
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("an agent in more than three chains shows how many more", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), chains: ["c1", "c2", "c3", "c4", "c5"].map((id) => flowChain({ id, name: `Chain ${id}`, stages: [{ agents: ["a1"] }] })) }));
  setup();
  await map();
  expect(screen.getByText("+2")).toBeTruthy();
});

test("two agents that ask each other are both drawn and linked", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ agents: [flowAgent({ id: "a1", name: "One", consults: ["a2"] }), flowAgent({ id: "a2", name: "Two", consults: ["a1"] })], conversations: [{ from: "a1", to: "a2", kind: "asking", since: NOW }] }));
  setup();
  const svg = await map();
  expect(svg.querySelectorAll(".ops-flow__link--consults")).toHaveLength(2);
  expect(screen.getByText("asking now")).toBeTruthy();
});

test("clicking an agent opens its details with the buttons, and Run now starts a run", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  const view = setup();
  await map();
  await user.click(node(/^Release helper\./));
  const panel = within(screen.getByRole("complementary", { name: "Agent details" }));
  expect(panel.getByRole("heading", { name: "Release helper" })).toBeTruthy();
  expect(panel.getByText("Engineering")).toBeTruthy();
  expect(panel.getByText("Can act in the Hub")).toBeTruthy();
  expect(panel.getAllByText("Billing server").length).toBeGreaterThan(0);
  expect(panel.getByText("Repo folder")).toBeTruthy();
  expect(panel.getByText("Cost watcher")).toBeTruthy();
  expect(panel.getByText("Weekly review, stage 2")).toBeTruthy();
  expect(panel.getByText("Next: Today 14:00 (chain)")).toBeTruthy();
  expect(panel.getByText("Has not run yet")).toBeTruthy();
  await user.click(panel.getByRole("button", { name: "Open agent" }));
  expect(view.onOpenAgent).toHaveBeenCalledWith("a2");
  await user.click(panel.getByRole("button", { name: "Open decisions" }));
  expect(view.onOpenNeeds).toHaveBeenCalledTimes(1);
  await user.click(panel.getByRole("button", { name: "Run now" }));
  expect(api.runOpsAgent).toHaveBeenCalledWith("a2");
  expect(await panel.findByText("Started.")).toBeTruthy();
  await waitFor(() => expect(api.fetchOpsFlow.mock.calls.length).toBeGreaterThan(1));
});

test("a run that is queued says so, and a run that fails shows the error", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  api.runOpsAgent.mockResolvedValueOnce({ queued: true, run: { status: "waiting" } });
  setup();
  await map();
  await user.click(node(/^Cost watcher\./));
  await user.click(screen.getByRole("button", { name: "Run now" }));
  expect(await screen.findByText("Queued behind another run. It starts when the hub is free.")).toBeTruthy();
  api.runOpsAgent.mockRejectedValueOnce(new HubRequestError("Operations is paused", 409, null));
  await user.click(screen.getByRole("button", { name: "Run now" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
});

test("an agent that is running cannot be started again from the map", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ agents: [flowAgent({ running: { runId: "r1", status: "analyzing", trigger: "manual", startedAt: NOW - 1000 }, consults: [] })] }));
  setup();
  await map();
  await user.click(node(/^Cost watcher\./));
  expect((screen.getByRole("button", { name: "Run now" }) as HTMLButtonElement).disabled).toBe(true);
});

test("the agent panel lists who it asks, who asks it and what is being said right now", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(
    flowFixture({
      ...small(),
      conversations: [
        { from: "a2", to: "a1", kind: "asking", since: NOW },
        { from: "a1", to: "a2", kind: "answering", since: NOW },
        { from: "a2", to: "a1", kind: "deferred", since: NOW },
        { from: "a1", to: "a2", kind: "deferred", since: NOW },
        { from: "a1", to: "a2", kind: "asking", since: NOW },
        { from: "a2", to: "a1", kind: "answering", since: NOW },
      ],
    }),
  );
  setup();
  await map();
  await user.click(node(/^Cost watcher\./));
  const panel = within(screen.getByRole("complementary", { name: "Agent details" }));
  expect(panel.getByText("Release helper")).toBeTruthy();
  expect(panel.getByText("Being asked by Release helper")).toBeTruthy();
  expect(panel.getByText("Answering Release helper")).toBeTruthy();
  expect(panel.getByText("Has a question waiting from Release helper")).toBeTruthy();
  expect(panel.getByText("Asking Release helper")).toBeTruthy();
  expect(panel.getByText("Left a question for Release helper")).toBeTruthy();
  expect(panel.getByText("Being answered by Release helper")).toBeTruthy();
  expect(panel.getByText(/Every day at 09:00/)).toBeTruthy();
});

test("a source shows who reads it and opens the sources", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  const view = setup();
  await map();
  await user.click(node(/^Billing server/));
  const panel = within(screen.getByRole("complementary", { name: "Source details" }));
  expect(panel.getByText("Cost watcher")).toBeTruthy();
  expect(panel.getByText("Release helper")).toBeTruthy();
  expect(panel.getByText("MCP server · Collect")).toBeTruthy();
  await user.click(panel.getByRole("button", { name: "Open sources" }));
  expect(view.onOpenSources).toHaveBeenCalledTimes(1);
});

test("You shows the counts and opens the decisions", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  const view = setup();
  await map();
  await user.click(node(/^You\./));
  const panel = within(screen.getByRole("complementary", { name: "You details" }));
  expect(panel.getByText("Decisions to make")).toBeTruthy();
  await user.click(panel.getByRole("button", { name: "Open decisions" }));
  expect(view.onOpenNeeds).toHaveBeenCalledTimes(1);
});

test("a chain shows its order, opens its screen and runs now unless it is already running", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  const view = setup();
  await map();
  await user.click(node(/^Chain Weekly review/));
  const panel = within(screen.getByRole("complementary", { name: "Chain details" }));
  expect(panel.getByText("1. Cost watcher")).toBeTruthy();
  expect(panel.getByText("2. Release helper")).toBeTruthy();
  expect(panel.getByText("Not scheduled")).toBeTruthy();
  await user.click(panel.getByRole("button", { name: "Open chain" }));
  expect(view.onOpenChain).toHaveBeenCalledWith("c1");
  await user.click(panel.getByRole("button", { name: "Run now" }));
  expect(api.runOpsChain).toHaveBeenCalledWith("c1");
  expect(await panel.findByText("Started.")).toBeTruthy();
});

test("a paused chain can be run from the map", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), chains: [flowChain({ id: "c1", name: "Weekly review", state: "paused", stages: [{ agents: ["a1"] }] })] }));
  setup();
  await map();
  await user.click(node(/^Chain Weekly review/));
  const button = screen.getByRole("button", { name: "Run now" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  await user.click(button);
  expect(api.runOpsChain).toHaveBeenCalledWith("c1");
});

test("a running chain lists its steps and cannot be started again", async () => {
  const user = userEvent.setup();
  const run = chainRunFixture({ stage: 0, steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "running", note: null }] });
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), chains: [flowChain({ id: "c1", name: "Weekly review", stages: [{ agents: ["a1"] }], schedule: { kind: "daily", time: "09:00" }, activeRun: run })] }));
  setup();
  await map();
  await user.click(node(/^Chain Weekly review/));
  const panel = within(screen.getByRole("complementary", { name: "Chain details" }));
  expect(panel.getByText(/Running, stage 1 of 1/)).toBeTruthy();
  expect((panel.getByRole("button", { name: "Run now" }) as HTMLButtonElement).disabled).toBe(true);
  expect(panel.getByText(/Every day at 09:00/)).toBeTruthy();
});

test("a chain that cannot start shows the error", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  api.runOpsChain.mockRejectedValueOnce(new HubRequestError("busy", 409, null));
  setup();
  await map();
  await user.click(node(/^Chain Weekly review/));
  await user.click(screen.getByRole("button", { name: "Run now" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
});

test("clicking a chip of a chain opens that agent, and clicking the background or the close button clears it", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  const svg = await map();
  await user.click(node("Release helper, stage 2 of Weekly review"));
  expect(screen.getByRole("heading", { name: "Release helper" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.queryByRole("complementary")).toBeNull();
  await user.click(node(/^Cost watcher\./));
  expect(screen.getByRole("complementary", { name: "Agent details" })).toBeTruthy();
  await user.click(svg);
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("nodes can be picked with the keyboard", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  await map();
  const target = node(/^Cost watcher\./);
  fireEvent.keyDown(target, { key: "a" });
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.keyDown(target, { key: "Enter" });
  expect(screen.getByRole("complementary", { name: "Agent details" })).toBeTruthy();
  fireEvent.keyDown(target, { key: " " });
  expect(screen.getByRole("complementary", { name: "Agent details" })).toBeTruthy();
});

test("a selected item that is gone after a refresh closes its panel", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  const first = operationsState({ version: 1 });
  const view = setup(first);
  await map();
  await user.click(node(/^Release helper\./));
  expect(screen.getByRole("complementary")).toBeTruthy();
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), agents: small().agents.filter((agent) => agent.id !== "a2"), chains: [] }));
  view.rerender(<Host state={operationsState({ version: 2 })} />);
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});

test("a refresh that fails keeps the last map and warns that it is old", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  const view = setup(operationsState({ version: 1 }));
  await map();
  api.fetchOpsFlow.mockRejectedValue(new HubRequestError("down", 500, null));
  view.rerender(<Host state={operationsState({ version: 2 })} />);
  expect(await screen.findByText(/refresh failed/)).toBeTruthy();
  expect(screen.getByRole("group", { name: "Map of your agents, sources and chains" })).toBeTruthy();
});

test("the legend explains how to read the map", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  await map();
  expect(screen.queryByText(/A line from a source to an agent means the agent reads it/)).toBeNull();
  const help = screen.getByRole("button", { name: "How to read this map" });
  expect(help.getAttribute("aria-expanded")).toBe("false");
  await user.click(help);
  expect(help.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText(/A line from a source to an agent means the agent reads it/)).toBeTruthy();
  await user.click(help);
  expect(screen.queryByText(/A line from a source to an agent means the agent reads it/)).toBeNull();
});

test("while something runs the map refreshes every 5 seconds and the elapsed time ticks, and when idle it does not", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ agents: [flowAgent({ running: { runId: "r1", status: "analyzing", trigger: "manual", startedAt: NOW } })] }));
  const view = setup();
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByText("Analyzing · 0s")).toBeTruthy();
  const before = api.fetchOpsFlow.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(api.fetchOpsFlow.mock.calls.length).toBe(before + 1);
  expect(screen.getByText("Analyzing · 5s")).toBeTruthy();
  view.unmount();
  api.fetchOpsFlow.mockReset();
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(11_000);
  });
  expect(api.fetchOpsFlow).toHaveBeenCalledTimes(1);
});

test("the map can be zoomed, dragged and refitted, and a drag does not pick a node", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  const svg = await map();
  expect(viewOf(svg)).toEqual({ x: 16, y: 8, k: 1 });
  await user.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(viewOf(svg).k).toBeCloseTo(1.12);
  await user.click(screen.getByRole("button", { name: "Zoom out" }));
  await user.click(screen.getByRole("button", { name: "Zoom out" }));
  expect(viewOf(svg).k).toBeLessThan(1);
  await user.click(screen.getByRole("button", { name: "Fit" }));
  const before = viewOf(svg);
  fireEvent.mouseDown(svg, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.mouseMove(svg, { clientX: 70, clientY: 40 });
  expect(viewOf(svg)).toMatchObject({ x: before.x + 60, y: before.y + 30 });
  fireEvent.mouseUp(svg);
  fireEvent.click(node(/^Cost watcher\./));
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.mouseMove(svg, { clientX: 100, clientY: 100 });
  fireEvent.mouseDown(svg, { button: 2, clientX: 0, clientY: 0 });
  fireEvent.mouseLeave(svg);
});

test("the mouse wheel pans the map, ctrl and the pinch gesture zoom it, and a wheel with nowhere to go is left to the page", async () => {
  api.fetchOpsFlow.mockResolvedValue(bigFlow());
  setup();
  const svg = await map();
  const wheel = (init: WheelEventInit): WheelEvent => {
    const event = new WheelEvent("wheel", { cancelable: true, bubbles: true, ...init });
    act(() => {
      svg.dispatchEvent(event);
    });
    return event;
  };
  const down = wheel({ deltaY: 120 });
  expect(down.defaultPrevented).toBe(true);
  expect(viewOf(svg)).toMatchObject({ x: 16, y: -112, k: 1 });
  const sideways = wheel({ deltaX: 40, deltaY: 0 });
  expect(sideways.defaultPrevented).toBe(true);
  expect(viewOf(svg).x).toBe(-24);
  const lines = wheel({ deltaY: 2, deltaMode: 1 });
  expect(lines.defaultPrevented).toBe(true);
  expect(viewOf(svg).y).toBe(-144);
  const up = wheel({ deltaY: -10000 });
  expect(up.defaultPrevented).toBe(true);
  expect(viewOf(svg)).toMatchObject({ x: -24, y: 8 });
  const atTop = wheel({ deltaY: -50 });
  expect(atTop.defaultPrevented).toBe(false);
  const zoomed = wheel({ deltaY: -100, ctrlKey: true });
  expect(zoomed.defaultPrevented).toBe(true);
  expect(viewOf(svg).k).toBeCloseTo(1.12);
  wheel({ deltaY: 100, metaKey: true });
  expect(viewOf(svg).k).toBeCloseTo(1);
});

test("the map fits to the space it has", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  const original = SVGElement.prototype.getBoundingClientRect;
  SVGElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, toJSON: () => ({}) });
  try {
    setup();
    const svg = await map();
    const group = svg.querySelector("svg > g:not(defs)") as SVGGElement;
    await waitFor(() => expect(group.getAttribute("transform")).not.toBe("translate(0 0) scale(1)"));
    expect(group.getAttribute("transform")).toMatch(/scale\(\d/);
  } finally {
    SVGElement.prototype.getBoundingClientRect = original;
  }
});

test("long names are cut so that no text runs past its box", async () => {
  api.fetchOpsFlow.mockResolvedValue(
    flowFixture({
      ...bigFlow(),
      agents: bigFlow().agents.map((agent, index) => ({ ...agent, name: `${agent.name} and then some more words`, area: index === 0 ? "An area name that goes on and on and on forever" : agent.area, memoryNotes: 12 })),
    }),
  );
  setup();
  const svg = await map();
  const room: Record<string, number> = { agent: 280, source: 200, chip: 168, chain: 236, you: 180 };
  for (const node of Array.from(svg.querySelectorAll<SVGGElement>(".ops-flow__node"))) {
    const kind = Object.keys(room).find((key) => node.classList.contains(`ops-flow__node--${key}`)) as string;
    for (const text of Array.from(node.querySelectorAll("text:not(.ops-flow__badge text)"))) {
      const px = text.classList.contains("ops-flow__title") ? (kind === "chip" ? FLOW_TEXT_PX.chip : FLOW_TEXT_PX.title) : FLOW_TEXT_PX.sub;
      const parts = Array.from(text.querySelectorAll("tspan")).map((part) => part.textContent ?? "");
      for (const line of parts.length > 0 ? parts : [text.textContent ?? ""]) expect(line.length * px, `${kind}: ${line}`).toBeLessThanOrEqual(room[kind]! - 16);
    }
  }
  for (const label of Array.from(svg.querySelectorAll(".ops-flow__framelabel"))) {
    const text = label.textContent ?? "";
    const wide = text.startsWith("Stage ") ? 188 : 280 + 16;
    expect(text.length * FLOW_TEXT_PX.frame).toBeLessThanOrEqual(wide - 24);
  }
});

test("an agent with no schedule of its own shows the earliest next run of its chains, marked as chain, and Not scheduled only when there is none", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(
    flowFixture({
      agents: [flowAgent({ id: "a1", name: "Chained" }), flowAgent({ id: "a2", name: "Own schedule", nextRunAt: NOW + 10_800_000, schedule: { kind: "daily", time: "15:00" } }), flowAgent({ id: "a3", name: "Alone" })],
      chains: [
        flowChain({ id: "c1", name: "Late", stages: [{ agents: ["a1", "a2"] }], nextRunAt: NOW + 7_200_000 }),
        flowChain({ id: "c2", name: "Early", stages: [{ agents: ["a1"] }], nextRunAt: NOW + 3_600_000 }),
        flowChain({ id: "c3", name: "Gone", state: "archived", stages: [{ agents: ["a3"] }], nextRunAt: NOW + 1_800_000 }),
      ],
    }),
  );
  setup();
  const svg = await map();
  const text = within(svg as unknown as HTMLElement);
  expect(text.getByText("Never ran \u00b7 Next Today 13:00")).toBeTruthy();
  expect(text.getByText("Never ran \u00b7 Next Today 15:00")).toBeTruthy();
  expect(text.getByText("Never ran · Not scheduled")).toBeTruthy();
  await user.click(node(/^Chained\./));
  expect(within(screen.getByRole("complementary", { name: "Agent details" })).getByText("Next: Today 13:00 (chain)")).toBeTruthy();
});

test("a paused agent stays Paused even when its chain has a next run", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ agents: [flowAgent({ id: "a1", state: "paused" })], chains: [flowChain({ id: "c1", stages: [{ agents: ["a1"] }], nextRunAt: NOW + 3_600_000 })] }));
  setup();
  const svg = await map();
  expect(within(svg as unknown as HTMLElement).getByText("Never ran · Paused")).toBeTruthy();
});

test("edges are faint by default, and only the edges of the node under the mouse or selected are at full strength", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  const svg = await map();
  const lit = () => Array.from(svg.querySelectorAll(".ops-flow__link--lit")).length;
  const reads = () => Array.from(svg.querySelectorAll(".ops-flow__link--reads"));
  expect(reads().length).toBe(3);
  expect(lit()).toBe(0);
  fireEvent.mouseEnter(node(/^Billing server\./));
  expect(lit()).toBe(2);
  fireEvent.mouseLeave(node(/^Billing server\./));
  expect(lit()).toBe(0);
  fireEvent.click(node(/^Repo folder\./));
  expect(svg.querySelectorAll(".ops-flow__link--dim").length).toBeGreaterThan(0);
  expect(lit()).toBeGreaterThan(0);
});

test("a conversation each way between two agents keeps its two labels apart", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...small(), conversations: [{ from: "a2", to: "a1", kind: "asking", since: NOW }, { from: "a1", to: "a2", kind: "answering", since: NOW }] }));
  setup();
  const svg = await map();
  const tags = Array.from(svg.querySelectorAll(".ops-flow__tag")).map((tag) => tag.parentElement?.getAttribute("transform"));
  expect(tags).toHaveLength(2);
  expect(tags[0]).not.toBe(tags[1]);
});

const withRect = async (width: number, height: number, run: () => Promise<void>) => {
  const original = SVGElement.prototype.getBoundingClientRect;
  SVGElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) });
  try {
    await run();
  } finally {
    SVGElement.prototype.getBoundingClientRect = original;
  }
};

const viewOf = (svg: HTMLElement): { x: number; y: number; k: number } => {
  const match = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec((svg.querySelector("svg > g:not(defs)") as unknown as SVGGElement).getAttribute("transform") ?? "");
  return { x: Number(match?.[1]), y: Number(match?.[2]), k: Number(match?.[3]) };
};

test("the map starts at full size anchored top-left whatever its size, and Fit shows all of a big map", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(bigFlow());
  await withRect(700, 600, async () => {
    setup();
    const svg = await map();
    expect(viewOf(svg)).toEqual({ x: 16, y: 8, k: 1 });
    await user.click(screen.getByRole("button", { name: "Fit" }));
    expect(viewOf(svg).k).toBeLessThan(0.6);
  });
});

test("a map that fits whole at 0.7 or more opens fitted, anchored top-left", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  const wide = layoutOpsFlow(small());
  await withRect(Math.round(wide.width * 0.9 + 32), Math.round(wide.height * 0.9 + 16) + 400, async () => {
    setup();
    const svg = await map();
    await waitFor(() => expect(viewOf(svg).k).toBeCloseTo(0.9, 1));
    expect(viewOf(svg)).toMatchObject({ x: 16, y: 8 });
  });
});

test("startViewFor fits the width: full size when it fits at 1 or more, the fit when it needs 0.7 to 1, full size again below 0.7, whatever the height", () => {
  const layout = { width: 1000, height: 600 };
  expect(startViewFor({ w: 1400, h: 900 }, layout)).toEqual({ x: 16, y: 8, k: 1 });
  expect(startViewFor({ w: 932, h: 900 }, layout).k).toBeCloseTo(0.9);
  expect(startViewFor({ w: 932, h: 100 }, layout).k).toBeCloseTo(0.9);
  expect(startViewFor({ w: 732, h: 900 }, layout).k).toBeCloseTo(0.7);
  expect(startViewFor({ w: 720, h: 900 }, layout).k).toBe(1);
  expect(startViewFor({ w: 700, h: 900 }, layout).k).toBe(1);
  expect(startViewFor(null, layout)).toEqual({ x: 16, y: 8, k: 1 });
  expect(startViewFor({ w: 0, h: 0 }, layout).k).toBe(1);
  expect(startViewFor({ w: 900, h: 900 }, { width: 0, height: 0 }).k).toBe(1);
});

test("the title, the one-line summary, the controls and the help toggle share one toolbar above the canvas", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  const svg = await map();
  const toolbar = document.querySelector(".ops-flow__toolbar") as HTMLElement;
  expect(within(toolbar).getByRole("heading", { name: "Flow" })).toBeTruthy();
  expect(within(toolbar).getByRole("status").textContent).toContain("2 agents, 2 sources, 1 chain");
  for (const name of ["Fit", "Zoom out", "Zoom in", "How to read this map"]) expect(within(toolbar).getByRole("button", { name })).toBeTruthy();
  expect(toolbar.compareDocumentPosition(svg as unknown as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(svg.querySelector(".ops-flow__controls")).toBeNull();
});

test("the canvas takes the viewport below its top, minus 48px, and never less than 520px", async () => {
  expect(canvasHeight(300, 900)).toBe(552);
  expect(canvasHeight(120, 900)).toBe(732);
  expect(canvasHeight(500, 900)).toBe(520);
  expect(canvasHeight(0, 400)).toBe(520);
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  await map();
  const layoutDiv = document.querySelector(".ops-flow__layout") as HTMLElement;
  await waitFor(() => expect(layoutDiv.style.getPropertyValue("--flow-height")).toBe(`${canvasHeight(0, window.innerHeight)}px`));
});

test("area frame labels sit on the top border with a mask behind them", async () => {
  api.fetchOpsFlow.mockResolvedValue(small());
  setup();
  const svg = await map();
  expect(svg.querySelectorAll(".ops-flow__frame--area .ops-flow__framemask").length).toBeGreaterThan(0);
  expect(svg.querySelector(".ops-flow__frame--area .ops-flow__framelabel")?.textContent).toBe("Finance");
});

test("a long agent title wraps onto a second line, and the full name stays in the label", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ agents: [flowAgent({ id: "a1", name: "Acessos e aquisição (observador) do portal principal" })] }));
  setup();
  const svg = await map();
  const lines = Array.from(svg.querySelectorAll(".ops-flow__node--agent .ops-flow__title tspan")).map((part) => part.textContent);
  expect(lines).toEqual(["Acessos e aquisição (observador)", "do portal principal"]);
  expect(node(/^Acessos e aquisição \(observador\) do portal principal\./)).toBeTruthy();
});

test("a small map also starts at full size, top-left", async () => {
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ agents: [flowAgent()] }));
  await withRect(1400, 700, async () => {
    setup();
    const svg = await map();
    expect(viewOf(svg)).toEqual({ x: 16, y: 8, k: 1 });
  });
});

test("20 sources, 12 agents and 2 chains still render as separate readable nodes", async () => {
  api.fetchOpsFlow.mockResolvedValue(bigFlow());
  setup();
  const svg = await map();
  expect(svg.querySelectorAll(".ops-flow__node--source")).toHaveLength(20);
  expect(svg.querySelectorAll(".ops-flow__node--agent")).toHaveLength(12);
  expect(svg.querySelectorAll(".ops-flow__node--chip")).toHaveLength(10);
});
