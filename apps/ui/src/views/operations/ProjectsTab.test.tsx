import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import { collectSource, decision, metric, NOW, operationsState, project, projectDetail, projectOverview, source, type StateOverrides } from "../../test-support/operations-fixtures";
import { ProjectsTab } from "./ProjectsTab";

const api = vi.hoisted(() => ({
  fetchOpsProjectDetail: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsProjectGaps: vi.fn<() => Promise<unknown>>(),
  collectOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: { status?: string; projectId?: string }) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail());
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [] });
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

const showDetail = (overview = projectOverview(), id = "p1") => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  return setup(baseState({ projectOverviews: [overview] }), id);
};

const numbers = () => within(screen.getByRole("region", { name: "Key numbers" }));

test("a card shows the project, its open decisions chip and its numbers, and nothing else", () => {
  setup();
  expect(card().getByRole("heading", { name: "Platform" })).toBeTruthy();
  expect(card().getByText("2 open decisions")).toBeTruthy();
  expect(card().getByText("Net revenue")).toBeTruthy();
  expect(card().getByRole("button", { name: "Open project" })).toBeTruthy();
  expect(card().queryByText("Metrics server")).toBeNull();
  expect(card().queryByText(/Slug:/)).toBeNull();
  expect(card().queryByText("platform")).toBeNull();
  expect(card().queryByText("Weekly cost review")).toBeNull();
  expect(card().queryByRole("heading", { name: "Sources" })).toBeNull();
  expect(card().queryByRole("heading", { name: "Latest reports" })).toBeNull();
});

test("the project list has no data gaps block", () => {
  setup();
  expect(api.fetchOpsProjectGaps).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Missing data" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Unmatched" })).toBeNull();
});

test("the open decisions chip shows only when there are decisions and reads in the singular for one", () => {
  const one = setup(baseState({ projectOverviews: [projectOverview({ openDecisions: 1 })] }));
  expect(card().getByText("1 open decision")).toBeTruthy();
  one.unmount();
  setup(baseState({ projectOverviews: [projectOverview({ openDecisions: 0 })] }));
  expect(card().queryByText(/open decision/)).toBeNull();
  expect(card().queryByText("No open decisions")).toBeNull();
});

test("a card shows the changed numbers of the project first, three at most, strongest first", () => {
  const changes = [10, 20, 30, 40, 50].map((pct, index) => metric({ metric: `m${index}`, completeDelta: { kind: "change", pct, abs: pct, reason: null } }));
  const quiet = metric({ metric: "quiet", completeDelta: { kind: "change", pct: 2, abs: 2, reason: null } });
  setup(baseState({ projectOverviews: [projectOverview({ metrics: [quiet, ...changes] })] }));
  const lines = within(card().getByRole("list", { name: "Numbers for Platform" })).getAllByRole("listitem");
  expect(lines.map((line) => line.querySelector("strong")?.textContent)).toEqual(["M4", "M3", "M2"]);
  expect(card().getByText("+50%")).toBeTruthy();
  expect(card().queryByText("Quiet")).toBeNull();
});

test("with nothing that changed a card shows its first three key numbers", () => {
  const many = Array.from({ length: 5 }, (_, index) => metric({ metric: `m${index}`, completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null } }));
  setup(baseState({ projectOverviews: [projectOverview({ metrics: many })] }));
  const lines = within(card().getByRole("list", { name: "Numbers for Platform" })).getAllByRole("listitem");
  expect(lines.map((line) => line.querySelector("strong")?.textContent)).toEqual(["M0", "M1", "M2"]);
  expect(card().getAllByText("$1,000.00")).toHaveLength(3);
});

test("a card with no numbers says so", () => {
  setup(baseState({ projectOverviews: [projectOverview({ sources: [], metrics: [], latestReports: [], openDecisions: 0 })] }));
  expect(card().getByText("No numbers collected yet.")).toBeTruthy();
});

test("the project view shows the slug small as Slug with Copy", () => {
  showDetail(projectOverview({ project: { id: "p1", name: "Platform", slug: "plat-form" } }));
  expect(screen.getByText(/Slug:/)).toBeTruthy();
  expect(screen.getByText("plat-form").tagName).toBe("CODE");
  expect(screen.getByRole("button", { name: "Copy slug plat-form" })).toBeTruthy();
});

const NO_BASELINE = "A partial period is not compared with a complete one.";

const point = (from: string, to: string, value: number | null, completeness: "complete" | "partial" | "unknown" = "complete") => ({ from, to, value, completeness });

const row = (name: string) => within(numbers().getByText(name).closest("li") as HTMLElement);

test("a key number shows the latest complete value, its period, signed change and completeness, and hides the project dimension", () => {
  showDetail();
  expect(numbers().getByText("$1,000.00")).toBeTruthy();
  expect(numbers().getByText("2026-10-01 to 2026-10-31")).toBeTruthy();
  expect(numbers().getByText("+25%")).toBeTruthy();
  expect(numbers().getByText("Channel: web")).toBeTruthy();
  expect(numbers().queryByText(/Project:/)).toBeNull();
});

test("the open period is shown apart as partial so far, with no change against a complete period", () => {
  showDetail();
  const sofar = row("Net revenue").getByText(/^So far/);
  expect(sofar.textContent).toContain("$1,250.50");
  expect(sofar.textContent).toContain("2026-11-01 to 2026-11-17");
  expect(sofar.textContent).toContain(`No change shown. ${NO_BASELINE}`);
  expect(within(sofar).getByText("Partial")).toBeTruthy();
  expect(row("Net revenue").queryByText("+25.1%")).toBeNull();
});

test("a key number shows the previous complete value with its period and completeness next to the latest and the change", () => {
  showDetail();
  const previous = row("Net revenue").getByText(/^Previous/);
  expect(previous.textContent).toBe("Previous $800.00 2026-09-01 to 2026-09-30");
  expect(row("Net revenue").getAllByText("Complete")).toHaveLength(2);
  expect(row("Net revenue").getByText("+25%")).toBeTruthy();
});

test("a number with a single complete period says the previous value is unknown and why", () => {
  const first = metric({ previousComplete: null, completeDelta: { kind: "unknown", pct: null, abs: null, reason: "Only one complete period so far." }, current: null });
  showDetail(projectOverview({ metrics: [first] }));
  expect(row("Net revenue").getByText(/^Previous/).textContent).toBe("Previous: unknown");
  expect(row("Net revenue").getByText("(Only one complete period so far.)")).toBeTruthy();
  expect(row("Net revenue").getAllByText("Complete")).toHaveLength(1);
});

test("a negative change keeps its sign and a unit that is not a currency follows the number", () => {
  const negative = metric({
    metric: "page_views",
    unit: "views",
    dimensions: {},
    latestComplete: point("2026-10-01", "2026-10-31", 980),
    previousComplete: point("2026-09-01", "2026-09-30", 1118),
    completeDelta: { kind: "change", pct: -12.34, abs: -138, reason: null },
    current: null,
  });
  showDetail(projectOverview({ metrics: [negative] }));
  expect(numbers().getByText("-12.3%")).toBeTruthy();
  expect(numbers().getByText("980 views")).toBeTruthy();
  expect(numbers().getAllByText("Complete")).toHaveLength(2);
});

test("a rise from a zero baseline shows the absolute change, not unknown", () => {
  const rose = metric({ unit: "count", latestComplete: point("2026-10-01", "2026-10-31", 12), previousComplete: point("2026-09-01", "2026-09-30", 0), completeDelta: { kind: "from_zero", pct: null, abs: 12, reason: null }, current: null });
  showDetail(projectOverview({ metrics: [rose] }));
  expect(row("Net revenue").getByText("+12 from 0")).toBeTruthy();
});

test("zero to zero reads as no change", () => {
  const flat = metric({ unit: "count", latestComplete: point("2026-10-01", "2026-10-31", 0), previousComplete: point("2026-09-01", "2026-09-30", 0), completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null }, current: null });
  showDetail(projectOverview({ metrics: [flat] }));
  expect(row("Net revenue").getByText("No change")).toBeTruthy();
  expect(row("Net revenue").getAllByText("0").length).toBeGreaterThan(0);
});

const window7 = (from: string, to: string, average: number | null, known = 7) => ({ from, to, known, average });

const dailyMetric = (overrides: Parameters<typeof metric>[0] = {}) =>
  metric({
    kind: "daily",
    unit: "count",
    latestComplete: point("2026-11-14", "2026-11-14", 30),
    previousComplete: point("2026-11-13", "2026-11-13", 28),
    completeDelta: { kind: "change", pct: 200, abs: 20, reason: null },
    current: { point: point("2026-11-15", "2026-11-15", 4, "partial"), reason: "A partial day is not compared.", missing: null },
    average: { windowDays: 7, minKnown: 4, current: window7("2026-11-08", "2026-11-14", 30), previous: window7("2026-11-01", "2026-11-07", 10) },
    ...overrides,
  });

test("a daily series headlines the last complete day and compares the 7-day average with the 7 days before", () => {
  showDetail(projectOverview({ metrics: [dailyMetric()] }));
  const view = row("Net revenue");
  expect(view.getAllByText("30")).toHaveLength(2);
  expect(view.getByText("2026-11-14")).toBeTruthy();
  const average = view.getByText(/^7-day average vs previous 7 days/);
  expect(average.textContent).toBe("7-day average vs previous 7 days: 30 2026-11-08 to 2026-11-14 vs 10 2026-11-01 to 2026-11-07");
  expect(view.getByText("+200%")).toBeTruthy();
  expect(view.queryByText(/^Previous/)).toBeNull();
});

test("a daily series keeps today apart as partial with no change", () => {
  showDetail(projectOverview({ metrics: [dailyMetric()] }));
  const sofar = row("Net revenue").getByText(/^So far/);
  expect(sofar.textContent).toContain("4");
  expect(sofar.textContent).toContain("2026-11-15");
  expect(sofar.textContent).toContain("No change shown. A partial day is not compared.");
  expect(within(sofar).getByText("Partial")).toBeTruthy();
});

test("a daily series without enough history shows the unknown averages and the reason", () => {
  const thin = dailyMetric({
    completeDelta: { kind: "unknown", pct: null, abs: null, reason: "Not enough history: at least 4 known days are needed in each 7-day window." },
    average: { windowDays: 7, minKnown: 4, current: window7("2026-11-08", "2026-11-14", null, 3), previous: window7("2026-11-01", "2026-11-07", 10) },
    current: null,
  });
  showDetail(projectOverview({ metrics: [thin] }));
  const view = row("Net revenue");
  expect(view.getByText(/^7-day average vs previous 7 days/).textContent).toContain("unknown 2026-11-08 to 2026-11-14 (3 of 7 days known)");
  expect(view.getByText(/Not enough history/)).toBeTruthy();
  expect(view.queryByText(/^So far/)).toBeNull();
});

test("a rise of the 7-day average from zero shows the absolute change", () => {
  const rose = dailyMetric({
    completeDelta: { kind: "from_zero", pct: null, abs: 5, reason: null },
    average: { windowDays: 7, minKnown: 4, current: window7("2026-11-08", "2026-11-14", 5), previous: window7("2026-11-01", "2026-11-07", 0) },
  });
  showDetail(projectOverview({ metrics: [rose] }));
  expect(row("Net revenue").getByText("+5 from 0")).toBeTruthy();
});

test("a partial headline with no complete period yet is labelled partial with no change", () => {
  const onlyPartial = metric({ latestComplete: null, previousComplete: null, completeDelta: { kind: "unknown", pct: null, abs: null, reason: "No complete period yet." } });
  showDetail(projectOverview({ metrics: [onlyPartial] }));
  const view = row("Net revenue");
  expect(view.getByText("$1,250.50")).toBeTruthy();
  expect(view.getByText("Partial")).toBeTruthy();
  expect(view.getByText(/^Partial period\./).textContent).toContain(NO_BASELINE);
  expect(view.queryByText(/^Previous/)).toBeNull();
});

test("unknown numbers read as unknown with the reason, never as zero", () => {
  const unknown = metric({
    latestComplete: null,
    previousComplete: null,
    current: { point: point("2026-11-01", "2026-11-17", null, "unknown"), reason: NO_BASELINE, missing: { code: "source_not_ready", detail: "Source not set up: API key missing" } },
    completeDelta: { kind: "unknown", pct: null, abs: null, reason: "No complete period yet." },
    missing: { code: "source_not_ready", detail: "Source not set up: API key missing" },
  });
  const nothing = metric({ metric: "refunds", latest: null, previous: null, deltaPct: null, latestComplete: null, previousComplete: null, current: null, missing: { code: "no_points", detail: "The source returned no points for this series" } });
  showDetail(projectOverview({ metrics: [unknown, nothing] }));
  const rows = numbers();
  expect(rows.getAllByText("unknown")).toHaveLength(2);
  expect(rows.getByText("Source not set up: API key missing")).toBeTruthy();
  expect(rows.getByText("The source returned no points for this series")).toBeTruthy();
  expect(rows.queryByText("$0.00")).toBeNull();
  expect(rows.queryByText("0")).toBeNull();
  expect(rows.queryByText(/^Previous/)).toBeNull();
});

test("a missing value without a reason from the server still says so", () => {
  const bare = metric({ latestComplete: null, previousComplete: null, current: null, missing: null });
  showDetail(projectOverview({ metrics: [bare] }));
  expect(row("Net revenue").getByText("No reason reported.")).toBeTruthy();
});

test("a stale source is flagged on the source and on its numbers in the project view", () => {
  showDetail(projectOverview({ sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 9 * 86_400_000, stale: true, reason: null }] }));
  expect(screen.getAllByText("Stale")).toHaveLength(2);
});

test("a card carries a Stale tag when one of its sources is stale and none otherwise", () => {
  const stale = setup(baseState({ projectOverviews: [projectOverview({ sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 9 * 86_400_000, stale: true, reason: null }] })] }));
  expect(within(card().getByRole("heading", { name: "Platform" }).parentElement as HTMLElement).getByText("Stale")).toBeTruthy();
  expect(card().getAllByText("Stale")).toHaveLength(2);
  stale.unmount();
  setup();
  expect(card().queryByText("Stale")).toBeNull();
  expect(card().queryByText("stale")).toBeNull();
});

test("the project view lists the sources as a compact line with name and state only", () => {
  showDetail(projectOverview({ sources: [{ id: "s2", name: "Metrics server", state: "degraded", lastCollectedAt: NOW - 7_200_000, stale: false, reason: "Last check failed" }] }));
  const sources = within(screen.getByRole("region", { name: "Sources" }));
  expect(sources.getByText("Metrics server")).toBeTruthy();
  expect(sources.getByText("Needs attention")).toBeTruthy();
  expect(sources.queryByText(/Collected/)).toBeNull();
  expect(sources.queryByText("Last check failed")).toBeNull();
});

test("the latest reports of the project view are links with the agent, unread ones in bold", async () => {
  const user = userEvent.setup();
  const reports = Array.from({ length: 4 }, (_, index) => ({ id: `r${index}`, agentId: "a1", title: `Report ${index}`, createdAt: NOW - 1000 * index, read: index > 0 }));
  const { onOpenReport } = showDetail(projectOverview({ latestReports: reports }));
  const region = within(screen.getByRole("region", { name: "Latest reports" }));
  expect(region.getAllByRole("button")).toHaveLength(4);
  expect(region.getByRole("button", { name: "Report 0" }).className).toContain("ops__unread");
  expect(region.getByRole("button", { name: "Report 1" }).className).not.toContain("ops__unread");
  await user.click(region.getByRole("button", { name: "Report 2" }));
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

test("a card carries the stale tag when the project data is stale and none when it is fresh", () => {
  const stale = setup(baseState({ projectOverviews: failedOf("overview down", [projectOverview()]) }));
  expect(within(card().getByText("2 open decisions").parentElement as HTMLElement).getByText("stale")).toBeTruthy();
  stale.unmount();
  setup(baseState({ projectOverviews: [projectOverview()] }));
  expect(card().queryByText("stale")).toBeNull();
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
  expect(screen.queryByText("2 open decisions")).toBeNull();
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
  expect(within(latest).getByText("net_revenue: no rows yet")).toBeTruthy();
  expect(within(latest).getByText("Completeness unknown")).toBeTruthy();
  expect(within(older).getByText("$1,000.00")).toBeTruthy();
  expect(within(older).getByText("Complete")).toBeTruthy();
  expect(within(older).getByText("Channel: web")).toBeTruthy();
  expect(within(older).queryByText(/no rows yet/)).toBeNull();
});

test("a null point without a reason from an older server still reads unknown", async () => {
  const detail = projectDetail();
  const snapshot = detail.snapshots[0];
  if (snapshot === undefined) throw new Error("fixture");
  const bare = { ...snapshot, series: [{ metric: "refunds", unit: "count", dimensions: {}, points: [{ from: "2026-11-01", to: "2026-11-17", value: null, completeness: "unknown" as const }] }] };
  api.fetchOpsProjectDetail.mockResolvedValue({ ...detail, snapshots: [bare] });
  openDetail();
  const table = within(await screen.findByRole("table", { name: "Numbers from Metrics server" }));
  expect(table.getByText("unknown")).toBeTruthy();
  expect(table.queryByText(/no rows/)).toBeNull();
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
      { id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 7_200_000, stale: false, reason: null },
      { id: "s1", name: "Billing server", state: "ready", lastCollectedAt: null, stale: false, reason: null },
      { id: "gone", name: "Removed source", state: "ready", lastCollectedAt: null, stale: false, reason: null },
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
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 9 * 86_400_000, stale: true, reason: null }] }));
  openDetail(baseState({ projectOverviews: [projectOverview({ sources: [{ id: "s2", name: "Metrics server", state: "ready", lastCollectedAt: NOW - 9 * 86_400_000, stale: true, reason: null }] })] }));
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
  expect(screen.queryByRole("region", { name: "Decisions" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Back to projects" }));
  expect(onSelect).toHaveBeenCalledWith(null);
});

test("the project view orders header, Key numbers, Decisions, Latest reports, Sources and raw data", async () => {
  openDetail();
  await screen.findByText("Refunds are not included");
  const names = screen
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"))
    .filter((name) => ["Key numbers", "Decisions", "Latest reports", "Sources"].includes(name ?? ""));
  expect(names).toEqual(["Key numbers", "Decisions", "Latest reports", "Sources"]);
  const raw = screen.getByText("See raw data").closest("details") as HTMLElement;
  const last = screen.getByRole("region", { name: "Sources" });
  expect(last.compareDocumentPosition(raw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Latest collections" })).toBeNull();
});

test("the per-collection tables sit inside a collapsed See raw data", async () => {
  openDetail();
  const table = await screen.findByRole("table", { name: "Numbers from Metrics server" });
  const raw = screen.getByText("See raw data").closest("details") as HTMLDetailsElement;
  expect(raw.open).toBe(false);
  expect(raw.contains(table)).toBe(true);
  expect(raw.tagName).toBe("DETAILS");
});

test("the Decisions section is hidden for a project with no decisions and shown with open ones", async () => {
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ openDecisions: 0 }));
  api.fetchOpsDecisions.mockResolvedValue([]);
  const none = openDetail(baseState({ projectOverviews: [projectOverview({ openDecisions: 0 })] }));
  await screen.findByText("Refunds are not included");
  expect(screen.queryByRole("region", { name: "Decisions" })).toBeNull();
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ projectId: "p1" });
  none.unmount();
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ openDecisions: 1 }));
  openDetail(baseState({ projectOverviews: [projectOverview({ openDecisions: 1 })] }));
  expect(await screen.findByRole("region", { name: "Decisions" })).toBeTruthy();
});

test("the project view header has the name, the slug and Refresh, and no decisions chip", () => {
  showDetail();
  const header = screen.getByRole("heading", { name: "Platform" }).parentElement as HTMLElement;
  expect(within(header).getByText(/Slug:/)).toBeTruthy();
  expect(within(header).getByRole("button", { name: "Refresh" })).toBeTruthy();
  expect(within(header).queryByText(/open decision/)).toBeNull();
});

test("the Decisions section shows for a project whose decisions are all past the open status", async () => {
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ openDecisions: 0 }));
  api.fetchOpsDecisions.mockImplementation(async (filter) => (filter?.status === undefined ? [decision({ id: "d9", status: "resolved", resolution: "Done" })] : []));
  openDetail(baseState({ projectOverviews: [projectOverview({ openDecisions: 0 })] }));
  expect(await screen.findByRole("region", { name: "Decisions" })).toBeTruthy();
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ projectId: "p1" });
});

test("the inner Back to projects is hidden when the Back moved to the Operations bar", async () => {
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail());
  render(<ProjectsTab state={baseState()} now={NOW} selectedId="p1" onSelect={vi.fn()} onOpenReport={vi.fn()} inlineBack={false} />);
  await screen.findByText("Refunds are not included");
  expect(screen.queryByRole("button", { name: "Back to projects" })).toBeNull();
});
