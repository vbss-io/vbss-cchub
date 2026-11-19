import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsDecision, OpsDecisionStatus } from "../../operations-types";
import { failedOf, LOADING, loadedOf } from "../../operations-model";
import { agent, decision, NOW, project, SINCE } from "../../test-support/operations-fixtures";
import { DecisionsInbox, DecisionsPreview } from "./DecisionsInbox";

type Filter = { status?: OpsDecisionStatus; projectId?: string };

const api = vi.hoisted(() => ({
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: Filter) => Promise<OpsDecision[]>>(),
}));

vi.mock("../../operations-api", () => api);

const all: OpsDecision[] = [
  decision({ id: "d1", question: "Keep the item?", status: "open" }),
  decision({ id: "d2", question: "Raise the limit?", status: "open", options: [], owner: null, due: null, projects: [], updatedAt: NOW - 10 }),
  decision({ id: "d3", question: "Switch vendor?", status: "acknowledged" }),
  decision({ id: "d4", question: "Pause the campaign?", status: "snoozed", snoozedUntil: NOW + 3 * 86_400_000 }),
  decision({ id: "d5", question: "Drop the report?", status: "resolved", resolution: "Dropped it" }),
  decision({ id: "d6", question: "Archive the folder?", status: "resolved", resolution: null }),
  decision({ id: "d7", question: "Wake me later?", status: "snoozed", snoozedUntil: null }),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.updateOpsDecision.mockReset().mockResolvedValue(decision());
  api.fetchOpsDecisions.mockReset().mockImplementation(async (filter = {}) => all.filter((item) => (filter.status === undefined || item.status === filter.status) && (filter.projectId === undefined || item.projects.includes(filter.projectId))));
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = async (props: Partial<Parameters<typeof DecisionsInbox>[0]> = {}) => {
  const onChanged = vi.fn(async () => undefined);
  const onOpenReport = vi.fn();
  const view = render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={onChanged} onOpenReport={onOpenReport} {...props} />);
  await screen.findByRole("list", { name: /decisions$/ }).catch(() => undefined);
  return { onChanged, onOpenReport, view };
};

const card = (question: string) => within(screen.getByRole("listitem", { name: question }));

const openTab = async (user: ReturnType<typeof userEvent.setup>, name: RegExp, listLabel: string) => {
  await user.click(screen.getByRole("button", { name }));
  await screen.findByRole("list", { name: listLabel });
};

test("the inbox asks the hub for one status at a time, starting on open, and counts the tab on screen", async () => {
  await setup();
  expect(api.fetchOpsDecisions).toHaveBeenCalledTimes(1);
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open" });
  const filter = within(screen.getByRole("group", { name: "Decision status" }));
  expect(filter.getByRole("button", { name: /^Open/ }).textContent).toBe("Open2");
  expect(filter.getByRole("button", { name: /^Acknowledged/ }).textContent).toBe("Acknowledged");
  expect(screen.getByText("Keep the item?")).toBeTruthy();
  expect(screen.getByText("Raise the limit?")).toBeTruthy();
  expect(screen.queryByText("Switch vendor?")).toBeNull();
});

test("each tab fetches its own status and shows a loading line until it answers", async () => {
  const user = userEvent.setup();
  await setup();
  await openTab(user, /^Acknowledged/, "Acknowledged decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "acknowledged" });
  await openTab(user, /^Snoozed/, "Snoozed decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "snoozed" });
  await openTab(user, /^Resolved/, "Resolved decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "resolved" });
  expect(screen.getByRole("button", { name: /^Resolved/ }).textContent).toBe("Resolved2");
});

test("a tab shows a loading line while its request is in flight", async () => {
  const user = userEvent.setup();
  await setup();
  let release: (items: OpsDecision[]) => void = () => undefined;
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise<OpsDecision[]>((resolve) => (release = resolve)));
  await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  release([all[3] as OpsDecision]);
  expect(await screen.findByText("Pause the campaign?")).toBeTruthy();
});

test("a project inbox sends the project filter with every status", async () => {
  const user = userEvent.setup();
  await setup({ projectId: "p1" });
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "open", projectId: "p1" });
  expect(screen.queryByText("Raise the limit?")).toBeNull();
  await openTab(user, /^Acknowledged/, "Acknowledged decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "acknowledged", projectId: "p1" });
});

test("a new version refetches the active tab", async () => {
  const { view, onChanged, onOpenReport } = await setup();
  api.fetchOpsDecisions.mockResolvedValue([decision({ id: "fresh", question: "Fresh one?" })]);
  view.rerender(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={2} onChanged={onChanged} onOpenReport={onOpenReport} />);
  expect(await screen.findByText("Fresh one?")).toBeTruthy();
  expect(api.fetchOpsDecisions).toHaveBeenCalledTimes(2);
});

test("a failed fetch shows the message and keeps the tabs usable", async () => {
  api.fetchOpsDecisions.mockRejectedValueOnce(new Error("hub down")).mockRejectedValueOnce("nope");
  const user = userEvent.setup();
  await setup();
  expect((await screen.findByRole("alert")).textContent).toBe("hub down");
  expect(screen.queryByText("Loading decisions...")).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not load the decisions."));
});

test("an answer that arrives after the tab changed is ignored", async () => {
  const user = userEvent.setup();
  let release: (items: OpsDecision[]) => void = () => undefined;
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise<OpsDecision[]>((resolve) => (release = resolve)));
  const onChanged = vi.fn(async () => undefined);
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={onChanged} onOpenReport={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: /^Resolved/ }));
  await screen.findByRole("list", { name: "Resolved decisions" });
  release([decision({ id: "late", question: "Late open one?" })]);
  await Promise.resolve();
  expect(screen.queryByText("Late open one?")).toBeNull();
});

test("a decision shows its options, agent, project, owner, due date and the age", async () => {
  await setup();
  const first = card("Keep the item?");
  expect(first.getByText("Keep")).toBeTruthy();
  expect(first.getByText("Remove")).toBeTruthy();
  expect(first.getByText(/Cost watcher · Platform · Owner: Alex · Due: 2026-12-01 · Asked 1h ago/)).toBeTruthy();
});

test("missing owner and due date read as not set, and no options means no list", async () => {
  await setup();
  const second = card("Raise the limit?");
  expect(second.getByText(/Owner: not set · Due: not set/)).toBeTruthy();
  expect(second.queryByRole("list")).toBeNull();
});

test("each status has its own empty message", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecisions.mockResolvedValue([]);
  await setup();
  expect(await screen.findByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Acknowledged/ }));
  expect(await screen.findByText("No acknowledged decisions.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Resolved/ }));
  expect(await screen.findByText("No resolved decisions.")).toBeTruthy();
});

test("Acknowledge sends only the status and reloads", async () => {
  const user = userEvent.setup();
  const { onChanged } = await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  expect(onChanged).toHaveBeenCalled();
});

test("Snooze sends the chosen duration from now", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "snoozed", snoozedUntil: NOW + 86_400_000 }));
  await user.selectOptions(first.getByLabelText("Snooze for"), "7");
  await user.click(first.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "snoozed", snoozedUntil: NOW + 7 * 86_400_000 }));
});

test("Resolve asks for an optional note and sends it trimmed", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Resolve" }));
  await user.type(first.getByLabelText("Resolution note (optional)"), "  Kept for now ");
  await user.click(first.getByRole("button", { name: "Confirm resolved" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", resolution: "Kept for now" }));
});

test("a resolution note over 2000 characters is refused before sending, 2000 is accepted", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Resolve" }));
  const note = first.getByLabelText("Resolution note (optional)");
  await user.click(note);
  await user.paste("x".repeat(2001));
  expect(first.getByRole("alert").textContent).toBe("The resolution note can have up to 2000 characters. It has 2001.");
  expect((first.getByRole("button", { name: "Confirm resolved" }) as HTMLButtonElement).disabled).toBe(true);
  await user.type(note, "{Backspace}");
  expect(first.queryByRole("alert")).toBeNull();
  await user.click(first.getByRole("button", { name: "Confirm resolved" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", resolution: "x".repeat(2000) }));
});

test("Resolve without a note sends no resolution, and Cancel backs out", async () => {
  const user = userEvent.setup();
  await setup();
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
  await setup();
  await openTab(user, /^Acknowledged/, "Acknowledged decisions");
  const item = card("Switch vendor?");
  expect(item.queryByRole("button", { name: "Acknowledge" })).toBeNull();
  expect(item.getByRole("button", { name: "Snooze" })).toBeTruthy();
  expect(item.getByRole("button", { name: "Resolve" })).toBeTruthy();
  await user.click(item.getByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d3", { status: "open" }));
});

test("a snoozed decision shows until when, and can be resolved or reopened", async () => {
  const user = userEvent.setup();
  await setup();
  await openTab(user, /^Snoozed/, "Snoozed decisions");
  const item = card("Pause the campaign?");
  expect(item.getByText(/Snoozed until/)).toBeTruthy();
  expect(item.queryByRole("button", { name: "Snooze" })).toBeNull();
  expect(item.getByRole("button", { name: "Resolve" })).toBeTruthy();
  expect(item.getByRole("button", { name: "Reopen" })).toBeTruthy();
  expect(card("Wake me later?").getByText("Snoozed until unknown")).toBeTruthy();
});

test("a resolved decision shows its note or says there is none, and can only be reopened", async () => {
  const user = userEvent.setup();
  await setup();
  await openTab(user, /^Resolved/, "Resolved decisions");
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
  const { onOpenReport } = await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Open report" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
});

test("a refused update shows the server message, then a fallback, and does not reload", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValueOnce(new Error("decision not found")).mockRejectedValueOnce("nope");
  const { onChanged } = await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  expect((await screen.findByRole("alert")).textContent).toBe("decision not found");
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not update the decision."));
  expect(onChanged).not.toHaveBeenCalled();
});

const previewProps = () => ({ agents: [agent()], projects: [project()], now: NOW, since: SINCE, onChanged: vi.fn(async () => undefined), onOpenReport: vi.fn() });

test("the preview lists only open decisions, no filter, no request, at most five with a pointer to the rest", () => {
  const many = Array.from({ length: 7 }, (_, index) => decision({ id: `o${index}`, question: `Question ${index}`, updatedAt: index }));
  render(<DecisionsPreview decisions={loadedOf([...many, decision({ id: "z", question: "Resolved one", status: "resolved" })])} {...previewProps()} />);
  expect(screen.queryByRole("group", { name: "Decision status" })).toBeNull();
  expect(screen.getAllByRole("listitem", { name: /^Question/ })).toHaveLength(5);
  expect(screen.queryByText("Resolved one")).toBeNull();
  expect(screen.getByText("2 more in Reports.")).toBeTruthy();
  expect(api.fetchOpsDecisions).not.toHaveBeenCalled();
});

test("the pointer to the rest of the decisions is stale when the list is", () => {
  const many = Array.from({ length: 7 }, (_, index) => decision({ id: `o${index}`, question: `Question ${index}`, updatedAt: index }));
  render(<DecisionsPreview decisions={failedOf("hub down", many)} {...previewProps()} />);
  expect(screen.getByText(/more in Reports\./).textContent).toBe("2 stale more in Reports.");
});

test("the preview loaded and empty says nothing is open", () => {
  render(<DecisionsPreview decisions={loadedOf([decision({ status: "resolved" })])} {...previewProps()} />);
  expect(screen.getByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
});

test("the preview still loading shows a loading line, not an empty list", () => {
  render(<DecisionsPreview decisions={LOADING} {...previewProps()} />);
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  expect(screen.queryByText(/No open decisions/)).toBeNull();
});

test("the preview failed with nothing earlier shows only the error", () => {
  render(<DecisionsPreview decisions={failedOf("Could not load the decisions.")} {...previewProps()} />);
  expect(screen.getByRole("alert").textContent).toBe("Could not load the decisions.");
  expect(screen.queryByText(/No open decisions/)).toBeNull();
  expect(screen.queryByText("Loading decisions...")).toBeNull();
});

test("the preview failed with earlier data keeps the data under a stale banner", () => {
  render(<DecisionsPreview decisions={failedOf("hub down", [decision()])} {...previewProps()} />);
  expect(screen.getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: hub down");
  expect(screen.getByText("Keep the item?")).toBeTruthy();
});

test("the preview failed after an empty load keeps the empty list under a stale banner", () => {
  render(<DecisionsPreview decisions={failedOf("hub down", [])} {...previewProps()} />);
  expect(screen.getByRole("status").textContent).toContain("refresh failed: hub down");
  expect(screen.getByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
});

test("the inbox shows a loading line and an unknown count until the tab answers", async () => {
  let release: (items: OpsDecision[]) => void = () => undefined;
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
  await setup();
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  expect(screen.queryByText(/No open decisions/)).toBeNull();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Openunknown");
  await act(async () => release([decision()]));
  expect(screen.getByText("Keep the item?")).toBeTruthy();
});

test("a tab that fails with nothing earlier shows the error, an unknown count and no empty text", async () => {
  api.fetchOpsDecisions.mockRejectedValue(new Error("decisions down"));
  await setup();
  expect((await screen.findByRole("alert")).textContent).toBe("decisions down");
  expect(screen.queryByText(/No open decisions/)).toBeNull();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Openunknown");
});

test("a tab that fails after a good load keeps its decisions, a stale count and a banner", async () => {
  const { view } = await setup();
  await screen.findByText("Keep the item?");
  api.fetchOpsDecisions.mockRejectedValue(new Error("blip"));
  view.rerender(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={2} onChanged={vi.fn(async () => undefined)} onOpenReport={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Showing data from Today 12:00; refresh failed: blip"));
  expect(screen.getByText("Keep the item?")).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Open2 stale");
});

test("a tab that loads empty says so with a zero count", async () => {
  api.fetchOpsDecisions.mockResolvedValue([]);
  await setup();
  expect(await screen.findByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Open0");
});

test("another tab starts loading again instead of showing the previous tab", async () => {
  const user = userEvent.setup();
  await setup();
  await screen.findByText("Keep the item?");
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise(() => undefined));
  await user.click(screen.getByRole("button", { name: /^Acknowledged/ }));
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  expect(screen.queryByText("Keep the item?")).toBeNull();
  expect(screen.queryByText(/No acknowledged decisions/)).toBeNull();
});

test("an unknown agent and project fall back to neutral wording", async () => {
  api.fetchOpsDecisions.mockResolvedValue([decision({ agentId: "gone", projects: ["lost"] })]);
  await setup({ agents: [], projects: [] });
  expect(await screen.findByText(/Unknown agent · lost · Owner/)).toBeTruthy();
});
