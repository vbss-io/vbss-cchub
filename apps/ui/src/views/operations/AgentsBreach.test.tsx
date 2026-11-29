import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TRIGGER_LABEL } from "../../operations-model";
import { agent, agentConfig, agentDetail, NOW, operationsState, pauseControls, project, run, source, stats, withoutNextRuns } from "../../test-support/operations-fixtures";
import { AgentsTab } from "./AgentsTab";

const api = vi.hoisted(() => ({
  fetchOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDeferredQuestions: vi.fn<(filter: unknown) => Promise<unknown>>(),
  dismissOpsDeferredQuestion: vi.fn<(id: string) => Promise<unknown>>(),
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

const watching = agent({ id: "a9", name: "Limit watcher", config: agentConfig({ sources: ["s1"], triggers: { onSourceChange: [], debounceHours: 4, onBreach: true } }) });

const setup = (agents = [watching], selectedId: string | null = null) => render(<AgentsTab state={withoutNextRuns(operationsState({ agents, sources: [source()], projects: [project()] }))} now={NOW} pause={pauseControls()} selectedId={selectedId} onSelect={vi.fn()} onOpenChain={vi.fn()} />);

const openBlank = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  return within(screen.getByRole("region", { name: "New agent" }));
};

const fill = async (user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>) => {
  const [name, objective] = [form.getAllByRole("textbox")[0] as HTMLElement, form.getAllByRole("textbox")[1] as HTMLElement];
  await user.type(name, "Limit watcher");
  await user.type(objective, "Look into any number that crosses a limit");
};

test("the Run when a limit is crossed box is off, has a one-line cost hint, and reveals the wait", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  setup([]);
  const form = await openBlank(user);
  const box = form.getByRole("checkbox", { name: "Run when a limit is crossed" }) as HTMLInputElement;
  expect(box.checked).toBe(false);
  expect(form.getByText(/Each run costs tokens; the wait below and the daily limits still apply\./)).toBeTruthy();
  expect(form.queryByLabelText(/^Wait between runs/)).toBeNull();
  await user.click(box);
  expect((form.getByLabelText(/^Wait between runs/) as HTMLInputElement).value).toBe("6");
});

test("ticking it sends triggers.onBreach with the wait, even with no source trigger", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  setup([]);
  const form = await openBlank(user);
  await fill(user, form);
  await user.click(form.getByRole("checkbox", { name: "Run when a limit is crossed" }));
  await user.clear(form.getByLabelText(/^Wait between runs/));
  await user.type(form.getByLabelText(/^Wait between runs/), "12");
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalled());
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ triggers: { onSourceChange: [], debounceHours: 12, onBreach: true } });
});

test("without the box and without source triggers no triggers are sent, and the wait is validated when the box is on", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  setup([]);
  const form = await openBlank(user);
  await fill(user, form);
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalled());
  expect(api.createOpsAgent.mock.calls[0]?.[1]).not.toHaveProperty("triggers");
});

test("the wait is checked once the limit trigger is on", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  setup([]);
  const form = await openBlank(user);
  await fill(user, form);
  await user.click(form.getByRole("checkbox", { name: "Run when a limit is crossed" }));
  await user.clear(form.getByLabelText(/^Wait between runs/));
  await user.type(form.getByLabelText(/^Wait between runs/), "9999");
  expect(form.getByText("Wait between runs must be a number from 0 to 720.")).toBeTruthy();
});

test("editing an agent that runs on limits shows the box ticked and keeps it when saving, and unticking drops it", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  api.fetchOpsAgent.mockResolvedValue(agentDetail({ ...watching }));
  setup([watching], "a9");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit agent" }));
  const box = form.getByRole("checkbox", { name: "Run when a limit is crossed" }) as HTMLInputElement;
  expect(box.checked).toBe(true);
  expect((form.getByLabelText(/^Wait between runs/) as HTMLInputElement).value).toBe("4");
  await user.click(form.getByRole("button", { name: "Save agent" }));
  await waitFor(() => expect(api.updateOpsAgent).toHaveBeenCalled());
  expect(api.updateOpsAgent.mock.calls[0]?.[2]).toMatchObject({ triggers: { onSourceChange: [], debounceHours: 4, onBreach: true } });
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const again = within(screen.getByRole("region", { name: "Edit agent" }));
  await user.click(again.getByRole("checkbox", { name: "Run when a limit is crossed" }));
  await user.click(again.getByRole("button", { name: "Save agent" }));
  await waitFor(() => expect(api.updateOpsAgent).toHaveBeenCalledTimes(2));
  expect(api.updateOpsAgent.mock.calls[1]?.[2]).not.toHaveProperty("triggers");
});

test("the detail says the agent also runs when a limit is crossed, with the wait", async () => {
  api.fetchOpsAgent.mockResolvedValue(agentDetail({ ...watching }));
  setup([watching], "a9");
  expect(await screen.findByText("Also runs when a limit on a pinned number of its projects is crossed, at most once every 4 h.")).toBeTruthy();
});

test("the tokens per run hint says what the limit counts", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  setup([]);
  const form = await openBlank(user);
  expect(form.getByText(/The limit counts new input, cache writes and output\. Input read back from the cache is not counted/)).toBeTruthy();
});

test("a run shows both the tokens it read and the tokens that count toward the limit, and the trigger is named Limit crossed", async () => {
  api.fetchOpsAgent.mockResolvedValue(agentDetail({ ...watching }));
  api.fetchOpsRuns.mockResolvedValue([run({ id: "r1", trigger: "breach", tokensIn: 1_100_000, tokensOut: 3_400, tokensCounted: 250_000 }), run({ id: "r2", trigger: "manual", tokensIn: 12_000, tokensOut: 3_400 })]);
  setup([watching], "a9");
  const table = within(await screen.findByRole("table"));
  const rows = table.getAllByRole("row");
  expect(within(rows[1] as HTMLElement).getByText("Limit crossed")).toBeTruthy();
  expect(within(rows[1] as HTMLElement).getByText(/1\.1M in/)).toBeTruthy();
  const counted = within(rows[1] as HTMLElement).getByText(/counted$/);
  expect(counted.textContent).toBe("250k counted");
  expect(counted.getAttribute("title")).toContain("count toward the limit");
  expect(within(rows[2] as HTMLElement).queryByText(/counted$/)).toBeNull();
  expect(TRIGGER_LABEL.breach).toBe("Limit crossed");
});
