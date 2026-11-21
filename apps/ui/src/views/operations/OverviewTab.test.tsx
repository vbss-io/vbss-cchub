import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { failedOf, LOADING } from "../../operations-model";
import { agent, decision, notification, NOW, operationsState, overview, proposal, source } from "../../test-support/operations-fixtures";
import { OverviewTab } from "./OverviewTab";

const api = vi.hoisted(() => ({
  pauseOperations: vi.fn<(cancelActive: boolean) => Promise<unknown>>(),
  resumeOperations: vi.fn<() => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.pauseOperations.mockReset().mockResolvedValue({ paused: true, cancelled: 0 });
  api.resumeOperations.mockReset().mockResolvedValue({ paused: false, cancelled: 0 });
  api.updateOpsDecision.mockReset().mockResolvedValue({});
  api.markOpsNotificationRead.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state = operationsState()) => {
  const handlers = { onOpenAgent: vi.fn(), onOpenReport: vi.fn(), onOpenSources: vi.fn(), onOpenProposals: vi.fn() };
  render(<OverviewTab state={state} now={NOW} {...handlers} />);
  return { state, ...handlers };
};

test("shows the counts, next runs and recent reports", () => {
  setup();
  const counts = within(screen.getByRole("list", { name: "Counts" }));
  expect(counts.getByText("Agents").previousElementSibling?.textContent).toBe("2");
  expect(counts.getByText("Active").previousElementSibling?.textContent).toBe("1");
  expect(counts.getByText("Sources").previousElementSibling?.textContent).toBe("3");
  expect(counts.getByText("Ready").previousElementSibling?.textContent).toBe("2");
  expect(counts.getByText("Unread reports").previousElementSibling?.textContent).toBe("4");
  expect(screen.getByRole("button", { name: "Cost watcher" })).toBeTruthy();
  const unread = screen.getByRole("button", { name: "Weekly cost review" });
  expect(unread.className).toContain("ops__unread");
  expect(screen.getByRole("button", { name: "Older review" }).className).not.toContain("ops__unread");
});

test("opens an agent, a report and the sources tab", async () => {
  const user = userEvent.setup();
  const handlers = setup();
  await user.click(screen.getByRole("button", { name: "Cost watcher" }));
  expect(handlers.onOpenAgent).toHaveBeenCalledWith("a1");
  await user.click(screen.getByRole("button", { name: "Weekly cost review" }));
  expect(handlers.onOpenReport).toHaveBeenCalledWith("rep1");
  await user.click(screen.getByRole("button", { name: "All sources" }));
  expect(handlers.onOpenSources).toHaveBeenCalled();
});

test("lists sources that need attention with friendly state labels", () => {
  setup(
    operationsState({
      sources: [
        source({ id: "s1", name: "Ready one", state: "ready" }),
        source({ id: "s2", name: "Unset", state: "not-configured" }),
        source({ id: "s3", name: "Files", state: "waiting-file" }),
        source({ id: "s4", name: "Flaky", state: "degraded", lastCheck: { ok: false, checkedAt: NOW, summary: "Timed out", tools: [], health: null, problems: [] } }),
        source({ id: "s5", name: "Login", state: "credential-expired" }),
        source({ id: "s6", name: "Held", state: "paused" }),
      ],
    }),
  );
  const rows = within(screen.getByRole("region", { name: "Sources needing attention" }));
  expect(rows.queryByText("Ready one")).toBeNull();
  expect(rows.getByText("Not set up")).toBeTruthy();
  expect(rows.getByText("Waiting for files")).toBeTruthy();
  expect(rows.getByText("Needs attention")).toBeTruthy();
  expect(rows.getByText("Sign-in expired")).toBeTruthy();
  expect(rows.getByText("Paused")).toBeTruthy();
  expect(rows.getByText("Timed out")).toBeTruthy();
});

test("sources needing attention list why: the summary and the problems, capped with +N more", () => {
  const problems = ["p1", "p2", "p3", "p4", "p5", "p6"];
  setup(
    operationsState({
      sources: [
        source({ id: "s4", name: "Flaky", state: "degraded", lastCheck: { ok: false, checkedAt: NOW, summary: "Timed out", tools: [], health: null, problems } }),
        source({ id: "s5", name: "Waiting", state: "waiting-file", lastCheck: { ok: true, checkedAt: NOW, summary: "Waiting for the first file", tools: [], health: null, problems: [] } }),
      ],
    }),
  );
  const rows = within(screen.getByRole("region", { name: "Sources needing attention" }));
  const reasons = within(rows.getByRole("region", { name: "Why it needs attention" }));
  expect(reasons.getByText("Timed out")).toBeTruthy();
  expect(reasons.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["p1", "p2", "p3", "p4", "p5", "+1 more"]);
  expect(rows.getByText("Waiting for the first file")).toBeTruthy();
  expect(rows.getAllByRole("region", { name: "Why it needs attention" })).toHaveLength(1);
});

test("pause all asks first and can also cancel running work", async () => {
  const user = userEvent.setup();
  const { state } = setup();
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  const dialog = screen.getByRole("dialog", { name: "Pause all agents?" });
  await user.click(within(dialog).getByRole("checkbox", { name: "Also cancel running" }));
  await user.click(within(dialog).getByRole("button", { name: "Pause all" }));
  await waitFor(() => expect(api.pauseOperations).toHaveBeenCalledWith(true));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("pause all without the option keeps running work and cancel closes the dialog", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.pauseOperations).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause all" }));
  await waitFor(() => expect(api.pauseOperations).toHaveBeenCalledWith(false));
});

test("a paused hub shows a banner with Resume", async () => {
  const user = userEvent.setup();
  const { state } = setup(operationsState({ overview: overview({ paused: true }) }));
  expect(screen.getByRole("status").textContent).toContain("Operations are paused");
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(api.resumeOperations).toHaveBeenCalled());
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
});

test("shows an inline error when pausing fails and a fallback when the error has no text", async () => {
  const user = userEvent.setup();
  api.pauseOperations.mockRejectedValueOnce(new Error("hub busy"));
  setup();
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause all" }));
  expect((await screen.findByRole("alert")).textContent).toBe("hub busy");
  api.pauseOperations.mockRejectedValueOnce("nope");
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause all" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not pause Operations."));
});

test("empty states", () => {
  setup(
    operationsState({
      sources: [],
      overview: overview({ nextRuns: [], recentReports: [], counts: { agents: 0, activeAgents: 0, sources: 0, readySources: 0, unreadReports: 0 } }),
    }),
  );
  expect(screen.getByText(/Nothing is scheduled/)).toBeTruthy();
  expect(screen.getByText(/No reports yet/)).toBeTruthy();
  expect(screen.getByText("No sources yet.")).toBeTruthy();
});

test("every source ready says so", () => {
  setup();
  expect(screen.getByText("Every source is ready.")).toBeTruthy();
});

test("the overview counts the open decisions the hub returned and lists them with actions", async () => {
  const user = userEvent.setup();
  const { state, onOpenReport } = setup(operationsState({ decisions: [decision(), decision({ id: "d2", question: "Raise the limit?" })] }));
  expect(within(screen.getByRole("list", { name: "Counts" })).getByText("Open decisions").previousElementSibling?.textContent).toBe("2");
  const section = within(screen.getByRole("region", { name: "Needs you" }));
  expect(section.getByText("Keep the item?")).toBeTruthy();
  expect(section.getByText("Raise the limit?")).toBeTruthy();
  await user.click(section.getAllByRole("button", { name: "Open report" })[0] as HTMLElement);
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
  await user.click(section.getAllByRole("button", { name: "Acknowledge" })[0] as HTMLElement);
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  expect(state.reload).toHaveBeenCalled();
});

test("the overview says when no decision is waiting", () => {
  setup(operationsState({ decisions: [] }));
  expect(tile("Open decisions")).toBe("0");
  expect(screen.getByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
});

const tile = (label: string) => within(screen.getByRole("list", { name: "Counts" })).getByText(label).previousElementSibling?.textContent;

const TILES = ["Agents", "Active", "Sources", "Ready", "Unread reports", "Open decisions", "Pending proposals", "Unread notifications"];

test("overview loading: loading lines, unknown counts, no empty text and no pause control", () => {
  setup(operationsState({ overview: LOADING, sources: LOADING, decisions: LOADING, proposals: LOADING, notifications: LOADING }));
  expect(screen.getByText("Loading the next runs...")).toBeTruthy();
  expect(screen.getByText("Loading the recent reports...")).toBeTruthy();
  expect(screen.getByText("Loading the sources...")).toBeTruthy();
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  for (const label of TILES) expect(tile(label)).toBe("unknown");
  expect(screen.queryByText(/Nothing is scheduled|No reports yet|No sources yet|Every source is ready|No open decisions/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
});

test("overview failed with nothing earlier: the error line, unknown counts, no empty text", () => {
  setup(operationsState({ overview: failedOf("hub down"), sources: failedOf("sources down"), decisions: failedOf("decisions down"), proposals: failedOf("proposals down"), notifications: failedOf("notifications down") }));
  expect(screen.getAllByText("hub down")).toHaveLength(1);
  expect(screen.getAllByText("Unavailable until Operations loads.")).toHaveLength(2);
  expect(screen.getByText("sources down")).toBeTruthy();
  expect(screen.getByText("decisions down")).toBeTruthy();
  for (const label of TILES) expect(tile(label)).toBe("unknown");
  expect(screen.queryByText(/Nothing is scheduled|No reports yet|No sources yet|Every source is ready|No open decisions|Loading/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
});

test("overview failed with earlier data: keeps the data, a banner and stale counts", () => {
  setup(
    operationsState({
      overview: failedOf("hub down", overview()),
      sources: failedOf("sources down", [source({ state: "degraded" })]),
      decisions: failedOf("decisions down", [decision()]),
    }),
  );
  const banners = screen.getAllByRole("status").map((node) => node.textContent);
  expect(banners).toContain("Showing data from Today 11:00; refresh failed: hub down");
  expect(banners).toContain("Showing data from Today 11:00; refresh failed: sources down");
  expect(banners).toContain("Showing data from Today 11:00; refresh failed: decisions down");
  expect(tile("Agents")).toBe("2 stale");
  expect(tile("Unread reports")).toBe("4 stale");
  expect(tile("Open decisions")).toBe("1 stale");
  expect(screen.getByRole("button", { name: "Cost watcher" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.getByText("Billing server")).toBeTruthy();
  expect(screen.getByText("Keep the item?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Pause all" })).toBeTruthy();
});

test("overview loaded and empty: zero counts and the empty texts", () => {
  setup(
    operationsState({
      sources: [],
      decisions: [],
      overview: overview({ nextRuns: [], recentReports: [], counts: { agents: 0, activeAgents: 0, sources: 0, readySources: 0, unreadReports: 0 } }),
    }),
  );
  for (const label of TILES) expect(tile(label)).toBe("0");
  expect(screen.getByText(/Nothing is scheduled/)).toBeTruthy();
  expect(screen.getByText(/No reports yet/)).toBeTruthy();
  expect(screen.getByText("No sources yet.")).toBeTruthy();
  expect(screen.getByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
});

test("overview loaded with data: the counts, lists and no banner", () => {
  setup(operationsState({ sources: [source({ state: "degraded" })], decisions: [decision()] }));
  expect(tile("Agents")).toBe("2");
  expect(tile("Open decisions")).toBe("1");
  expect(screen.getByRole("button", { name: "Cost watcher" })).toBeTruthy();
  expect(screen.getByText("Billing server")).toBeTruthy();
  expect(screen.getByText("Keep the item?")).toBeTruthy();
  expect(screen.queryByText(/refresh failed/)).toBeNull();
});

const needs = () => within(screen.getByRole("region", { name: "Needs you" }));

test("Needs you gathers the open decisions, the proposals waiting and the unread notifications", () => {
  setup(operationsState({ decisions: [decision()], proposals: [proposal()], notifications: [notification()] }));
  expect(needs().getByText("Keep the item?")).toBeTruthy();
  expect(needs().getByText("Cap the batch size")).toBeTruthy();
  expect(needs().getByText("Spend doubled")).toBeTruthy();
  expect(tile("Pending proposals")).toBe("1");
  expect(tile("Unread notifications")).toBe("1");
});

test("a pending proposal shows its workspace, agent and a prompt preview and opens the Proposals tab", async () => {
  const user = userEvent.setup();
  const { onOpenProposals } = setup(operationsState({ proposals: [proposal({ prompt: "Lower the batch size to 50 in the export job and add a test." })], agents: [agent()] }));
  const list = within(needs().getByRole("list", { name: "Pending proposals" }));
  expect(list.getByText("Workspace: main")).toBeTruthy();
  expect(list.getByText("Cost watcher")).toBeTruthy();
  expect(list.getByText("Lower the batch size to 50 in the export job and add a test.")).toBeTruthy();
  await user.click(list.getByRole("button", { name: "Review" }));
  expect(onOpenProposals).toHaveBeenCalled();
});

test("decided proposals are not listed as waiting and the tile counts only the pending ones", () => {
  setup(operationsState({ proposals: [proposal({ id: "a" }), proposal({ id: "b", status: "approved", title: "Done one" }), proposal({ id: "c", status: "rejected", title: "Refused one" })] }));
  expect(needs().queryByText("Done one")).toBeNull();
  expect(needs().queryByText("Refused one")).toBeNull();
  expect(tile("Pending proposals")).toBe("1");
});

test("at most five proposals show, with a pointer to the rest", () => {
  const many = Array.from({ length: 7 }, (_, index) => proposal({ id: `p${index}`, title: `Proposal ${index}` }));
  setup(operationsState({ proposals: many }));
  expect(within(needs().getByRole("list", { name: "Pending proposals" })).getAllByRole("listitem")).toHaveLength(5);
  expect(needs().getByText(/more in Proposals\./).textContent).toBe("2 more in Proposals.");
});

test("no pending proposal says so", () => {
  setup(operationsState({ proposals: [] }));
  expect(needs().getByText("No proposals waiting for approval.")).toBeTruthy();
});

test("proposals loading: a loading line and an unknown tile, no empty text", () => {
  setup(operationsState({ proposals: LOADING }));
  expect(needs().getByText("Loading the proposals...")).toBeTruthy();
  expect(tile("Pending proposals")).toBe("unknown");
  expect(screen.queryByText("No proposals waiting for approval.")).toBeNull();
});

test("proposals failed with nothing earlier: the error and an unknown tile", () => {
  setup(operationsState({ proposals: failedOf("proposals down") }));
  expect(needs().getByRole("alert").textContent).toBe("proposals down");
  expect(tile("Pending proposals")).toBe("unknown");
  expect(screen.queryByText("No proposals waiting for approval.")).toBeNull();
});

test("proposals failed with earlier data: a banner, the data and a stale tile", () => {
  const many = Array.from({ length: 7 }, (_, index) => proposal({ id: `p${index}`, title: `Proposal ${index}` }));
  setup(operationsState({ proposals: failedOf("proposals down", many) }));
  expect(screen.getAllByRole("status").map((node) => node.textContent)).toContain("Showing data from Today 11:00; refresh failed: proposals down");
  expect(tile("Pending proposals")).toBe("7 stale");
  expect(needs().getByText(/more in Proposals\./).textContent).toBe("2 stale more in Proposals.");
});

test("an unread notification shows severity, title, body, agent and age, and Mark read reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup(operationsState({ notifications: [notification({ severity: "critical" })] }));
  const row = within(needs().getByRole("listitem", { name: "Spend doubled" }));
  expect(row.getByText("Critical")).toBeTruthy();
  expect(row.getByText("Daily spend doubled against the week before.")).toBeTruthy();
  expect(row.getByText("Cost watcher · 30m ago")).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(api.markOpsNotificationRead).toHaveBeenCalledWith("n1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
});

test("read notifications are not listed and the tile counts only unread ones", () => {
  setup(operationsState({ notifications: [notification({ id: "a" }), notification({ id: "b", title: "Old news", readAt: NOW })] }));
  expect(needs().queryByText("Old news")).toBeNull();
  expect(tile("Unread notifications")).toBe("1");
});

test("a notification without a body shows no empty paragraph", () => {
  setup(operationsState({ notifications: [notification({ body: "", severity: "info" })] }));
  const row = within(needs().getByRole("listitem", { name: "Spend doubled" }));
  expect(row.getByText("Info")).toBeTruthy();
  expect(row.queryByText("Daily spend doubled against the week before.")).toBeNull();
});

test("marking a notification read that the hub refuses shows the message, then a fallback, and does not reload", async () => {
  const user = userEvent.setup();
  api.markOpsNotificationRead.mockRejectedValueOnce(new Error("notification not found")).mockRejectedValueOnce("nope");
  const { state } = setup(operationsState({ notifications: [notification()] }));
  await user.click(needs().getByRole("button", { name: "Mark read" }));
  expect((await screen.findByText("notification not found")).getAttribute("role")).toBe("alert");
  await user.click(needs().getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(needs().getByRole("alert").textContent).toBe("Could not mark the notification as read."));
  expect(state.reload).not.toHaveBeenCalled();
});

test("no unread notification says so", () => {
  setup(operationsState({ notifications: [] }));
  expect(needs().getByText("No unread notifications.")).toBeTruthy();
});

test("notifications loading: a loading line and an unknown tile", () => {
  setup(operationsState({ notifications: LOADING }));
  expect(needs().getByText("Loading the notifications...")).toBeTruthy();
  expect(tile("Unread notifications")).toBe("unknown");
  expect(screen.queryByText("No unread notifications.")).toBeNull();
});

test("notifications failed with nothing earlier: the error and an unknown tile", () => {
  setup(operationsState({ notifications: failedOf("notifications down") }));
  expect(needs().getByText("notifications down")).toBeTruthy();
  expect(tile("Unread notifications")).toBe("unknown");
  expect(screen.queryByText("No unread notifications.")).toBeNull();
});

test("notifications failed with earlier data keep the list under a banner and a stale tile", () => {
  setup(operationsState({ notifications: failedOf("notifications down", [notification()]) }));
  expect(screen.getAllByRole("status").map((node) => node.textContent)).toContain("Showing data from Today 11:00; refresh failed: notifications down");
  expect(needs().getByText("Spend doubled")).toBeTruthy();
  expect(tile("Unread notifications")).toBe("1 stale");
});
