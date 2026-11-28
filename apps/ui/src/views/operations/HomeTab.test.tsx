import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import type { HomeView } from "../../operations-nav";
import type { OpsOverviewMetric } from "../../operations-types";
import { agent, check, decision, metric, notification, NOW, operationsState, projectOverview, proposal, report, source } from "../../test-support/operations-fixtures";
import { HomeTab } from "./HomeTab";

const api = vi.hoisted(() => ({
  fetchOpsProjectGaps: vi.fn<() => Promise<unknown>>(),
  markOpsReportRead: vi.fn<(id: string) => Promise<unknown>>(),
  followUpOpsReport: vi.fn<(id: string, question: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: unknown) => Promise<unknown>>(),
  fetchOpsFlowSummary: vi.fn<() => Promise<unknown>>(),
  fetchOpsChains: vi.fn<() => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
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
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsFlowSummary.mockResolvedValue(null);
  api.fetchOpsChains.mockResolvedValue([]);
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

interface Options {
  view?: HomeView;
  reportId?: string | null;
  inlineBack?: boolean;
}

const setup = (state: OperationsState = operationsState({ projectOverviews: [projectOverview()] }), { view = "main", reportId = null, inlineBack }: Options = {}) => {
  const handlers = { onView: vi.fn(), onBack: vi.fn(), onOpenReport: vi.fn(), onOpenAgent: vi.fn(), onOpenProject: vi.fn(), onOpenSources: vi.fn(), onOpenAttention: vi.fn(), onOpenAgents: vi.fn(), onOpenChains: vi.fn(), onOpenFlow: vi.fn(), onOpenGaps: vi.fn() };
  const rendered = render(<HomeTab state={state} now={NOW} view={view} reportId={reportId} inlineBack={inlineBack} {...handlers} />);
  return { state, ...handlers, ...rendered };
};

const changed = () => within(screen.getByRole("region", { name: "What changed" }));

const history = () => within(screen.getByRole("region", { name: "History" }));

const rowsOf = (list: HTMLElement) => Array.from(list.children).map((item) => item.querySelector("button")?.textContent);

const unmatched = (metricName: string) => ({ sourceId: "s2", sourceName: "Metrics server", sourceState: "ready" as const, project: "ghost", markedFor: [], metric: metric({ metric: metricName }) });

const missing = (id: string) => ({ id, name: `Source ${id}`, state: "not-configured" as const, reason: "Not set up", projectIds: [] });

const reports = (count: number) => Array.from({ length: count }, (_, index) => report({ id: `r${index}`, title: `Report ${index}`, createdAt: NOW - index * 60_000, readAt: index === 0 ? null : NOW }));

test("the sections come in order: the summary, Needs you, Projects at a glance, What changed, History", () => {
  setup(operationsState({ projectOverviews: [projectOverview()], notifications: [notification()] }));
  const names = screen
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"))
    .filter((name) => name === "Operation summary" || name === "What changed" || name === "Needs you" || name === "Projects at a glance" || name === "History");
  expect(names).toEqual(["Operation summary", "Needs you", "Projects at a glance", "What changed", "History"]);
});

test("the old counter tiles, Next runs and the attention block are gone from Home", () => {
  setup(operationsState({ projectOverviews: [projectOverview()], notifications: [notification()] }));
  expect(screen.queryByRole("list", { name: "Counts" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Next runs" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Sources needing attention" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
});

test("What changed shows one flat row with project, label, value, change, period and Open", async () => {
  const user = userEvent.setup();
  const { onOpenProject } = setup();
  const row = within(changed().getByRole("listitem", { name: "Platform" }));
  expect(row.getByText("Platform")).toBeTruthy();
  expect(row.getByText("Net revenue")).toBeTruthy();
  expect(row.getByText("web")).toBeTruthy();
  expect(row.getByText("$1,000.00")).toBeTruthy();
  expect(row.getByText("+25%").getAttribute("title")).toBe("vs Sep");
  expect(row.getByText("Oct 2026")).toBeTruthy();
  expect(row.queryByText(/2026-10-01/)).toBeNull();
  expect(row.queryByText(/Source:/)).toBeNull();
  await user.click(row.getByRole("button", { name: "Open Platform" }));
  expect(onOpenProject).toHaveBeenCalledTimes(1);
  expect(onOpenProject).toHaveBeenCalledWith("p1");
});

test("clicking the row itself opens the project, and a card inside a card is gone", async () => {
  const user = userEvent.setup();
  const { onOpenProject } = setup();
  const list = changed().getByRole("list", { name: "Changes" });
  expect(list.querySelector(".ops__card")).toBeNull();
  await user.click(within(list).getByText("Net revenue"));
  expect(onOpenProject).toHaveBeenCalledWith("p1");
});

test("a huge change reads as a multiplier with the absolute change in the tooltip", () => {
  const huge = metric({ metric: "arquivos_bytes", unit: "bytes", dimensions: { status: "deleted" }, latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 27_700_000, completeness: "complete" }, completeDelta: { kind: "change", pct: 17_826.5, abs: 27_500_000, reason: null } });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [huge] })] }));
  const delta = changed().getByText("x179");
  expect(delta.getAttribute("title")).toContain("+26.23 MB");
  expect(changed().getByText("Arquivos")).toBeTruthy();
  expect(changed().getByText("deleted")).toBeTruthy();
  expect(changed().queryByText(/Status: deleted/)).toBeNull();
});

test("rows of the same project sit together", () => {
  const platform = [metric({ metric: "a_one", completeDelta: { kind: "change", pct: 80, abs: 1, reason: null } }), metric({ metric: "c_three", completeDelta: { kind: "change", pct: 20, abs: 1, reason: null } })];
  const growth = projectOverview({ project: { id: "p2", name: "Growth", slug: "growth" }, metrics: [metric({ metric: "b_two", completeDelta: { kind: "change", pct: 50, abs: 1, reason: null } })] });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: platform }), growth] }));
  const names = within(changed().getByRole("list", { name: "Changes" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));
  expect(names).toEqual(["Platform", "Platform", "Growth"]);
});

test("a change from a source that only waits for setup reads Needs setup and carries no Stale", () => {
  const text = "The MCP server did not initialize: FOO_TOKEN environment variable is required";
  const waiting = source({ id: "s2", name: "Metrics server", state: "degraded", lastCheck: check({ ok: false, summary: text, problems: [text] }) });
  const sources = [{ id: "s2", name: "Metrics server", state: "degraded" as const, lastCollectedAt: NOW, stale: false, reason: null }];
  setup(operationsState({ sources: [waiting], projectOverviews: [projectOverview({ sources })] }));
  expect(changed().getByText("Needs setup")).toBeTruthy();
  expect(changed().queryByText("Stale")).toBeNull();
});

test("a change from a source in a real error carries its state and Stale", () => {
  const broken = source({ id: "s2", name: "Metrics server", state: "degraded", lastCheck: check({ ok: false, summary: "Boom.", problems: ["Boom."] }) });
  const sources = [{ id: "s2", name: "Metrics server", state: "degraded" as const, lastCollectedAt: NOW, stale: false, reason: null }];
  setup(operationsState({ sources: [broken], projectOverviews: [projectOverview({ sources })] }));
  expect(changed().getByText("Needs attention")).toBeTruthy();
  expect(changed().getByText("Stale")).toBeTruthy();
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
  expect(card.queryByRole("button", { name: /^Open Platform/ })).toBeNull();
  await user.click(card.getByRole("button", { name: "Open source Billing server" }));
  expect(onOpenSources).toHaveBeenCalledTimes(1);
});

test("a rise from zero is shown as an absolute change", () => {
  const rose: OpsOverviewMetric = metric({
    unit: "count",
    latestComplete: { from: "2026-10-01", to: "2026-10-31", value: 12, completeness: "complete" },
    completeDelta: { kind: "from_zero", pct: null, abs: 12, reason: null },
  });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [rose] })] }));
  const label = changed().getByText("new");
  expect(label.getAttribute("title")).toContain("From 0 to 12");
});

test("small, unknown and unchanged numbers are not changes and the empty text explains", () => {
  const small = metric({ completeDelta: { kind: "change", pct: 3, abs: 30, reason: null } });
  const unknown = metric({ metric: "refunds", completeDelta: { kind: "unknown", pct: null, abs: null, reason: "Only one complete period so far." } });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [small, unknown] })] }));
  expect(changed().getByText("Nothing changed beyond the usual since the last complete period.")).toBeTruthy();
  expect(changed().queryByRole("list", { name: "Changes" })).toBeNull();
});

test("the first twelve changes show, and Show all reveals the rest", async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: 15 }, (_, index) => metric({ metric: `m${index}`, completeDelta: { kind: "change", pct: 20 + index, abs: 1, reason: null } }));
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: many })] }));
  const rows = () => within(changed().getByRole("list", { name: "Changes" })).getAllByRole("listitem", { name: "Platform" });
  expect(rows()).toHaveLength(12);
  await user.click(changed().getByRole("button", { name: "Show all (15)" }));
  expect(rows()).toHaveLength(15);
  await user.click(changed().getByRole("button", { name: "Show fewer" }));
  expect(rows()).toHaveLength(12);
});

test("twelve changes or fewer have no Show all", () => {
  const some = Array.from({ length: 9 }, (_, index) => metric({ metric: `m${index}`, completeDelta: { kind: "change", pct: 20 + index, abs: 1, reason: null } }));
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: some })] }));
  expect(within(changed().getByRole("list", { name: "Changes" })).getAllByRole("listitem", { name: "Platform" })).toHaveLength(9);
  expect(changed().queryByRole("button", { name: /Show all/ })).toBeNull();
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
  expect(await changed().findByText(/3 data gaps\./)).toBeTruthy();
  await user.click(changed().getByRole("button", { name: "See data gaps" }));
  expect(onOpenGaps).toHaveBeenCalledTimes(1);
});

test("a single missing number reads in the singular", async () => {
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [missing("m1")] });
  setup();
  expect(await changed().findByText(/1 data gap\./)).toBeTruthy();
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

test("the full Needs you view has Decisions, Proposals and Notifications with a Back button", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
  const { onBack } = setup(operationsState({ decisions: [decision()], proposals: [proposal()], notifications: [notification({ id: "a" }), notification({ id: "b", title: "Second note" })] }), { view: "needs" });
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  expect(screen.queryByRole("region", { name: "History" })).toBeNull();
  expect(screen.getByRole("region", { name: "Decisions" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Proposals" })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Notifications" })).getAllByRole("listitem")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("with the Back moved to the Operations bar the inner Back is hidden everywhere in Home", () => {
  const needs = setup(operationsState(), { view: "needs", inlineBack: false });
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  needs.unmount();
  const hist = setup(operationsState(), { view: "history", inlineBack: false });
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  hist.unmount();
  const rep = setup(operationsState({ reports: [report({ readAt: NOW })] }), { reportId: "rep1", inlineBack: false });
  expect(screen.getByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  rep.unmount();
  setup(operationsState(), { reportId: "gone", inlineBack: false });
  expect(screen.getByText("The report is not available.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
});

test("a what-changed card of a source that is stale or not ready says so but stays listed", () => {
  const sources = [{ id: "s2", name: "Metrics server", state: "ready" as const, lastCollectedAt: NOW - 9 * 86_400_000, stale: true, reason: null }];
  const stale = setup(operationsState({ projectOverviews: [projectOverview({ sources })] }));
  expect(within(changed().getByRole("listitem", { name: "Platform" })).getByText("Stale")).toBeTruthy();
  expect(within(changed().getByRole("listitem", { name: "Platform" })).queryByText("Ready")).toBeNull();
  stale.unmount();
  const down = [{ id: "s2", name: "Metrics server", state: "credential-expired" as const, lastCollectedAt: NOW - 86_400_000, stale: false, reason: "Source credential expired" }];
  setup(operationsState({ projectOverviews: [projectOverview({ sources: down })] }));
  const card = within(changed().getByRole("listitem", { name: "Platform" }));
  expect(card.getByText("Sign-in expired")).toBeTruthy();
  expect(card.getByText("Stale").getAttribute("title")).toBe("The source is not ready: this is its last collected number.");
  expect(card.getByText("+25%")).toBeTruthy();
});

test("a what-changed card of a healthy source carries no badge", () => {
  setup();
  const card = within(changed().getByRole("listitem", { name: "Platform" }));
  expect(card.queryByText("Stale")).toBeNull();
  expect(card.queryByText("Sign-in expired")).toBeNull();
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

test("when Needs you is hidden the History header offers a muted Decisions and proposals link to the full view", async () => {
  const user = userEvent.setup();
  const { onView } = setup(operationsState({ decisions: [], proposals: [], notifications: [] }));
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  await user.click(history().getByRole("button", { name: "Decisions and proposals" }));
  expect(onView).toHaveBeenCalledWith("needs");
});

test("the Decisions and proposals link stays while the reports load or fail", () => {
  const loading = setup(operationsState({ decisions: [], proposals: [], notifications: [], reports: LOADING }));
  expect(history().getByRole("button", { name: "Decisions and proposals" })).toBeTruthy();
  loading.unmount();
  setup(operationsState({ decisions: [], proposals: [], notifications: [], reports: failedOf("reports down") }));
  expect(history().getByRole("button", { name: "Decisions and proposals" })).toBeTruthy();
});

test("when Needs you is visible only its See all shows and the muted link does not", () => {
  setup(operationsState({ notifications: [notification()] }));
  expect(screen.getByRole("button", { name: "See all (1)" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Decisions and proposals" })).toBeNull();
});

test("a Needs you section that only has a failure counts as visible, so no muted link", () => {
  setup(operationsState({ proposals: failedOf("proposals down") }));
  expect(screen.queryByRole("button", { name: "Decisions and proposals" })).toBeNull();
});

test("the full history view has no Decisions and proposals link", () => {
  setup(operationsState({ decisions: [], proposals: [], notifications: [] }), { view: "history" });
  expect(screen.queryByRole("button", { name: "Decisions and proposals" })).toBeNull();
});
