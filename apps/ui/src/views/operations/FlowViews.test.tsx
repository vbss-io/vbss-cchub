import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import type { OperationsState } from "../../operations-hooks";
import type { OpsChainRun, OpsFlow } from "../../operations-types";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { chainRunFixture, flowAgent, flowChain, flowFixture, flowSource } from "../../test-support/operations-flow-fixtures";
import { formatLocalTime } from "../../routine-model";
import { chainSummary, FlowTab } from "./FlowTab";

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
  api.runOpsChain.mockResolvedValue({});
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

const world = (): OpsFlow =>
  flowFixture({
    agents: [
      flowAgent({ id: "a1", name: "Cost watcher", area: "Finance", sources: ["s1"] }),
      flowAgent({ id: "a2", name: "Release helper", area: "Engineering", level: "hub-actions", consults: ["a1"], sources: ["s1", "s2"] }),
      flowAgent({ id: "a3", name: "Weekly digest", area: "Finance", consults: ["a2"], sources: ["s2"] }),
      flowAgent({ id: "a4", name: "Lonely agent", area: "Support", sources: ["s3"] }),
    ],
    sources: [flowSource({ id: "s1", name: "Billing server" }), flowSource({ id: "s2", name: "Repo folder", kind: "path", mode: "investigation" }), flowSource({ id: "s3", name: "Support inbox" })],
    chains: [
      flowChain({ id: "c1", name: "Weekly review", stages: [{ agents: ["a1"] }, { agents: ["a3"] }], schedule: { kind: "weekdays", days: [1], time: "08:00" }, nextRunAt: NOW + 7_200_000 }),
      flowChain({ id: "c2", name: "Old routine", state: "archived", stages: [{ agents: ["a4"] }] }),
    ],
  });

function Host({ state, onView = vi.fn() }: { state: OperationsState; onView?: (key: string) => void }) {
  const [view, setView] = useState("all");
  return (
    <FlowTab
      state={state}
      actions={{ onOpenAgent: vi.fn(), onOpenSources: vi.fn(), onOpenNeeds: vi.fn(), onOpenChain: vi.fn() }}
      onOpenSetup={vi.fn()}
      view={view}
      onViewChange={(key) => {
        onView(key);
        setView(key);
      }}
    />
  );
}

const setup = (flow: OpsFlow = world(), state: OperationsState = operationsState({ version: 1 })) => {
  api.fetchOpsFlow.mockResolvedValue(flow);
  const onView = vi.fn();
  return { onView, ...render(<Host state={state} onView={onView} />) };
};

const map = () => screen.findByRole("group", { name: "Map of your agents, sources and chains" });

const show = async () => (await screen.findByRole("combobox", { name: "Show" })) as HTMLSelectElement;

const choose = async (user: ReturnType<typeof userEvent.setup>, label: string) => {
  await user.selectOptions(await show(), label);
};

test("the toolbar has a Show selector with Everything, one entry per chain that is not archived, and one per area", async () => {
  setup();
  await map();
  const select = await show();
  expect(select.value).toBe("all");
  expect([...select.options].map((option) => option.textContent)).toEqual(["Everything", "Chain: Weekly review", "Area: Engineering", "Area: Finance", "Area: Support"]);
});

test("choosing a chain shows its stages as numbered columns, its agents, the agents they ask and the sources they read", async () => {
  const user = userEvent.setup();
  const { onView } = setup();
  await map();
  await choose(user, "Chain: Weekly review");
  expect(onView).toHaveBeenCalledWith("chain:c1");
  const svg = within((await map()) as unknown as HTMLElement);
  expect(svg.getByText("Stage 1")).toBeTruthy();
  expect(svg.getByText("Stage 2")).toBeTruthy();
  expect(svg.queryByText("Run order")).toBeNull();
  expect(screen.getByRole("button", { name: /^Cost watcher\./ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Weekly digest\./ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Release helper\./ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Billing server\./ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Repo folder\./ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Lonely agent\./ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Support inbox\./ })).toBeNull();
  expect(svg.getByText("Asked for help")).toBeTruthy();
});

test("a chain view says its schedule, next run and last run in the toolbar and has a Run now button", async () => {
  const user = userEvent.setup();
  const run: OpsChainRun = chainRunFixture({ status: "completed", finishedAt: NOW - 3_600_000 });
  api.fetchOpsChainRuns.mockResolvedValue([run]);
  setup();
  await map();
  expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
  await choose(user, "Chain: Weekly review");
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Chain Weekly review. Mon at 08:00. Next: Today 14:00. Last run: completed 1h ago."));
  expect(api.fetchOpsChainRuns).toHaveBeenCalledWith("c1", 1);
  await user.click(screen.getByRole("button", { name: "Run now" }));
  await waitFor(() => expect(api.runOpsChain).toHaveBeenCalledWith("c1"));
  expect(await screen.findByText("Started.")).toBeTruthy();
});

test("a refused Run now shows the reason and the button comes back", async () => {
  const user = userEvent.setup();
  api.runOpsChain.mockRejectedValue(new HubRequestError("This chain is already running.", 409, null));
  setup();
  await map();
  await choose(user, "Chain: Weekly review");
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  expect(await screen.findByText("This chain is already running.")).toBeTruthy();
  await waitFor(() => expect((screen.getByRole("button", { name: "Run now" }) as HTMLButtonElement).disabled).toBe(false));
});

test("the chain summary covers an unscheduled chain, one that never ran and one that is running", () => {
  const plain = flowChain({ id: "c9", name: "Plain", stages: [{ agents: ["a1"] }, { agents: ["a2"] }] });
  expect(chainSummary(plain, null, NOW)).toBe("Chain Plain. No schedule. Not scheduled. Has not run yet.");
  expect(chainSummary({ ...plain, state: "paused" }, chainRunFixture({ status: "failed", finishedAt: null }), NOW)).toBe("Chain Plain. No schedule. Paused. Last run: failed.");
  expect(chainSummary({ ...plain, activeRun: chainRunFixture({ stage: 1 }) }, null, NOW)).toBe("Chain Plain. No schedule. Not scheduled. Running now, stage 2 of 2.");
});

test("choosing an area shows its agents, their sources and who they talk to, and counts only those", async () => {
  const user = userEvent.setup();
  setup(flowFixture({ ...world(), conversations: [{ from: "a3", to: "a2", kind: "asking", since: NOW }, { from: "a2", to: "a4", kind: "asking", since: NOW }] }));
  await map();
  await choose(user, "Area: Finance");
  expect(screen.getByRole("button", { name: /^Cost watcher\./ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Weekly digest\./ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Release helper\./ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Lonely agent\./ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Support inbox\./ })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("3 agents, 2 sources, 0 chains. Nothing running right now.");
  expect(screen.getByText("asking now")).toBeTruthy();
});

test("a chosen view that disappears falls back to Everything", async () => {
  const user = userEvent.setup();
  const first = setup();
  await map();
  await choose(user, "Area: Support");
  expect(screen.queryByRole("button", { name: /^Cost watcher\./ })).toBeNull();
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ ...world(), agents: world().agents.filter((agent) => agent.area !== "Support") }));
  first.rerender(<Host state={operationsState({ version: 2 })} />);
  await waitFor(() => expect((screen.getByRole("combobox", { name: "Show" }) as HTMLSelectElement).value).toBe("all"));
  expect(screen.getByRole("button", { name: /^Cost watcher\./ })).toBeTruthy();
});

test("a conversation label has a tooltip that says who left what for whom", async () => {
  setup(flowFixture({ ...world(), conversations: [{ from: "a2", to: "a1", kind: "deferred", since: NOW }, { from: "a2", to: "a1", kind: "deferred", since: NOW }] }));
  await map();
  expect(await screen.findByText("2 questions")).toBeTruthy();
  expect(screen.getByRole("button", { name: /2 questions for next run\. Release helper left 2 questions/ })).toBeTruthy();
  expect(screen.getByText("Release helper left 2 questions for Cost watcher. Cost watcher answers in its next run.")).toBeTruthy();
});

test("the legend explains the three conversation labels and the Show selector", async () => {
  const user = userEvent.setup();
  setup();
  await map();
  await user.click(screen.getByRole("button", { name: "How to read this map" }));
  expect(screen.getByText(/"asking now" means one agent has asked the other for help/)).toBeTruthy();
  expect(screen.getByText(/"Answering now" means the asked agent is working on that question right now/)).toBeTruthy();
  expect(screen.getByText(/"1 question for next run" means an agent left a question for another/)).toBeTruthy();
  expect(screen.getByText(/Use Show to look at one chain/)).toBeTruthy();
});

test("the third line of an agent node always fits: a failed run a day ago and a next run tomorrow are not cut", async () => {
  const flow = flowFixture({
    agents: [
      flowAgent({ id: "a1", name: "Cost watcher", lastRun: { status: "cancelled", finishedAt: NOW - 11 * 86_400_000, trigger: "manual" }, nextRunAt: NOW + 86_400_000 }),
      flowAgent({ id: "a2", name: "Release helper", lastRun: { status: "completed", finishedAt: NOW - 23 * 3_600_000, trigger: "schedule" }, nextRunAt: NOW + 40 * 86_400_000 }),
    ],
  });
  setup(flow);
  const svg = (await map()) as unknown as SVGElement;
  const lines = [...svg.querySelectorAll(".ops-flow__status")].map((item) => item.textContent ?? "");
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    expect(line.endsWith("…")).toBe(false);
    expect(line).toMatch(/^Last .+ · Next .+$/);
  }
  expect(lines[0]).toBe(`Last 11d ago ✗ · Next ${formatLocalTime(NOW + 86_400_000, NOW)}`);
  expect(svg.querySelectorAll(".ops-flow__dot--hold").length).toBeGreaterThan(0);
  expect(svg.querySelectorAll(".ops-flow__dot--go").length).toBeGreaterThan(0);
});
