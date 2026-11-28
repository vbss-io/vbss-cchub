import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import type { OpsChain, OpsChainRun, OpsOverviewMetric } from "../../operations-types";
import { agent, decision, metric, notification, NOW, operationsState, overview, projectOverview, source } from "../../test-support/operations-fixtures";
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

const setup = (state: OperationsState = operationsState({ projectOverviews: [projectOverview()] })) => {
  const handlers = { onView: vi.fn(), onBack: vi.fn(), onOpenReport: vi.fn(), onOpenAgent: vi.fn(), onOpenProject: vi.fn(), onOpenSources: vi.fn(), onOpenAttention: vi.fn(), onOpenAgents: vi.fn(), onOpenChains: vi.fn(), onOpenFlow: vi.fn(), onOpenGaps: vi.fn() };
  const rendered = render(<HomeTab state={state} now={NOW} view="main" reportId={null} {...handlers} />);
  return { state, ...handlers, ...rendered };
};

const summary = () => within(screen.getByRole("region", { name: "Operation summary" }));

const glance = () => within(screen.getByRole("region", { name: "Projects at a glance" }));

const tile = (label: string) => within(summary().getByText(label).closest("li") as HTMLElement);

const chain = (overrides: Partial<OpsChain> = {}): OpsChain => ({ id: "c1", name: "Weekly review", state: "active", config: { description: null, stages: [{ agents: ["a1"] }], schedule: null, onFailure: "stop" }, createdAt: NOW, updatedAt: NOW, ...overrides });

const chainRun = (overrides: Partial<OpsChainRun> = {}): OpsChainRun => ({ id: "cr1", chainId: "c1", trigger: "manual", status: "completed", stage: 0, steps: [], startedAt: NOW - 7_200_000, finishedAt: NOW - 3_600_000, ...overrides });

const quiet = (name: string, overrides: Partial<OpsOverviewMetric> = {}) => metric({ metric: name, dimensions: {}, completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null }, ...overrides });

test("the summary row has the next run, the sources and the decisions, each with its own words", () => {
  setup(operationsState({ projectOverviews: [], decisions: [decision(), decision({ id: "d2" })], sources: [source(), source({ id: "s9", state: "degraded" })] }));
  expect(tile("Next run").getByText("Cost watcher")).toBeTruthy();
  expect(tile("Next run").getByText("Today 13:00")).toBeTruthy();
  expect(tile("Sources").getByText("1 of 2 ready")).toBeTruthy();
  expect(tile("Sources").getByText("1 needs attention")).toBeTruthy();
  expect(tile("Decisions").getByText("2 open decisions")).toBeTruthy();
});

test("the Sources tile agrees with the status line: sources not set up or waiting are not All good", async () => {
  const user = userEvent.setup();
  const waiting = Array.from({ length: 18 }, (_, index) => source({ id: `s${index}`, state: index % 2 === 0 ? "not-configured" : "waiting-file" }));
  const { onOpenSources, onOpenAttention } = setup(operationsState({ projectOverviews: [], sources: waiting }));
  expect(tile("Sources").getByText("0 of 18 ready")).toBeTruthy();
  expect(tile("Sources").getByText("18 need attention")).toBeTruthy();
  expect(tile("Sources").queryByText("All good")).toBeNull();
  await user.click(tile("Sources").getByRole("button"));
  expect(onOpenSources).toHaveBeenCalledTimes(1);
  expect(onOpenAttention).not.toHaveBeenCalled();
});

test("paused sources do not break All good, and are mentioned", () => {
  setup(operationsState({ projectOverviews: [], sources: [source(), source({ id: "s2", state: "paused" })] }));
  expect(tile("Sources").getByText("All good")).toBeTruthy();
  expect(tile("Sources").getByText("1 paused")).toBeTruthy();
});

test("an archived source is not counted in the Sources tile", () => {
  setup(operationsState({ projectOverviews: [], sources: [source(), source({ id: "s2", state: "degraded", archivedAt: NOW })] }));
  expect(tile("Sources").getByText("All good")).toBeTruthy();
});

test("a quiet operation reads plainly: nothing scheduled, all good, none open", () => {
  setup(operationsState({ projectOverviews: [], overview: overview({ nextRuns: [] }), sources: [source()], decisions: [] }));
  expect(tile("Next run").getByText("Nothing scheduled")).toBeTruthy();
  expect(tile("Sources").getByText("All good")).toBeTruthy();
  expect(tile("Decisions").getByText("None open")).toBeTruthy();
});

test("while the overview, sources or decisions are not loaded the tiles say unknown, never zero", () => {
  setup(operationsState({ projectOverviews: [], overview: LOADING, sources: LOADING, decisions: LOADING }));
  expect(tile("Next run").getByText("unknown")).toBeTruthy();
  expect(tile("Sources").getByText("unknown")).toBeTruthy();
  expect(tile("Decisions").getByText("unknown")).toBeTruthy();
});

test("the next run picks the earliest and tells a chain from an agent", () => {
  const nextRuns = [
    { kind: "agent" as const, agentId: "a1", agentName: "Cost watcher", routineId: "r1", nextFireAt: NOW + 7_200_000 },
    { kind: "chain" as const, chainId: "c1", chainName: "Weekly review", routineId: "r2", nextFireAt: NOW + 3_600_000 },
  ];
  setup(operationsState({ projectOverviews: [], overview: overview({ nextRuns }) }));
  expect(tile("Next run").getByText("Weekly review")).toBeTruthy();
  expect(tile("Next run").getByText("Chain · Today 13:00")).toBeTruthy();
});

test("each tile links to its place, and the ones with nothing to open do not", async () => {
  const user = userEvent.setup();
  const { onOpenAgents, onOpenAttention, onView } = setup(operationsState({ projectOverviews: [], decisions: [decision()], sources: [source({ state: "degraded" })] }));
  await user.click(tile("Next run").getByRole("button"));
  expect(onOpenAgents).toHaveBeenCalledTimes(1);
  await user.click(tile("Sources").getByRole("button"));
  expect(onOpenAttention).toHaveBeenCalledTimes(1);
  await user.click(tile("Decisions").getByRole("button"));
  expect(onView).toHaveBeenCalledWith("needs");
});

test("tiles stay links at zero: healthy sources open Setup, no decisions open Needs you", async () => {
  const user = userEvent.setup();
  const { onOpenSources, onView, onOpenAttention } = setup(operationsState({ projectOverviews: [], decisions: [], sources: [source()] }));
  expect(tile("Sources").getByText("All good")).toBeTruthy();
  await user.click(tile("Sources").getByRole("button"));
  expect(onOpenSources).toHaveBeenCalledTimes(1);
  expect(onOpenAttention).not.toHaveBeenCalled();
  await user.click(tile("Decisions").getByRole("button"));
  expect(onView).toHaveBeenCalledWith("needs");
});

test("with no sources at all the Sources tile says None yet and opens Setup > Sources", async () => {
  const user = userEvent.setup();
  const { onOpenSources } = setup(operationsState({ projectOverviews: [], sources: [] }));
  expect(tile("Sources").getByText("None yet")).toBeTruthy();
  await user.click(tile("Sources").getByRole("button"));
  expect(onOpenSources).toHaveBeenCalledTimes(1);
});

test("Running now and Last chain run show only when the hub can tell, and never as a zero otherwise", async () => {
  const none = setup(operationsState({ projectOverviews: [] }));
  await waitFor(() => expect(api.fetchOpsFlowSummary).toHaveBeenCalled());
  expect(summary().queryByText("Running now")).toBeNull();
  expect(summary().queryByText("Last chain run")).toBeNull();
  none.unmount();
  api.fetchOpsFlowSummary.mockResolvedValue({ agents: [{ id: "a1", running: { runId: "r1", status: "analyzing", trigger: "manual", startedAt: NOW } }, { id: "a2", running: { runId: "r2", status: "waiting", trigger: "schedule", startedAt: NOW } }] });
  api.fetchOpsChains.mockResolvedValue([chain()]);
  api.fetchOpsChainRuns.mockResolvedValue([chainRun({ status: "partial" })]);
  const { onOpenFlow, onOpenChains } = setup(operationsState({ projectOverviews: [] }));
  expect(await summary().findByText("1 agent analyzing")).toBeTruthy();
  expect(tile("Running now").getByText("1 queued")).toBeTruthy();
  expect(tile("Last chain run").getByText("Weekly review")).toBeTruthy();
  expect(tile("Last chain run").getByText("Partial")).toBeTruthy();
  expect(tile("Last chain run").getByText(/1h ago/)).toBeTruthy();
  const user = userEvent.setup();
  await user.click(tile("Running now").getByRole("button"));
  expect(onOpenFlow).toHaveBeenCalledTimes(1);
  await user.click(tile("Last chain run").getByRole("button"));
  expect(onOpenChains).toHaveBeenCalledWith("c1");
});

test("the Next run tile opens the chains screen for a chain and the agents for an agent", async () => {
  const user = userEvent.setup();
  const asChain = setup(operationsState({ projectOverviews: [], overview: overview({ nextRuns: [{ kind: "chain", chainId: "c1", chainName: "Weekly review", routineId: "rt1", nextFireAt: NOW + 3_600_000 }] }) }));
  await user.click(tile("Next run").getByRole("button"));
  expect(asChain.onOpenChains).toHaveBeenCalledWith("c1");
  expect(asChain.onOpenAgents).not.toHaveBeenCalled();
  asChain.unmount();
  const asAgent = setup(operationsState({ projectOverviews: [] }));
  await user.click(tile("Next run").getByRole("button"));
  expect(asAgent.onOpenAgents).toHaveBeenCalledTimes(1);
  expect(asAgent.onOpenChains).not.toHaveBeenCalled();
});

test("with the hub idle Running now says nothing is running", async () => {
  api.fetchOpsFlowSummary.mockResolvedValue({ agents: [{ id: "a1", running: null }] });
  setup(operationsState({ projectOverviews: [] }));
  expect(await summary().findByText("Nothing running")).toBeTruthy();
});

test("a stale source or decision list warns that the summary may be old", () => {
  setup(operationsState({ projectOverviews: [], sources: failedOf("sources down", [source()]) }));
  expect(summary().getByText(/may be out of date/)).toBeTruthy();
});

test("Projects at a glance shows one compact row per project with its decisions and data gaps", async () => {
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [{ sourceId: "s2", sourceName: "Metrics server", sourceState: "ready", project: "ghost", markedFor: ["p1"], metric: metric() }], missingSources: [{ id: "m1", name: "Billing", state: "not-configured", reason: "Not set up", projectIds: ["p1", "p2"] }] });
  setup(operationsState({ projectOverviews: [projectOverview(), projectOverview({ project: { id: "p2", name: "Growth", slug: "growth" }, openDecisions: 0, metrics: [quiet("visits")] })] }));
  const rows = within(glance().getByRole("list", { name: "Projects" })).getAllByRole("listitem", { name: /^(Platform|Growth)$/ });
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["Platform", "Growth"]);
  const platform = within(rows[0] as HTMLElement);
  expect(platform.getByText("2 open decisions")).toBeTruthy();
  await waitFor(() => expect(platform.getByText("2 data gaps")).toBeTruthy());
  const growth = within(rows[1] as HTMLElement);
  expect(growth.queryByText(/open decision/)).toBeNull();
  expect(growth.getByText("1 data gap")).toBeTruthy();
});

test("a project row holds at most four key numbers, the ones that moved first", () => {
  const moved = metric({ metric: "net_revenue", dimensions: {}, completeDelta: { kind: "change", pct: 60, abs: 400, reason: null } });
  const metrics = [quiet("alpha"), quiet("bravo"), moved, quiet("charlie"), quiet("delta"), quiet("echo")];
  setup(operationsState({ projectOverviews: [projectOverview({ metrics })] }));
  const numbers = within(glance().getByRole("list", { name: "Key numbers for Platform" })).getAllByRole("listitem");
  expect(numbers).toHaveLength(4);
  expect(within(numbers[0] as HTMLElement).getByText("Net revenue")).toBeTruthy();
  expect(within(numbers[0] as HTMLElement).getByText("+60%")).toBeTruthy();
  expect(within(numbers[1] as HTMLElement).getByText("Alpha")).toBeTruthy();
});

test("an unknown number reads unknown, never 0", () => {
  const unknown = quiet("refunds", { latestComplete: null, previousComplete: null, current: null, latest: null, previous: null, completeDelta: { kind: "unknown", pct: null, abs: null, reason: null }, missing: { code: "never_collected", detail: "Not collected yet." } });
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [unknown] })] }));
  const row = within(glance().getByRole("listitem", { name: "Platform" }));
  expect(row.getByText("unknown")).toBeTruthy();
  expect(row.queryByText(/^\$?0(\.00)?$/)).toBeNull();
});

test("a project with no data says No data yet and links to the data gaps", async () => {
  const user = userEvent.setup();
  const { onOpenGaps } = setup(operationsState({ projectOverviews: [projectOverview({ metrics: [], shared: [], openDecisions: 0 })] }));
  const row = within(glance().getByRole("listitem", { name: "Platform" }));
  expect(row.getByText(/No data yet\./)).toBeTruthy();
  await user.click(row.getByRole("button", { name: "See data gaps" }));
  expect(onOpenGaps).toHaveBeenCalledTimes(1);
});

test("a project with no data is one compact line with its chips, and projects with data come first", async () => {
  const user = userEvent.setup();
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [{ id: "s1", name: "Billing server", state: "not-configured", reason: "Not set up", projectIds: ["p1"] }] });
  const empty = projectOverview({ project: { id: "p1", name: "Empty one", slug: "empty" }, metrics: [], shared: [], openDecisions: 1 });
  const full = projectOverview({ project: { id: "p2", name: "Full one", slug: "full" }, openDecisions: 0 });
  const { onOpenProject } = setup(operationsState({ projectOverviews: [empty, full] }));
  const rows = within(glance().getByRole("list", { name: "Projects" })).getAllByRole("listitem", { name: /one$/ });
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["Full one", "Empty one"]);
  const compact = within(rows[1] as HTMLElement);
  expect(rows[1]!.className).toContain("ops__glancerow--empty");
  expect(rows[0]!.className).not.toContain("ops__glancerow--empty");
  expect(compact.getByText("No data yet.")).toBeTruthy();
  expect(compact.getByText("1 open decision")).toBeTruthy();
  expect(await compact.findByText("1 data gap")).toBeTruthy();
  expect(compact.queryByRole("list")).toBeNull();
  await user.click(compact.getByRole("button", { name: "Open Empty one" }));
  expect(onOpenProject).toHaveBeenCalledWith("p1");
});

test("a project with only shared numbers points at the project instead of claiming no data", () => {
  const shared = [{ sourceId: "s9", sourceName: "Billing server", metrics: [metric({ sourceId: "s9", metric: "refunds", dimensions: {} })] }];
  setup(operationsState({ projectOverviews: [projectOverview({ metrics: [], shared })] }));
  const row = within(glance().getByRole("listitem", { name: "Platform" }));
  expect(row.getByText(/Only shared numbers so far/)).toBeTruthy();
  expect(row.queryByText(/No data yet/)).toBeNull();
});

test("Open on the row opens the project", async () => {
  const user = userEvent.setup();
  const { onOpenProject } = setup();
  await user.click(glance().getByRole("button", { name: "Open Platform" }));
  expect(onOpenProject).toHaveBeenCalledWith("p1");
});

test("the glance has its own empty, loading, failed and stale states, and leaves the stale banner to What changed", () => {
  const empty = setup(operationsState({ projectOverviews: [] }));
  expect(glance().getByText(/No projects yet/)).toBeTruthy();
  empty.unmount();
  const loading = setup(operationsState({ projectOverviews: LOADING }));
  expect(glance().getByText("Loading projects...")).toBeTruthy();
  loading.unmount();
  const failed = setup(operationsState({ projectOverviews: failedOf("overview down") }));
  expect(glance().getByText("Unavailable until Operations loads.")).toBeTruthy();
  expect(glance().queryByRole("alert")).toBeNull();
  failed.unmount();
  setup(operationsState({ projectOverviews: failedOf("overview down", [projectOverview()]) }));
  expect(glance().queryByRole("status")).toBeNull();
  expect(glance().getByRole("listitem", { name: "Platform" })).toBeTruthy();
});

test("the gaps count is left out while the gaps are unknown, and the gaps request is shared with What changed", async () => {
  api.fetchOpsProjectGaps.mockRejectedValue(new Error("gaps down"));
  setup();
  await waitFor(() => expect(api.fetchOpsProjectGaps).toHaveBeenCalledTimes(1));
  expect(glance().queryByText(/data gap/)).toBeNull();
});

test("an older hub without flow or chains leaves the summary and the glance working", async () => {
  api.fetchOpsFlowSummary.mockRejectedValue(new Error("not found"));
  api.fetchOpsChains.mockRejectedValue(new Error("not found"));
  setup(operationsState({ projectOverviews: [projectOverview()], notifications: [notification()], agents: [agent()] }));
  await waitFor(() => expect(api.fetchOpsChains).toHaveBeenCalled());
  expect(summary().getByText("Next run")).toBeTruthy();
  expect(summary().queryByText("Running now")).toBeNull();
  expect(glance().getByRole("listitem", { name: "Platform" })).toBeTruthy();
});
