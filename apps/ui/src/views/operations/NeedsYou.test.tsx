import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import { decision, notification, NOW, operationsState, project, proposal } from "../../test-support/operations-fixtures";
import { NeedsYou } from "./NeedsYou";

const api = vi.hoisted(() => ({
  approveOpsProposal: vi.fn<(id: string) => Promise<unknown>>(),
  rejectOpsProposal: vi.fn<(id: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.approveOpsProposal.mockReset().mockResolvedValue(proposal({ status: "approved", taskId: "t9" }));
  api.rejectOpsProposal.mockReset().mockResolvedValue(proposal({ status: "rejected" }));
  api.updateOpsDecision.mockReset().mockResolvedValue({});
  api.markOpsNotificationRead.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState, onSeeAll: (() => void) | null = vi.fn()) => {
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

test("merges decisions, proposals and notifications, newest first", () => {
  setup(mixed(), null);
  expect(titles()).toEqual(["Newest note", "Second note", "Middle proposal", "Oldest decision?"]);
});

test("shows at most three items and See all (N) counts the whole list", async () => {
  const user = userEvent.setup();
  const { onSeeAll } = setup(mixed());
  expect(titles()).toEqual(["Newest note", "Second note", "Middle proposal"]);
  expect(screen.queryByText("Oldest decision?")).toBeNull();
  await user.click(section().getByRole("button", { name: "See all (4)" }));
  expect(onSeeAll).toHaveBeenCalledTimes(1);
});

test("three items or fewer have no See all", () => {
  setup(operationsState({ notifications: [notification({ id: "a" }), notification({ id: "b" }), notification({ id: "c" })] }));
  expect(items()).toHaveLength(3);
  expect(screen.queryByRole("button", { name: /See all/ })).toBeNull();
});

test("the full list shows everything and no See all", () => {
  setup(mixed(), null);
  expect(items()).toHaveLength(4);
  expect(screen.getByText("Oldest decision?")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /See all/ })).toBeNull();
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
