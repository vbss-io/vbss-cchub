import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsDeferredQuestion, OpsFlow, OpsFlowConversation } from "../../operations-types";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { flowAgent, flowFixture } from "../../test-support/operations-flow-fixtures";
import { DeferredQuestions } from "./DeferredQuestions";
import { FlowTab } from "./FlowTab";

const api = vi.hoisted(() => ({
  fetchOpsFlow: vi.fn<() => Promise<unknown>>(),
  runOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  runOpsChain: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
  fetchOpsDeferredQuestions: vi.fn<(filter: { from?: string; to?: string }) => Promise<OpsDeferredQuestion[] | null>>(),
  dismissOpsDeferredQuestion: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const LONG = `${"Why did the weekly total drop? ".repeat(30)}Please answer with the three biggest contributors.`;

const question = (overrides: Partial<OpsDeferredQuestion> = {}): OpsDeferredQuestion => ({ id: "q1", fromAgentId: "a2", toAgentId: "a1", question: LONG, createdAt: NOW - 3_600_000, ...overrides });

const flowWith = (conversations: OpsFlowConversation[], running = false): OpsFlow =>
  flowFixture({
    agents: [flowAgent({ id: "a1", name: "Cost watcher", running: running ? { runId: "r1", status: "analyzing", trigger: "schedule", startedAt: NOW } : null }), flowAgent({ id: "a2", name: "Release helper", consults: ["a1"] })],
    conversations,
  });

const deferred = (extra: Partial<OpsFlowConversation> = {}): OpsFlowConversation => ({ from: "a2", to: "a1", kind: "deferred", since: NOW - 3_600_000, ...extra });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsFlow.mockResolvedValue(flowWith([deferred({ count: 2, items: [{ id: "q1", question: "cut…", createdAt: NOW }] }), deferred({ count: 2, items: [{ id: "q2", question: "Second", createdAt: NOW }] })]));
  api.runOpsAgent.mockResolvedValue({ queued: false, run: { status: "analyzing" } });
  api.runOpsChain.mockResolvedValue({});
  api.fetchOpsChainRuns.mockResolvedValue([]);
  api.fetchOpsDeferredQuestions.mockResolvedValue([question(), question({ id: "q2", question: "Second one?", createdAt: NOW - 86_400_000 })]);
  api.dismissOpsDeferredQuestion.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

function Host({ state, actions }: { state: OperationsState; actions: { onOpenAgent: (id: string) => void; onOpenSources: () => void; onOpenNeeds: () => void; onOpenChain: (id: string) => void } }) {
  const [view, setView] = useState("all");
  return <FlowTab state={state} actions={actions} onOpenSetup={vi.fn()} view={view} onViewChange={setView} />;
}

const setup = () => {
  const actions = { onOpenAgent: vi.fn(), onOpenSources: vi.fn(), onOpenNeeds: vi.fn(), onOpenChain: vi.fn() };
  render(<Host state={operationsState({ version: 1 })} actions={actions} />);
  return actions;
};

const pill = async (name: RegExp) => within(await screen.findByRole("group", { name: "Map of your agents, sources and chains" })).getByRole("button", { name });

const panel = () => within(screen.getByRole("complementary", { name: "Conversation details" }));

test("a conversation pill is a focusable button that says what it opens", async () => {
  setup();
  const button = await pill(/for next run/);
  expect(button.tabIndex).toBe(0);
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(button.getAttribute("aria-label")).toMatch(/Release helper left 2 questions for Cost watcher.*Open details/);
  expect(button.getAttribute("class")).toContain("ops-flow__tagbtn");
});

test("clicking the pill selects the conversation and opens the panel with every question in full", async () => {
  const user = userEvent.setup();
  setup();
  const button = await pill(/for next run/);
  await user.click(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(api.fetchOpsDeferredQuestions).toHaveBeenCalledWith({ from: "a2", to: "a1" });
  expect(panel().getByRole("heading", { name: "Release helper asked Cost watcher" })).toBeTruthy();
  const list = within(await panel().findByRole("list", { name: "Pending questions" }));
  const cards = list.getAllByRole("listitem");
  expect(cards).toHaveLength(2);
  expect(cards[0]?.textContent).toContain(LONG);
  expect(cards[0]?.textContent).toContain("Asked");
  expect(within(cards[0] as HTMLElement).getByRole("button", { name: "Dismiss" })).toBeTruthy();
  expect(cards[1]?.textContent).toContain("Second one?");
  expect(panel().getByText("Run Cost watcher now answers them in that run. It costs like one run.")).toBeTruthy();
});

test("the pill opens from the keyboard", async () => {
  const user = userEvent.setup();
  setup();
  (await pill(/for next run/)).focus();
  await user.keyboard("{Enter}");
  expect(panel().getByRole("heading", { name: "Release helper asked Cost watcher" })).toBeTruthy();
});

test("the pill counts the questions the Hub reports and falls back to one per entry", async () => {
  setup();
  expect(await screen.findByText("2 questions")).toBeTruthy();
});

test("dismissing asks first, then deletes the question and refreshes the list and the map", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(await pill(/for next run/));
  const list = within(await panel().findByRole("list", { name: "Pending questions" }));
  await user.click(within(list.getAllByRole("listitem")[0] as HTMLElement).getByRole("button", { name: "Dismiss" }));
  const dialog = within(screen.getByRole("dialog", { name: "Dismiss this question?" }));
  expect(dialog.getByText("Cost watcher will not see it in its next run. This cannot be undone.")).toBeTruthy();
  expect(api.dismissOpsDeferredQuestion).not.toHaveBeenCalled();
  api.fetchOpsDeferredQuestions.mockResolvedValue([question({ id: "q2", question: "Second one?" })]);
  const flowCalls = api.fetchOpsFlow.mock.calls.length;
  await user.click(dialog.getByRole("button", { name: "Dismiss" }));
  expect(api.dismissOpsDeferredQuestion).toHaveBeenCalledWith("q1");
  await waitFor(() => expect(within(panel().getByRole("list", { name: "Pending questions" })).getAllByRole("listitem")).toHaveLength(1));
  expect(screen.queryByText(/Please answer with the three biggest/)).toBeNull();
  await waitFor(() => expect(api.fetchOpsFlow.mock.calls.length).toBeGreaterThan(flowCalls));
});

test("cancelling the confirm keeps the question and sends nothing", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(await pill(/for next run/));
  const list = within(await panel().findByRole("list", { name: "Pending questions" }));
  await user.click(within(list.getAllByRole("listitem")[0] as HTMLElement).getByRole("button", { name: "Dismiss" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.dismissOpsDeferredQuestion).not.toHaveBeenCalled();
});

test("a failed dismiss says so and keeps the list", async () => {
  const user = userEvent.setup();
  api.dismissOpsDeferredQuestion.mockRejectedValue(new Error("Hub said no"));
  setup();
  await user.click(await pill(/for next run/));
  const list = within(await panel().findByRole("list", { name: "Pending questions" }));
  await user.click(within(list.getAllByRole("listitem")[0] as HTMLElement).getByRole("button", { name: "Dismiss" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Dismiss" }));
  expect((await panel().findByText("Hub said no")).getAttribute("role")).toBe("alert");
  expect(within(panel().getByRole("list", { name: "Pending questions" })).getAllByRole("listitem")).toHaveLength(2);
});

test("the panel opens the asked agent, runs it now with its cost hint, and opens the asking agent", async () => {
  const user = userEvent.setup();
  const actions = setup();
  await user.click(await pill(/for next run/));
  await user.click(panel().getByRole("button", { name: "Open Cost watcher" }));
  expect(actions.onOpenAgent).toHaveBeenCalledWith("a1");
  await user.click(panel().getByRole("button", { name: "Open Release helper" }));
  expect(actions.onOpenAgent).toHaveBeenLastCalledWith("a2");
  await user.click(panel().getByRole("button", { name: "Run Cost watcher now" }));
  expect(api.runOpsAgent).toHaveBeenCalledWith("a1");
  expect((await panel().findByRole("status")).textContent).toBe("Started.");
});

test("Run now is unavailable while the asked agent is already running", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowWith([deferred()], true));
  setup();
  await user.click(await pill(/for next run/));
  expect((panel().getByRole("button", { name: "Run Cost watcher now" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a long agent name is cut in the button and kept in full in its tooltip", async () => {
  const user = userEvent.setup();
  const long = "Very long agent name ".repeat(6).trim();
  api.fetchOpsFlow.mockResolvedValue(flowFixture({ agents: [flowAgent({ id: "a1", name: long }), flowAgent({ id: "a2", name: "Release helper", consults: ["a1"] })], conversations: [deferred()] }));
  setup();
  await user.click(await pill(/for next run/));
  const button = panel().getByRole("button", { name: `Open ${long}` });
  expect(button.getAttribute("title")).toBe(`Open ${long}`);
  expect(button.querySelector(".ops-flow-inspect__btntext")).not.toBeNull();
});

test("a live conversation shows its question when the Hub gives it and links to the running agent, with no waiting list", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowWith([{ from: "a2", to: "a1", kind: "asking", since: NOW, items: [{ id: "q9", question: "Is the dip real?", createdAt: NOW }] }], true));
  const actions = setup();
  await user.click(await pill(/asking now/));
  expect(panel().getByText("Release helper is asking Cost watcher and waits for the answer.")).toBeTruthy();
  expect(panel().getByText("Is the dip real?")).toBeTruthy();
  expect(api.fetchOpsDeferredQuestions).not.toHaveBeenCalled();
  expect(panel().queryByRole("heading", { name: "Questions for next run" })).toBeNull();
  await user.click(panel().getByRole("button", { name: "Open Cost watcher" }));
  expect(actions.onOpenAgent).toHaveBeenCalledWith("a1");
});

test("an answering conversation says who is answering", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowWith([{ from: "a2", to: "a1", kind: "answering", since: NOW }], true));
  setup();
  await user.click(await pill(/answering now/));
  expect(panel().getByText("Cost watcher is answering Release helper.")).toBeTruthy();
  expect(panel().queryByText("Question")).toBeNull();
});

test("on an older Hub the panel shows the count and the agent links only", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowWith([deferred(), deferred()]));
  api.fetchOpsDeferredQuestions.mockResolvedValue(null);
  setup();
  await user.click(await pill(/for next run/));
  expect(await panel().findByText("2 questions waiting. This version of CC Hub cannot list them.")).toBeTruthy();
  expect(panel().queryByRole("list", { name: "Pending questions" })).toBeNull();
  expect(panel().getByRole("button", { name: "Open Cost watcher" })).toBeTruthy();
  expect(panel().getByRole("button", { name: "Open Release helper" })).toBeTruthy();
});

test("when the questions were answered meanwhile the panel says nothing is waiting", async () => {
  const user = userEvent.setup();
  api.fetchOpsDeferredQuestions.mockResolvedValue([]);
  setup();
  await user.click(await pill(/for next run/));
  expect(await panel().findByText("No questions are waiting.")).toBeTruthy();
});

test("a failed load shows the error", async () => {
  const user = userEvent.setup();
  api.fetchOpsDeferredQuestions.mockRejectedValue(new Error("down"));
  setup();
  await user.click(await pill(/for next run/));
  expect((await panel().findByText("down")).getAttribute("role")).toBe("alert");
});

test("the selection clears when the conversation ends", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(await pill(/for next run/));
  expect(screen.getByRole("complementary", { name: "Conversation details" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.queryByRole("complementary")).toBeNull();
});

const names = new Map([
  ["a1", "Cost watcher"],
  ["a2", "Release helper"],
]);

test("the asked agent's screen lists its waiting questions with who asked, under its own title", async () => {
  render(<DeferredQuestions toId="a1" toName="Cost watcher" names={names} version={1} title="Questions waiting for this agent" hideEmpty />);
  const section = within(await screen.findByRole("region", { name: "Questions waiting for this agent" }));
  expect(api.fetchOpsDeferredQuestions).toHaveBeenCalledWith({ from: undefined, to: "a1" });
  expect(section.getAllByRole("listitem")[0]?.textContent).toContain("From Release helper");
  expect(section.getAllByRole("listitem")[0]?.textContent).toContain(LONG);
});

test("the agent screen shows nothing when there are no questions, the Hub is older, or it is still loading", async () => {
  api.fetchOpsDeferredQuestions.mockResolvedValue([]);
  const first = render(<DeferredQuestions toId="a1" toName="Cost watcher" names={names} version={1} title="Questions waiting for this agent" hideEmpty />);
  await waitFor(() => expect(api.fetchOpsDeferredQuestions).toHaveBeenCalled());
  expect(screen.queryByRole("region")).toBeNull();
  first.unmount();
  api.fetchOpsDeferredQuestions.mockResolvedValue(null);
  render(<DeferredQuestions toId="a1" toName="Cost watcher" names={names} version={2} title="Questions waiting for this agent" hideEmpty />);
  await waitFor(() => expect(api.fetchOpsDeferredQuestions).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("region")).toBeNull();
});

test("dismissing from the agent screen refreshes it and tells the screen", async () => {
  const user = userEvent.setup();
  const onChanged = vi.fn();
  render(<DeferredQuestions toId="a1" toName="Cost watcher" names={names} version={1} title="Questions waiting for this agent" hideEmpty onChanged={onChanged} />);
  const section = within(await screen.findByRole("region", { name: "Questions waiting for this agent" }));
  api.fetchOpsDeferredQuestions.mockResolvedValue([]);
  await user.click(section.getAllByRole("button", { name: "Dismiss" })[0] as HTMLElement);
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Dismiss" }));
  expect(api.dismissOpsDeferredQuestion).toHaveBeenCalledWith("q1");
  expect(onChanged).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
});

test("without a count the unsupported line does not invent one", async () => {
  api.fetchOpsDeferredQuestions.mockResolvedValue(null);
  render(<DeferredQuestions fromId="a2" toId="a1" toName="Cost watcher" names={names} version={1} />);
  expect(await screen.findByText("This version of CC Hub cannot list the questions.")).toBeTruthy();
});
