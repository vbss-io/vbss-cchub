import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import { agent, NOW, operationsState, proposal } from "../../test-support/operations-fixtures";
import { ProposalsTab } from "./ProposalsTab";

const api = vi.hoisted(() => ({
  approveOpsProposal: vi.fn<(id: string) => Promise<unknown>>(),
  rejectOpsProposal: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.approveOpsProposal.mockReset().mockResolvedValue(proposal({ status: "approved", taskId: "t9" }));
  api.rejectOpsProposal.mockReset().mockResolvedValue(proposal({ status: "rejected" }));
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState = operationsState({ proposals: [proposal()] })) => {
  const onOpenAgent = vi.fn();
  render(<ProposalsTab state={state} onOpenAgent={onOpenAgent} />);
  return { state, onOpenAgent };
};

const card = (title: string) => within(screen.getByRole("listitem", { name: title }));

test("a proposal shows its workspace, title, prompt preview, proposing agent and run", () => {
  setup(operationsState({ proposals: [proposal()], agents: [agent()] }));
  const item = card("Cap the batch size");
  expect(item.getByText("Workspace: main")).toBeTruthy();
  expect(item.getByText("Pending")).toBeTruthy();
  expect(item.getByText("Lower the batch size to 50 in the export job and add a test.")).toBeTruthy();
  expect(item.getByRole("button", { name: "Cost watcher" })).toBeTruthy();
  expect(item.getByText(/Run r1/)).toBeTruthy();
});

test("a long prompt is clipped in the preview and complete under Full prompt", () => {
  const prompt = `${"word ".repeat(80)}end`;
  setup(operationsState({ proposals: [proposal({ prompt })] }));
  const item = card("Cap the batch size");
  expect(item.getByText(/…$/).textContent?.length).toBeLessThanOrEqual(160);
  expect(item.getByText(/word.*end$/, { selector: "pre" }).textContent).toBe(prompt);
});

test("a short one-line prompt is shown once, without a Full prompt section", () => {
  setup();
  expect(card("Cap the batch size").queryByText("Full prompt")).toBeNull();
});

test("a multi-line prompt keeps its line breaks under Full prompt", () => {
  const prompt = ["Step one", "Step two"].join(String.fromCharCode(10));
  setup(operationsState({ proposals: [proposal({ prompt })] }));
  const item = card("Cap the batch size");
  expect(item.getByText("Step one Step two", { selector: "p" })).toBeTruthy();
  expect(item.getByText(/Step one/, { selector: "pre" }).textContent).toBe(prompt);
});

test("the proposing agent opens its detail and a missing run is not mentioned", async () => {
  const user = userEvent.setup();
  const { onOpenAgent } = setup(operationsState({ proposals: [proposal({ runId: null })], agents: [agent()] }));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Cost watcher" }));
  expect(onOpenAgent).toHaveBeenCalledWith("a1");
  expect(card("Cap the batch size").queryByText(/Run /)).toBeNull();
});

test("pending proposals come first and each one has Approve and Reject", () => {
  setup(
    operationsState({
      proposals: [
        proposal({ id: "done", title: "Already approved", status: "approved", taskId: "t1", decidedAt: NOW - 60_000, createdAt: NOW - 10 }),
        proposal({ id: "old", title: "Older pending", createdAt: NOW - 5_000 }),
        proposal({ id: "new", title: "Newer pending", createdAt: NOW - 1_000 }),
      ],
    }),
  );
  const titles = within(screen.getByRole("list", { name: "Proposals" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));
  expect(titles).toEqual(["Newer pending", "Older pending", "Already approved"]);
  expect(card("Newer pending").getByRole("button", { name: "Approve" })).toBeTruthy();
  expect(card("Newer pending").getByRole("button", { name: "Reject" })).toBeTruthy();
  expect(card("Already approved").queryByRole("button", { name: "Approve" })).toBeNull();
});

test("Approve asks first, naming the workspace and that a delegated task starts, and Cancel backs out", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  const dialog = screen.getByRole("dialog", { name: 'Approve "Cap the batch size"?' });
  expect(within(dialog).getByText('Approving starts a delegated task in the workspace "main" with the prompt shown. Nothing runs until you approve.')).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.approveOpsProposal).not.toHaveBeenCalled();
});

test("confirming Approve sends the approval, then reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup();
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  await waitFor(() => expect(api.approveOpsProposal).toHaveBeenCalledWith("pr1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Reject sends the rejection straight away and reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup();
  await user.click(card("Cap the batch size").getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(api.rejectOpsProposal).toHaveBeenCalledWith("pr1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(api.approveOpsProposal).not.toHaveBeenCalled();
});

test("an approved proposal shows the task id and when, and has no actions", () => {
  setup(operationsState({ proposals: [proposal({ status: "approved", taskId: "task-42", decidedAt: NOW - 3_600_000 })] }));
  const item = card("Cap the batch size");
  expect(item.getByText("Approved")).toBeTruthy();
  expect(item.getByText("task-42")).toBeTruthy();
  expect(item.getByText(/Approved 1h ago/)).toBeTruthy();
  expect(item.queryByRole("button", { name: "Reject" })).toBeNull();
});

test("an approved proposal without a recorded task still says so", () => {
  setup(operationsState({ proposals: [proposal({ status: "approved", taskId: null, decidedAt: null })] }));
  expect(card("Cap the batch size").getByText("not recorded")).toBeTruthy();
});

test("a rejected proposal says nothing was started", () => {
  setup(operationsState({ proposals: [proposal({ status: "rejected", decidedAt: NOW - 120_000 })] }));
  expect(card("Cap the batch size").getByText(/Rejected 2m ago. Nothing was started./)).toBeTruthy();
});

test("a rejected proposal without a decision time still reads cleanly", () => {
  setup(operationsState({ proposals: [proposal({ status: "rejected", decidedAt: null })] }));
  expect(card("Cap the batch size").getByText(/Nothing was started/)).toBeTruthy();
});

test("a refused decision shows the server message, then a fallback, and still reloads to show the real state", async () => {
  const user = userEvent.setup();
  api.approveOpsProposal.mockRejectedValueOnce(new Error("proposal is not pending"));
  api.rejectOpsProposal.mockRejectedValueOnce("nope");
  const { state } = setup();
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  expect((await screen.findByRole("alert")).textContent).toBe("proposal is not pending");
  await waitFor(() => expect(state.reload).toHaveBeenCalledTimes(1));
  await user.click(card("Cap the batch size").getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not reject the proposal."));
  await waitFor(() => expect(state.reload).toHaveBeenCalledTimes(2));
});

test("a refused approval with no message falls back to a fixed one", async () => {
  const user = userEvent.setup();
  api.approveOpsProposal.mockRejectedValueOnce("nope");
  setup();
  await user.click(card("Cap the batch size").getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not approve the proposal.");
});

test("the pending count is shown next to the title", () => {
  setup(operationsState({ proposals: [proposal({ id: "a" }), proposal({ id: "b" }), proposal({ id: "c", status: "rejected" })] }));
  expect(screen.getByText(/^Pending:/).textContent).toBe("Pending: 2");
});

test("proposals loaded and empty explains where they come from", () => {
  setup(operationsState({ proposals: [] }));
  expect(screen.getByText(/No proposals yet/)).toBeTruthy();
  expect(screen.getByText(/^Pending:/).textContent).toBe("Pending: 0");
});

test("proposals loading: a loading line, an unknown count and no empty text", () => {
  setup(operationsState({ proposals: LOADING }));
  expect(screen.getByText("Loading the proposals...")).toBeTruthy();
  expect(screen.getByText(/^Pending:/).textContent).toBe("Pending: unknown");
  expect(screen.queryByText(/No proposals yet/)).toBeNull();
});

test("proposals failed with nothing earlier: the error, an unknown count and no empty text", () => {
  setup(operationsState({ proposals: failedOf("proposals down") }));
  expect(screen.getByRole("alert").textContent).toBe("proposals down");
  expect(screen.getByText(/^Pending:/).textContent).toBe("Pending: unknown");
  expect(screen.queryByText(/No proposals yet|Loading/)).toBeNull();
});

test("proposals failed with earlier data keep the list under a banner and a stale count", () => {
  setup(operationsState({ proposals: failedOf("proposals down", [proposal()]) }));
  expect(screen.getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: proposals down");
  expect(card("Cap the batch size")).toBeTruthy();
  expect(screen.getByText(/^Pending:/).textContent).toBe("Pending: 1 stale");
});

test("proposals failed after an empty load keep the empty text under a banner", () => {
  setup(operationsState({ proposals: failedOf("proposals down", []) }));
  expect(screen.getByRole("status").textContent).toContain("refresh failed: proposals down");
  expect(screen.getByText(/No proposals yet/)).toBeTruthy();
});
