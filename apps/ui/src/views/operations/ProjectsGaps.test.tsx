import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsCompleteness, OpsSourceState } from "../../operations-types";
import { decision, metric, NOW, operationsState, project, projectDetail, projectOverview, source, type StateOverrides } from "../../test-support/operations-fixtures";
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
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
});

afterEach(() => {
  vi.useRealTimers();
});

const baseState = (overrides: StateOverrides = {}) => operationsState({ projects: [project()], sources: [source()], projectOverviews: [projectOverview()], decisions: [decision()], ...overrides });

const setup = (state: OperationsState = baseState(), selectedId: string | null = null) =>
  render(<ProjectsTab state={state} now={NOW} selectedId={selectedId} onSelect={vi.fn()} onOpenReport={vi.fn()} />);

const card = () => within(screen.getByRole("listitem", { name: "Platform" }));

const point = (from: string, to: string, value: number | null, completeness: OpsCompleteness = "complete") => ({ from, to, value, completeness });

const gap = (overrides: Partial<{ id: string; name: string; state: OpsSourceState; reason: string; projectIds: string[] }> = {}) => ({
  id: "x1",
  name: "Payments API",
  state: "not-configured" as OpsSourceState,
  reason: "Source not configured: API key missing",
  projectIds: ["p1"],
  ...overrides,
});

test("Missing data lists the sources that are not ready with state, short reason and projects", async () => {
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [],
    missingSources: [gap(), gap({ id: "x2", name: "Search console", state: "credential-expired", reason: "Source credential expired: token revoked", projectIds: ["p1", "ghost"] }), gap({ id: "x3", name: "Loose source", projectIds: [] })],
  });
  setup();
  const block = within(await screen.findByRole("region", { name: "Missing data" }));
  expect(block.getByText("3 sources are not delivering numbers.", { exact: false })).toBeTruthy();
  const payments = within(block.getByText("Payments API").closest("li") as HTMLElement);
  expect(payments.getByText("Not set up")).toBeTruthy();
  expect(payments.getByText("Source not configured: API key missing")).toBeTruthy();
  expect(payments.getByText("For Platform")).toBeTruthy();
  const search = within(block.getByText("Search console").closest("li") as HTMLElement);
  expect(search.getByText("Sign-in expired")).toBeTruthy();
  expect(search.getByText("For Platform, ghost")).toBeTruthy();
  expect(block.getByText("Not marked for any project")).toBeTruthy();
});

test("Missing data speaks in the singular and is absent when nothing is missing", async () => {
  api.fetchOpsProjectGaps.mockResolvedValueOnce({ unmatched: [], missingSources: [gap()] });
  const view = setup();
  expect((await screen.findByRole("region", { name: "Missing data" })).textContent).toContain("1 source is not delivering numbers.");
  view.unmount();
  setup();
  await waitFor(() => expect(api.fetchOpsProjectGaps).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("region", { name: "Missing data" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Unmatched" })).toBeNull();
});

test("Unmatched lists series whose project matches nothing, with source and value", async () => {
  const orphan = metric({ metric: "subscriptions", unit: "USD", dimensions: { project: "account", plan: "pro" }, latestComplete: point("2026-10-01", "2026-10-31", 42), previousComplete: null, current: null });
  const empty = metric({
    metric: "minutes",
    unit: "count",
    dimensions: { project: "ghost" },
    latestComplete: null,
    previousComplete: null,
    current: null,
    missing: { code: "no_points", detail: "The source returned no points for this series" },
  });
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [
      { sourceId: "s2", sourceName: "Cloud account", project: "account", metric: orphan },
      { sourceId: "s3", sourceName: "CI minutes", project: "ghost", metric: empty },
    ],
    missingSources: [],
  });
  setup();
  const block = within(await screen.findByRole("region", { name: "Unmatched" }));
  expect(block.getByText(/no Hub project id or slug matches/)).toBeTruthy();
  const first = within(block.getByText("Subscriptions").closest("li") as HTMLElement);
  expect(first.getByText("Project: account")).toBeTruthy();
  expect(first.getByText("Plan: pro")).toBeTruthy();
  expect(first.getByText("$42.00")).toBeTruthy();
  expect(first.getByText("Source Cloud account")).toBeTruthy();
  const second = within(block.getByText("Minutes").closest("li") as HTMLElement);
  expect(second.getByText("Project: ghost")).toBeTruthy();
  expect(second.getByText("unknown")).toBeTruthy();
  expect(second.getByText("The source returned no points for this series")).toBeTruthy();
});

test("the data gaps show a loading line, then a failure, and never block the project cards", async () => {
  api.fetchOpsProjectGaps.mockReturnValueOnce(new Promise(() => undefined));
  const view = setup();
  expect(screen.getByText("Loading data gaps...")).toBeTruthy();
  expect(card().getByRole("heading", { name: "Platform" })).toBeTruthy();
  view.unmount();
  api.fetchOpsProjectGaps.mockRejectedValueOnce(new Error("gaps down"));
  setup();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("gaps down"));
  expect(card().getByRole("heading", { name: "Platform" })).toBeTruthy();
});

test("a card leaves sources that are not ready out of its list and points to Missing data", () => {
  const sources = [
    { id: "s2", name: "Metrics server", state: "ready" as const, lastCollectedAt: NOW - 7_200_000, stale: false, reason: null },
    { id: "s9", name: "Payments API", state: "not-configured" as const, lastCollectedAt: null, stale: false, reason: "Source not configured: API key missing" },
    { id: "s8", name: "Search console", state: "credential-expired" as const, lastCollectedAt: null, stale: false, reason: "Source credential expired" },
  ];
  const view = setup(baseState({ projectOverviews: [projectOverview({ sources })] }));
  expect(card().getByText("Metrics server")).toBeTruthy();
  expect(card().queryByText("Payments API")).toBeNull();
  expect(card().queryByText("Search console")).toBeNull();
  expect(card().getByText("2 sources are not delivering numbers: see Missing data.")).toBeTruthy();
  view.unmount();
  setup(baseState({ projectOverviews: [projectOverview({ sources: sources.slice(0, 2) })] }));
  expect(card().getByText("1 source is not delivering numbers: see Missing data.")).toBeTruthy();
});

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

test("shared source-level numbers stay out of the card and are only counted there", () => {
  setup(baseState({ projectOverviews: [projectOverview({ shared: [sharedGroup()] })] }));
  expect(card().queryByText("Total requests")).toBeNull();
  expect(card().getByText(/1 shared source-level number is in the project view/).textContent).toContain("not counted as this project's own");
});

test("the project view shows shared numbers under their own labelled group, apart from the own numbers", async () => {
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ shared: [sharedGroup()] }));
  setup(baseState({ projectOverviews: [projectOverview({ shared: [sharedGroup()] })] }), "p1");
  const group = within(screen.getByLabelText("Shared (source-level)"));
  expect(group.getByRole("heading", { name: "Shared (source-level)" })).toBeTruthy();
  expect(group.getByText(/not this project's own numbers/)).toBeTruthy();
  expect(group.getByRole("heading", { name: /Edge traffic/ }).textContent).toContain("Shared");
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

test("the project view shows why a source is not delivering", () => {
  const reasoned = { id: "s2", name: "Metrics server", state: "credential-expired" as const, lastCollectedAt: NOW - 7_200_000, stale: false, reason: "Source credential expired: token revoked" };
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail({ sources: [reasoned] }));
  setup(baseState({ projectOverviews: [projectOverview({ sources: [reasoned] })] }), "p1");
  expect(within(screen.getByRole("region", { name: "Sources" })).getByText("Source credential expired: token revoked")).toBeTruthy();
});

test("every reason code is shown as the headline of a number with no value", () => {
  const details = [
    ["source_not_ready", "Source paused"],
    ["never_collected", "Never collected"],
    ["collection_failed", "Last collection failed: HTTP 503"],
    ["unknown_by_source", "rage_clicks: window outside retention"],
    ["period_withheld", "The period is withheld or still partial: no value reported yet"],
    ["no_points", "The source returned no points for this series"],
  ] as const;
  const metrics = details.map(([code, detail], index) => metric({ metric: `series${index}`, latestComplete: null, previousComplete: null, current: null, missing: { code, detail } }));
  setup(baseState({ projectOverviews: [projectOverview({ project: { id: "p2", name: "Reasons", slug: "reasons" }, sources: [], metrics })] }));
  const reasons = within(screen.getByRole("listitem", { name: "Reasons" }));
  for (const [, detail] of details) expect(reasons.getByText(detail)).toBeTruthy();
  expect(reasons.getAllByText("unknown")).toHaveLength(6);
});
