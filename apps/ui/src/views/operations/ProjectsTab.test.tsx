import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import { collectSource, decision, metric, NOW, operationsState, project, projectDetail, projectOverview, source, type StateOverrides } from "../../test-support/operations-fixtures";
import { ProjectsTab } from "./ProjectsTab";

const api = vi.hoisted(() => ({
  fetchOpsProjectDetail: vi.fn<(id: string) => Promise<unknown>>(),
  collectOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: { status?: string; projectId?: string }) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail());
  api.collectOpsSource.mockResolvedValue({ sourceId: "s2", status: "running" });
  api.updateOpsDecision.mockResolvedValue(decision());
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
});

afterEach(() => {
  vi.useRealTimers();
});

const baseState = (overrides: StateOverrides = {}) =>
  operationsState({ projects: [project()], sources: [source(), collectSource()], projectOverviews: [projectOverview()], decisions: [decision()], ...overrides });

const setup = (state: OperationsState = baseState(), selectedId: string | null = null) => {
  const onSelect = vi.fn();
  const onOpenReport = vi.fn();
  const view = render(<ProjectsTab state={state} now={NOW} selectedId={selectedId} onSelect={onSelect} onOpenReport={onOpenReport} />);
  return { state, onSelect, onOpenReport, ...view };
};

const card = () => within(screen.getByRole("listitem", { name: "Platform" }));

test("a card shows the project, its open decisions, sources and key numbers", () => {
  setup();
  expect(card().getByRole("heading", { name: "Platform" })).toBeTruthy();
  expect(card().getByText("2 open decisions")).toBeTruthy();
  expect(card().getByText("Metrics server")).toBeTruthy();
  expect(card().getByText("Ready")).toBeTruthy();
  expect(card().getByText("Collected 2h ago")).toBeTruthy();
  expect(card().getByText("Net revenue")).toBeTruthy();
});

test("a card shows the project slug with the sources hint", () => {
  setup(baseState({ projectOverviews: [projectOverview({ project: { id: "p1", name: "Platform", slug: "plat-form" } })] }));
  expect(card().getByText(/Use in sources:/)).toBeTruthy();
  expect(card().getByText("plat-form")).toBeTruthy();
  expect(card().getByRole("button", { name: "Copy slug plat-form" })).toBeTruthy();
});

test("the project view shows the slug too", () => {
  setup(baseState({ projectOverviews: [projectOverview({ project: { id: "p1", name: "Platform", slug: "plat-form" } })] }), "p1");
  expect(screen.getByText("plat-form")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy slug plat-form" })).toBeTruthy();
});

test("a key number shows currency, period, signed change and completeness, and hides the project dimension", () => {
  setup();
  expect(card().getByText("$1,250.50")).toBeTruthy();
  expect(card().getByText("2026-11-01 to 2026-11-17")).toBeTruthy();
  expect(card().getByText("+25.1%")).toBeTruthy();
  expect(card().getByText("Partial")).toBeTruthy();
  expect(card().getByText("Channel: web")).toBeTruthy();
  expect(card().queryByText(/Project:/)).toBeNull();
});

test("a key number shows the previous value with its period and completeness next to the latest and the change", () => {
  setup();
  const row = within(card().getByText("Net revenue").closest("li") as HTMLElement);
  const previous = row.getByText(/^Previous/);
  expect(previous.textContent).toBe("Previous $1,000.00 2026-10-01 to 2026-10-31");
  expect(row.getByText("Complete")).toBeTruthy();
  expect(row.getByText("Partial")).toBeTruthy();
  expect(row.getByText("+25.1%")).toBeTruthy();
});

test("a number with no previous period says the previous value is unknown", () => {
  const first = metric({ previous: null, deltaPct: null });
  setup(baseState({ projectOverviews: [projectOverview({ metrics: [first] })] }));
  const row = within(card().getByText("Net revenue").closest("li") as HTMLElement);
  expect(row.getByText(/^Previous/).textContent).toBe("Previous: unknown");
  expect(row.queryByText("Complete")).toBeNull();
  expect(row.getByText("Partial")).toBeTruthy();
});

test("a negative change keeps its sign and a unit that is not a currency follows the number", () => {
  const negative = metric({ metric: "page_views", unit: "views", deltaPct: -12.34, latest: { from: "2026-11-01", to: "2026-11-17", value: 980, completeness: "complete" }, dimensions: {} });
  setup(baseState({ projectOverviews: [projectOverview({ metrics: [negative] })] }));
  expect(card().getByText("-12.3%")).toBeTruthy();
  expect(card().getByText("980 views")).toBeTruthy();
  expect(card().getAllByText("Complete")).toHaveLength(2);
});

test("unknown numbers read as unknown, never zero", () => {
  const unknown = metric({ latest: { from: "2026-11-01", to: "2026-11-17", value: null, completeness: "unknown" }, previous: null, deltaPct: null });
  const missing = metric({ metric: "refunds", latest: null, previous: null, deltaPct: null });
  setup(baseState({ projectOverviews: [projectOverview({ metrics: [unknown, missing] })] }));
  const rows = within(card().getAllByRole("list")[1] as HTMLElement);
  expect(rows.getAllByText("unknown")).toHaveLength(5);
  expect(rows.getAllByText("Previous: unknown")).toHaveLength(2);
  expect(rows.getByText("Completeness unknown")).toBeTruthy();
  expect(rows.queryByText("$0.00")).toBeNull();
  expect(rows.queryByText("0")).toBeNull();
});

test("a stale source is flagged on the source and on its numbers", () => {
  setup(baseState({ projectOverviews: [projectOverview({ sources: [{ id: "s2", name: "Metrics server", state: "degraded", lastCollectedAt: NOW - 9 * 86_400_000, stale: true }] })] }));
  expect(card().getAllByText("Stale")).toHaveLength(2);
  expect(card().getByText("Needs attention")).toBeTruthy();
});

test("a source that was never collected says so", () => {
  setup(baseState({ projectOverviews: [projectOverview({ sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: null, stale: false }] })] }));
  expect(card().getByText("Not collected")).toBeTruthy();
});

test("a card with nothing collected explains the gaps", () => {
  setup(baseState({ projectOverviews: [projectOverview({ sources: [], metrics: [], latestReports: [], openDecisions: 0 })] }));
  expect(card().getByText("No open decisions")).toBeTruthy();
  expect(card().getByText("No sources for this project yet.")).toBeTruthy();
  expect(card().getByText("No numbers collected yet.")).toBeTruthy();
  expect(card().getByText("No reports for this project yet.")).toBeTruthy();
});

test("only six numbers show on a card, with a pointer to the rest", () => {
  const many = Array.from({ length: 8 }, (_, index) => metric({ metric: `m${index}` }));
  setup(baseState({ projectOverviews: [projectOverview({ metrics: many })] }));
  expect(card().getAllByText(/^M\d$/)).toHaveLength(6);
  expect(card().getByText("2 more in the project view.")).toBeTruthy();
});

test("the latest reports are links, unread ones in bold, at most three", async () => {
  const user = userEvent.setup();
  const reports = Array.from({ length: 4 }, (_, index) => ({ id: `r${index}`, agentId: "a1", title: `Report ${index}`, createdAt: NOW - 1000 * index, read: index > 0 }));
  const { onOpenReport } = setup(baseState({ projectOverviews: [projectOverview({ latestReports: reports })] }));
  expect(card().queryByText("Report 3")).toBeNull();
  expect(card().getByRole("button", { name: "Report 0" }).className).toContain("ops__unread");
  expect(card().getByRole("button", { name: "Report 1" }).className).not.toContain("ops__unread");
  await user.click(card().getByRole("button", { name: "Report 2" }));
  expect(onOpenReport).toHaveBeenCalledWith("r2");
});

test("Open project selects the project", async () => {
  const user = userEvent.setup();
  const { onSelect } = setup();
  await user.click(card().getByRole("button", { name: "Open project" }));
  expect(onSelect).toHaveBeenCalledWith("p1");
});


test("projects loaded and empty invites the user to add them in Settings", () => {
  setup(baseState({ projectOverviews: [] }));
  expect(screen.getByText(/No projects yet/)).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Projects" })).toBeNull();
});

test("projects loading shows a loading line and no empty text", () => {
  setup(baseState({ projectOverviews: LOADING }));
  expect(screen.getByText("Loading projects...")).toBeTruthy();
  expect(screen.queryByText(/No projects yet/)).toBeNull();
});

test("projects failed with nothing earlier shows the error and no empty text", () => {
  setup(baseState({ projectOverviews: failedOf("Could not load the project overview.") }));
  expect(screen.getByRole("alert").textContent).toBe("Could not load the project overview.");
  expect(screen.queryByText(/No projects yet/)).toBeNull();
  expect(screen.queryByText("Loading projects...")).toBeNull();
});

test("projects failed with earlier data keeps the cards under a stale banner", () => {
  setup(baseState({ projectOverviews: failedOf("overview down", [projectOverview()]) }));
  expect(screen.getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: overview down");
  expect(card().getByRole("heading", { name: "Platform" })).toBeTruthy();
});

test("projects failed after an empty load keeps the empty text under a stale banner", () => {
  setup(baseState({ projectOverviews: failedOf("overview down", []) }));
  expect(screen.getByRole("status").textContent).toContain("refresh failed: overview down");
  expect(screen.getByText(/No projects yet/)).toBeTruthy();
});

test("an open project whose overview went stale shows the banner above the detail", async () => {
  setup(baseState({ projectOverviews: failedOf("overview down", [projectOverview()]) }), "p1");
  expect(screen.getAllByRole("status")[0]?.textContent).toBe("Showing data from Today 11:00; refresh failed: overview down");
  expect(await screen.findByText("Refunds are not included")).toBeTruthy();
});

test("counts from stale project data carry the stale badge on the card", () => {
  const many = Array.from({ length: 8 }, (_, index) => metric({ metric: `m${index}` }));
  setup(baseState({ projectOverviews: failedOf("overview down", [projectOverview({ metrics: many })]) }));
  expect(within(card().getByText("2 open decisions").parentElement as HTMLElement).getByText("stale")).toBeTruthy();
  expect(card().getByText("2 more in the project view.", { exact: false }).textContent).toContain("stale");
});

test("counts from fresh project data carry no stale badge", () => {
  const many = Array.from({ length: 8 }, (_, index) => metric({ metric: `m${index}` }));
  setup(baseState({ projectOverviews: [projectOverview({ metrics: many })] }));
  expect(card().queryByText("stale")).toBeNull();
});

test("an open project shows the open decisions chip as stale while only the overview is stale", async () => {
  setup(baseState({ projectOverviews: failedOf("overview down", [projectOverview()]) }), "p1");
  const chip = (await screen.findByText("2 open decisions")).parentElement as HTMLElement;
  await screen.findByText("Refunds are not included");
  expect(within(chip).queryByText("stale")).toBeNull();
});

test("an open project shows the chip as stale before the detail loads, while the overview is stale", () => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  setup(baseState({ projectOverviews: failedOf("overview down", [projectOverview()]) }), "p1");
  expect(within(screen.getByText("2 open decisions").parentElement as HTMLElement).getByText("stale")).toBeTruthy();
});

test("an open project shows the chip as stale when the detail refresh fails after a good load", async () => {
  const user = userEvent.setup();
  setup(baseState(), "p1");
  await screen.findByText("Refunds are not included");
  api.fetchOpsProjectDetail.mockRejectedValue(new Error("blip"));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(within(screen.getByText("2 open decisions").parentElement as HTMLElement).getByText("stale")).toBeTruthy());
});

test("a selected id that is not in the overview falls back to the list", () => {
  setup(baseState(), "ghost");
  expect(screen.getByRole("list", { name: "Projects" })).toBeTruthy();
});

const openDetail = (state: OperationsState = baseState()) => setup(state, "p1");

test("the detail loads the project overview and lists sources, key numbers and notes", async () => {
  openDetail();
  expect(await screen.findByText("Refunds are not included")).toBeTruthy();
  expect(api.fetchOpsProjectDetail).toHaveBeenCalledWith("p1");
  expect(screen.getByRole("heading", { name: "Platform" })).toBeTruthy();
  expect(screen.getByText("2 open decisions")).toBeTruthy();
});

test("the detail table has one row per point with currency, period, completeness, and unknown for a missing value", async () => {
  openDetail();
  const table = within(await screen.findByRole("table", { name: "Numbers from Metrics server" }));
  const rows = table.getAllByRole("row");
  expect(rows).toHaveLength(3);
  const latest = rows[1] as HTMLElement;
  const older = rows[2] as HTMLElement;
  expect(within(latest).getByText("2026-11-01 to 2026-11-17")).toBeTruthy();
  expect(within(latest).getByText("unknown")).toBeTruthy();
  expect(within(latest).getByText("Completeness unknown")).toBeTruthy();
  expect(within(older).getByText("$1,000.00")).toBeTruthy();
  expect(within(older).getByText("Complete")).toBeTruthy();
  expect(within(older).getByText("Channel: web")).toBeTruthy();
});

test("a series with no points and no dimensions is still listed", async () => {
  const detail = projectDetail();
  const snapshot = detail.snapshots[0];
  if (snapshot === undefined) throw new Error("fixture");
  api.fetchOpsProjectDetail.mockResolvedValue({ ...detail, snapshots: [{ ...snapshot, notes: [], periodFrom: null, periodTo: null, series: [{ metric: "empty_series", unit: "", dimensions: {}, points: [] }] }] });
  openDetail();
  const table = within(await screen.findByRole("table", { name: "Numbers from Metrics server" }));
  expect(table.getByText("Empty series")).toBeTruthy();
  expect(table.getByText("No data points")).toBeTruthy();
  expect(screen.getByText(/Covers unknown/)).toBeTruthy();
});

test("a snapshot with no series says so and a project with no snapshots says nothing was collected", async () => {
  const detail = projectDetail();
  const snapshot = detail.snapshots[0];
  if (snapshot === undefined) throw new Error("fixture");
  api.fetchOpsProjectDetail.mockResolvedValueOnce({ ...detail, snapshots: [{ ...snapshot, series: [] }] });
  const view = openDetail();
  expect(await screen.findByText("This collection has no numbers for the project.")).toBeTruthy();
  view.unmount();
  api.fetchOpsProjectDetail.mockResolvedValueOnce({ ...detail, snapshots: [] });
  openDetail();
  expect(await screen.findByText("Nothing has been collected for this project yet.")).toBeTruthy();
});

test("while the full series loads the overview data is already shown", () => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  openDetail();
  expect(screen.getByText("Loading the full series...")).toBeTruthy();
  expect(screen.getByText("Net revenue")).toBeTruthy();
});

test("a failed detail load shows the error and keeps the overview", async () => {
  api.fetchOpsProjectDetail.mockRejectedValueOnce(new Error("hub down")).mockRejectedValueOnce("nope");
  openDetail();
  expect((await screen.findByRole("alert")).textContent).toBe("hub down");
  expect(screen.getByText("Net revenue")).toBeTruthy();
  await userEvent.setup().click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not load the project."));
});

test("a detail that fails after a good load keeps the series under a stale banner", async () => {
  const user = userEvent.setup();
  openDetail();
  await screen.findByText("Refunds are not included");
  api.fetchOpsProjectDetail.mockRejectedValue(new Error("blip"));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^Showing data from Today \d\d:\d\d; refresh failed: blip$/));
  expect(screen.getByText("Refunds are not included")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Refresh loads the detail again", async () => {
  const user = userEvent.setup();
  openDetail();
  await screen.findByText("Refunds are not included");
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(api.fetchOpsProjectDetail).toHaveBeenCalledTimes(2));
});

test("Collect now exists only for collect sources and starts the collection", async () => {
  const user = userEvent.setup();
  const overview = projectOverview({
    sources: [
      { id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 7_200_000, stale: false },
      { id: "s1", name: "Billing server", state: "ready", lastCollectedAt: null, stale: false },
      { id: "gone", name: "Removed source", state: "ready", lastCollectedAt: null, stale: false },
    ],
  });
  const state = openDetail(baseState({ projectOverviews: [overview] })).state;
  const sources = within(screen.getByRole("region", { name: "Sources" }));
  expect(sources.getAllByRole("button", { name: "Collect now" })).toHaveLength(1);
  await user.click(sources.getByRole("button", { name: "Collect now" }));
  expect(api.collectOpsSource).toHaveBeenCalledWith("s2");
  expect(await screen.findByText("Collection of Metrics server started.")).toBeTruthy();
  expect(state.reload).toHaveBeenCalled();
});

test("Collect now says when the collection is queued", async () => {
  const user = userEvent.setup();
  api.collectOpsSource.mockResolvedValue({ sourceId: "s2", status: "queued" });
  openDetail();
  await user.click(screen.getByRole("button", { name: "Collect now" }));
  expect(await screen.findByText("Collection of Metrics server is queued behind another one.")).toBeTruthy();
});

test("a refused collection shows the server message, then a fallback", async () => {
  const user = userEvent.setup();
  api.collectOpsSource.mockRejectedValueOnce(new Error("operations are paused")).mockRejectedValueOnce("nope");
  openDetail();
  await user.click(screen.getByRole("button", { name: "Collect now" }));
  expect((await screen.findByRole("alert")).textContent).toBe("operations are paused");
  await user.click(screen.getByRole("button", { name: "Collect now" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not start the collection."));
});

test("the detail shows a stale source and its stale numbers", async () => {
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 9 * 86_400_000, stale: true }] }));
  openDetail(baseState({ projectOverviews: [projectOverview({ sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 9 * 86_400_000, stale: true }] })] }));
  await screen.findByText("Refunds are not included");
  expect(screen.getAllByText("Stale").length).toBeGreaterThanOrEqual(3);
});

test("the detail lists only this project's decisions and acts on them", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockResolvedValue(decision());
  const state = openDetail().state;
  await screen.findByText("Refunds are not included");
  expect(await screen.findByText("Keep the item?")).toBeTruthy();
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open", projectId: "p1" });
  await user.click(screen.getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  expect(state.reload).toHaveBeenCalled();
});

test("the detail opens reports and shows the agent name", async () => {
  const user = userEvent.setup();
  const { onOpenReport } = openDetail();
  const reports = within(screen.getByRole("region", { name: "Latest reports" }));
  expect(reports.getByText("Cost watcher")).toBeTruthy();
  await user.click(reports.getByRole("button", { name: "Weekly cost review" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
});

test("the detail with no sources or reports explains it, and Back returns to the list", async () => {
  const user = userEvent.setup();
  const { onSelect } = openDetail(baseState({ projectOverviews: [projectOverview({ sources: [], metrics: [], latestReports: [], openDecisions: 0 })] }));
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ sources: [], metrics: [], latestReports: [], openDecisions: 0, snapshots: [] }));
  expect(screen.getByText("No sources for this project yet.")).toBeTruthy();
  expect(screen.getByText("No numbers collected yet.")).toBeTruthy();
  expect(screen.getByText("No reports for this project yet.")).toBeTruthy();
  expect(screen.getByText("No open decisions")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back to projects" }));
  expect(onSelect).toHaveBeenCalledWith(null);
});
