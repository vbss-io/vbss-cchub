import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { agent, agentConfig, agentDetail, collectSource, NOW, operationsState, pauseControls, project, run, source, stats, withoutNextRuns } from "../../test-support/operations-fixtures";
import { AgentsTab } from "./AgentsTab";

const api = vi.hoisted(() => ({
  fetchOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDeferredQuestions: vi.fn<(filter: unknown) => Promise<unknown>>(),
  dismissOpsDeferredQuestion: vi.fn<(id: string) => Promise<unknown>>(),
  deleteOpsAgentNote: vi.fn<(id: string, noteId: string) => Promise<unknown>>(),
  clearOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  createOpsAgent: vi.fn<(name: string, config: unknown) => Promise<unknown>>(),
  updateOpsAgent: vi.fn<(id: string, name: string, config: unknown) => Promise<unknown>>(),
  fetchOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsRuns: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsStats: vi.fn<(id: string, days: number) => Promise<unknown>>(),
  runOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  setOpsAgentState: vi.fn<(id: string, state: string) => Promise<unknown>>(),
  askOpsAgent: vi.fn<(id: string, question: string, projectId?: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsAgentMemory.mockResolvedValue(null);
  api.fetchOpsDeferredQuestions.mockResolvedValue(null);
  api.createOpsAgent.mockResolvedValue(agentDetail({ id: "new1" }));
  api.updateOpsAgent.mockResolvedValue(agentDetail());
  api.fetchOpsAgent.mockResolvedValue(agentDetail());
  api.fetchOpsRuns.mockResolvedValue([]);
  api.fetchOpsStats.mockResolvedValue(stats());
  api.runOpsAgent.mockResolvedValue({ run: run() });
  api.setOpsAgentState.mockResolvedValue(agentDetail());
  api.askOpsAgent.mockResolvedValue({ run: run({ trigger: "ask" }) });
});

afterEach(() => {
  vi.useRealTimers();
});

const withTriggers = agent({ config: agentConfig({ sources: ["s2"], triggers: { onSourceChange: ["s2"], debounceHours: 3 }, projects: ["p1"] }) });

const setup = (state: OperationsState, selectedId: string | null = null) => {
  const onSelect = vi.fn();
  render(<AgentsTab state={withoutNextRuns(state)} now={NOW} pause={pauseControls()} selectedId={selectedId} onSelect={onSelect} onOpenChain={vi.fn()} />);
  return { state, onSelect };
};

const stateWith = (agents = [agent()]) => operationsState({ agents, sources: [source(), collectSource()], projects: [project()] });

const openNewForm = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  return within(screen.getByRole("region", { name: "New agent" }));
};

test("the trigger picker offers only collect sources", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openNewForm(user);
  const triggers = within(form.getByText("Run when a source changes").closest("fieldset") as HTMLElement);
  expect(triggers.getByRole("checkbox", { name: "Metrics server" })).toBeTruthy();
  expect(triggers.queryByRole("checkbox", { name: "Billing server" })).toBeNull();
  expect(form.queryByLabelText(/^Wait between runs/)).toBeNull();
});

test("without collect sources the picker explains how to get one", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: [source()] }));
  const form = await openNewForm(user);
  expect(form.getByText(/No collect sources yet/)).toBeTruthy();
});

test("choosing a trigger source reveals the wait and sends the triggers", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openNewForm(user);
  await user.type(form.getByLabelText("Name"), "Reactor");
  await user.type(form.getByLabelText(/^Objective/), "React to new numbers");
  const triggers = within(form.getByText("Run when a source changes").closest("fieldset") as HTMLElement);
  await user.click(triggers.getByRole("checkbox", { name: "Metrics server" }));
  expect((form.getByLabelText(/^Wait between runs/) as HTMLInputElement).value).toBe("6");
  await user.clear(form.getByLabelText(/^Wait between runs/));
  await user.type(form.getByLabelText(/^Wait between runs/), "12");
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ triggers: { onSourceChange: ["s2"], debounceHours: 12 } });
});

test("an invalid wait blocks saving and says why", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openNewForm(user);
  await user.type(form.getByLabelText("Name"), "Reactor");
  await user.type(form.getByLabelText(/^Objective/), "React");
  await user.click(within(form.getByText("Run when a source changes").closest("fieldset") as HTMLElement).getByRole("checkbox", { name: "Metrics server" }));
  await user.clear(form.getByLabelText(/^Wait between runs/));
  await user.type(form.getByLabelText(/^Wait between runs/), "9999");
  expect(form.getByText("Wait between runs must be a number from 0 to 720.")).toBeTruthy();
  expect((form.getByRole("button", { name: "Create agent" }) as HTMLButtonElement).disabled).toBe(true);
});

test("editing an agent that has triggers keeps them when saving", async () => {
  const user = userEvent.setup();
  setup(stateWith([withTriggers]), "a1");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit agent" }));
  expect((form.getByLabelText(/^Wait between runs/) as HTMLInputElement).value).toBe("3");
  await user.type(form.getByLabelText("Name"), " v2");
  await user.click(form.getByRole("button", { name: "Save agent" }));
  await waitFor(() => expect(api.updateOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.updateOpsAgent.mock.calls[0]?.[2]).toMatchObject({ triggers: { onSourceChange: ["s2"], debounceHours: 3 } });
});

test("editing keeps config fields the form does not show", async () => {
  const user = userEvent.setup();
  const future = agent({ config: { ...agentConfig(), futureField: "keep me" } as never });
  setup(stateWith([future]), "a1");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await user.click(within(screen.getByRole("region", { name: "Edit agent" })).getByRole("button", { name: "Save agent" }));
  await waitFor(() => expect(api.updateOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.updateOpsAgent.mock.calls[0]?.[2]).toMatchObject({ futureField: "keep me" });
});

test("the detail shows the triggers with the source names and the wait", async () => {
  setup(stateWith([withTriggers]), "a1");
  expect(await screen.findByText("Also runs when Metrics server changes, at most once every 3 h.")).toBeTruthy();
});

test("the detail says when there is no wait, and shows nothing without triggers", async () => {
  const noWait = agent({ config: agentConfig({ triggers: { onSourceChange: ["s2"], debounceHours: 0 } }) });
  setup(stateWith([noWait]), "a1");
  expect(await screen.findByText("Also runs when Metrics server changes, with no wait between runs.")).toBeTruthy();
});

test("an agent with no triggers shows no trigger line", async () => {
  setup(stateWith(), "a1");
  await screen.findByText("Ask this agent a question");
  expect(screen.queryByText(/Also runs when/)).toBeNull();
});

test("a trigger source that is gone is shown by its id", async () => {
  const orphan = agent({ config: agentConfig({ triggers: { onSourceChange: ["gone"], debounceHours: 1 } }) });
  setup(stateWith([orphan]), "a1");
  expect(await screen.findByText("Also runs when gone changes, at most once every 1 h.")).toBeTruthy();
});

test("Ask sends the question with the chosen project, confirms, clears the box and reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup(stateWith([withTriggers]), "a1");
  const ask = await screen.findByLabelText("Ask this agent a question");
  const send = screen.getByRole("button", { name: "Ask" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  await user.type(ask, "  Why did revenue move?  ");
  await user.selectOptions(screen.getByLabelText("About"), "p1");
  await user.click(send);
  await waitFor(() => expect(api.askOpsAgent).toHaveBeenCalledWith("a1", "Why did revenue move?", "p1"));
  expect(await screen.findByText("Question sent. The answer arrives as a report that starts with your question.")).toBeTruthy();
  expect((ask as HTMLTextAreaElement).value).toBe("");
  expect(state.reload).toHaveBeenCalled();
});

test("Ask without a project sends no project id", async () => {
  const user = userEvent.setup();
  setup(stateWith([withTriggers]), "a1");
  await user.type(await screen.findByLabelText("Ask this agent a question"), "How are we doing?");
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await waitFor(() => expect(api.askOpsAgent).toHaveBeenCalledWith("a1", "How are we doing?", undefined));
});

test("Ask shows the server refusal and keeps the question", async () => {
  const user = userEvent.setup();
  api.askOpsAgent.mockRejectedValueOnce(new Error("operations are paused")).mockRejectedValueOnce("nope");
  setup(stateWith(), "a1");
  const ask = await screen.findByLabelText("Ask this agent a question");
  await user.type(ask, "Anything?");
  await user.click(screen.getByRole("button", { name: "Ask" }));
  expect((await screen.findByRole("alert")).textContent).toBe("operations are paused");
  expect((ask as HTMLTextAreaElement).value).toBe("Anything?");
  expect(screen.getByLabelText("About")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not ask the agent."));
});

test("a blank question is never sent", async () => {
  const user = userEvent.setup();
  setup(stateWith(), "a1");
  await user.type(await screen.findByLabelText("Ask this agent a question"), "   ");
  expect((screen.getByRole("button", { name: "Ask" }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.askOpsAgent).not.toHaveBeenCalled();
});

test("an agent without projects has no project picker", async () => {
  const noProjects = agent({ config: agentConfig({ projects: [] }) });
  setup(stateWith([noProjects]), "a1");
  await screen.findByLabelText("Ask this agent a question");
  expect(screen.queryByLabelText("About")).toBeNull();
});

test("an archived agent cannot be asked", async () => {
  setup(stateWith([agent({ state: "archived" })]), "a1");
  await screen.findByText(/archived and read-only/);
  expect(screen.queryByLabelText("Ask this agent a question")).toBeNull();
});

test("the runs table labels the new triggers", async () => {
  api.fetchOpsRuns.mockResolvedValue([run({ id: "r2", trigger: "source-change" }), run({ id: "r3", trigger: "follow-up" }), run({ id: "r4", trigger: "ask" })]);
  setup(stateWith(), "a1");
  expect(await screen.findByText("Source change")).toBeTruthy();
  expect(screen.getByText("Follow-up")).toBeTruthy();
  expect(screen.getByText("Question")).toBeTruthy();
});
