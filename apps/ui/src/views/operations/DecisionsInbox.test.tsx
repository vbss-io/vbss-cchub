import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsDecision } from "../../operations-types";
import { agent, decision, NOW, project } from "../../test-support/operations-fixtures";
import { DecisionsInbox } from "./DecisionsInbox";

const api = vi.hoisted(() => ({ updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>() }));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.updateOpsDecision.mockReset().mockResolvedValue(decision());
});

afterEach(() => {
  vi.useRealTimers();
});

const all: OpsDecision[] = [
  decision({ id: "d1", question: "Keep the item?", status: "open" }),
  decision({ id: "d2", question: "Raise the limit?", status: "open", options: [], owner: null, due: null, projects: [], updatedAt: NOW - 10 }),
  decision({ id: "d3", question: "Switch vendor?", status: "acknowledged" }),
  decision({ id: "d4", question: "Pause the campaign?", status: "snoozed", snoozedUntil: NOW + 3 * 86_400_000 }),
  decision({ id: "d5", question: "Drop the report?", status: "resolved", resolution: "Dropped it" }),
  decision({ id: "d6", question: "Archive the folder?", status: "resolved", resolution: null }),
  decision({ id: "d7", question: "Wake me later?", status: "snoozed", snoozedUntil: null }),
];

const setup = (props: Partial<Parameters<typeof DecisionsInbox>[0]> = {}) => {
  const onChanged = vi.fn(async () => undefined);
  const onOpenReport = vi.fn();
  render(<DecisionsInbox decisions={all} agents={[agent()]} projects={[project()]} now={NOW} mode="inbox" loadError={null} onChanged={onChanged} onOpenReport={onOpenReport} {...props} />);
  return { onChanged, onOpenReport };
};

const card = (question: string) => within(screen.getByRole("listitem", { name: question }));

test("the inbox opens on the open decisions and every status shows its count", () => {
  setup();
  const filter = within(screen.getByRole("group", { name: "Decision status" }));
  expect(filter.getByRole("button", { name: /^Open/ }).textContent).toBe("Open2");
  expect(filter.getByRole("button", { name: /^Acknowledged/ }).textContent).toBe("Acknowledged1");
  expect(filter.getByRole("button", { name: /^Snoozed/ }).textContent).toBe("Snoozed2");
  expect(filter.getByRole("button", { name: /^Resolved/ }).textContent).toBe("Resolved2");
  expect(screen.getByText("Keep the item?")).toBeTruthy();
  expect(screen.getByText("Raise the limit?")).toBeTruthy();
  expect(screen.queryByText("Switch vendor?")).toBeNull();
});

test("a decision shows its options, agent, project, owner, due date and the age", () => {
  setup();
  const first = card("Keep the item?");
  expect(first.getByText("Keep")).toBeTruthy();
  expect(first.getByText("Remove")).toBeTruthy();
  expect(first.getByText(/Cost watcher · Platform · Owner: Alex · Due: 2026-12-01 · Asked 1h ago/)).toBeTruthy();
});

test("missing owner and due date read as not set, and no options means no list", () => {
  setup();
  const second = card("Raise the limit?");
  expect(second.getByText(/Owner: not set · Due: not set/)).toBeTruthy();
  expect(second.queryByRole("list")).toBeNull();
});

test("each status has its own list, label and empty message", async () => {
  const user = userEvent.setup();
  setup({ decisions: [decision({ id: "x", status: "open" })] });
  await user.click(screen.getByRole("button", { name: /^Acknowledged/ }));
  expect(screen.getByText("No acknowledged decisions.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Resolved/ }));
  expect(screen.getByText("No resolved decisions.")).toBeTruthy();
});

test("an empty inbox on Open explains where decisions come from", () => {
  setup({ decisions: [] });
  expect(screen.getByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
});

test("Acknowledge sends only the status and reloads", async () => {
  const user = userEvent.setup();
  const { onChanged } = setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  expect(onChanged).toHaveBeenCalled();
});

test("Snooze sends the chosen duration from now", async () => {
  const user = userEvent.setup();
  setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "snoozed", snoozedUntil: NOW + 86_400_000 }));
  await user.selectOptions(first.getByLabelText("Snooze for"), "7");
  await user.click(first.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "snoozed", snoozedUntil: NOW + 7 * 86_400_000 }));
});

test("Resolve asks for an optional note and sends it trimmed", async () => {
  const user = userEvent.setup();
  setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Resolve" }));
  await user.type(first.getByLabelText("Resolution note (optional)"), "  Kept for now ");
  await user.click(first.getByRole("button", { name: "Confirm resolved" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", resolution: "Kept for now" }));
});

test("Resolve without a note sends no resolution, and Cancel backs out", async () => {
  const user = userEvent.setup();
  setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Resolve" }));
  await user.click(first.getByRole("button", { name: "Cancel" }));
  expect(first.queryByLabelText("Resolution note (optional)")).toBeNull();
  await user.click(first.getByRole("button", { name: "Resolve" }));
  await user.click(first.getByRole("button", { name: "Confirm resolved" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved" }));
});

test("an acknowledged decision can be snoozed, resolved or reopened but not acknowledged again", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: /^Acknowledged/ }));
  const item = card("Switch vendor?");
  expect(item.queryByRole("button", { name: "Acknowledge" })).toBeNull();
  expect(item.getByRole("button", { name: "Snooze" })).toBeTruthy();
  expect(item.getByRole("button", { name: "Resolve" })).toBeTruthy();
  await user.click(item.getByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d3", { status: "open" }));
});

test("a snoozed decision shows until when, and can be resolved or reopened", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
  const item = card("Pause the campaign?");
  expect(item.getByText(/Snoozed until/)).toBeTruthy();
  expect(item.queryByRole("button", { name: "Snooze" })).toBeNull();
  expect(item.getByRole("button", { name: "Resolve" })).toBeTruthy();
  expect(item.getByRole("button", { name: "Reopen" })).toBeTruthy();
  expect(card("Wake me later?").getByText("Snoozed until unknown")).toBeTruthy();
});

test("a resolved decision shows its note or says there is none, and can only be reopened", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: /^Resolved/ }));
  expect(card("Drop the report?").getByText("Dropped it")).toBeTruthy();
  expect(card("Archive the folder?").getByText("No resolution note.")).toBeTruthy();
  const item = card("Drop the report?");
  expect(item.queryByRole("button", { name: "Resolve" })).toBeNull();
  expect(item.queryByRole("button", { name: "Snooze" })).toBeNull();
  await user.click(item.getByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d5", { status: "open" }));
});

test("Open report hands over the report id", async () => {
  const user = userEvent.setup();
  const { onOpenReport } = setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Open report" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
});

test("a refused update shows the server message, then a fallback, and does not reload", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValueOnce(new Error("decision not found")).mockRejectedValueOnce("nope");
  const { onChanged } = setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  expect((await screen.findByRole("alert")).textContent).toBe("decision not found");
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not update the decision."));
  expect(onChanged).not.toHaveBeenCalled();
});

test("a load error is shown above the list", () => {
  setup({ loadError: "Could not load the decisions." });
  expect(screen.getByRole("alert").textContent).toBe("Could not load the decisions.");
});

test("the compact mode lists only open decisions, no filter, at most five with a pointer to the rest", () => {
  const many = Array.from({ length: 7 }, (_, index) => decision({ id: `o${index}`, question: `Question ${index}`, updatedAt: index }));
  setup({ decisions: [...many, decision({ id: "z", question: "Resolved one", status: "resolved" })], mode: "open" });
  expect(screen.queryByRole("group", { name: "Decision status" })).toBeNull();
  expect(screen.getAllByRole("listitem", { name: /^Question/ })).toHaveLength(5);
  expect(screen.queryByText("Resolved one")).toBeNull();
  expect(screen.getByText("2 more in Reports.")).toBeTruthy();
});

test("the compact mode with nothing open says so", () => {
  setup({ decisions: [decision({ status: "resolved" })], mode: "open" });
  expect(screen.getByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
});

test("an unknown agent and project fall back to neutral wording", () => {
  setup({ decisions: [decision({ agentId: "gone", projects: ["lost"] })], agents: [], projects: [] });
  expect(screen.getByText(/Unknown agent · lost · Owner/)).toBeTruthy();
});
