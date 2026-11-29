import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsMetricDelta, OpsOverviewMetric, OpsPinnedMetric, OpsProjectOverview } from "../../operations-types";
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

const quiet = (name: string, overrides: Partial<OpsOverviewMetric> = {}) => metric({ metric: name, dimensions: {}, completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null }, ...overrides });

const change = (pct: number): OpsMetricDelta => ({ kind: "change", pct, abs: pct, reason: null });

const pin = (name: string, label: string | null = null, overrides: Partial<OpsOverviewMetric> = {}): OpsPinnedMetric => ({
  ref: { sourceId: "s2", metric: name, ...(label === null ? {} : { label }) },
  label,
  matched: 1,
  combined: "single",
  note: null,
  metric: quiet(name, overrides),
});

const missingPin = (name: string): OpsPinnedMetric => ({
  ref: { sourceId: "s2", metric: name },
  label: null,
  matched: 0,
  combined: "none",
  note: null,
  metric: quiet(name, { unit: "", latest: null, previous: null, latestComplete: null, previousComplete: null, current: null, missing: { code: "no_pin_match", detail: "no series matches this pin" } }),
});

const setup = (list: OpsProjectOverview[]) =>
  render(<HomeTab state={operationsState({ projectOverviews: list })} now={NOW} view="main" reportId={null} onView={vi.fn()} onBack={vi.fn()} onOpenReport={vi.fn()} onOpenAgent={vi.fn()} onOpenProject={vi.fn()} onOpenSources={vi.fn()} onOpenAttention={vi.fn()} onOpenAgents={vi.fn()} onOpenChains={vi.fn()} onOpenFlow={vi.fn()} onOpenGaps={vi.fn()} />);

const glance = () => within(screen.getByRole("region", { name: "Projects at a glance" }));

const numbersOf = (project: string) => within(glance().getByRole("list", { name: `Key numbers for ${project}` })).getAllByRole("listitem");

const crowded = (overrides: Partial<OpsProjectOverview> = {}) => projectOverview({ metrics: ["m1", "m2", "m3", "m4", "m5", "m6", "m7"].map((name) => quiet(name)), ...overrides });

test("a project with pins shows exactly its pins, in the pinned order, with the label when there is one", () => {
  setup([crowded({ pinned: [pin("m7", "Revenue"), pin("m2")] })]);
  const items = numbersOf("Platform");
  expect(items).toHaveLength(2);
  expect(within(items[0]!).getByText("Revenue")).toBeTruthy();
  expect(within(items[1]!).getByText("M2")).toBeTruthy();
  expect(within(items[0]!).getByRole("img", { name: "Pinned" })).toBeTruthy();
  expect(glance().queryByText("M1")).toBeNull();
});

test("up to six pins are shown, and the automatic picks are not mixed in", () => {
  setup([crowded({ pinned: ["m1", "m2", "m3", "m4", "m5", "m6"].map((name) => pin(name)) })]);
  expect(numbersOf("Platform")).toHaveLength(6);
  expect(glance().queryByText("M7")).toBeNull();
});

test("a project without pins keeps the automatic picks, up to four, with no pin mark", () => {
  setup([crowded({ pinned: [] })]);
  expect(numbersOf("Platform")).toHaveLength(4);
  expect(glance().queryByRole("img", { name: "Pinned" })).toBeNull();
});

test("an older hub that sends no pins keeps the automatic picks", () => {
  const { pinned: _dropped, ...older } = crowded();
  setup([older]);
  expect(numbersOf("Platform")).toHaveLength(4);
});

test("a pin that matches nothing is shown as unknown with its reason and never as zero", () => {
  setup([crowded({ pinned: [missingPin("refunds"), pin("m1")] })]);
  const items = numbersOf("Platform");
  expect(items).toHaveLength(2);
  const unknown = within(items[0]!);
  expect(unknown.getByText("Refunds")).toBeTruthy();
  expect(unknown.getByText("unknown")).toBeTruthy();
  expect(unknown.getByText("no series matches this pin")).toBeTruthy();
  expect(unknown.queryByText("0")).toBeNull();
});

test("long labels are truncated by the layout and keep their full text as a tooltip", () => {
  const long = "Monthly recurring revenue from every paying customer across all plans";
  setup([crowded({ pinned: [pin("m1", long)] })]);
  const item = numbersOf("Platform")[0]!;
  expect(item.querySelector(".ops__glancename")?.getAttribute("title")).toBe(long);
  expect(within(item).getByText(long).className).toContain("ops__glancelabel");
});

test("an automatic pick and a pin use the same name and figures structure, so rows keep the same height", () => {
  setup([crowded({ pinned: [] }), crowded({ project: { id: "p2", name: "Growth", slug: "growth" }, pinned: [pin("m1", "Visits")] })]);
  const shapes = (project: string) => numbersOf(project).map((item) => [...item.children].map((child) => child.className));
  expect(shapes("Platform")[0]).toEqual(shapes("Growth")[0]);
});

test("What changed lists the changes of pinned numbers first, marked with a pin, then the rest", () => {
  const loud = quiet("loud_one", { completeDelta: change(90) });
  const pinnedChange = quiet("quiet_pin", { completeDelta: change(20) });
  const other = projectOverview({ project: { id: "p2", name: "Growth", slug: "growth" }, metrics: [loud], pinned: [] });
  const mine = projectOverview({ metrics: [pinnedChange, quiet("plain_one", { completeDelta: change(40) })], pinned: [{ ...pin("quiet_pin"), metric: pinnedChange }] });
  setup([other, mine]);
  const rows = within(screen.getByRole("list", { name: "Changes" })).getAllByRole("listitem");
  expect(rows.map((row) => within(row).getByText(/Loud one|Quiet pin|Plain one/).textContent)).toEqual(["Quiet pin", "Loud one", "Plain one"]);
  expect(within(rows[0]!).getByRole("img", { name: "Pinned" })).toBeTruthy();
  expect(within(rows[1]!).queryByRole("img", { name: "Pinned" })).toBeNull();
  expect(within(rows[2]!).queryByRole("img", { name: "Pinned" })).toBeNull();
});

test("a pin that adds a breakdown shows a small sum mark whose tooltip says how", () => {
  setup([crowded({ pinned: [{ ...pin("m1", "Generations"), combined: "sum", note: "sum of 2 series by kind" }, pin("m2")] })]);
  const items = numbersOf("Platform");
  const mark = within(items[0]!).getByText("sum");
  expect(mark.getAttribute("title")).toBe("sum of 2 series by kind");
  expect(within(items[1]!).queryByText("sum")).toBeNull();
});

test("a sum mark without a note still explains itself", () => {
  setup([crowded({ pinned: [{ ...pin("m1"), combined: "sum", note: null }] })]);
  expect(within(numbersOf("Platform")[0]!).getByText("sum").getAttribute("title")).toBe("Adds the series of a breakdown");
});
