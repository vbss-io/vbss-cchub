import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import type { OperationsState } from "../../operations-hooks";
import { LOADING } from "../../operations-model";
import type { OpsChain } from "../../operations-types";
import { agent, agentConfig, NOW, operationsState, overview } from "../../test-support/operations-fixtures";
import { chainFixture, chainRunFixture } from "../../test-support/operations-flow-fixtures";
import { ChainsTab } from "./ChainsTab";

const api = vi.hoisted(() => ({
  fetchOpsChainsIfAvailable: vi.fn<() => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
  createOpsChain: vi.fn<(input: unknown) => Promise<unknown>>(),
  updateOpsChain: vi.fn<(id: string, input: unknown) => Promise<unknown>>(),
  setOpsChainState: vi.fn<(id: string, state: string) => Promise<unknown>>(),
  runOpsChain: vi.fn<(id: string) => Promise<unknown>>(),
  cancelOpsChainRun: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const agents = [
  agent({ id: "a1", name: "Cost watcher" }),
  agent({ id: "a2", name: "Release helper", config: agentConfig({ schedule: { kind: "daily", time: "08:00" } }) }),
  agent({ id: "a3", name: "Old agent", state: "archived" }),
];

const twoStage = (overrides: Partial<OpsChain> = {}): OpsChain =>
  chainFixture({ config: { description: "Look at the week", stages: [{ agents: ["a1"] }, { agents: ["a2"] }], schedule: { kind: "daily", time: "09:00" }, onFailure: "stop" }, ...overrides });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage()]);
  api.fetchOpsChainRuns.mockResolvedValue([]);
  api.createOpsChain.mockResolvedValue(chainFixture({ id: "c9", name: "New one" }));
  api.updateOpsChain.mockResolvedValue(twoStage());
  api.setOpsChainState.mockResolvedValue(twoStage());
  api.runOpsChain.mockResolvedValue({});
  api.cancelOpsChainRun.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (props: { selectedId?: string | null; state?: OperationsState; inlineBack?: boolean } = {}) => {
  const state = props.state ?? operationsState({ agents, version: 1 });
  const onSelect = vi.fn();
  const onOpenFlow = vi.fn();
  const rendered = render(<ChainsTab state={state} now={NOW} selectedId={props.selectedId ?? null} inlineBack={props.inlineBack} onSelect={onSelect} onOpenFlow={onOpenFlow} />);
  return { state, onSelect, onOpenFlow, ...rendered };
};

test("an older hub gets a plain message instead of an error", async () => {
  api.fetchOpsChainsIfAvailable.mockResolvedValue(null);
  setup();
  expect(await screen.findByText(/Chains are not available in this version of CC Hub/)).toBeTruthy();
});

test("a failed load shows the error", async () => {
  api.fetchOpsChainsIfAvailable.mockRejectedValue(new HubRequestError("down", 500, null));
  setup();
  expect(await screen.findByRole("alert")).toBeTruthy();
});

test("while loading it says so, and with no chains it explains what a chain is for", async () => {
  api.fetchOpsChainsIfAvailable.mockResolvedValue([]);
  setup();
  expect(screen.getByText("Loading the chains...")).toBeTruthy();
  expect(await screen.findByText("No chains yet. Create one to run several agents in a fixed order.")).toBeTruthy();
  expect(screen.getByText(/A chain runs agents in order/)).toBeTruthy();
});

test("the list shows each chain with its state, stages, agents, schedule and next run", async () => {
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage(), chainFixture({ id: "c2", name: "Old round", state: "archived" }), chainFixture({ id: "c3", name: "Single", state: "paused", config: { description: null, stages: [{ agents: ["a1"] }], schedule: null, onFailure: "stop" } })]);
  const state = operationsState({
    agents,
    version: 1,
    overview: overview({ nextRuns: [{ kind: "chain", chainId: "c1", chainName: "Weekly review", routineId: "rt", nextFireAt: NOW + 7_200_000 }] }),
  });
  const user = userEvent.setup();
  const view = setup({ state });
  const card = (await screen.findByText("Weekly review")).closest("li") as HTMLElement;
  expect(within(card).getByText("Active")).toBeTruthy();
  expect(within(card).getByText("Look at the week")).toBeTruthy();
  expect(within(card).getByText(/2 stages · 2 agents · Every day at 09:00 · Next Today 14:00/)).toBeTruthy();
  expect(screen.getByText(/1 stage · 1 agent · No schedule/)).toBeTruthy();
  expect(screen.queryByText("Old round")).toBeNull();
  await user.click(screen.getByLabelText(/Show archived/));
  expect(screen.getByText("Old round")).toBeTruthy();
  await user.click(within(card).getByRole("button", { name: "Open" }));
  expect(view.onSelect).toHaveBeenCalledWith("c1");
});

test("the next run comes from the chain record, ahead of the overview, and null means none", async () => {
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage({ nextRunAt: NOW + 7_200_000 }), chainFixture({ id: "c3", name: "Quiet one", nextRunAt: null })]);
  const state = operationsState({ agents, version: 1, overview: overview({ nextRuns: [{ kind: "chain", chainId: "c1", chainName: "Weekly review", routineId: "rt", nextFireAt: NOW + 3_600_000 }, { kind: "chain", chainId: "c3", chainName: "Quiet one", routineId: "rt3", nextFireAt: NOW + 3_600_000 }] }) });
  setup({ state });
  expect(await screen.findByText(/Next Today 14:00/)).toBeTruthy();
  expect(screen.queryByText(/Today 13:00/)).toBeNull();
});

test("the detail uses the chain's own next run", async () => {
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage({ nextRunAt: NOW + 7_200_000 })]);
  setup({ selectedId: "c1" });
  expect(await screen.findByText(/Next run Today 14:00/)).toBeTruthy();
});

test("when every chain is archived the list says how to see them", async () => {
  api.fetchOpsChainsIfAvailable.mockResolvedValue([chainFixture({ state: "archived" })]);
  setup();
  expect(await screen.findByText("No active chains. Turn on Show archived to see the archived ones.")).toBeTruthy();
});

test("creating a chain builds it stage by stage and sends what the hub takes", async () => {
  const user = userEvent.setup();
  api.fetchOpsChainsIfAvailable.mockResolvedValue([]);
  const view = setup();
  await user.click(await screen.findByRole("button", { name: "New chain" }));
  const create = screen.getByRole("button", { name: "Create chain" }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  expect(screen.getByText("Give the chain a name.")).toBeTruthy();
  await user.type(screen.getByLabelText("Name"), "Morning round");
  expect(screen.getByText("Stage 1 has no agents. Add one or remove the stage.")).toBeTruthy();
  await user.selectOptions(screen.getByLabelText("Add agent to stage 1"), "Cost watcher");
  await user.click(screen.getByRole("button", { name: "Add stage" }));
  await user.selectOptions(screen.getByLabelText("Add agent to stage 2"), "Release helper");
  expect(screen.queryByRole("option", { name: "Old agent" })).toBeNull();
  await user.click(screen.getByRole("radio", { name: /Keep going with the next stages/ }));
  await user.type(screen.getByLabelText(/Description/), "  Every morning  ");
  await user.click(screen.getByRole("checkbox", { name: "Run this chain on a schedule" }));
  expect(screen.getByText(/These agents also have their own schedule/).textContent).toContain("Release helper");
  await user.click(create);
  expect(api.createOpsChain).toHaveBeenCalledWith({
    name: "Morning round",
    config: { description: "Every morning", stages: [{ agents: ["a1"] }, { agents: ["a2"] }], schedule: { kind: "daily", time: "09:00" }, onFailure: "continue" },
  });
  await waitFor(() => expect(view.onSelect).toHaveBeenCalledWith("c9"));
  expect(view.state.reload).toHaveBeenCalled();
});

test("stages can be reordered, emptied and removed, and the form can be cancelled", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(await screen.findByRole("button", { name: "New chain" }));
  await user.selectOptions(screen.getByLabelText("Add agent to stage 1"), "Cost watcher");
  await user.click(screen.getByRole("button", { name: "Add stage" }));
  await user.selectOptions(screen.getByLabelText("Add agent to stage 2"), "Release helper");
  await user.click(screen.getByRole("button", { name: "Move stage 2 earlier" }));
  expect(within(screen.getByRole("region", { name: "Stage 1" })).getByText("Release helper")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Move stage 1 later" }));
  expect(within(screen.getByRole("region", { name: "Stage 1" })).getByText("Cost watcher")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Remove Cost watcher from stage 1" }));
  expect(within(screen.getByRole("region", { name: "Stage 1" })).getByText("No agents yet.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Remove stage 1" }));
  expect(screen.queryByRole("region", { name: "Stage 2" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "New chain" })).toBeTruthy();
});

test("the form stops adding at the stage limit and when no agent is left", async () => {
  const user = userEvent.setup();
  setup({ state: operationsState({ agents: [agents[0]!], version: 1 }) });
  await user.click(await screen.findByRole("button", { name: "New chain" }));
  await user.selectOptions(screen.getByLabelText("Add agent to stage 1"), "Cost watcher");
  expect((screen.getByLabelText("Add agent to stage 1") as HTMLSelectElement).disabled).toBe(true);
  for (let index = 0; index < 9; index += 1) await user.click(screen.getByRole("button", { name: "Add stage" }));
  expect((screen.getByRole("button", { name: "Add stage" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText("No more agents to add", { selector: "option" }).length).toBeGreaterThan(0);
});

test("a schedule that is not valid is explained and a save error is shown", async () => {
  const user = userEvent.setup();
  api.createOpsChain.mockRejectedValueOnce(new HubRequestError("An agent is archived", 400, null));
  setup();
  await user.click(await screen.findByRole("button", { name: "New chain" }));
  await user.type(screen.getByLabelText("Name"), "Round");
  await user.selectOptions(screen.getByLabelText("Add agent to stage 1"), "Cost watcher");
  await user.click(screen.getByRole("checkbox", { name: "Run this chain on a schedule" }));
  await user.selectOptions(screen.getByLabelText("Repeats"), "Every N hours");
  await user.clear(screen.getByLabelText("Every (hours)"));
  expect(screen.getByText("Hours must be a whole number from 1 to 168.")).toBeTruthy();
  await user.type(screen.getByLabelText("Every (hours)"), "12");
  await user.click(screen.getByRole("button", { name: "Create chain" }));
  expect((await screen.findByRole("alert")).textContent).toContain("An agent is archived");
});

test("the detail shows the order, the schedule, the next run and the history with each step", async () => {
  const user = userEvent.setup();
  api.fetchOpsChainRuns.mockResolvedValue([
    chainRunFixture({
      id: "cr2",
      status: "partial",
      trigger: "schedule",
      startedAt: NOW - 3_600_000,
      finishedAt: NOW - 3_000_000,
      steps: [
        { stage: 0, agentId: "a1", runId: "r1", status: "failed", note: "limit reached" },
        { stage: 1, agentId: "a2", runId: "r2", status: "completed", note: null },
        { stage: 1, agentId: "gone", runId: null, status: "skipped", note: null },
      ],
    }),
  ]);
  const state = operationsState({ agents, version: 1, overview: overview({ nextRuns: [{ kind: "chain", chainId: "c1", chainName: "Weekly review", routineId: "rt", nextFireAt: NOW + 7_200_000 }] }) });
  const view = setup({ selectedId: "c1", state });
  expect(await screen.findByRole("heading", { name: "Weekly review" })).toBeTruthy();
  expect(screen.getByText("Look at the week")).toBeTruthy();
  expect(screen.getByText(/Every day at 09:00 · Next run Today 14:00/)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Stage 2" })).getByText("Release helper")).toBeTruthy();
  expect(screen.getByText(/Stop the chain\. If an agent fails/)).toBeTruthy();
  expect(screen.getByText(/These agents also have their own schedule/).textContent).toContain("Release helper");
  const list = await screen.findByRole("list", { name: "Chain runs" });
  expect(within(list).getByText("Partial")).toBeTruthy();
  expect(within(list).getByText(/Schedule · /)).toBeTruthy();
  const steps = within(list).getByRole("list", { name: "Steps" });
  expect(within(steps).getByText("Failed")).toBeTruthy();
  expect(within(steps).getByText("limit reached")).toBeTruthy();
  expect(within(steps).getByText(/Stage 2: Unknown agent/)).toBeTruthy();
  expect(within(list).queryByRole("button", { name: "Cancel run" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "See on the Flow map" }));
  expect(view.onOpenFlow).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Back to chains" }));
  expect(view.onSelect).toHaveBeenCalledWith(null);
});

test("a chain with no runs says how to start one, and without a back control there is no Back button", async () => {
  setup({ selectedId: "c1", inlineBack: false });
  expect(await screen.findByText("No runs yet. Use Run now to start the first one.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back to chains" })).toBeNull();
});

test("Run now starts the chain and refreshes", async () => {
  const user = userEvent.setup();
  const view = setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  expect(api.runOpsChain).toHaveBeenCalledWith("c1");
  expect(await screen.findByText("Chain started.")).toBeTruthy();
  expect(view.state.reload).toHaveBeenCalled();
});

test("a chain that cannot start shows the hub's reason", async () => {
  const user = userEvent.setup();
  api.runOpsChain.mockRejectedValueOnce(new HubRequestError("This chain is already running", 409, null));
  setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  expect((await screen.findByRole("alert")).textContent).toContain("already running");
});

test("a running chain can be cancelled, cannot be started again, and refreshes every 5 seconds", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
  api.fetchOpsChainRuns.mockResolvedValue([chainRunFixture({ steps: [{ stage: 0, agentId: "a1", runId: "r1", status: "running", note: null }] })]);
  setup({ selectedId: "c1" });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByRole("button", { name: "Cancel run" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "Run now" }) as HTMLButtonElement).disabled).toBe(true);
  const before = api.fetchOpsChainRuns.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(api.fetchOpsChainRuns.mock.calls.length).toBe(before + 1);
  await act(async () => {
    screen.getByRole("button", { name: "Cancel run" }).click();
    await Promise.resolve();
  });
  expect(api.cancelOpsChainRun).toHaveBeenCalledWith("cr1");
});

test("a run that cannot be cancelled shows the error", async () => {
  const user = userEvent.setup();
  api.fetchOpsChainRuns.mockResolvedValue([chainRunFixture()]);
  api.cancelOpsChainRun.mockRejectedValueOnce(new HubRequestError("Already finished", 409, null));
  setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Cancel run" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Already finished");
});

test("pause, activate and archive change the state, and pause and archive ask first and say a run in progress is cancelled", async () => {
  const user = userEvent.setup();
  const view = setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Pause" }));
  expect(within(screen.getByRole("dialog")).getByText(/it is cancelled/)).toBeTruthy();
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(api.setOpsChainState).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Pause" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause" }));
  expect(api.setOpsChainState).toHaveBeenCalledWith("c1", "paused");
  await user.click(screen.getByRole("button", { name: "Archive" }));
  expect(within(screen.getByRole("dialog")).getByText(/it is cancelled/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.setOpsChainState).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
  expect(api.setOpsChainState).toHaveBeenLastCalledWith("c1", "archived");
  expect(view.state.reload).toHaveBeenCalled();
  view.unmount();
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage({ state: "paused" })]);
  setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Activate" }));
  expect(api.setOpsChainState).toHaveBeenLastCalledWith("c1", "active");
});

test("a state change that fails shows the error", async () => {
  const user = userEvent.setup();
  api.setOpsChainState.mockRejectedValueOnce(new HubRequestError("No", 400, null));
  setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Pause" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
});

test("an archived chain can only be restored, which makes it paused", async () => {
  const user = userEvent.setup();
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage({ state: "archived" })]);
  setup({ selectedId: "c1" });
  expect(await screen.findByRole("heading", { name: "Weekly review" })).toBeTruthy();
  for (const name of ["Run now", "Edit", "Archive", "Pause", "Activate"]) expect(screen.queryByRole("button", { name })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Restore" }));
  expect(api.setOpsChainState).toHaveBeenCalledWith("c1", "paused");
});

test("a paused chain can still be run by hand", async () => {
  const user = userEvent.setup();
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage({ state: "paused" })]);
  setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  expect(api.runOpsChain).toHaveBeenCalledWith("c1");
});

test("cancelling a run says Cancelled", async () => {
  const user = userEvent.setup();
  api.fetchOpsChainRuns.mockResolvedValue([chainRunFixture()]);
  setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Cancel run" }));
  expect(await screen.findByText(/^Cancelled\./)).toBeTruthy();
});

test("a description over 2000 characters is refused before sending", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(await screen.findByRole("button", { name: "New chain" }));
  await user.type(screen.getByLabelText("Name"), "Round");
  await user.selectOptions(screen.getByLabelText("Add agent to stage 1"), "Cost watcher");
  const box = screen.getByLabelText(/Description/);
  await user.click(box);
  await user.paste("x".repeat(2001));
  expect(screen.getByText("The description can have up to 2000 characters.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Create chain" }) as HTMLButtonElement).disabled).toBe(true);
});

test("the list asks for archived chains too, so Show archived has something to show", async () => {
  const user = userEvent.setup();
  api.fetchOpsChainsIfAvailable.mockResolvedValue([twoStage(), chainFixture({ id: "c2", name: "Old round", state: "archived" })]);
  setup();
  await screen.findByText("Weekly review");
  expect(api.fetchOpsChainsIfAvailable).toHaveBeenCalled();
  expect(screen.getByLabelText(/Show archived \(1\)/)).toBeTruthy();
  await user.click(screen.getByLabelText(/Show archived/));
  expect(screen.getByText("Old round")).toBeTruthy();
});

test("a chain that is not scheduled says it runs only when started, and has no warning", async () => {
  api.fetchOpsChainsIfAvailable.mockResolvedValue([chainFixture({ config: { description: null, stages: [{ agents: ["a2"] }], schedule: null, onFailure: "continue" } })]);
  setup({ selectedId: "c1" });
  expect(await screen.findByText("No schedule. It runs only when you start it.")).toBeTruthy();
  expect(screen.queryByText(/also have their own schedule/)).toBeNull();
  expect(screen.getByText(/Keep going with the next stages\./)).toBeTruthy();
});

test("editing opens the form with the chain filled in and saves with an update", async () => {
  const user = userEvent.setup();
  const view = setup({ selectedId: "c1" });
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Weekly review");
  expect(within(screen.getByRole("region", { name: "Stage 2" })).getByText("Release helper")).toBeTruthy();
  await user.clear(screen.getByLabelText("Name"));
  await user.type(screen.getByLabelText("Name"), "Weekly round");
  await user.click(screen.getByRole("button", { name: "Save chain" }));
  expect(api.updateOpsChain).toHaveBeenCalledWith("c1", expect.objectContaining({ name: "Weekly round" }));
  await waitFor(() => expect(view.onSelect).toHaveBeenCalledWith("c1"));
});

test("a chain that is not in the list falls back to the list", async () => {
  setup({ selectedId: "nope" });
  expect(await screen.findByRole("heading", { name: "Chains" })).toBeTruthy();
});

test("while the agents have not loaded the form still opens", async () => {
  const user = userEvent.setup();
  setup({ state: operationsState({ agents: LOADING, version: 1 }) });
  await user.click(await screen.findByRole("button", { name: "New chain" }));
  expect(screen.getByText("No more agents to add", { selector: "option" })).toBeTruthy();
});
