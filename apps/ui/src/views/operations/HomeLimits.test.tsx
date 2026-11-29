import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsOverviewMetric, OpsPinnedGoal, OpsPinnedMetric, OpsPinState, OpsProjectOverview } from "../../operations-types";
import { metric, NOW, operationsState, projectOverview } from "../../test-support/operations-fixtures";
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
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsFlowSummary.mockResolvedValue(null);
  api.fetchOpsChains.mockResolvedValue([]);
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

const quiet = (name: string, overrides: Partial<OpsOverviewMetric> = {}) => metric({ metric: name, dimensions: {}, unit: "", completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null }, ...overrides });

const pin = (name: string, extra: Partial<OpsPinnedMetric> = {}, value = 1250): OpsPinnedMetric => ({
  ref: { sourceId: "s2", metric: name },
  label: null,
  matched: 1,
  combined: "single",
  note: null,
  metric: quiet(name, { latestComplete: { from: "2026-10-01", to: "2026-10-31", value, completeness: "complete" } }),
  ...extra,
});

const limited = (name: string, state: OpsPinState, extra: Partial<OpsPinnedMetric> = {}): OpsPinnedMetric => pin(name, { state, limits: { max: 1000, criticalMax: 2000 }, since: NOW - 7_200_000, ...extra });

const goalOf = (overrides: Partial<OpsPinnedGoal> = {}): OpsPinnedGoal => ({ value: 2000, direction: "at-least", by: null, met: false, progressPct: 62.5, ...overrides });

const overviewOf = (id: string, pins: OpsPinnedMetric[]): OpsProjectOverview => projectOverview({ project: { id, name: id.toUpperCase(), slug: id }, pinned: pins, metrics: pins.map((item) => item.metric) });

const setup = (list: OpsProjectOverview[], onOpenProject = vi.fn()) => {
  render(<HomeTab state={operationsState({ projectOverviews: list })} now={NOW} view="main" reportId={null} onView={vi.fn()} onBack={vi.fn()} onOpenReport={vi.fn()} onOpenAgent={vi.fn()} onOpenProject={onOpenProject} onOpenSources={vi.fn()} onOpenAttention={vi.fn()} onOpenAgents={vi.fn()} onOpenChains={vi.fn()} onOpenFlow={vi.fn()} onOpenGaps={vi.fn()} />);
  return { onOpenProject };
};

const glance = () => within(screen.getByRole("region", { name: "Projects at a glance" }));

const rowOf = (project: string) => within(glance().getByRole("listitem", { name: project }));

test("every state has a mark that says the state in words, never only a colour", () => {
  setup([overviewOf("p1", [limited("a", "ok"), limited("b", "warning"), limited("c", "critical"), limited("d", "unknown")])]);
  const row = rowOf("P1");
  const ok = row.getByRole("img", { name: /^Within limits/ });
  const warning = row.getByRole("img", { name: /^Warning: 1,250 is above the limit 1,000/ });
  const critical = row.getByRole("img", { name: /^Critical: /i });
  const unknown = row.getByRole("img", { name: /^Unknown: the value is not known/ });
  for (const mark of [ok, warning, critical, unknown]) expect(mark.getAttribute("title")).toBe(mark.getAttribute("aria-label"));
  expect(warning.textContent).toBe("Warning");
  expect(critical.textContent).toBe("Critical");
  expect(ok.textContent).toBe("");
  expect(unknown.textContent).toBe("");
  expect(ok.className).toContain("ops__pinstate--ok");
  expect(unknown.className).toContain("ops__pinstate--unknown");
});

test("a pin with no limits and an older hub with no state show no mark", () => {
  setup([overviewOf("p1", [pin("a", { state: "ok" }), pin("b")])]);
  expect(rowOf("P1").queryByRole("img", { name: /limits|Warning|Critical|Unknown/ })).toBeNull();
});

test("a goal shows a thin progress bar and value of goal, and an at-most goal shows met or not met", () => {
  setup([overviewOf("p1", [limited("a", "ok", { goal: goalOf() }), pin("b", { goal: goalOf({ direction: "at-most", value: 1500, met: true, progressPct: null }) }), pin("c", { goal: goalOf({ value: 1000, met: true, progressPct: 100 }) })])]);
  const row = rowOf("P1");
  const bars = row.getAllByRole("progressbar");
  expect(bars).toHaveLength(2);
  expect(bars[0]?.getAttribute("aria-valuenow")).toBe("62.5");
  expect(bars[0]?.getAttribute("aria-valuetext")).toBe("1,250 of 2,000");
  expect((bars[0]?.firstElementChild as HTMLElement).style.width).toBe("62.5%");
  expect(row.getByText("1,250 of 2,000")).toBeTruthy();
  expect(row.getByText("limit 1,500 · met")).toBeTruthy();
  expect(row.getByText("1,250 of 1,000 · met")).toBeTruthy();
  expect(bars[1]?.firstElementChild?.className).toContain("ops__goalfill--met");
});

test("when any project has a goal every number reserves the goal line so rows keep their height", () => {
  setup([overviewOf("p1", [pin("a", { goal: goalOf() }), pin("b")]), overviewOf("p2", [pin("c")])]);
  const goalLines = (project: string) => rowOf(project).getAllByRole("listitem").map((item) => item.querySelector(".ops__goal"));
  expect(goalLines("P1").every((line) => line !== null)).toBe(true);
  expect(goalLines("P2").every((line) => line !== null)).toBe(true);
  expect(goalLines("P1")[1]?.className).toContain("ops__goal--none");
  expect(goalLines("P1")[1]?.getAttribute("aria-hidden")).toBe("true");
  expect(goalLines("P1")[1]?.textContent).toBe("");
});

test("with no goals anywhere nothing is reserved", () => {
  setup([overviewOf("p1", [pin("a"), pin("b")])]);
  expect(glance().getByRole("list", { name: "Key numbers for P1" }).querySelector(".ops__goal")).toBeNull();
});

test("a project with a critical pin has a red edge and a chip, sorts first, then warning, then the rest", () => {
  setup([overviewOf("calm", [limited("a", "ok")]), overviewOf("warn", [limited("a", "warning")]), overviewOf("bad", [limited("a", "critical"), limited("b", "warning")])]);
  const names = within(glance().getByRole("list", { name: "Projects" }))
    .getAllByRole("listitem", { name: /^(CALM|WARN|BAD)$/ })
    .map((item) => item.getAttribute("aria-label"));
  expect(names).toEqual(["BAD", "WARN", "CALM"]);
  expect(rowOf("BAD").getByText("1 critical limit")).toBeTruthy();
  expect(rowOf("BAD").getByText("1 warning")).toBeTruthy();
  expect(glance().getByRole("listitem", { name: "BAD" }).className).toContain("ops__glancerow--critical");
  expect(glance().getByRole("listitem", { name: "WARN" }).className).toContain("ops__glancerow--warning");
  expect(glance().getByRole("listitem", { name: "CALM" }).className).not.toMatch(/--(critical|warning)/);
});

test("a watch is not drawn on Home but still counts toward the project's state", () => {
  setup([overviewOf("p1", [pin("shown"), limited("watch", "critical", { ref: { sourceId: "s2", metric: "watch", showOnHome: false } })])]);
  const row = rowOf("P1");
  expect(row.queryByText("Watch")).toBeNull();
  expect(row.getByText("1 critical limit")).toBeTruthy();
});

const summary = () => within(screen.getByRole("region", { name: "Operation summary" }));

test("the Limits tile says n warning, m critical and opens the first breaching project", () => {
  const { onOpenProject } = setup([overviewOf("calm", [limited("a", "ok")]), overviewOf("warn", [limited("a", "warning")]), overviewOf("bad", [limited("a", "critical")])]);
  const tile = summary().getByRole("button", { name: /Limits/ });
  expect(tile.textContent).toContain("1 warning, 1 critical");
  expect(tile.textContent).toContain("BAD");
  fireEvent.click(tile);
  expect(onOpenProject).toHaveBeenCalledWith("bad");
});

test("with limits set and nothing crossed the tile says All within limits and counts the numbers watched", () => {
  const { onOpenProject } = setup([overviewOf("calm", [limited("a", "ok"), limited("b", "unknown")])]);
  const tile = summary().getByRole("button", { name: /Limits/ });
  expect(tile.textContent).toContain("All within limits");
  expect(tile.textContent).toContain("2 numbers watched, 1 unknown");
  fireEvent.click(tile);
  expect(onOpenProject).toHaveBeenCalledWith("calm");
});

test("with no limits anywhere, as on an older hub, there is no Limits tile", () => {
  setup([overviewOf("p1", [pin("a")])]);
  expect(summary().queryByRole("button", { name: /Limits/ })).toBeNull();
});
