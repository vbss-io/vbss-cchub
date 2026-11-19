import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { decision, NOW, operationsState, overview, source } from "../../test-support/operations-fixtures";
import { OverviewTab } from "./OverviewTab";

const api = vi.hoisted(() => ({
  pauseOperations: vi.fn<(cancelActive: boolean) => Promise<unknown>>(),
  resumeOperations: vi.fn<() => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.pauseOperations.mockReset().mockResolvedValue({ paused: true, cancelled: 0 });
  api.resumeOperations.mockReset().mockResolvedValue({ paused: false, cancelled: 0 });
  api.updateOpsDecision.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state = operationsState()) => {
  const handlers = { onOpenAgent: vi.fn(), onOpenReport: vi.fn(), onOpenSources: vi.fn() };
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

test("without an overview it shows a loading or an empty note", () => {
  const first = render(<OverviewTab state={operationsState({ overview: null, loaded: false })} now={NOW} onOpenAgent={vi.fn()} onOpenReport={vi.fn()} onOpenSources={vi.fn()} />);
  expect(screen.getByText("Loading Operations...")).toBeTruthy();
  first.unmount();
  render(<OverviewTab state={operationsState({ overview: null, loaded: true })} now={NOW} onOpenAgent={vi.fn()} onOpenReport={vi.fn()} onOpenSources={vi.fn()} />);
  expect(screen.getByText("Nothing to show yet.")).toBeTruthy();
});

test("the overview counts the open decisions the hub returned and lists them with actions", async () => {
  const user = userEvent.setup();
  const { state, onOpenReport } = setup(operationsState({ decisions: [decision(), decision({ id: "d2", question: "Raise the limit?" })] }));
  expect(within(screen.getByRole("list", { name: "Counts" })).getByText("Open decisions").previousElementSibling?.textContent).toBe("2");
  const section = within(screen.getByRole("region", { name: "Decisions waiting for you" }));
  expect(section.getByText("Keep the item?")).toBeTruthy();
  expect(section.getByText("Raise the limit?")).toBeTruthy();
  await user.click(section.getAllByRole("button", { name: "Open report" })[0] as HTMLElement);
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
  await user.click(section.getAllByRole("button", { name: "Acknowledge" })[0] as HTMLElement);
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  expect(state.reload).toHaveBeenCalled();
});

const decisionsTile = () => within(screen.getByRole("list", { name: "Counts" })).getByText("Open decisions").previousElementSibling?.textContent;

test("the overview says when no decision is waiting", () => {
  setup(operationsState({ decisions: [] }));
  expect(decisionsTile()).toBe("0");
  expect(screen.getByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
});

test("a decisions load error makes the count unknown and does not claim there are no open decisions", () => {
  setup(operationsState({ decisions: null, decisionsError: "Could not load the decisions." }));
  expect(decisionsTile()).toBe("unknown");
  expect(screen.getByText("Could not load the decisions.")).toBeTruthy();
  expect(screen.queryByText("No open decisions. Agents raise them in their reports.")).toBeNull();
  expect(screen.queryByText("Loading decisions...")).toBeNull();
});

test("decisions that have not loaded yet show an unknown count and a loading line, not an empty list", () => {
  setup(operationsState({ decisions: null, decisionsError: null }));
  expect(decisionsTile()).toBe("unknown");
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  expect(screen.queryByText("No open decisions. Agents raise them in their reports.")).toBeNull();
});
