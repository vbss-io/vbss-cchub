import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsCompleteness } from "../../operations-types";
import { check, decision, metric, NOW, operationsState, project, projectDetail, projectOverview, source, type StateOverrides } from "../../test-support/operations-fixtures";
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
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
});

afterEach(() => {
  vi.useRealTimers();
});

const baseState = (overrides: StateOverrides = {}) => operationsState({ projects: [project()], sources: [source()], projectOverviews: [projectOverview()], decisions: [decision()], ...overrides });

const setup = (state: OperationsState = baseState(), selectedId: string | null = null) =>
  render(<ProjectsTab state={state} now={NOW} selectedId={selectedId} onSelect={vi.fn()} onOpenReport={vi.fn()} />);

const showDetail = (overview = projectOverview(), id = "p1") => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  return setup(baseState({ projectOverviews: [overview] }), id);
};

const numbers = () => within(screen.getByRole("region", { name: "Key numbers" }));

const openDetails = async () => {
  await userEvent.setup().click(numbers().getByRole("button", { name: "Details" }));
};

const numberRow = (name: string) => within(numbers().getByText(name).closest("li") as HTMLElement);

const point = (from: string, to: string, value: number | null, completeness: OpsCompleteness = "complete") => ({ from, to, value, completeness });

const sharedGroup = () => ({
  sourceId: "s2",
  sourceName: "Edge traffic",
  metrics: [
    metric({
      metric: "total_requests",
      unit: "count",
      dimensions: { zone: "main" },
      latestComplete: point("2026-10-01", "2026-10-31", 12000),
      previousComplete: point("2026-09-01", "2026-09-30", 10000),
      completeDelta: { kind: "change", pct: 20, abs: 2000, reason: null },
      current: null,
    }),
  ],
});

test("the project view shows shared numbers under their own labelled group, apart from the own numbers", async () => {
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ shared: [sharedGroup()] }));
  setup(baseState({ projectOverviews: [projectOverview({ shared: [sharedGroup()] })] }), "p1");
  const group = within(screen.getByLabelText("Shared (source-level)"));
  expect(group.getByRole("heading", { name: "Shared (source-level)" })).toBeTruthy();
  expect(group.getByText(/not this project's own numbers/)).toBeTruthy();
  expect(group.getByRole("heading", { name: "Edge traffic" })).toBeTruthy();
  expect(group.getByText("Shared")).toBeTruthy();
  const line = within(group.getByText("Total requests").closest("li") as HTMLElement);
  expect(line.getByText("12,000")).toBeTruthy();
  expect(line.getByText("+20%")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Key numbers" })).getAllByText("Net revenue")).toHaveLength(1);
});

test("the project view has no shared group when there are no shared numbers", async () => {
  setup(baseState(), "p1");
  await screen.findByText("Refunds are not included");
  expect(screen.queryByLabelText("Shared (source-level)")).toBeNull();
});

test("every reason code is kept in Details for a number with no value and none shows by default", async () => {
  const details = [
    ["source_not_ready", "Source paused"],
    ["never_collected", "Never collected"],
    ["collection_failed", "Last collection failed: HTTP 503"],
    ["unknown_by_source", "rage_clicks: window outside retention"],
    ["period_withheld", "The period is withheld or still partial: no value reported yet"],
    ["no_points", "The source returned no points for this series"],
  ] as const;
  const metrics = details.map(([code, detail], index) => metric({ metric: `series${index}`, latestComplete: null, previousComplete: null, current: null, missing: { code, detail } }));
  showDetail(projectOverview({ project: { id: "p2", name: "Reasons", slug: "reasons" }, sources: [], metrics }), "p2");
  for (const [, detail] of details) expect(numbers().queryByText(detail)).toBeNull();
  expect(numbers().getAllByText("unknown")).toHaveLength(6);
  await openDetails();
  for (const [, detail] of details) expect(numbers().getByText(`Why unknown: ${detail}`)).toBeTruthy();
});

test("an open period with no value keeps its own reason next to So far in Details although an earlier complete period exists", async () => {
  const open = metric({
    unit: "count",
    latestComplete: point("2026-10-01", "2026-10-31", 7),
    previousComplete: point("2026-09-01", "2026-09-30", 0),
    completeDelta: { kind: "from_zero", pct: null, abs: 7, reason: null },
    current: { point: point("2026-11-01", "2026-11-10", null, "unknown"), reason: "A partial period is not compared with a complete one.", missing: { code: "unknown_by_source", detail: "visits@site: no rows yet" } },
  });
  showDetail(projectOverview({ metrics: [open] }));
  await openDetails();
  const sofar = numberRow("Net revenue").getByText(/^So far/);
  expect(sofar.textContent).toContain("unknown");
  expect(sofar.textContent).toContain("Why unknown: visits@site: no rows yet");
});

test("a previous complete period with no value shows why in Details", async () => {
  const unknownBefore = metric({
    unit: "count",
    latestComplete: point("2026-10-01", "2026-10-31", 7),
    previousComplete: point("2026-09-01", "2026-09-30", null),
    completeDelta: { kind: "unknown", pct: null, abs: null, reason: "The previous value is unknown." },
    current: null,
    pointMissing: { latest: null, previous: null, latestComplete: null, previousComplete: { code: "unknown_by_source", detail: "The source marked this value unknown" } },
  });
  showDetail(projectOverview({ metrics: [unknownBefore] }));
  expect(numbers().queryByText(/The source marked this value unknown/)).toBeNull();
  await openDetails();
  expect(numberRow("Net revenue").getByText(/^Previous/).textContent).toContain("(The source marked this value unknown)");
});

const SETUP_TEXT = "The MCP server did not initialize: MCP server exited (code 1): FOO_TOKEN environment variable is required";

const degraded = (overrides: Parameters<typeof source>[0] = {}) => source({ id: "s2", name: "Metrics server", state: "degraded", ...overrides });

const overviewSource = (state: "degraded" | "not-configured" | "paused" | "ready", stale = false) => ({ id: "s2", name: "Metrics server", state, lastCollectedAt: NOW - 7_200_000, stale, reason: null });

test("a source in a real error carries its state and one stale label in the group header, not on each row", () => {
  const broken = degraded({ lastCheck: check({ ok: false, summary: "Boom.", problems: ["Boom."] }) });
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  setup(baseState({ sources: [broken], projectOverviews: [projectOverview({ sources: [overviewSource("degraded")] })] }), "p1");
  const group = within(numbers().getByRole("group", { name: "Metrics server" }));
  expect(group.getByText("Needs attention")).toBeTruthy();
  expect(group.getByText("Stale").getAttribute("title")).toBe("The source is not ready: these are its last collected numbers.");
  expect(numberRow("Net revenue").queryByText("Stale")).toBeNull();
});

test("a source that is only waiting for setup reads Needs setup in the group header and the Sources line, with no Stale", () => {
  const waiting = degraded({ lastCheck: check({ ok: false, summary: SETUP_TEXT, problems: [SETUP_TEXT] }) });
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  setup(baseState({ sources: [waiting], projectOverviews: [projectOverview({ sources: [overviewSource("degraded")] })] }), "p1");
  const group = within(numbers().getByRole("group", { name: "Metrics server" }));
  expect(group.getByText("Needs setup")).toBeTruthy();
  expect(group.queryByText("Needs attention")).toBeNull();
  expect(group.queryByText("Stale")).toBeNull();
  const sources = within(screen.getByRole("region", { name: "Sources" }));
  expect(sources.getByText("Needs setup")).toBeTruthy();
  expect(sources.queryByText("Stale")).toBeNull();
});

test("a source that is not configured shows its state and no Stale unless it is stale", () => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  setup(baseState({ projectOverviews: [projectOverview({ sources: [overviewSource("not-configured")] })] }), "p1");
  const group = within(numbers().getByRole("group", { name: "Metrics server" }));
  expect(group.getByText("Not set up")).toBeTruthy();
  expect(group.queryByText("Stale")).toBeNull();
});

test.each(["not-configured", "paused"] as const)("a %s source shows Stale only when it is actually stale, in the numbers and the Sources line", (state) => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  const idle = setup(baseState({ sources: [source({ id: "s2", name: "Metrics server", state })], projectOverviews: [projectOverview({ sources: [overviewSource(state)] })] }), "p1");
  expect(screen.queryByText("Stale")).toBeNull();
  idle.unmount();
  setup(baseState({ sources: [source({ id: "s2", name: "Metrics server", state })], projectOverviews: [projectOverview({ sources: [overviewSource(state, true)] })] }), "p1");
  expect(within(screen.getByRole("region", { name: "Sources" })).getByText("Stale")).toBeTruthy();
  expect(within(numbers().getByRole("group", { name: "Metrics server" })).getByText("Stale")).toBeTruthy();
});

test("a stale source waiting for setup shows Needs setup and never Stale, in the numbers and the Sources line", () => {
  const waiting = degraded({ lastCheck: check({ ok: false, summary: SETUP_TEXT, problems: [SETUP_TEXT] }) });
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  setup(baseState({ sources: [waiting], projectOverviews: [projectOverview({ sources: [overviewSource("degraded", true)] })] }), "p1");
  const group = within(numbers().getByRole("group", { name: "Metrics server" }));
  expect(group.getByText("Needs setup")).toBeTruthy();
  expect(group.queryByText("Stale")).toBeNull();
  const sources = within(screen.getByRole("region", { name: "Sources" }));
  expect(sources.getByText("Needs setup")).toBeTruthy();
  expect(sources.queryByText("Stale")).toBeNull();
});

test("a stale ready source keeps Stale", () => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  setup(baseState({ projectOverviews: [projectOverview({ sources: [overviewSource("ready", true)] })] }), "p1");
  const sources = within(screen.getByRole("region", { name: "Sources" }));
  expect(sources.getByText("Stale").getAttribute("title")).toBe("The last successful collection is older than expected.");
});

test("a ready source whose last collection failed shows Stale and a short reason on the Sources line", () => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  const failed = { ...overviewSource("ready", true), reason: "Last collection failed: request to https://api.example.com/v1 timed out after 30000ms at fetch (node:internal)" };
  setup(baseState({ projectOverviews: [projectOverview({ sources: [failed] })] }), "p1");
  const sources = within(screen.getByRole("region", { name: "Sources" }));
  expect(sources.getByText("Stale")).toBeTruthy();
  expect(sources.getByText("Timed out")).toBeTruthy();
  expect(sources.queryByText(/api\.example\.com/)).toBeNull();
});

test("a stale source whose failed collection has no reported error shows Stale and no reason", () => {
  api.fetchOpsProjectDetail.mockReturnValue(new Promise(() => undefined));
  const failed = { ...overviewSource("ready", true), reason: "Last collection failed" };
  setup(baseState({ projectOverviews: [projectOverview({ sources: [failed] })] }), "p1");
  const sources = within(screen.getByRole("region", { name: "Sources" }));
  expect(sources.getByText("Stale")).toBeTruthy();
  expect(sources.queryByText("Timed out")).toBeNull();
});

test("the project card shows Stale for a real error and not for a source that only waits for setup", () => {
  const waiting = degraded({ lastCheck: check({ ok: false, summary: SETUP_TEXT, problems: [SETUP_TEXT] }) });
  const broken = degraded({ lastCheck: check({ ok: false, summary: "Boom.", problems: ["Boom."] }) });
  const overview = projectOverview({ sources: [overviewSource("degraded")] });
  const first = setup(baseState({ sources: [waiting], projectOverviews: [overview] }));
  expect(within(screen.getByRole("listitem", { name: "Platform" })).queryByText("Stale")).toBeNull();
  first.unmount();
  setup(baseState({ sources: [broken], projectOverviews: [overview] }));
  expect(within(screen.getByRole("listitem", { name: "Platform" })).getAllByText("Stale")).toHaveLength(1);
});

test("numbers of a ready source carry no state chip", () => {
  showDetail();
  expect(numbers().queryByText("Ready")).toBeNull();
  expect(numbers().queryByText("Stale")).toBeNull();
});
