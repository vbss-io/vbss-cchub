import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import type { HomeView } from "../../operations-nav";
import type { OpsOverviewMetric } from "../../operations-types";
import { agent, decision, metric, notification, NOW, operationsState, projectOverview, proposal, report } from "../../test-support/operations-fixtures";
import { HomeTab } from "./HomeTab";

const api = vi.hoisted(() => ({
  fetchOpsProjectGaps: vi.fn<() => Promise<unknown>>(),
  markOpsReportRead: vi.fn<(id: string) => Promise<unknown>>(),
  followUpOpsReport: vi.fn<(id: string, question: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [] });
  api.markOpsReportRead.mockResolvedValue(report({ readAt: NOW }));
  api.followUpOpsReport.mockResolvedValue({ run: {} });
  api.updateOpsDecision.mockResolvedValue({});
  api.markOpsNotificationRead.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

interface Options {
  view?: HomeView;
  reportId?: string | null;
}

const setup = (state: OperationsState = operationsState({ projectOverviews: [projectOverview()] }), { view = "main", reportId = null }: Options = {}) => {
  const handlers = { onView: vi.fn(), onBack: vi.fn(), onOpenReport: vi.fn(), onOpenAgent: vi.fn(), onOpenProject: vi.fn(), onOpenSources: vi.fn(), onOpenGaps: vi.fn() };
  const rendered = render(<HomeTab state={state} now={NOW} view={view} reportId={reportId} {...handlers} />);
  return { state, ...handlers, ...rendered };
};

const changed = () => within(screen.getByRole("region", { name: "What changed" }));

const history = () => within(screen.getByRole("region", { name: "History" }));

const rowsOf = (list: HTMLElement) => Array.from(list.children).map((item) => item.querySelector("button")?.textContent);

const unmatched = (metricName: string) => ({ sourceId: "s2", sourceName: "Metrics server", sourceState: "ready" as const, project: "ghost", markedFor: [], metric: metric({ metric: metricName }) });

const missing = (id: string) => ({ id, name: `Source ${id}`, state: "not-configured" as const, reason: "Not set up", projectIds: [] });

const reports = (count: number) => Array.from({ length: count }, (_, index) => report({ id: `r${index}`, title: `Report ${index}`, createdAt: NOW - index * 60_000, readAt: index === 0 ? null : NOW }));

test("the sections come in order: What changed, Needs you, History", () => {
  setup(operationsState({ projectOverviews: [projectOverview()], notifications: [notification()] }));
  const names = screen
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"))
    .filter((name) => name === "What changed" || name === "Needs you" || name === "History");
  expect(names).toEqual(["What changed", "Needs you", "History"]);
});

test("the old counter tiles, Next runs and the attention block are gone from Home", () => {
  setup(operationsState({ projectOverviews: [projectOverview()], notifications: [notification()] }));
  expect(screen.queryByRole("list", { name: "Counts" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Next runs" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Sources needing attention" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
});

test("What changed shows a card with project, metric, value, change, period, source and Open project", async () => {
  const user = userEvent.setup();
  const { onOpenProject } = setup();
  const card = within(changed().getByRole("listitem", { name: "Platform" }));
  expect(card.getByText("Net revenue")).toBeTruthy();
  expect(card.getByText("$1,000.00")).toBeTruthy();
  expect(card.getByText("+25%")).toBeTruthy();
  expect(card.getByText("2026-10-01 to 2026-10-31")).toBeTruthy();
  expect(card.getByText("Channel: web")).toBeTruthy();
  expect(card.getByText(/Source: Metrics server/)).toBeTruthy();
  await user.click(card.getByRole("button", { name: "Open project" }));
  expect(onOpenProject).toHaveBeenCalledWith("p1");
});

test("the change is shown neutrally: a fall and a rise carry no good or bad wording", () => {
  const fall = metric({ metric: "page_views", unit: "views", dimensions: {}, completeDelta: { kind: "change", pct: -30, abs: -300, reason: null }, latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 700, completeness: "complete" } });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [fall] })] }));
  expect(changed().getByText("-30%").className).toContain("ops__delta--down");
  expect(changed().getByText("700 views")).toBeTruthy();
});

test("a shared number is labelled Shared with its source and opens the source", async () => {
  const user = userEvent.setup();
  const shared = [{ sourceId: "s9", sourceName: "Billing server", metrics: [metric({ sourceId: "s9", metric: "refunds", dimensions: {}, completeDelta: { kind: "change", pct: 60, abs: 30, reason: null } })] }];
  const { onOpenSources } = setup(operationsState({ projectOverviews: [projectOverview({ metrics: [], shared })] }));
  const card = within(changed().getByRole("listitem", { name: "Shared · Billing server" }));
  expect(card.getByText("Refunds")).toBeTruthy();
  expect(card.getByText(/Source: Billing server/)).toBeTruthy();
  expect(card.queryByRole("button", { name: "Open project" })).toBeNull();
  await user.click(card.getByRole("button", { name: "Open source" }));
  expect(onOpenSources).toHaveBeenCalledTimes(1);
});

test("a rise from zero is shown as an absolute change", () => {
  const rose: OpsOverviewMetric = metric({
    unit: "count",
    latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 12, completeness: "complete" },
    completeDelta: { kind: "from_zero", pct: null, abs: 12, reason: null },
  });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [rose] })] }));
  expect(changed().getByText("+12 from 0")).toBeTruthy();
});

test("small, unknown and unchanged numbers are not changes and the empty text explains", () => {
  const small = metric({ completeDelta: { kind: "change", pct: 3, abs: 30, reason: null } });
  const unknown = metric({ metric: "refunds", completeDelta: { kind: "unknown", pct: null, abs: null, reason: "Only one complete period so far." } });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [small, unknown] })] }));
  expect(changed().getByText("Nothing changed beyond the usual since the last complete period.")).toBeTruthy();
  expect(changed().queryByRole("list", { name: "Changes" })).toBeNull();
});

test("at most six changes show", () => {
  const many = Array.from({ length: 9 }, (_, index) => metric({ metric: `m${index}`, completeDelta: { kind: "change", pct: 20 + index, abs: 1, reason: null } }));
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: many })] }));
  expect(within(changed().getByRole("list", { name: "Changes" })).getAllByRole("listitem", { name: "Platform" })).toHaveLength(6);
});

test("What changed loading, failed and stale states", () => {
  const loading = setup(operationsState({ projectOverviews: LOADING }));
  expect(changed().getByText("Loading what changed...")).toBeTruthy();
  expect(changed().queryByText(/Nothing changed/)).toBeNull();
  loading.unmount();
  const failed = setup(operationsState({ projectOverviews: failedOf("overview down") }));
  expect(changed().getByRole("alert").textContent).toBe("overview down");
  expect(changed().queryByText(/Nothing changed/)).toBeNull();
  failed.unmount();
  setup(operationsState({ projectOverviews: failedOf("overview down", [projectOverview()]) }));
  expect(changed().getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: overview down");
  expect(changed().getByRole("listitem", { name: "Platform" })).toBeTruthy();
});

test("a muted line counts the numbers with no data and links to the data gaps", async () => {
  const user = userEvent.setup();
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [unmatched("a")], missingSources: [missing("m1"), missing("m2")] });
  const { onOpenGaps } = setup();
  expect(await changed().findByText(/3 numbers have no data\./)).toBeTruthy();
  await user.click(changed().getByRole("button", { name: "See data gaps" }));
  expect(onOpenGaps).toHaveBeenCalledTimes(1);
});

test("a single missing number reads in the singular", async () => {
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [missing("m1")] });
  setup();
  expect(await changed().findByText(/1 number has no data\./)).toBeTruthy();
});

test("the gaps line is absent when nothing is missing, while loading and when the gaps fail", async () => {
  const none = setup();
  await waitFor(() => expect(api.fetchOpsProjectGaps).toHaveBeenCalled());
  expect(changed().queryByRole("button", { name: "See data gaps" })).toBeNull();
  none.unmount();
  api.fetchOpsProjectGaps.mockReturnValue(new Promise(() => undefined));
  const pending = setup();
  expect(changed().queryByRole("button", { name: "See data gaps" })).toBeNull();
  pending.unmount();
  api.fetchOpsProjectGaps.mockRejectedValue(new Error("gaps down"));
  setup();
  await waitFor(() => expect(api.fetchOpsProjectGaps).toHaveBeenCalledTimes(3));
  expect(changed().queryByRole("button", { name: "See data gaps" })).toBeNull();
});

test("Needs you is hidden when nothing needs the person", () => {
  setup();
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
});

test("Needs you shows three items and See all (N) opens the full list view", async () => {
  const user = userEvent.setup();
  const { onView } = setup(
    operationsState({
      projectOverviews: [projectOverview()],
      decisions: [decision()],
      proposals: [proposal()],
      notifications: [notification({ id: "a" }), notification({ id: "b", title: "Second note" })],
    }),
  );
  const needs = within(screen.getByRole("region", { name: "Needs you" }));
  expect(Array.from(needs.getByRole("list", { name: "Needs you list" }).children)).toHaveLength(3);
  await user.click(needs.getByRole("button", { name: "See all (4)" }));
  expect(onView).toHaveBeenCalledWith("needs");
});

test("the full Needs you view lists everything with a Back button", async () => {
  const user = userEvent.setup();
  const { onBack } = setup(operationsState({ decisions: [decision()], proposals: [proposal()], notifications: [notification({ id: "a" }), notification({ id: "b", title: "Second note" })] }), { view: "needs" });
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  expect(screen.queryByRole("region", { name: "History" })).toBeNull();
  expect(Array.from(screen.getByRole("list", { name: "Needs you list" }).children)).toHaveLength(4);
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("History lists the ten newest reports with the agent, relative time and unread in bold", async () => {
  const user = userEvent.setup();
  const { onOpenReport } = setup(operationsState({ reports: reports(12), agents: [agent()] }));
  const list = history().getByRole("list", { name: "Report list" });
  expect(Array.from(list.children)).toHaveLength(10);
  expect(rowsOf(list)[0]).toBe("Report 0");
  expect(rowsOf(list)[9]).toBe("Report 9");
  expect(history().getByRole("button", { name: "Report 0" }).className).toContain("ops__unread");
  expect(history().getByRole("button", { name: "Report 1" }).className).not.toContain("ops__unread");
  expect(within(list.children[1] as HTMLElement).getByText("Cost watcher")).toBeTruthy();
  expect(within(list.children[1] as HTMLElement).getByText("1m ago")).toBeTruthy();
  await user.click(history().getByRole("button", { name: "Report 3" }));
  expect(onOpenReport).toHaveBeenCalledWith("r3");
});

test("History sorts newest first whatever order the hub returned", () => {
  setup(operationsState({ reports: [report({ id: "old", title: "Old one", createdAt: NOW - 5_000_000 }), report({ id: "new", title: "New one", createdAt: NOW - 1_000 })] }));
  expect(rowsOf(history().getByRole("list", { name: "Report list" }))).toEqual(["New one", "Old one"]);
});

test("See all appears only past ten reports and opens the full history view", async () => {
  const user = userEvent.setup();
  const few = setup(operationsState({ reports: reports(10) }));
  expect(history().queryByRole("button", { name: "See all" })).toBeNull();
  few.unmount();
  const { onView } = setup(operationsState({ reports: reports(11) }));
  await user.click(history().getByRole("button", { name: "See all" }));
  expect(onView).toHaveBeenCalledWith("history");
});

test("the full history view shows every report with a Back button", async () => {
  const user = userEvent.setup();
  const { onBack } = setup(operationsState({ reports: reports(12) }), { view: "history" });
  expect(Array.from(screen.getByRole("list", { name: "Report list" }).children)).toHaveLength(12);
  expect(screen.queryByRole("button", { name: "See all" })).toBeNull();
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("History empty, loading and failed states", () => {
  const empty = setup(operationsState({ reports: [] }));
  expect(screen.getByText(/No reports yet/)).toBeTruthy();
  empty.unmount();
  const loading = setup(operationsState({ reports: LOADING }));
  expect(screen.getByText("Loading the reports...")).toBeTruthy();
  expect(screen.queryByText(/No reports yet/)).toBeNull();
  loading.unmount();
  const failed = setup(operationsState({ reports: failedOf("reports down") }));
  expect(screen.getByText("reports down")).toBeTruthy();
  expect(screen.queryByText(/No reports yet/)).toBeNull();
  failed.unmount();
  setup(operationsState({ reports: failedOf("reports down", [report()]) }));
  expect(screen.getByText("Showing data from Today 11:00; refresh failed: reports down")).toBeTruthy();
  expect(history().getByRole("button", { name: "Weekly cost review" })).toBeTruthy();
});

test("an open report shows the existing detail with Back and Ask a follow-up, inside Home", async () => {
  const user = userEvent.setup();
  const { onBack } = setup(operationsState({ reports: [report({ readAt: NOW })] }), { reportId: "rep1" });
  expect(screen.getByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Ask a follow-up" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("opening an unread report marks it read", async () => {
  setup(operationsState(), { reportId: "rep1" });
  await waitFor(() => expect(api.markOpsReportRead).toHaveBeenCalledWith("rep1"));
});

test("an open report whose list went stale shows a banner above it", () => {
  setup(operationsState({ reports: failedOf("reports down", [report({ readAt: NOW })]) }), { reportId: "rep1" });
  expect(screen.getByText("Showing data from Today 11:00; refresh failed: reports down")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
});

test("a report that is not in the list says so and still offers Back", async () => {
  const user = userEvent.setup();
  const { onBack } = setup(operationsState(), { reportId: "gone" });
  expect(screen.getByText("The report is not available.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("a follow-up link inside a report opens the parent report", async () => {
  const user = userEvent.setup();
  const parent = report({ id: "rep0", title: "Original review", readAt: NOW });
  const child = report({ id: "rep2", title: "Deeper look", parentReportId: "rep0", readAt: NOW });
  const { onOpenReport } = setup(operationsState({ reports: [child, parent] }), { reportId: "rep2" });
  await user.click(screen.getByRole("button", { name: "Original review" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep0");
});
