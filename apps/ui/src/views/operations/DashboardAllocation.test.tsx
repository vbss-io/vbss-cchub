import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dateTimeText, type DashAllocation, type DashFreshness, type DashLayout, type DashRender, type DashRenderedWidget, type DashView } from "../../operations-dashboard";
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

const HOUR = 3_600_000;

const period = { from: "2026-11-01", to: "2026-11-30", partial: false, granularity: "month", label: "Nov 2026" };

const allocation = (extra: Partial<DashAllocation> = {}): DashAllocation => ({
  state: "ok",
  unit: "USD",
  format: "currency",
  period,
  rows: [
    { projectId: "alpha", name: "Alpha", direct: 60, shared: 75, total: 135, pctOfSplit: 67.5 },
    { projectId: "beta", name: "Beta", direct: 40, shared: 25, total: 65, pctOfSplit: 32.5 },
    { projectId: null, name: "Not tied to a project", direct: 0, shared: 0, total: 0, pctOfSplit: null },
  ],
  more: 2,
  totals: { direct: 100, shared: 100, split: 200, general: 1200, grand: 1400 },
  lines: [
    { kind: "direct", label: "AI usage", status: "ok", total: 100, unit: "USD", period, rule: "added up from the series that carry a project", projects: 2, driver: null, fallback: false },
    { kind: "shared", label: "VM", status: "ok", total: 100, unit: "USD", period, rule: "split by orders", projects: null, driver: "orders", fallback: false },
    { kind: "general", label: "Work tool", status: "ok", total: 1200, unit: "USD", period, rule: "not split", projects: null, driver: null, fallback: false },
    { kind: "direct", label: "Old", status: "otherPeriod", total: null, unit: null, period: { ...period, label: "Oct 2026" }, rule: "another period", projects: null, driver: null, fallback: false },
    { kind: "direct", label: "Euro", status: "otherCurrency", total: null, unit: "EUR", period, rule: "another currency", projects: null, driver: null, fallback: false },
    { kind: "direct", label: "Ghost", status: "no-series", total: null, unit: null, period: null, rule: "no value is known", projects: null, driver: null, fallback: false },
  ],
  notes: ["Some direct costs belong to a project that does not exist in the Hub."],
  ...extra,
});

const widget = (resolved: DashAllocation): DashRenderedWidget => ({
  type: "allocation",
  title: "Cost by project",
  direct: [{ label: "AI usage", metric: { sourceId: "billing", metric: "ai" } }],
  resolved,
});

const freshness = (extra: Partial<DashFreshness> = {}): DashFreshness => ({
  period: { label: "Nov 2026", current: "Dec 2026" },
  sources: [
    { id: "billing", name: "Billing", collectedAt: NOW - 2 * HOUR, status: "ok" },
    { id: "web", name: "Web", collectedAt: NOW - 50 * HOUR, status: "ok" },
    { id: "files", name: "Files", collectedAt: null, status: null },
  ],
  newest: NOW - 2 * HOUR,
  oldest: NOW - 50 * HOUR,
  lastAgentRunAt: NOW - 5 * HOUR,
  nextAgentRunAt: NOW + 3 * HOUR,
  ...extra,
});

const renderOf = (widgets: DashRenderedWidget[], extra: Partial<DashRender> = {}): DashRender => ({
  page: { id: "overview", title: "Overview", projectId: null, sections: [{ title: "Costs", columns: 1, widgets }] },
  pages: [{ id: "overview", title: "Overview", projectId: null, needs: 0 }],
  source: "default",
  proposalId: null,
  updatedAt: null,
  collectedAt: NOW - 2 * HOUR,
  generatedAt: NOW,
  freshness: freshness(),
  ...extra,
});

const layout: DashLayout = { version: 1, pages: [{ id: "overview", title: "Overview", sections: [] }] };
const view: DashView = { layout, source: "default", updatedAt: null, versions: [], proposals: [], warnings: [] };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsDashboard.mockResolvedValue(view);
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf([widget(allocation())]));
  api.collectOpsSource.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (sources = [source({ mode: "collect" })]) => {
  const state = operationsState({ sources, agents: [agent({ config: agentConfig({}) })] });
  render(<DashboardTab state={state} now={NOW} pageId={null} onPage={vi.fn()} onOpenTarget={vi.fn()} onUnavailable={vi.fn()} />);
};

test("the allocation shows a table of project, direct, shared, total and a percentage with a thin bar", async () => {
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Project", "Direct", "Shared", "Total", "%"]);
  const alpha = within(card.getByText("Alpha").closest("tr") as HTMLElement);
  expect(alpha.getByText("$60.00")).toBeTruthy();
  expect(alpha.getByText("$75.00")).toBeTruthy();
  expect(alpha.getByText("$135.00")).toBeTruthy();
  expect(alpha.getByText("68%")).toBeTruthy();
  expect((alpha.getByText("68%").previousElementSibling?.firstElementChild as HTMLElement).style.width).toBe("67.5%");
  expect(within(card.getByText("Not tied to a project").closest("tr") as HTMLElement).getByText("-")).toBeTruthy();
  expect(card.getByText("Nov 2026")).toBeTruthy();
  expect(card.getByText("2 more projects not shown.")).toBeTruthy();
});

test("the footer says what was split, what was not and the grand total", async () => {
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.getByText(/Split across projects:/).textContent).toBe("Split across projects: $200.00 · Not split (general): $1,200.00 · Grand total: $1,400.00");
});

test("how this is split is always visible, one sentence per line, with the lines left out marked", async () => {
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.getByText("How this is split")).toBeTruthy();
  expect(card.getByText("AI usage: $100.00 added up from the series that carry a project")).toBeTruthy();
  expect(card.getByText("VM: $100.00 split by orders")).toBeTruthy();
  expect(card.getByText("Work tool: $1,200.00 not split")).toBeTruthy();
  expect(card.getByText("Old: not counted, its latest number is for Oct 2026")).toBeTruthy();
  expect(card.getByText("Euro: not counted, it is in EUR")).toBeTruthy();
  expect(card.getByText("Ghost: no data collected")).toBeTruthy();
  expect(card.getByText("Some direct costs belong to a project that does not exist in the Hub.")).toBeTruthy();
  expect(card.queryByText(/is in EUR and the others/)).toBeNull();
});

test("an allocation with nothing collected says so quietly and still names its lines", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf([widget(allocation({ state: "no-series", period: null, rows: [], totals: { direct: 0, shared: 0, split: 0, general: 0, grand: 0 }, unit: null, lines: [{ kind: "direct", label: "AI usage", status: "no-series", total: null, unit: null, period: null, rule: "no value is known", projects: null, driver: null, fallback: false }], notes: [] }))]));
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.getByText("No numbers collected for this yet.")).toBeTruthy();
  expect(card.getByText("AI usage: no data collected")).toBeTruthy();
  expect(card.queryByRole("table")).toBeNull();
});

test("an allocation with only general costs shows the footer without a table", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf([widget(allocation({ rows: [], more: 0, totals: { direct: 0, shared: 0, split: 0, general: 25, grand: 25 }, notes: [] }))]));
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.queryByRole("table")).toBeNull();
  expect(card.getByText(/Grand total:/).textContent).toContain("$25.00");
});

test("the strip under the chips shows the numbers period, the collection time, the assistants and a stale warning with its sources", async () => {
  setup();
  const strip = within(await screen.findByRole("group", { name: "Dates and freshness" }));
  expect(strip.getByText("Numbers: Nov 2026 · Dec 2026 so far where shown")).toBeTruthy();
  expect(strip.getByText(new RegExp(`Collected: ${dateTimeText(NOW - 2 * HOUR).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(2 h ago\\)`))).toBeTruthy();
  expect(strip.getByRole("button", { name: "Collect now" })).toBeTruthy();
  const chip = strip.getByText("2 sources older than 36 h");
  expect(chip.getAttribute("title")).toBe(`Web: ${dateTimeText(NOW - 50 * HOUR)}\nFiles: never collected`);
  expect(strip.getByText(`Assistants: last run ${dateTimeText(NOW - 5 * HOUR)}, 5 h ago · next ${dateTimeText(NOW + 3 * HOUR)}`)).toBeTruthy();
  expect(screen.queryByText(/Collected 2 h ago/)).toBeNull();
});

test("the strip is the same on every page and quiet when nothing is old, nothing ran and nothing is scheduled", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf([], { freshness: freshness({ period: { label: null, current: null }, sources: [], newest: null, oldest: null, lastAgentRunAt: null, nextAgentRunAt: null }) }));
  setup([]);
  const strip = within(await screen.findByRole("group", { name: "Dates and freshness" }));
  expect(strip.getByText("Numbers: none on this page")).toBeTruthy();
  expect(strip.getByText(/Collected: never/)).toBeTruthy();
  expect(strip.queryByRole("button", { name: "Collect now" })).toBeNull();
  expect(strip.queryByText(/older than/)).toBeNull();
  expect(strip.getByText("Assistants: last run: none yet · none scheduled")).toBeTruthy();
});

test("one source older than 36 hours is singular", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf([], { freshness: freshness({ sources: [{ id: "web", name: "Web", collectedAt: NOW - 40 * HOUR, status: "failed" }] }) }));
  setup();
  expect((await screen.findByText("1 source older than 36 h")).getAttribute("title")).toBe(`Web: ${dateTimeText(NOW - 40 * HOUR)}`);
});

test("a hub that sends no freshness keeps the single collected line", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(renderOf([], { freshness: undefined }));
  setup();
  expect(await screen.findByText(/Collected 2 h ago/)).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Dates and freshness" })).toBeNull();
});

const withLines = (lines: DashAllocation["lines"], extra: Partial<DashAllocation> = {}) => allocation({ lines, notes: [], ...extra });

test("a converted line says where the number came from and the footer says amounts were converted", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(
    renderOf([
      widget(
        withLines(
          [
            { kind: "direct", label: "Hosting", status: "ok", total: 116.1, unit: "BRL", period, rule: "added up from the series that carry a project", projects: 2, driver: null, fallback: false, converted: { fromUnit: "USD", fromTotal: 21.5, rate: 5.4 } },
            { kind: "general", label: "Tool", status: "ok", total: 10, unit: "BRL", period, rule: "not split", projects: null, driver: null, fallback: false, converted: { fromUnit: "EUR", fromTotal: 1.5, rate: 6.6667 } },
          ],
          { unit: "BRL", converted: true },
        ),
      ),
    ]),
  );
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.getByText(/^Hosting: R\$\s?116\.10, converted from \$21\.50 at 5\.40 \(fixed rate set in this layout\); added up from the series that carry a project$/)).toBeTruthy();
  expect(card.getByText(/converted from €1\.50 at 6\.6667 \(fixed rate set in this layout\); not split$/)).toBeTruthy();
  expect(card.getByText(/includes amounts converted at fixed rates/)).toBeTruthy();
});

test("the footer says nothing about conversion when nothing was converted", async () => {
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.queryByText(/converted at fixed rates/)).toBeNull();
});

test("a carry line says there was no charge in the period and what the last one was, while a plain line keeps today's text", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(
    renderOf([
      widget(
        withLines([
          { kind: "direct", label: "AI usage", status: "ok", total: 100, unit: "USD", period, rule: "added up from the series that carry a project", projects: 2, driver: null, fallback: false },
          { kind: "general", label: "Domains", status: "otherPeriod", total: null, unit: "USD", period: { ...period, label: "Oct 2026" }, rule: "another period", projects: null, driver: null, fallback: false, carry: true, last: { total: 45, period: { ...period, label: "Oct 2026" } } },
          { kind: "general", label: "Plain", status: "otherPeriod", total: null, unit: "USD", period: { ...period, label: "Oct 2026" }, rule: "another period", projects: null, driver: null, fallback: false, carry: false, last: { total: 7, period: { ...period, label: "Oct 2026" } } },
        ]),
      ),
    ]),
  );
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.getByText("Domains: no charge in Nov 2026; last was $45.00 in Oct 2026")).toBeTruthy();
  expect(card.getByText("Plain: not counted, its latest number is for Oct 2026")).toBeTruthy();
});

test("a line that left series out says so in its own sentence, and the notes list stays for facts that belong to no line", async () => {
  api.fetchOpsDashboardRender.mockResolvedValue(
    renderOf([
      widget(
        withLines(
          [
            { kind: "direct", label: "Tagged", status: "ok", total: 8, unit: "USD", period, rule: "added up from the series that carry a project", projects: 1, driver: null, fallback: false, note: "3 series without a project were left out (put them in a shared line to split them)" },
            { kind: "direct", label: "Cost", status: "no-series", total: null, unit: null, period: null, rule: "nothing matches this line", projects: null, driver: null, fallback: false, note: "1 series without a project was left out (put them in a shared line to split them)" },
            { kind: "shared", label: "Platform", status: "ok", total: 10, unit: "USD", period, rule: "split equally across 2 projects (orders has no value for this period)", projects: null, driver: null, fallback: true },
          ],
          { notes: ["There is no project to receive the shared costs."] },
        ),
      ),
    ]),
  );
  setup();
  const card = within(await screen.findByRole("article", { name: "Cost by project" }));
  expect(card.getByText("Tagged: $8.00 added up from the series that carry a project; 3 series without a project were left out (put them in a shared line to split them)")).toBeTruthy();
  expect(card.getByText("Cost: no data collected; 1 series without a project was left out (put them in a shared line to split them)")).toBeTruthy();
  expect(card.getByText("Platform: $10.00 split equally across 2 projects (orders has no value for this period)")).toBeTruthy();
  expect(card.getByText("There is no project to receive the shared costs.")).toBeTruthy();
  expect(card.queryByText(/falls back/)).toBeNull();
});
