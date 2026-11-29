import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsDecision } from "../../operations-types";
import { agent, decision, notification, NOW, operationsState, project } from "../../test-support/operations-fixtures";
import { DecisionsInbox } from "./DecisionsInbox";
import { NeedsAll, NeedsYou } from "./NeedsYou";

type Filter = { status?: string; projectId?: string; followUp?: string };

const api = vi.hoisted(() => ({
  approveOpsProposal: vi.fn(),
  rejectOpsProposal: vi.fn(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  mergeOpsDecision: vi.fn(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: Filter) => Promise<OpsDecision[]>>(),
}));

vi.mock("../../operations-api", () => api);

const DAY = 86_400_000;

const settled = (overrides: Partial<OpsDecision> = {}): OpsDecision =>
  decision({ id: "f1", question: "Roll out the new plan?", status: "resolved", resolution: "Chosen: Roll out", chosenOption: "Roll out", options: ["Roll out", "Wait"], followUpAt: NOW - DAY, outcome: null, outcomeAt: null, updatedAt: NOW - 8 * DAY, ...overrides });

let stored: OpsDecision[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  stored = [];
  api.updateOpsDecision.mockReset().mockResolvedValue({});
  api.markOpsNotificationRead.mockReset().mockResolvedValue({});
  api.fetchOpsDecisions.mockReset().mockImplementation(async (filter = {}) => stored.filter((item) => filter.status === undefined || item.status === filter.status));
});

afterEach(() => {
  vi.useRealTimers();
});

const needs = (state: OperationsState, props: Partial<Parameters<typeof NeedsYou>[0]> = {}) => {
  const onOpenProject = vi.fn();
  const onOpenReport = vi.fn();
  render(<NeedsYou state={state} now={NOW} onSeeAll={vi.fn()} onOpenReport={onOpenReport} onOpenAgent={vi.fn()} onOpenProject={onOpenProject} {...props} />);
  return { onOpenProject, onOpenReport };
};

const card = (name: string) => within(screen.getByRole("listitem", { name }));

test("a monitor notification shows Monitor as its author and opens the project it is about", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { onOpenProject } = needs(operationsState({ projects: [project({ id: "p1", name: "Platform" })], notifications: [notification({ id: "m1", agentId: null, runId: null, severity: "critical", title: "Platform: Net revenue is 1,250 (limit 1,000)" })] }));
  const item = card("Platform: Net revenue is 1,250 (limit 1,000)");
  expect(item.getByText(/^Monitor · /)).toBeTruthy();
  await user.click(item.getByRole("button", { name: "Open project Platform" }));
  expect(onOpenProject).toHaveBeenCalledWith("p1");
});

test("an agent notification keeps its agent name and has no Open project button", () => {
  needs(operationsState({ agents: [agent()], projects: [project()], notifications: [notification({ id: "n1", title: "Platform: spend doubled" })] }));
  const item = card("Platform: spend doubled");
  expect(item.getByText(/^Cost watcher · /)).toBeTruthy();
  expect(item.queryByRole("button", { name: /Open project/ })).toBeNull();
});

test("a monitor notification whose project is not known has no Open project button, and the longest project name wins", () => {
  needs(
    operationsState({
      projects: [project({ id: "p1", name: "Platform" }), project({ id: "p2", name: "Platform Cloud" })],
      notifications: [notification({ id: "m1", agentId: null, title: "Other: value is 1" }), notification({ id: "m2", agentId: null, title: "Platform Cloud: value is 2" }), notification({ id: "m3", agentId: null, title: "Whatever", projectId: "p1" })],
    }),
  );
  expect(card("Other: value is 1").queryByRole("button", { name: /Open project/ })).toBeNull();
  expect(card("Platform Cloud: value is 2").getByRole("button", { name: "Open project Platform Cloud" })).toBeTruthy();
  expect(card("Whatever").getByRole("button", { name: "Open project Platform" })).toBeTruthy();
});

test("without a way to open a project the monitor card has no button", () => {
  render(<NeedsYou state={operationsState({ projects: [project()], notifications: [notification({ id: "m1", agentId: null, title: "Platform: v" })] })} now={NOW} onSeeAll={vi.fn()} onOpenReport={vi.fn()} onOpenAgent={vi.fn()} />);
  expect(screen.queryByRole("button", { name: /Open project/ })).toBeNull();
  expect(screen.getByText(/^Monitor · /)).toBeTruthy();
});

test("a follow-up that is due appears in Needs you with the choice and the resolution", async () => {
  stored = [settled()];
  needs(operationsState({ projects: [project()], decisions: [], proposals: [], notifications: [] }));
  const item = await waitFor(() => card("Follow up: Roll out the new plan?"));
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ followUp: "due" });
  expect(item.getByText("Follow up: Roll out the new plan?")).toBeTruthy();
  expect(item.getByText("Roll out")).toBeTruthy();
  expect(item.getByText(/Follow-up was due/)).toBeTruthy();
});

test("a decision that is not due, or already has an outcome, or that an older hub returned anyway, is not a follow-up", async () => {
  stored = [settled({ id: "a", question: "Future one?", followUpAt: NOW + DAY }), settled({ id: "b", question: "Done one?", outcome: "It shipped" }), decision({ id: "c", question: "Still open?" })];
  needs(operationsState({ projects: [project()], decisions: [], proposals: [], notifications: [] }));
  await waitFor(() => expect(api.fetchOpsDecisions).toHaveBeenCalled());
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
});

test("Record outcome saves the text and keeps the choice and the note in the same patch", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [settled()];
  needs(operationsState({ projects: [project()], decisions: [], proposals: [], notifications: [] }));
  const item = await waitFor(() => card("Follow up: Roll out the new plan?"));
  await user.click(item.getByRole("button", { name: "Record outcome" }));
  const save = item.getByRole("button", { name: "Save outcome" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await user.type(item.getByLabelText("What happened"), "  It shipped on Monday  ");
  expect(item.getByText("20 of 2000 characters")).toBeTruthy();
  await user.click(save);
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("f1", { status: "resolved", chosenOption: "Roll out", resolution: "Chosen: Roll out", outcome: "It shipped on Monday" }));
});

test("Record outcome can be cancelled and refuses a text over 2000 characters", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [settled()];
  needs(operationsState({ projects: [project()], decisions: [], proposals: [], notifications: [] }));
  const item = await waitFor(() => card("Follow up: Roll out the new plan?"));
  await user.click(item.getByRole("button", { name: "Record outcome" }));
  const area = item.getByLabelText("What happened") as HTMLTextAreaElement;
  await user.click(area);
  await user.paste("x".repeat(2001));
  expect(item.getByRole("alert").textContent).toBe("The outcome can have up to 2000 characters. It has 2001.");
  expect((item.getByRole("button", { name: "Save outcome" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(item.getByRole("button", { name: "Cancel" }));
  expect(item.getByRole("button", { name: "Record outcome" })).toBeTruthy();
  expect(api.updateOpsDecision).not.toHaveBeenCalled();
});

test("Ask me later offers 1, 3, 7 and 14 days and postpones by the chosen number", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [settled()];
  needs(operationsState({ projects: [project()], decisions: [], proposals: [], notifications: [] }));
  const item = await waitFor(() => card("Follow up: Roll out the new plan?"));
  const select = item.getByLabelText("Ask me again in") as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toEqual(["1 day", "3 days", "7 days", "14 days"]);
  expect(select.value).toBe("7");
  await user.selectOptions(select, "3");
  await user.click(item.getByRole("button", { name: "Ask me later" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("f1", { status: "resolved", chosenOption: "Roll out", resolution: "Chosen: Roll out", followUpInDays: 3 }));
});

test("a failed follow-up request leaves Needs you as it was, with no error from the optional call", async () => {
  api.fetchOpsDecisions.mockRejectedValue(new Error("Not found"));
  needs(operationsState({ projects: [project()], decisions: [decision({ id: "d1", question: "Open one?" })], proposals: [], notifications: [] }));
  await waitFor(() => expect(api.fetchOpsDecisions).toHaveBeenCalled());
  expect(screen.getByRole("listitem", { name: "Open one?" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

const inbox = async (props: Partial<Parameters<typeof DecisionsInbox>[0]> = {}) => {
  const view = render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={vi.fn(async () => undefined)} onOpenReport={vi.fn()} {...props} />);
  await screen.findByRole("group", { name: "Decision status" });
  return view;
};

test("the Follow-up due pill counts the due ones, opens them as follow-up cards, and is absent when none are due", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [settled(), settled({ id: "f2", question: "Change vendor?" }), settled({ id: "f3", question: "Not yet?", followUpAt: NOW + DAY })];
  await inbox();
  const pill = await screen.findByRole("button", { name: "Follow-up due (2)" });
  expect(pill.getAttribute("aria-pressed")).toBe("false");
  await user.click(pill);
  expect(pill.getAttribute("aria-pressed")).toBe("true");
  const list = within(await screen.findByRole("list", { name: "Follow-ups due" }));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  expect(list.getByRole("listitem", { name: "Follow up: Change vendor?" })).toBeTruthy();
});

test("no pill when nothing is due, and an older hub that returns every decision shows none either", async () => {
  stored = [decision({ id: "o", question: "Open?" }), settled({ followUpAt: undefined })];
  await inbox();
  await waitFor(() => expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ followUp: "due" }));
  expect(screen.queryByRole("button", { name: /Follow-up due/ })).toBeNull();
});

test("the follow-up view in a project is scoped to the project", async () => {
  stored = [settled({ projects: ["p1"] })];
  await inbox({ projectId: "p1" });
  await screen.findByRole("button", { name: "Follow-up due (1)" });
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ followUp: "due", projectId: "p1" });
});

test("when the last follow-up is handled the empty view says so", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [settled()];
  const onChanged = vi.fn(async () => {
    stored = [];
  });
  const view = await inbox({ onChanged });
  await user.click(await screen.findByRole("button", { name: "Follow-up due (1)" }));
  const item = within(await screen.findByRole("listitem", { name: "Follow up: Roll out the new plan?" }));
  await user.click(item.getByRole("button", { name: "Ask me later" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  view.rerender(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={2} onChanged={onChanged} onOpenReport={vi.fn()} />);
  expect(await screen.findByText("No follow-ups are due.")).toBeTruthy();
});

test("a resolved decision shows its outcome and the date, or the date of its follow-up", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [
    settled({ id: "o1", question: "With outcome?", outcome: "Rolled out in week 3", outcomeAt: NOW - 2 * DAY, followUpAt: null }),
    settled({ id: "o2", question: "Waiting?", followUpAt: NOW + 5 * DAY }),
    settled({ id: "o3", question: "Plain?", followUpAt: null, chosenOption: null, resolution: "Done" }),
  ];
  await inbox();
  await user.click(screen.getByRole("button", { name: /^Resolved/ }));
  await screen.findByRole("list", { name: "Resolved decisions" });
  const withOutcome = card("With outcome?");
  expect(withOutcome.getByText("Rolled out in week 3")).toBeTruthy();
  expect(withOutcome.getByText(/^Outcome on /)).toBeTruthy();
  expect(withOutcome.queryByText(/^Follow-up on /)).toBeNull();
  expect(card("Waiting?").getByText(/^Follow-up on /)).toBeTruthy();
  expect(card("Plain?").queryByText(/^Follow-up on /)).toBeNull();
  expect(card("Plain?").queryByText(/^Outcome/)).toBeNull();
});

const openCard = (overrides: Partial<OpsDecision> = {}) => decision({ id: "d1", question: "Keep the item?", options: ["Keep", "Remove"], ...overrides });

test("an option with the follow-up box on sends followUpInDays 7 with the choice", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [openCard()];
  await inbox();
  const item = within(await screen.findByRole("listitem", { name: "Keep the item?" }));
  const box = item.getByRole("checkbox", { name: "Check the result in" }) as HTMLInputElement;
  expect(box.checked).toBe(true);
  expect((item.getByLabelText("Days until the follow-up") as HTMLInputElement).value).toBe("7");
  await user.click(item.getByRole("button", { name: "Keep" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep", followUpInDays: 7 }));
});

test("the number of days can be changed, and turning the box off sends no follow-up", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [openCard()];
  await inbox();
  const item = within(await screen.findByRole("listitem", { name: "Keep the item?" }));
  const days = item.getByLabelText("Days until the follow-up");
  await user.clear(days);
  await user.type(days, "30");
  await user.click(item.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "resolved", chosenOption: "Remove", resolution: "Chosen: Remove", followUpInDays: 30 }));
  await user.click(item.getByRole("checkbox", { name: "Check the result in" }));
  expect((days as HTMLInputElement).disabled).toBe(true);
  await user.click(item.getByRole("button", { name: "Keep" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep" }));
});

test("days outside 1 to 365 are refused and the options wait", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [openCard()];
  await inbox();
  const item = within(await screen.findByRole("listitem", { name: "Keep the item?" }));
  const days = item.getByLabelText("Days until the follow-up");
  await user.clear(days);
  await user.type(days, "400");
  expect(item.getByRole("alert").textContent).toBe("Days must be a whole number from 1 to 365.");
  expect((item.getByRole("button", { name: "Keep" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a decision with no options has the box off until the resolve form opens, and then confirm sends the days only when ticked", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  stored = [openCard({ options: [] })];
  await inbox();
  const item = within(await screen.findByRole("listitem", { name: "Keep the item?" }));
  expect(item.queryByRole("checkbox", { name: "Check the result in" })).toBeNull();
  await user.click(item.getByRole("button", { name: "Resolve" }));
  const box = item.getByRole("checkbox", { name: "Check the result in" }) as HTMLInputElement;
  expect(box.checked).toBe(false);
  await user.click(item.getByRole("button", { name: "Confirm resolved" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "resolved" }));
  await user.click(box);
  await user.click(item.getByRole("button", { name: "Confirm resolved" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "resolved", followUpInDays: 7 }));
});

test("Needs you all lists a due follow-up through the inbox pill and the monitor card button", async () => {
  stored = [settled()];
  render(<NeedsAll state={operationsState({ projects: [project()], agents: [agent()], notifications: [notification({ id: "m", agentId: null, severity: "critical", title: "Platform: Visits is 3" })] })} now={NOW} onOpenReport={vi.fn()} onOpenAgent={vi.fn()} onOpenProject={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "Follow-up due (1)" })).toBeTruthy();
  const alerts = within(screen.getByRole("list", { name: "Critical alerts" }));
  expect(alerts.getByText(/^Monitor · /)).toBeTruthy();
  expect(alerts.getByRole("button", { name: "Open project Platform" })).toBeTruthy();
});
