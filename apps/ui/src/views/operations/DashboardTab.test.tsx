import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import type { DashLayout, DashNeedItem, DashRender, DashRenderedWidget, DashValue, DashView } from "../../operations-dashboard";
import { agent, agentConfig, NOW, operationsState, source } from "../../test-support/operations-fixtures";
import { DashboardTab } from "./DashboardTab";

const api = vi.hoisted(() => ({
  fetchOpsDashboard: vi.fn<() => Promise<unknown>>(),
  fetchOpsDashboardRender: vi.fn<(page: string | null, proposal?: string | null) => Promise<unknown>>(),
  saveOpsDashboard: vi.fn<(layout: unknown) => Promise<unknown>>(),
  revertOpsDashboard: vi.fn<(id: string) => Promise<unknown>>(),
  resetOpsDashboard: vi.fn<() => Promise<unknown>>(),
  customizeOpsDashboard: vi.fn<(prompt: string, agentId: string) => Promise<unknown>>(),
  applyOpsDashboardProposal: vi.fn<(id: string) => Promise<unknown>>(),
  discardOpsDashboardProposal: vi.fn<(id: string) => Promise<unknown>>(),
  collectOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const period = (label: string, partial = false) => ({ from: "2026-11-01", to: "2026-11-30", partial, granularity: "month", label });

const value = (extra: Partial<DashValue> = {}): DashValue => ({
  state: "ok",
  sourceId: "billing",
  metric: "cost",
  sourceName: "Billing",
  value: 1200,
  unit: "USD",
  format: "currency",
  period: period("Nov 2026"),
  previous: { value: 1000, period: period("Oct 2026") },
  change: { kind: "change", pct: 20, abs: 200, comparable: true, partial: false, reason: null },
  matched: 1,
  stale: null,
  note: null,
  ...extra,
});

const need = (extra: Partial<DashNeedItem> = {}): DashNeedItem => ({
  kind: "decision",
  id: "d1",
  title: "Renew the plan?",
  detail: "Due 2026-12-01",
  severity: "info",
  overdue: false,
  action: { label: "Decide", target: { area: "needs", kind: "decision", id: "d1" } },
  link: { area: "needs", kind: "decision", id: "d1" },
  ...extra,
});

const widgets = (): DashRenderedWidget[] => [
  { type: "kpi", label: "Monthly cost", metric: { sourceId: "billing", metric: "cost" }, note: "All projects", resolved: value() },
  { type: "kpi", label: "Orders", metric: { sourceId: "web", metric: "orders" }, resolved: value({ state: "no-series", value: null, unit: null, sourceId: "web", metric: "orders", sourceName: null, period: null, previous: null, change: null }) },
  { type: "kpi", label: "Margin", metric: { sourceId: "billing", metric: "margin" }, resolved: value({ unit: "%", value: 20, period: period("Nov 2026", true), change: { kind: "change", pct: -5, abs: -1, comparable: true, partial: true, reason: null }, stale: { ageDays: 70 } }) },
  {
    type: "table",
    title: "Costs",
    rows: [
      { label: "Cost", metric: { sourceId: "billing", metric: "cost" }, breakdownBy: "service" },
      { label: "Ghost", metric: { sourceId: "ghost", metric: "x" } },
    ],
    resolved: {
      rows: [
        { value: value(), breakdown: { dimension: "service", items: [{ value: "compute", amount: 700, share: 58 }, { value: "storage", amount: 500, share: 42 }], more: 2 } },
        { value: value({ state: "no-series", value: null, sourceId: "ghost", metric: "x", sourceName: null }), breakdown: null },
      ],
    },
  },
  {
    type: "share",
    title: "Cost by project",
    metric: { sourceId: "billing", metric: "cost" },
    by: "project",
    resolved: { state: "ok", sourceId: "billing", metric: "cost", sourceName: "Billing", unit: "USD", period: period("Nov 2026"), total: 1200, rows: [{ key: "alpha", label: "Alpha", value: 900, pct: 75 }, { key: "beta", label: "Beta", value: 300, pct: 25 }], more: 0, omitted: 1, stale: null, note: null },
  },
  {
    type: "share",
    title: "Empty share",
    metric: { sourceId: "x", metric: "y" },
    by: "project",
    resolved: { state: "no-series", sourceId: "x", metric: "y", sourceName: null, unit: null, period: null, total: null, rows: [], more: 0, omitted: 0, stale: null, note: null },
  },
  {
    type: "trend",
    title: "Orders trend",
    metric: { sourceId: "web", metric: "orders" },
    resolved: { ...value({ unit: "count", value: 15 }), points: [{ from: "2026-10-01", to: "2026-10-31", value: 10, partial: false }, { from: "2026-11-01", to: "2026-11-30", value: 15, partial: false }] },
  },
  { type: "trend", title: "Empty trend", metric: { sourceId: "x", metric: "y" }, resolved: { ...value({ state: "no-data", value: null }), points: [] } },
  { type: "needs", title: "Needs you", resolved: { items: [need(), need({ kind: "breach", id: "p:s:m", title: "Alpha: Cost", detail: "above the maximum of $50.00", severity: "warning", action: { label: "Open number", target: { area: "projects", kind: "project", id: "alpha" } }, link: { area: "projects", kind: "project", id: "alpha" } })], total: 5, more: 3 } },
  { type: "needs", resolved: { items: [], total: 0, more: 0 } },
  { type: "text", title: "Note", markdown: "A **bold** note", resolved: null },
];

const renderOf = (extra: Partial<DashRender> = {}, page = "overview"): DashRender => ({
  page: { id: page, title: "Overview", projectId: null, sections: [{ title: "Numbers", columns: 4, note: "A quiet note", widgets: widgets().slice(0, 3) }, { title: "Details", widgets: widgets().slice(3) }] },
  pages: [
    { id: "overview", title: "Overview", projectId: null, needs: 5 },
    { id: "alpha", title: "Alpha", projectId: "alpha", needs: 0 },
  ],
  source: "default",
  proposalId: null,
  updatedAt: null,
  collectedAt: NOW - 5 * 60_000,
  generatedAt: NOW,
  ...extra,
});

const layout: DashLayout = { version: 1, pages: [{ id: "overview", title: "Overview", sections: [] }] };

const viewOf = (extra: Partial<DashView> = {}): DashView => ({ layout, source: "default", updatedAt: null, versions: [], proposals: [], warnings: [], ...extra });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsDashboard.mockResolvedValue(viewOf());
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf());
  api.collectOpsSource.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (stateOverrides: Parameters<typeof operationsState>[0] = {}, pageId: string | null = null) => {
  const state = operationsState({ sources: [source({ mode: "collect" })], agents: [agent({ config: agentConfig({ permissions: { level: "hub-actions", consults: [] } }) })], ...stateOverrides });
  const handlers = { onPage: vi.fn(), onOpenTarget: vi.fn(), onUnavailable: vi.fn() };
  render(<DashboardTab state={state} now={NOW} pageId={pageId} {...handlers} />);
  return { state, ...handlers };
};

const ready = () => screen.findByRole("region", { name: "Numbers" });

test("shows a skeleton of the same shape while the page loads, then the sections", async () => {
  let resolve: (value: unknown) => void = () => undefined;
  api.fetchOpsDashboardRender.mockReturnValue(new Promise((done) => (resolve = done)));
  setup();
  expect(screen.getByLabelText("Loading the dashboard")).toBeTruthy();
  resolve(renderOf());
  await ready();
  expect(screen.queryByLabelText("Loading the dashboard")).toBeNull();
});

test("a kpi shows the label, big value, period chip and the change; a partial one is muted and a stale one says its age", async () => {
  setup();
  await ready();
  const cost = within(screen.getByRole("article", { name: "Monthly cost" }));
  expect(cost.getByText("$1,200.00")).toBeTruthy();
  expect(cost.getByText("Nov 2026")).toBeTruthy();
  expect(cost.getByText("+20%").className).not.toContain("muted");
  expect(cost.getByText("All projects")).toBeTruthy();
  const margin = within(screen.getByRole("article", { name: "Margin" }));
  expect(margin.getByText("Nov 2026, partial")).toBeTruthy();
  expect(margin.getByText("-5%").className).toContain("ops-dash__change--muted");
  expect(margin.getByText("Last data is 70 days old")).toBeTruthy();
});

test("a number that is not collected says which source and metric, never a zero", async () => {
  setup();
  await ready();
  const orders = within(screen.getByRole("article", { name: "Orders" }));
  expect(orders.getByText("no data collected: web / orders")).toBeTruthy();
  expect(orders.queryByText("0")).toBeNull();
});

test("a table lists latest, previous and change with the breakdown as a quiet second line, and a missing row says no data", async () => {
  setup();
  await ready();
  const table = within(screen.getByRole("article", { name: "Costs" }));
  const row = within(table.getByRole("row", { name: /^Cost/ }));
  expect(row.getByText("compute $700.00 · storage $500.00 · +2 more")).toBeTruthy();
  expect(row.getAllByText("Nov 2026").length).toBeGreaterThan(0);
  expect(row.getByText("Oct 2026")).toBeTruthy();
  expect(row.getByText("+20%")).toBeTruthy();
  expect(table.getByText("no data collected: ghost / x")).toBeTruthy();
});

test("a share shows bars with value and percent and the total in the header", async () => {
  setup();
  await ready();
  const share = within(screen.getByRole("article", { name: "Cost by project" }));
  expect(share.getByText("$1,200.00")).toBeTruthy();
  expect(share.getByText("Alpha")).toBeTruthy();
  expect(share.getByText("75%")).toBeTruthy();
  expect(share.getByText("25%")).toBeTruthy();
  expect(share.getByText("1 without this period")).toBeTruthy();
  expect(within(screen.getByRole("article", { name: "Empty share" })).getByText("no data collected: x / y")).toBeTruthy();
});

test("a trend is an inline svg with its latest value, and an empty one says no data", async () => {
  setup();
  await ready();
  const trend = within(screen.getByRole("article", { name: "Orders trend" }));
  expect(trend.getByRole("img", { name: "Orders trend, 2 points" })).toBeTruthy();
  expect(trend.getByText("15")).toBeTruthy();
  expect(trend.queryByText(/count/)).toBeNull();
  expect(within(screen.getByRole("article", { name: "Empty trend" })).getByText("no data collected: Billing / cost")).toBeTruthy();
});

test("the needs widget has one primary button and a link per item, and says how many more", async () => {
  const { onOpenTarget } = setup();
  await ready();
  const needs = within(screen.getAllByRole("article", { name: "Needs you" })[0] as HTMLElement);
  expect(needs.getByText("3 more in Needs you.")).toBeTruthy();
  await userEvent.click(needs.getByRole("button", { name: "Decide" }));
  expect(onOpenTarget).toHaveBeenLastCalledWith({ area: "needs", kind: "decision", id: "d1" });
  await userEvent.click(needs.getByRole("button", { name: "Alpha: Cost" }));
  expect(onOpenTarget).toHaveBeenLastCalledWith({ area: "projects", kind: "project", id: "alpha" });
  await userEvent.click(needs.getByRole("button", { name: "Open number" }));
  expect(onOpenTarget).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
});

test("a text widget renders markdown", async () => {
  setup();
  await ready();
  expect(within(screen.getByRole("article", { name: "Note" })).getByText("bold").tagName).toBe("STRONG");
});

test("the page chips switch pages and show how many things need attention", async () => {
  const { onPage } = setup();
  await ready();
  const tabs = within(screen.getByRole("tablist", { name: "Dashboard pages" }));
  expect(tabs.getByRole("tab", { name: /Overview/ }).getAttribute("aria-selected")).toBe("true");
  expect(tabs.getByRole("tab", { name: /Overview/ }).textContent).toContain("5");
  expect(tabs.getByRole("tab", { name: "Alpha" }).textContent).toBe("Alpha");
  await userEvent.click(tabs.getByRole("tab", { name: "Alpha" }));
  expect(onPage).toHaveBeenCalledWith("alpha");
});

test("says when it was collected and collects every collect source now", async () => {
  const { state } = setup();
  await ready();
  expect(screen.getByText(/Collected 5 min ago/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Collect now" }));
  expect(api.collectOpsSource).toHaveBeenCalledWith("s1");
  expect(screen.getByRole("button", { name: "Collecting" }).hasAttribute("disabled")).toBe(true);
  await vi.waitFor(() => expect(state.reload).toHaveBeenCalled(), { timeout: 6000 });
}, 12_000);

test("collect now reports a source that could not be collected and is hidden without collect sources", async () => {
  api.collectOpsSource.mockRejectedValue(new Error("the source is busy"));
  setup();
  await ready();
  await userEvent.click(screen.getByRole("button", { name: "Collect now" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText("the source is busy")).toBeTruthy();
});

test("without a collect source there is no Collect now", async () => {
  setup({ sources: [source()] });
  await ready();
  expect(screen.queryByRole("button", { name: "Collect now" })).toBeNull();
});

test("an older Hub without the dashboard falls back through onUnavailable and says so", async () => {
  api.fetchOpsDashboard.mockResolvedValue(null);
  const { onUnavailable } = setup();
  expect(await screen.findByText(/This Hub version has no dashboard yet/)).toBeTruthy();
  expect(onUnavailable).toHaveBeenCalled();
});

test("a failed load is one quiet error line and no widgets", async () => {
  api.fetchOpsDashboardRender.mockRejectedValue(new HubRequestError("boom", 500, null));
  setup();
  expect(await screen.findByText("boom")).toBeTruthy();
  expect(screen.queryByLabelText("Loading the dashboard")).toBeNull();
});

test("a proposal shows a banner with Preview, Apply and Discard, and previewing renders the proposal", async () => {
  api.fetchOpsDashboard.mockResolvedValue(viewOf({ proposals: [{ id: "pr1", createdAt: NOW, agentId: "a1", agentName: "Cost watcher", note: "Simpler", warnings: [{ path: "p", reason: "r" }], pages: 2 }] }));
  api.applyOpsDashboardProposal.mockResolvedValue(viewOf());
  api.discardOpsDashboardProposal.mockResolvedValue(viewOf());
  const { state } = setup();
  const banner = await screen.findByRole("status");
  expect(banner.textContent).toContain("A new layout was proposed by Cost watcher: Simpler (1 warnings)");
  await userEvent.click(within(banner).getByRole("button", { name: "Preview" }));
  await waitFor(() => expect(api.fetchOpsDashboardRender).toHaveBeenLastCalledWith(null, "pr1"));
  await userEvent.click(within(screen.getByRole("status")).getByRole("button", { name: "Stop previewing" }));
  expect(within(screen.getByRole("status")).getByRole("button", { name: "Preview" })).toBeTruthy();
  await userEvent.click(within(screen.getByRole("status")).getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(api.applyOpsDashboardProposal).toHaveBeenCalledWith("pr1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  await userEvent.click(within(screen.getByRole("status")).getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(api.discardOpsDashboardProposal).toHaveBeenCalledWith("pr1"));
});

test("a proposal that cannot be applied shows the Hub's reason", async () => {
  api.fetchOpsDashboard.mockResolvedValue(viewOf({ proposals: [{ id: "pr1", createdAt: NOW, agentId: null, agentName: null, note: null, warnings: [], pages: 1 }] }));
  api.applyOpsDashboardProposal.mockRejectedValue(new HubRequestError("proposal not found", 404, null));
  setup();
  await userEvent.click(within(await screen.findByRole("status")).getByRole("button", { name: "Apply" }));
  expect(await screen.findByText("proposal not found")).toBeTruthy();
});

const openPanel = async () => {
  await ready();
  await userEvent.click(screen.getByRole("button", { name: "Customize" }));
  return within(await screen.findByRole("region", { name: "Customize the dashboard" }));
};

test("Customize with a prompt asks the chosen assistant and says a proposal will appear", async () => {
  api.customizeOpsDashboard.mockResolvedValue({ run: {} });
  const { state } = setup();
  const panel = await openPanel();
  const button = panel.getByRole("button", { name: "Customize with a prompt" });
  expect(button.hasAttribute("disabled")).toBe(true);
  await userEvent.type(panel.getByLabelText("Request"), "Costs first");
  await userEvent.click(button);
  await waitFor(() => expect(api.customizeOpsDashboard).toHaveBeenCalledWith("Costs first", "a1"));
  expect(await panel.findByText(/The assistant is working on it/)).toBeTruthy();
  expect(state.reload).toHaveBeenCalled();
});

test("only assistants that can propose are offered, and none says how to enable one", async () => {
  setup({ agents: [agent({ config: agentConfig() })] });
  const panel = await openPanel();
  expect(panel.getByText(/No assistant can propose a layout yet/)).toBeTruthy();
  expect(panel.queryByLabelText("Request")).toBeNull();
});

test("a refused request shows the Hub's reason", async () => {
  api.customizeOpsDashboard.mockRejectedValue(new HubRequestError("Operations are paused", 409, null));
  setup();
  const panel = await openPanel();
  await userEvent.type(panel.getByLabelText("Request"), "x");
  await userEvent.click(panel.getByRole("button", { name: "Customize with a prompt" }));
  expect(await panel.findByText("Operations are paused")).toBeTruthy();
});

test("the JSON editor saves a layout, shows the warnings and refuses text that is not JSON", async () => {
  api.saveOpsDashboard.mockResolvedValue({ ...viewOf({ source: "custom" }), warnings: [{ path: "pages[0].sections[0].widgets[0].metric.sourceId", reason: 'source "ghost" does not exist' }] });
  const { state } = setup();
  const panel = await openPanel();
  const editor = panel.getByLabelText("Layout JSON");
  expect((editor as HTMLTextAreaElement).value).toContain('"version": 1');
  await userEvent.clear(editor);
  await userEvent.type(editor, "{{ nope");
  await userEvent.click(panel.getByRole("button", { name: "Save layout" }));
  expect(await panel.findByText(/The text is not valid JSON/)).toBeTruthy();
  expect(api.saveOpsDashboard).not.toHaveBeenCalled();
  await userEvent.clear(editor);
  await userEvent.click(editor);
  await userEvent.paste(JSON.stringify(layout));
  await userEvent.click(panel.getByRole("button", { name: "Save layout" }));
  await waitFor(() => expect(api.saveOpsDashboard).toHaveBeenCalledWith(layout));
  expect(await panel.findByText("Saved.")).toBeTruthy();
  expect(panel.getByText(/source "ghost" does not exist/)).toBeTruthy();
  expect(state.reload).toHaveBeenCalled();
});

test("a layout the Hub refuses shows the exact path and reason", async () => {
  api.saveOpsDashboard.mockRejectedValue(new HubRequestError("pages[0].title must be a non-empty string", 400, null));
  setup();
  const panel = await openPanel();
  await userEvent.click(panel.getByRole("button", { name: "Save layout" }));
  expect(await panel.findByText("pages[0].title must be a non-empty string")).toBeTruthy();
});

test("versions can be reverted and the page goes back to the default", async () => {
  api.fetchOpsDashboard.mockResolvedValue(viewOf({ source: "custom", versions: [{ id: "v2", savedAt: NOW, note: "Edited by hand", custom: true }, { id: "v1", savedAt: NOW - 3_600_000, note: null, custom: false }] }));
  api.revertOpsDashboard.mockResolvedValue(viewOf());
  api.resetOpsDashboard.mockResolvedValue(viewOf());
  setup();
  const panel = await openPanel();
  expect(panel.getByText(/Edited by hand/)).toBeTruthy();
  expect(panel.getByText(/· default/)).toBeTruthy();
  await userEvent.click(panel.getAllByRole("button", { name: "Revert" })[1] as HTMLElement);
  await waitFor(() => expect(api.revertOpsDashboard).toHaveBeenCalledWith("v1"));
  expect(await panel.findByText("Reverted.")).toBeTruthy();
  await userEvent.click(panel.getByRole("button", { name: "Back to default" }));
  await waitFor(() => expect(api.resetOpsDashboard).toHaveBeenCalled());
  expect(await panel.findByText("Back to the default layout.")).toBeTruthy();
  await userEvent.click(panel.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("region", { name: "Customize the dashboard" })).toBeNull();
});

test("with no versions and the default layout there is nothing to revert", async () => {
  setup();
  const panel = await openPanel();
  expect(panel.getByText("No saved versions yet.")).toBeTruthy();
  expect(panel.getByRole("button", { name: "Back to default" }).hasAttribute("disabled")).toBe(true);
});

test("unit words are never shown, only real formats, and a partial coverage is a quiet hint", async () => {
  const widgetsWith: DashRenderedWidget[] = [
    { type: "kpi", label: "Clicks", metric: { sourceId: "ads", metric: "clicks" }, resolved: value({ unit: "clicks", value: 259, coverage: { used: 3, total: 6 } }) },
    { type: "kpi", label: "Latency", metric: { sourceId: "ads", metric: "latency" }, resolved: value({ unit: "ms", value: 420, coverage: { used: 2, total: 2 } }) },
    { type: "share", title: "Impressions", metric: { sourceId: "ads", metric: "impr" }, by: "project", resolved: { state: "ok", sourceId: "ads", metric: "impr", sourceName: "Ads", unit: "impressions", period: period("Dec 1"), total: 18386, rows: [{ key: "a", label: "A", value: 18386, pct: 100 }], more: 0, zero: 3, omitted: 0, stale: null, note: null } },
  ];
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf({ page: { id: "overview", title: "Overview", projectId: null, sections: [{ title: "Numbers", widgets: widgetsWith }] } }));
  setup();
  await ready();
  const clicks = within(screen.getByRole("article", { name: "Clicks" }));
  expect(clicks.getByText("259")).toBeTruthy();
  expect(clicks.getByText("3 of 6 series")).toBeTruthy();
  expect(within(screen.getByRole("article", { name: "Latency" })).queryByText(/of 2 series/)).toBeNull();
  expect(within(screen.getByRole("article", { name: "Latency" })).getByText("420 ms")).toBeTruthy();
  const share = within(screen.getByRole("article", { name: "Impressions" }));
  expect(share.getAllByText("18,386").length).toBeGreaterThan(0);
  expect(share.getByText("3 with 0")).toBeTruthy();
  expect(screen.queryByText(/impressions|clicks/i, { selector: ".ops-dash__num, .ops-dash__big" })).toBeNull();
});

test("the page chips show the needs count apart from the name and the collected line sits under them", async () => {
  setup();
  await ready();
  const tab = screen.getByRole("tab", { name: /Overview/ });
  expect(tab.textContent).toBe("Overview 5");
  expect(screen.getByText(/Collected 5 min ago/).textContent).toBe("Collected 5 min ago · Collect now");
});

test("the headline is the complete period with the open one as a quiet second line, in kpi, table and share", async () => {
  const current = { value: 7, period: { from: "2026-12-01", to: "2026-12-01", partial: true, granularity: "month", label: "Dec 2026" }, elapsedPct: 3 };
  const widgetsWith: DashRenderedWidget[] = [
    { type: "kpi", label: "Cost", metric: { sourceId: "billing", metric: "cost" }, resolved: value({ current }) },
    { type: "table", title: "Costs", rows: [{ label: "Cost", metric: { sourceId: "billing", metric: "cost" } }], resolved: { rows: [{ value: value({ current }), breakdown: null }] } },
    { type: "share", title: "By project", metric: { sourceId: "billing", metric: "cost" }, by: "project", resolved: { state: "ok", sourceId: "billing", metric: "cost", sourceName: "Billing", unit: "USD", period: period("Nov 2026"), total: 10, rows: [{ key: "a", label: "A", value: 10, pct: 100 }], more: 0, omitted: 0, current: { value: 2, period: current.period, elapsedPct: 3 }, stale: null, note: null } },
  ];
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf({ page: { id: "overview", title: "Overview", projectId: null, sections: [{ title: "Numbers", widgets: widgetsWith }] } }));
  setup();
  await ready();
  expect(within(screen.getByRole("article", { name: "Cost" })).getByText("Dec so far: $7.00 (3% of the month)")).toBeTruthy();
  expect(within(screen.getByRole("article", { name: "Costs" })).getByText("Dec so far: $7.00 (3% of the month)")).toBeTruthy();
  expect(within(screen.getByRole("article", { name: "By project" })).getByText("Dec so far: $2.00 (3% of the month)")).toBeTruthy();
});

test("a drop in a number where down is better is green and a rise is red, and neutral stays quiet", async () => {
  const drop = { kind: "change" as const, pct: -30, abs: -3, comparable: true, partial: false, reason: null };
  const widgetsWith: DashRenderedWidget[] = [
    { type: "kpi", label: "Failures", metric: { sourceId: "ci", metric: "failures" }, resolved: value({ better: "down", change: drop }) },
    { type: "kpi", label: "Errors", metric: { sourceId: "ci", metric: "errors" }, resolved: value({ better: "down", change: { ...drop, pct: 30 } }) },
    { type: "kpi", label: "Runs", metric: { sourceId: "ci", metric: "runs" }, resolved: value({ better: "neutral", change: drop }) },
  ];
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf({ page: { id: "overview", title: "Overview", projectId: null, sections: [{ title: "Numbers", widgets: widgetsWith }] } }));
  setup();
  await ready();
  expect(within(screen.getByRole("article", { name: "Failures" })).getByText("-30%").className).toContain("ops-dash__change--good");
  expect(within(screen.getByRole("article", { name: "Errors" })).getByText("+30%").className).toContain("ops-dash__change--bad");
  expect(within(screen.getByRole("article", { name: "Runs" })).getByText("-30%").className).toContain("ops-dash__change--neutral");
});

test("a value of zero is shown as 0 in the kpi, the table, the share and the breakdown", async () => {
  const zero = value({ value: 0, unit: "count", previous: null, change: null });
  const widgetsWith: DashRenderedWidget[] = [
    { type: "kpi", label: "Disputes", metric: { sourceId: "pay", metric: "disputes" }, resolved: zero },
    { type: "table", title: "Table", rows: [{ label: "Disputes", metric: { sourceId: "pay", metric: "disputes" }, breakdownBy: "kind" }], resolved: { rows: [{ value: zero, breakdown: { dimension: "kind", items: [{ value: "card", amount: 0, share: null }], more: 0 } }] } },
    { type: "share", title: "Zero share", metric: { sourceId: "pay", metric: "disputes" }, by: "project", resolved: { state: "ok", sourceId: "pay", metric: "disputes", sourceName: "Pay", unit: "count", period: period("Nov 2026"), total: 0, rows: [{ key: "a", label: "A", value: 0, pct: null }], more: 0, omitted: 0, stale: null, note: null } },
  ];
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf({ page: { id: "overview", title: "Overview", projectId: null, sections: [{ title: "Numbers", widgets: widgetsWith }] } }));
  setup();
  await ready();
  expect(within(screen.getByRole("article", { name: "Disputes" })).getByText("0")).toBeTruthy();
  expect(within(screen.getByRole("article", { name: "Table" })).getByText("card 0", { exact: false })).toBeTruthy();
  expect(within(screen.getByRole("article", { name: "Zero share" })).getAllByText("0").length).toBeGreaterThan(1);
});

test("a breach row is one quiet line with its reason, and Mark read marks its notification read", async () => {
  api.markOpsNotificationRead.mockResolvedValue({});
  const breach = need({ kind: "breach", id: "p:s:m", title: "Cost: $6,205.41", detail: "above the critical maximum of $100.00 · Alpha · Billing · Dec 2026 so far", severity: "critical", notificationId: "n1", read: false, action: { label: "Open number", target: { area: "projects", kind: "project", id: "alpha" } }, link: { area: "projects", kind: "project", id: "alpha" } });
  const read = need({ kind: "breach", id: "p:s:other", title: "Other: 3", detail: "below the minimum of 5", severity: "warning", notificationId: "n2", read: true });
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf({ page: { id: "overview", title: "Overview", projectId: null, sections: [{ title: "Numbers", widgets: [{ type: "needs", resolved: { items: [breach, read], total: 2, more: 0 } }] }] } }));
  const { state } = setup();
  await ready();
  expect(screen.getByText("above the critical maximum of $100.00 · Alpha · Billing · Dec 2026 so far")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Mark read" })).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(api.markOpsNotificationRead).toHaveBeenCalledWith("n1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
});

test("a change from zero is muted and says it was 0", async () => {
  const widgetsWith: DashRenderedWidget[] = [{ type: "kpi", label: "Clicks", metric: { sourceId: "a", metric: "clicks" }, resolved: value({ value: 126, change: { kind: "from_zero", pct: null, abs: 126, comparable: true, partial: false, reason: null } }) }];
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf({ page: { id: "overview", title: "Overview", projectId: null, sections: [{ title: "Numbers", widgets: widgetsWith }] } }));
  setup();
  await ready();
  const was = within(screen.getByRole("article", { name: "Clicks" })).getByText("was 0");
  expect(was.className).toContain("ops-dash__change--muted");
  expect(was.className).not.toContain("--good");
});
