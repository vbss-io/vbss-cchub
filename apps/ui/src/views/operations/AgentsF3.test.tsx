import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import { agent, agentConfig, agentDetail, NOW, operationsState, pauseControls, project, run, source, stats, withoutNextRuns } from "../../test-support/operations-fixtures";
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
});

afterEach(() => {
  vi.useRealTimers();
});

const others = [agent({ id: "a1", name: "Cost watcher" }), agent({ id: "a2", name: "Usage reader" }), agent({ id: "a3", name: "Old reader", state: "archived" }), agent({ id: "a4", name: "Risk reader", state: "paused" })];

const setup = (state: OperationsState, selectedId: string | null = null) => {
  const onSelect = vi.fn();
  const view = render(<AgentsTab state={withoutNextRuns(state)} now={NOW} pause={pauseControls()} selectedId={selectedId} onSelect={onSelect} onOpenChain={vi.fn()} />);
  return { state, onSelect, ...view };
};

const stateWith = (agents = others) => operationsState({ agents, sources: [source()], projects: [project()] });

const openBlank = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  return within(screen.getByRole("region", { name: "New agent" }));
};

const permissions = (form: ReturnType<typeof within>) => within(form.getByText("Permissions").closest("fieldset") as HTMLElement);

test("the form explains both permission levels and starts on Read only", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const box = permissions(await openBlank(user));
  const read = box.getByRole("radio", { name: /^Read only/ }) as HTMLInputElement;
  const actions = box.getByRole("radio", { name: /Hub actions/ }) as HTMLInputElement;
  expect(read.checked).toBe(true);
  expect(actions.checked).toBe(false);
  expect(box.getByText(/It cannot change anything in the Hub/)).toBeTruthy();
  expect(box.getByText(/create decisions, notify you, open investigations and propose delegations that you approve/)).toBeTruthy();
});

test("a default agent sends no permissions", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openBlank(user);
  await user.type(form.getByLabelText("Name"), "Plain");
  await user.type(form.getByLabelText(/^Objective/), "Keep watch");
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  expect(Object.keys(api.createOpsAgent.mock.calls[0]?.[1] as object)).not.toContain("permissions");
});

test("choosing Hub actions and consulted agents sends them", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openBlank(user);
  await user.type(form.getByLabelText("Name"), "Chief");
  await user.type(form.getByLabelText(/^Objective/), "Summarize");
  const box = permissions(form);
  await user.click(box.getByRole("radio", { name: /Hub actions/ }));
  expect((box.getByRole("radio", { name: /Hub actions/ }) as HTMLInputElement).checked).toBe(true);
  await user.click(box.getByRole("checkbox", { name: "Usage reader" }));
  await user.click(box.getByRole("checkbox", { name: "Cost watcher" }));
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ permissions: { level: "hub-actions", consults: ["a2", "a1"] } });
});

test("the consult picker offers other agents, never archived ones", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const box = permissions(await openBlank(user));
  const names = box.getAllByRole("checkbox").map((input) => (input as HTMLInputElement).parentElement?.textContent);
  expect(names).toEqual(["Cost watcher", "Usage reader", "Risk reader"]);
});

test("editing an agent never offers it to itself and keeps what it already consults", async () => {
  const user = userEvent.setup();
  const editing = agent({ id: "a1", name: "Cost watcher", config: agentConfig({ permissions: { level: "hub-actions", consults: ["a2", "a3"] } }) });
  setup(stateWith([editing, ...others.slice(1)]), "a1");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit agent" }));
  const box = permissions(form);
  expect(box.queryByRole("checkbox", { name: "Cost watcher" })).toBeNull();
  expect((box.getByRole("radio", { name: /Hub actions/ }) as HTMLInputElement).checked).toBe(true);
  expect((box.getByRole("checkbox", { name: "Usage reader" }) as HTMLInputElement).checked).toBe(true);
  expect((box.getByRole("checkbox", { name: "Old reader (archived)" }) as HTMLInputElement).checked).toBe(true);
  await user.click(box.getByRole("checkbox", { name: "Usage reader" }));
  await user.click(form.getByRole("button", { name: "Save agent" }));
  await waitFor(() => expect(api.updateOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.updateOpsAgent.mock.calls[0]?.[2]).toMatchObject({ permissions: { level: "hub-actions", consults: ["a3"] } });
});

test("the Briefing template starts from hub actions with nobody consulted and says what it delivers", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  await user.click(screen.getByRole("button", { name: "New agent" }));
  const template = screen.getByRole("button", { name: /Briefing/ });
  expect(within(template).getByText(/one summary with the decisions that need you/)).toBeTruthy();
  await user.click(template);
  const form = within(screen.getByRole("region", { name: "New agent" }));
  expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("Briefing");
  expect((form.getByLabelText(/^Objective/) as HTMLTextAreaElement).value).toMatch(/what changed, usage and paying users, problems, gaps, opportunities, and up to 3 decisions/);
  const box = permissions(form);
  expect((box.getByRole("radio", { name: /Hub actions/ }) as HTMLInputElement).checked).toBe(true);
  for (const input of box.getAllByRole("checkbox")) expect((input as HTMLInputElement).checked).toBe(false);
  await user.click(box.getByRole("checkbox", { name: "Usage reader" }));
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.createOpsAgent.mock.calls[0]?.[0]).toBe("Briefing");
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ permissions: { level: "hub-actions", consults: ["a2"] } });
});

test("the consult picker says the agents are loading, failed or absent instead of claiming there are none", async () => {
  const user = userEvent.setup();
  const view = setup(operationsState({ agents: LOADING, sources: [source()], projects: [project()] }));
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  expect(permissions(within(screen.getByRole("region", { name: "New agent" }))).getByText("Loading the agents...")).toBeTruthy();
  view.unmount();
  setup(operationsState({ agents: failedOf("agents down"), sources: [source()], projects: [project()] }));
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  expect(permissions(within(screen.getByRole("region", { name: "New agent" }))).getByText("agents down")).toBeTruthy();
});

test("the consult picker says there is nobody to ask when there is no other agent", async () => {
  const user = userEvent.setup();
  setup(operationsState({ agents: [], sources: [source()], projects: [project()] }));
  const box = permissions(await openBlank(user));
  expect(box.getByText("No other agents yet. Create another agent to let this one ask it.")).toBeTruthy();
});

test("the form warns when the agents behind the consult picker are stale", async () => {
  const user = userEvent.setup();
  setup(operationsState({ agents: failedOf("agents down", others), sources: [source()], projects: [project()] }));
  const form = await openBlank(user);
  expect(form.getByRole("status").textContent).toBe("Showing the agents from Today 11:00; refresh failed: agents down");
  expect(permissions(form).getByRole("checkbox", { name: "Usage reader" })).toBeTruthy();
});

test("the detail summarizes read only permissions with nobody consulted", async () => {
  setup(stateWith(), "a1");
  expect(await screen.findByText("Read only")).toBeTruthy();
  expect(screen.getByText(/Asks no other agent/)).toBeTruthy();
});

test("the detail summarizes hub actions and the consulted agents by name", async () => {
  const chief = agent({ id: "a1", name: "Chief", config: agentConfig({ permissions: { level: "hub-actions", consults: ["a2", "gone"] } }) });
  setup(stateWith([chief, ...others.slice(1)]), "a1");
  expect(await screen.findByText("Hub actions")).toBeTruthy();
  expect(screen.getByText(/May ask Usage reader, Unknown agent/)).toBeTruthy();
});

const talkedPanel = () => within(screen.getByRole("region", { name: "Stats" }));

test("the detail lists who the agent talked with, asked and answered, by agent name", async () => {
  api.fetchOpsStats.mockResolvedValue(
    stats({
      talkedWith: [
        { agentId: "a2", asked: 3, answered: 1 },
        { agentId: "a4", asked: 0, answered: 2 },
      ],
    }),
  );
  setup(stateWith(), "a1");
  await screen.findByText("Average cost");
  const list = within(talkedPanel().getByRole("list", { name: "Talked with" }));
  const items = list.getAllByRole("listitem").map((item) => item.textContent);
  expect(items).toEqual(["Usage reader asked 3, answered 1", "Risk reader asked 0, answered 2"]);
  expect(talkedPanel().queryByText("stale")).toBeNull();
});

test("the detail says nothing was talked about when the list is empty or missing", async () => {
  setup(stateWith(), "a1");
  await screen.findByText("Average cost");
  expect(talkedPanel().getByText("This agent did not talk with other agents in this window.")).toBeTruthy();
});

test("an older hub without the talked-with list is tolerated", async () => {
  const { talkedWith: _omitted, ...legacy } = stats();
  api.fetchOpsStats.mockResolvedValue(legacy);
  setup(stateWith(), "a1");
  await screen.findByText("Average cost");
  expect(talkedPanel().getByText("This agent did not talk with other agents in this window.")).toBeTruthy();
});

test("the talked-with counts are stale when the stats refresh failed", async () => {
  api.fetchOpsStats.mockResolvedValue(stats({ talkedWith: [{ agentId: "a2", asked: 3, answered: 1 }] }));
  const state = stateWith();
  const view = setup(state, "a1");
  await screen.findByText("Average cost");
  api.fetchOpsStats.mockRejectedValue(new Error("stats blip"));
  view.rerender(<AgentsTab state={withoutNextRuns({ ...state, version: 2 })} now={NOW} pause={pauseControls()} selectedId="a1" onSelect={view.onSelect} onOpenChain={vi.fn()} />);
  await waitFor(() => expect(within(talkedPanel().getByRole("list", { name: "Talked with" })).getAllByText("stale")).toHaveLength(2));
});

test("while the stats load there is no talked-with section", async () => {
  api.fetchOpsStats.mockReturnValue(new Promise(() => undefined));
  setup(stateWith(), "a1");
  expect(await screen.findByText("Loading the stats...")).toBeTruthy();
  expect(screen.queryByText("Talked with")).toBeNull();
});

test("Run now says the run started", async () => {
  const user = userEvent.setup();
  const { state } = setup(stateWith(), "a1");
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  expect((await screen.findByText("Run started.")).getAttribute("role")).toBe("status");
  expect(state.reload).toHaveBeenCalled();
});

test("Run now says Queued when the hub answers that the global queue is busy", async () => {
  const user = userEvent.setup();
  api.runOpsAgent.mockResolvedValue({ run: run({ status: "waiting", taskId: null }), queued: true });
  setup(stateWith(), "a1");
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  expect(await screen.findByText("Queued behind another run. It starts when the hub is free.")).toBeTruthy();
  expect(screen.queryByText("Run started.")).toBeNull();
});

test("Run now treats a waiting run as queued even without the flag, and the runs table labels it Queued", async () => {
  const user = userEvent.setup();
  api.runOpsAgent.mockResolvedValue({ run: run({ status: "waiting" }) });
  api.fetchOpsRuns.mockResolvedValue([run({ id: "r9", status: "waiting" })]);
  setup(stateWith(), "a1");
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  expect(await screen.findByText(/Queued behind another run/)).toBeTruthy();
  expect(within(await screen.findByRole("table")).getByText("Queued")).toBeTruthy();
});

test("starting another run clears the earlier notice", async () => {
  const user = userEvent.setup();
  api.runOpsAgent.mockResolvedValueOnce({ run: run() }).mockRejectedValueOnce(new Error("operations are paused"));
  setup(stateWith(), "a1");
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  await screen.findByText("Run started.");
  await user.click(screen.getByRole("button", { name: "Run now" }));
  expect((await screen.findByRole("alert")).textContent).toBe("operations are paused");
  expect(screen.queryByText("Run started.")).toBeNull();
});

test("the runs table labels the collaboration triggers", async () => {
  api.fetchOpsRuns.mockResolvedValue([run({ id: "r2", trigger: "request" }), run({ id: "r3", trigger: "answers" })]);
  setup(stateWith(), "a1");
  expect(await screen.findByText("Request")).toBeTruthy();
  expect(screen.getByText("Answers")).toBeTruthy();
});
