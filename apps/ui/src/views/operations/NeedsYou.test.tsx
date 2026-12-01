import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import type { OpsDecision, OpsDecisionStatus } from "../../operations-types";
import { decision, notification, NOW, operationsState, project, proposal } from "../../test-support/operations-fixtures";
import { NeedsAll, NeedsYou } from "./NeedsYou";

const api = vi.hoisted(() => ({
  approveOpsProposal: vi.fn<(id: string) => Promise<unknown>>(),
  rejectOpsProposal: vi.fn<(id: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  mergeOpsDecision: vi.fn<(id: string, into: string) => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: { status?: OpsDecisionStatus; projectId?: string }) => Promise<OpsDecision[]>>(),
  fetchOpsActOptions: vi.fn<(id: string) => Promise<unknown>>(),
  actOnOpsDecision: vi.fn<(id: string, body: unknown) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.approveOpsProposal.mockReset().mockResolvedValue(proposal({ status: "approved", taskId: "t9" }));
  api.rejectOpsProposal.mockReset().mockResolvedValue(proposal({ status: "rejected" }));
  api.updateOpsDecision.mockReset().mockResolvedValue({});
  api.mergeOpsDecision.mockReset().mockResolvedValue({});
  api.markOpsNotificationRead.mockReset().mockResolvedValue({});
  api.fetchOpsDecisions.mockReset().mockResolvedValue([]);
  api.fetchOpsActOptions.mockReset().mockResolvedValue(null);
  api.actOnOpsDecision.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState, onSeeAll: () => void = vi.fn()) => {
  const onOpenReport = vi.fn();
  const onOpenAgent = vi.fn();
  const view = render(<NeedsYou state={state} now={NOW} onSeeAll={onSeeAll} onOpenReport={onOpenReport} onOpenAgent={onOpenAgent} />);
  return { state, onSeeAll, onOpenReport, onOpenAgent, ...view };
};

const section = () => within(screen.getByRole("region", { name: "Needs you" }));

const card = (title: string) => within(screen.getByRole("listitem", { name: title }));

const items = () => Array.from(screen.getByRole("list", { name: "Needs you list" }).children);

const titles = () => items().map((item) => item.getAttribute("aria-label"));

const mixed = () =>
  operationsState({
    projects: [project()],
    decisions: [decision({ id: "d1", question: "Oldest decision?", createdAt: NOW - 9_000 })],
    proposals: [proposal({ id: "pr1", title: "Middle proposal", createdAt: NOW - 5_000 })],
    notifications: [notification({ id: "n1", title: "Newest note", createdAt: NOW - 1_000 }), notification({ id: "n2", title: "Second note", createdAt: NOW - 3_000 })],
  });

test("merges decisions, proposals and notifications, decisions first and the rest newest first", () => {
  setup(mixed());
  expect(titles()).toEqual(["Oldest decision?", "Newest note", "Second note"]);
});

test("a critical notification leads, then decisions by due date with the overdue first", () => {
  setup(
    operationsState({
      projects: [project()],
      decisions: [decision({ id: "d1", question: "Later one?", due: "2026-12-30" }), decision({ id: "d2", question: "Overdue one?", due: "2026-11-01" })],
      proposals: [proposal({ id: "pr1", title: "A proposal" })],
      notifications: [notification({ id: "n1", title: "Quiet note" }), notification({ id: "n2", title: "Server down", severity: "critical" })],
    }),
  );
  expect(titles()).toEqual(["Server down", "Overdue one?", "Later one?"]);
});

test("shows at most three items and See all (N) counts the whole list", async () => {
  const user = userEvent.setup();
  const { onSeeAll } = setup(mixed());
  expect(titles()).toEqual(["Oldest decision?", "Newest note", "Second note"]);
  expect(screen.queryByText("Middle proposal")).toBeNull();
  await user.click(section().getByRole("button", { name: "See all (4)" }));
  expect(onSeeAll).toHaveBeenCalledTimes(1);
});

test("See all is always offered, so the past and the non-open items stay reachable", async () => {
  const user = userEvent.setup();
  const { onSeeAll } = setup(operationsState({ notifications: [notification({ id: "a" })] }));
  expect(items()).toHaveLength(1);
  await user.click(section().getByRole("button", { name: "See all (1)" }));
  expect(onSeeAll).toHaveBeenCalledTimes(1);
});

test("Home lists open decisions only", () => {
  setup(operationsState({ decisions: [decision({ id: "d1", question: "Open one?" })] }));
  expect(api.fetchOpsDecisions.mock.calls.filter(([filter]) => filter?.status !== undefined)).toEqual([]);
  expect(titles()).toEqual(["Open one?"]);
});

test("is hidden when nothing needs the person, also while loading", () => {
  const empty = setup(operationsState({ decisions: [], proposals: [], notifications: [] }));
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  expect(empty.container.textContent).toBe("");
  empty.unmount();
  const loading = setup(operationsState({ decisions: LOADING, proposals: LOADING, notifications: LOADING }));
  expect(loading.container.textContent).toBe("");
});

test("resolved decisions, decided proposals and read notifications are not listed", () => {
  setup(
    operationsState({
      decisions: [decision({ id: "d1", question: "Done?", status: "resolved" }), decision({ id: "d2", question: "Seen?", status: "acknowledged" })],
      proposals: [proposal({ id: "p1", title: "Already approved", status: "approved" }), proposal({ id: "p2", title: "Turned down", status: "rejected" })],
      notifications: [notification({ id: "n1", title: "Old news", readAt: NOW })],
    }),
  );
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
});

test("a decision keeps its card actions: Open report, Acknowledge and a reload", async () => {
  const user = userEvent.setup();
  const { state, onOpenReport } = setup(operationsState({ decisions: [decision()] }));
  await user.click(card("Keep the item?").getByRole("button", { name: "Open report" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  await waitFor(() => expect(state.reload).toHaveBeenCalledTimes(1));
});

test("a decision offers Act on this once the server has the route, and acting reloads", async () => {
  const user = userEvent.setup();
  const options = { agents: [{ id: "a1", name: "Cost watcher", area: null, state: "active", suggested: true }], workspaces: [], suggestedQuestion: "Keep the item?", suggestedTitle: "Keep the item?", suggestedPrompt: "x" };
  api.fetchOpsActOptions.mockResolvedValue(options);
  const { state } = setup(operationsState({ decisions: [decision()] }));
  await user.click(await within(screen.getByRole("listitem", { name: "Keep the item?" })).findByRole("button", { name: "Investigate..." }));
  const dialog = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await user.click(await dialog.findByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(api.actOnOpsDecision).toHaveBeenCalledWith("d1", { kind: "investigate", agentId: "a1", question: "Keep the item?" }));
  await waitFor(() => expect(state.reload).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a refused act keeps the dialog open with the server message and still reloads", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockResolvedValue({ agents: [{ id: "a1", name: "Cost watcher", area: null, state: "active", suggested: true }], workspaces: [], suggestedQuestion: "Keep the item?", suggestedTitle: "t", suggestedPrompt: "x" });
  api.actOnOpsDecision.mockRejectedValue(new Error("Operations are paused"));
  const { state } = setup(operationsState({ decisions: [decision()] }));
  await user.click(await within(screen.getByRole("listitem", { name: "Keep the item?" })).findByRole("button", { name: "Investigate..." }));
  const dialog = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await user.click(await dialog.findByRole("button", { name: "Run investigation" }));
  expect(await dialog.findByText("Operations are paused")).toBeTruthy();
  await waitFor(() => expect(state.reload).toHaveBeenCalledTimes(1));
});

test("a decision without the route on the server shows no Act on this", async () => {
  setup(operationsState({ decisions: [decision()] }));
  await waitFor(() => expect(api.fetchOpsActOptions).toHaveBeenCalledWith("d1"));
  expect(screen.queryByRole("group", { name: "Run something first" })).toBeNull();
});

test("a refused decision update shows the server message, then a fallback", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValueOnce(new Error("decision not found")).mockRejectedValueOnce("nope");
  setup(operationsState({ decisions: [decision()] }));
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  expect((await screen.findByRole("alert")).textContent).toBe("decision not found");
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not update the decision."));
});

test("a pending proposal is a compact row with workspace, agent and a prompt preview", () => {
  setup(operationsState({ proposals: [proposal()] }));
  const row = card("Cap the batch size");
  expect(row.getByText("Workspace: main")).toBeTruthy();
  expect(row.getByText("Cost watcher")).toBeTruthy();
  expect(row.getByText("Lower the batch size to 50 in the export job and add a test.")).toBeTruthy();
  expect(row.getByRole("button", { name: "Review" })).toBeTruthy();
  expect(row.queryByRole("button", { name: "Approve" })).toBeNull();
});

test("Review opens the full proposal card in place with Approve and Reject", async () => {
  const user = userEvent.setup();
  setup(operationsState({ proposals: [proposal()] }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Review" }));
  const full = card("Cap the batch size");
  expect(full.getByRole("button", { name: "Approve" })).toBeTruthy();
  expect(full.getByRole("button", { name: "Reject" })).toBeTruthy();
  expect(full.queryByRole("button", { name: "Review" })).toBeNull();
  expect(items()).toHaveLength(1);
});

test("the proposing agent opens from the full card", async () => {
  const user = userEvent.setup();
  const { onOpenAgent } = setup(operationsState({ proposals: [proposal()] }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Review" }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Cost watcher" }));
  expect(onOpenAgent).toHaveBeenCalledWith("a1");
});

test("Approve asks first, naming the workspace, and Cancel backs out", async () => {
  const user = userEvent.setup();
  setup(operationsState({ proposals: [proposal()] }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Review" }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  const dialog = screen.getByRole("dialog", { name: 'Approve "Cap the batch size"?' });
  expect(within(dialog).getByText('Approving starts a delegated task in the workspace "main" with the prompt shown. Nothing runs until you approve.')).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.approveOpsProposal).not.toHaveBeenCalled();
});

test("confirming Approve sends the approval and reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup(operationsState({ proposals: [proposal()] }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Review" }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  await waitFor(() => expect(api.approveOpsProposal).toHaveBeenCalledWith("pr1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Reject sends the rejection straight away and reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup(operationsState({ proposals: [proposal()] }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Review" }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(api.rejectOpsProposal).toHaveBeenCalledWith("pr1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(api.approveOpsProposal).not.toHaveBeenCalled();
});

test("a refused decision shows the server message, then fixed fallbacks, and still reloads", async () => {
  const user = userEvent.setup();
  api.approveOpsProposal.mockRejectedValueOnce(new Error("proposal is not pending"));
  api.rejectOpsProposal.mockRejectedValueOnce("nope");
  const { state } = setup(operationsState({ proposals: [proposal()] }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Review" }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  expect((await screen.findByRole("alert")).textContent).toBe("proposal is not pending");
  await waitFor(() => expect(state.reload).toHaveBeenCalledTimes(1));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not reject the proposal."));
  await waitFor(() => expect(state.reload).toHaveBeenCalledTimes(2));
  api.approveOpsProposal.mockRejectedValueOnce("nope");
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not approve the proposal."));
});

test("an unread notification shows severity, title, body, agent and age, and Mark read reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup(operationsState({ notifications: [notification({ severity: "critical" })] }));
  const row = card("Spend doubled");
  expect(row.getByText("Critical")).toBeTruthy();
  expect(row.getByText("Daily spend doubled against the week before.")).toBeTruthy();
  expect(row.getByText("Cost watcher · 30m ago")).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(api.markOpsNotificationRead).toHaveBeenCalledWith("n1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
});

test("a notification without a body shows no empty paragraph", () => {
  setup(operationsState({ notifications: [notification({ body: "", severity: "info" })] }));
  const row = card("Spend doubled");
  expect(row.getByText("Info")).toBeTruthy();
  expect(row.queryByText("Daily spend doubled against the week before.")).toBeNull();
});

test("a refused Mark read shows the server message, then a fallback", async () => {
  const user = userEvent.setup();
  api.markOpsNotificationRead.mockRejectedValueOnce(new Error("notification not found")).mockRejectedValueOnce("nope");
  setup(operationsState({ notifications: [notification()] }));
  await user.click(card("Spend doubled").getByRole("button", { name: "Mark read" }));
  expect((await screen.findByText("notification not found")).getAttribute("role")).toBe("alert");
  await user.click(card("Spend doubled").getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(section().getByRole("alert").textContent).toBe("Could not mark the notification as read."));
});

test("a section that failed with nothing earlier shows its error beside the others", () => {
  setup(operationsState({ decisions: failedOf("decisions down"), notifications: [notification()] }));
  expect(section().getByRole("alert").textContent).toBe("decisions down");
  expect(section().getByText("Spend doubled")).toBeTruthy();
});

test("only a failure is enough to show the section, with no list", () => {
  setup(operationsState({ proposals: failedOf("proposals down"), decisions: [], notifications: [] }));
  expect(section().getByRole("alert").textContent).toBe("proposals down");
  expect(screen.queryByRole("list", { name: "Needs you list" })).toBeNull();
});

test("sections that failed after a good load keep their items under a banner each", () => {
  setup(operationsState({ decisions: failedOf("decisions down", [decision()]), proposals: failedOf("proposals down", [proposal()]), notifications: failedOf("notes down", [notification()]) }));
  const banners = screen.getAllByRole("status").map((node) => node.textContent);
  expect(banners).toContain("Showing the decisions from Today 11:00; refresh failed: decisions down");
  expect(banners).toContain("Showing the proposals from Today 11:00; refresh failed: proposals down");
  expect(banners).toContain("Showing the notifications from Today 11:00; refresh failed: notes down");
  expect(items()).toHaveLength(3);
});

const setupAll = (state: OperationsState) => {
  const onOpenReport = vi.fn();
  const onOpenAgent = vi.fn();
  const view = render(<NeedsAll state={state} now={NOW} onOpenReport={onOpenReport} onOpenAgent={onOpenAgent} />);
  return { state, onOpenReport, onOpenAgent, ...view };
};

const part = (name: string) => within(screen.getByRole("region", { name }));

const allDecisions = [
  decision({ id: "d1", question: "Open one?", status: "open" }),
  decision({ id: "d2", question: "Seen one?", status: "acknowledged" }),
  decision({ id: "d3", question: "Later one?", status: "snoozed", snoozedUntil: NOW + 86_400_000 }),
  decision({ id: "d4", question: "Done one?", status: "resolved", resolution: "Done" }),
  decision({ id: "d5", question: "Loose one?", status: "open", projects: [] }),
];

const serveDecisions = () => api.fetchOpsDecisions.mockImplementation(async (filter = {}) => allDecisions.filter((item) => filter.status === undefined || item.status === filter.status));

test("the full view has Decisions, Proposals and Notifications in that order", async () => {
  serveDecisions();
  setupAll(operationsState({ projects: [project()], proposals: [proposal()], notifications: [notification()] }));
  await screen.findByText("Open one?");
  const names = screen
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"))
    .filter((name) => name === "Decisions" || name === "Proposals" || name === "Notifications");
  expect(names).toEqual(["Decisions", "Proposals", "Notifications"]);
  expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
});

test("the full view puts critical alerts first, then decisions by due date with the overdue first, then the rest newest first", async () => {
  api.fetchOpsDecisions.mockImplementation(async () => [decision({ id: "late", question: "Late one?", due: "2026-12-24" }), decision({ id: "none", question: "Undated one?", due: null }), decision({ id: "over", question: "Overdue one?", due: "2026-11-01" }), decision({ id: "odd", question: "Odd one?", due: "whenever" })]);
  setupAll(
    operationsState({
      projects: [project()],
      proposals: [proposal({ id: "pa", title: "Older proposal", createdAt: NOW - 9_000 }), proposal({ id: "pb", title: "Newer proposal", createdAt: NOW - 1_000 })],
      notifications: [
        notification({ id: "n1", title: "Quiet note", severity: "info", createdAt: NOW - 100 }),
        notification({ id: "n2", title: "Old fire", severity: "critical", createdAt: NOW - 5_000 }),
        notification({ id: "n3", title: "New fire", severity: "critical", createdAt: NOW - 500 }),
        notification({ id: "n4", title: "Older note", severity: "warning", createdAt: NOW - 700 }),
      ],
    }),
  );
  await screen.findByText("Overdue one?");
  const order = screen
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"))
    .filter((name) => ["Critical alerts", "Decisions", "Proposals", "Notifications"].includes(name ?? ""));
  expect(order).toEqual(["Critical alerts", "Decisions", "Proposals", "Notifications"]);
  const titles = (name: string) => Array.from(part(name).getAllByRole("listitem")).map((item) => item.getAttribute("aria-label"));
  expect(titles("Critical alerts")).toEqual(["New fire", "Old fire"]);
  expect(Array.from(part("Decisions").getByRole("list", { name: "Open decisions" }).children).map((item) => item.getAttribute("aria-label"))).toEqual(["Overdue one?", "Late one?", "Undated one?", "Odd one?"]);
  expect(Array.from(part("Proposals").getByRole("list", { name: "Pending proposals" }).children).map((item) => item.getAttribute("aria-label"))).toEqual(["Newer proposal", "Older proposal"]);
  expect(titles("Notifications")).toEqual(["Quiet note", "Older note"]);
  expect(within(screen.getByRole("listitem", { name: "Overdue one?" })).getByText("Overdue")).toBeTruthy();
  expect(within(screen.getByRole("listitem", { name: "Late one?" })).queryByText("Overdue")).toBeNull();
  expect(within(screen.getByRole("listitem", { name: "Odd one?" })).queryByText("Overdue")).toBeNull();
});

test("on Home a decision that looks like another one offers Same decision against the loaded list", async () => {
  const user = userEvent.setup();
  const view = setup(operationsState({ decisions: [decision({ id: "d1", question: "Keep the item?" }), decision({ id: "d2", question: "Keep this item around?", similarTo: "d1" }), decision({ id: "d3", question: "Orphan?", similarTo: "gone" })] }));
  const similar = within(screen.getByRole("listitem", { name: "Keep this item around?" }));
  expect(similar.getByText("Looks similar to: Keep the item?")).toBeTruthy();
  expect(within(screen.getByRole("listitem", { name: "Orphan?" })).queryByRole("group", { name: "Looks similar" })).toBeNull();
  await user.click(similar.getByRole("button", { name: "Same decision" }));
  await waitFor(() => expect(api.mergeOpsDecision).toHaveBeenCalledWith("d2", "d1"));
  expect(view.state.reload).toHaveBeenCalled();
});

test("with only critical alerts the Notifications part says there are no others", async () => {
  serveDecisions();
  setupAll(operationsState({ notifications: [notification({ severity: "critical" })] }));
  expect(part("Critical alerts").getByText("Mark read")).toBeTruthy();
  expect(part("Notifications").getByText("No other unread notifications.")).toBeTruthy();
});

test("Decisions is the full inbox: Open by default, then Acknowledged, Snoozed and Resolved", async () => {
  const user = userEvent.setup();
  serveDecisions();
  setupAll(operationsState({ projects: [project()] }));
  expect(await part("Decisions").findByText("Open one?")).toBeTruthy();
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open" });
  expect(part("Decisions").queryByText("Seen one?")).toBeNull();
  for (const [pill, question] of [
    [/^Acknowledged/, "Seen one?"],
    [/^Snoozed/, "Later one?"],
    [/^Decided/, "Done one?"],
  ] as const) {
    await user.click(part("Decisions").getByRole("button", { name: pill }));
    expect(await part("Decisions").findByText(question)).toBeTruthy();
  }
});

test("a decision with no project is reachable and can be reopened from Resolved", async () => {
  const user = userEvent.setup();
  serveDecisions();
  const { state } = setupAll(operationsState({ projects: [project()] }));
  expect(await part("Decisions").findByText("Loose one?")).toBeTruthy();
  expect(api.fetchOpsDecisions).not.toHaveBeenCalledWith(expect.objectContaining({ projectId: expect.anything() }));
  await user.click(part("Decisions").getByRole("button", { name: /^Decided/ }));
  await user.click(await within(await screen.findByRole("listitem", { name: "Done one?" })).findByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d4", { status: "open" }));
  expect(state.reload).toHaveBeenCalled();
});

test("Proposals shows the pending ones newest first, with Approve and Reject", async () => {
  const user = userEvent.setup();
  serveDecisions();
  const { state } = setupAll(operationsState({ proposals: [proposal({ id: "a", title: "Older pending", createdAt: NOW - 5_000 }), proposal({ id: "b", title: "Newer pending", createdAt: NOW - 1_000 })] }));
  const list = part("Proposals").getByRole("list", { name: "Pending proposals" });
  expect(Array.from(list.children).map((item) => item.getAttribute("aria-label"))).toEqual(["Newer pending", "Older pending"]);
  await user.click(within(list.children[0] as HTMLElement).getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(api.rejectOpsProposal).toHaveBeenCalledWith("b"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  await user.click(within(list.children[1] as HTMLElement).getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  await waitFor(() => expect(api.approveOpsProposal).toHaveBeenCalledWith("a"));
});

test("past proposals sit in a collapsed Past proposals (N) with the full cards, task id included", () => {
  serveDecisions();
  setupAll(
    operationsState({
      proposals: [
        proposal({ id: "p1" }),
        proposal({ id: "p2", title: "Approved one", status: "approved", taskId: "task-42", decidedAt: NOW - 3_600_000 }),
        proposal({ id: "p3", title: "Refused one", status: "rejected", decidedAt: NOW - 120_000 }),
      ],
    }),
  );
  const details = screen.getByText("Past proposals (2)").closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  const past = within(details);
  expect(past.getByText("task-42")).toBeTruthy();
  expect(past.getByText(/Approved 1h ago/)).toBeTruthy();
  expect(past.getByText(/Rejected 2m ago. Nothing was started./)).toBeTruthy();
  expect(past.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(Array.from(past.getByRole("list", { name: "Past proposals" }).children).map((item) => item.getAttribute("aria-label"))).toEqual(["Refused one", "Approved one"]);
  expect(within(part("Proposals").getByRole("list", { name: "Pending proposals" })).getAllByRole("listitem")).toHaveLength(1);
});

test("without past proposals there is no Past proposals, and without pending ones it says so", () => {
  serveDecisions();
  const none = setupAll(operationsState({ proposals: [] }));
  expect(screen.queryByText(/Past proposals/)).toBeNull();
  expect(part("Proposals").getByText("No proposals waiting for approval.")).toBeTruthy();
  none.unmount();
  setupAll(operationsState({ proposals: [proposal({ status: "approved" })] }));
  expect(part("Proposals").getByText("No proposals waiting for approval.")).toBeTruthy();
  expect(screen.getByText("Past proposals (1)")).toBeTruthy();
});

test("Notifications lists the unread ones with Mark read and says so when there are none", async () => {
  const user = userEvent.setup();
  serveDecisions();
  const first = setupAll(operationsState({ notifications: [notification(), notification({ id: "n2", title: "Old news", readAt: NOW })] }));
  expect(part("Notifications").queryByText("Old news")).toBeNull();
  await user.click(part("Notifications").getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(api.markOpsNotificationRead).toHaveBeenCalledWith("n1"));
  first.unmount();
  setupAll(operationsState({ notifications: [] }));
  expect(part("Notifications").getByText("No unread notifications.")).toBeTruthy();
});

test("a refused action in the full view shows the message", async () => {
  const user = userEvent.setup();
  serveDecisions();
  api.markOpsNotificationRead.mockRejectedValueOnce(new Error("notification not found"));
  setupAll(operationsState({ notifications: [notification()] }));
  await user.click(part("Notifications").getByRole("button", { name: "Mark read" }));
  expect((await screen.findByText("notification not found")).getAttribute("role")).toBe("alert");
});

test("the proposals and notifications sections show their own loading, error and stale states", () => {
  serveDecisions();
  const loading = setupAll(operationsState({ proposals: LOADING, notifications: LOADING }));
  expect(part("Proposals").getByText("Loading the proposals...")).toBeTruthy();
  expect(part("Notifications").getByText("Loading the notifications...")).toBeTruthy();
  loading.unmount();
  const failed = setupAll(operationsState({ proposals: failedOf("proposals down"), notifications: failedOf("notes down") }));
  expect(part("Proposals").getByRole("alert").textContent).toBe("proposals down");
  expect(part("Notifications").getByRole("alert").textContent).toBe("notes down");
  failed.unmount();
  setupAll(operationsState({ proposals: failedOf("proposals down", [proposal()]) }));
  expect(part("Proposals").getByRole("status").textContent).toContain("refresh failed: proposals down");
  expect(part("Proposals").getByRole("listitem", { name: "Cap the batch size" })).toBeTruthy();
});

test("the proposing agent opens from a card in the full view", async () => {
  const user = userEvent.setup();
  serveDecisions();
  const { onOpenAgent } = setupAll(operationsState({ proposals: [proposal()] }));
  await user.click(part("Proposals").getByRole("button", { name: "Cost watcher" }));
  expect(onOpenAgent).toHaveBeenCalledWith("a1");
});

test("a notification about a decision action offers Open result and Go to decision, an older one offers neither", async () => {
  const user = userEvent.setup();
  const { onOpenReport, onSeeAll } = setup(
    operationsState({
      projects: [project()],
      decisions: [],
      proposals: [],
      notifications: [
        notification({ id: "n1", title: "Investigation finished: Keep it?", severity: "info", body: "It is the checkout.", decisionId: "d1", reportId: "rep7" }),
        notification({ id: "n2", title: "Plain note", severity: "warning" }),
        notification({ id: "n3", title: "Task finished: Fix it?", severity: "info", decisionId: "d2", reportId: null }),
      ],
    }),
  );
  const finished = card("Investigation finished: Keep it?");
  await user.click(finished.getByRole("button", { name: "Open result" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep7");
  await user.click(finished.getByRole("button", { name: "Go to decision" }));
  expect(onSeeAll).toHaveBeenCalledTimes(1);
  expect(card("Plain note").queryByRole("button", { name: "Open result" })).toBeNull();
  expect(card("Plain note").queryByRole("button", { name: "Go to decision" })).toBeNull();
  expect(card("Task finished: Fix it?").queryByRole("button", { name: "Open result" })).toBeNull();
  expect(card("Task finished: Fix it?").getByRole("button", { name: "Go to decision" })).toBeTruthy();
});
