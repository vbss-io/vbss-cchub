import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsProposal } from "../../operations-types";
import { agent, NOW, proposal } from "../../test-support/operations-fixtures";
import { ProposalCard } from "./ProposalCard";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (item: OpsProposal = proposal(), busy = false) => {
  const handlers = { onApprove: vi.fn(), onReject: vi.fn(), onOpenAgent: vi.fn() };
  render(
    <ul>
      <ProposalCard proposal={item} agents={[agent()]} busy={busy} {...handlers} />
    </ul>,
  );
  return handlers;
};

const card = () => within(screen.getByRole("listitem", { name: "Cap the batch size" }));

test("shows its workspace, title, prompt preview, proposing agent and run", () => {
  setup();
  expect(card().getByText("Workspace: main")).toBeTruthy();
  expect(card().getByText("Lower the batch size to 50 in the export job and add a test.")).toBeTruthy();
  expect(card().getByRole("button", { name: "Cost watcher" })).toBeTruthy();
  expect(card().getByText(/Run r1/)).toBeTruthy();
  expect(card().getByText(/40m ago/)).toBeTruthy();
});

test("a long prompt is clipped in the preview and complete under Full prompt", () => {
  const prompt = `${"word ".repeat(80)}end`;
  setup(proposal({ prompt }));
  expect(card().getByText(/…$/).textContent?.length).toBeLessThanOrEqual(160);
  expect(card().getByText(/word.*end$/, { selector: "pre" }).textContent).toBe(prompt);
});

test("a short one-line prompt is shown once, without a Full prompt section", () => {
  setup();
  expect(card().queryByText("Full prompt")).toBeNull();
});

test("a multi-line prompt keeps its line breaks under Full prompt", () => {
  const prompt = ["Step one", "Step two"].join(String.fromCharCode(10));
  setup(proposal({ prompt }));
  expect(card().getByText("Step one Step two", { selector: "p" })).toBeTruthy();
  expect(card().getByText(/Step one/, { selector: "pre" }).textContent).toBe(prompt);
});

test("the proposing agent opens its detail and a missing run is not mentioned", async () => {
  const user = userEvent.setup();
  const { onOpenAgent } = setup(proposal({ runId: null }));
  await user.click(card().getByRole("button", { name: "Cost watcher" }));
  expect(onOpenAgent).toHaveBeenCalledWith("a1");
  expect(card().queryByText(/Run /)).toBeNull();
});

test("Approve and Reject call their handlers and are disabled while a decision is in flight", async () => {
  const user = userEvent.setup();
  const first = setup();
  await user.click(card().getByRole("button", { name: "Approve" }));
  await user.click(card().getByRole("button", { name: "Reject" }));
  expect(first.onApprove).toHaveBeenCalledTimes(1);
  expect(first.onReject).toHaveBeenCalledTimes(1);
});

test("a busy card cannot be approved or rejected", () => {
  setup(proposal(), true);
  expect((card().getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(true);
  expect((card().getByRole("button", { name: "Reject" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a pending proposal shows its status", () => {
  setup();
  expect(card().getByText("Pending")).toBeTruthy();
});

test("an approved proposal shows the task id and when, and has no actions", () => {
  setup(proposal({ status: "approved", taskId: "task-42", decidedAt: NOW - 3_600_000 }));
  expect(card().getByText("Approved")).toBeTruthy();
  expect(card().getByText("task-42")).toBeTruthy();
  expect(card().getByText(/Approved 1h ago/)).toBeTruthy();
  expect(card().queryByRole("button", { name: "Approve" })).toBeNull();
  expect(card().queryByRole("button", { name: "Reject" })).toBeNull();
});

test("an approved proposal without a recorded task or time still reads cleanly", () => {
  setup(proposal({ status: "approved", taskId: null, decidedAt: null }));
  expect(card().getByText("not recorded")).toBeTruthy();
});

test("a rejected proposal says when and that nothing was started", () => {
  setup(proposal({ status: "rejected", decidedAt: NOW - 120_000 }));
  expect(card().getByText(/Rejected 2m ago. Nothing was started./)).toBeTruthy();
});

test("a rejected proposal without a decision time still reads cleanly", () => {
  setup(proposal({ status: "rejected", decidedAt: null }));
  expect(card().getByText(/Nothing was started/)).toBeTruthy();
});
