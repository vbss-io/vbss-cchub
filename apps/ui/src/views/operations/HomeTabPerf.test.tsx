import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RemoteProvider, RemoteStore } from "../../operations-remote";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { perfData } from "../../test-support/operations-perf-fixtures";
import { HomeTab } from "./HomeTab";

const api = vi.hoisted(() => ({
  fetchOpsProjectGaps: vi.fn<() => Promise<unknown>>(),
  fetchOpsFlowSummary: vi.fn<() => Promise<unknown>>(),
  fetchOpsChains: vi.fn<() => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
  markOpsReportRead: vi.fn(),
  followUpOpsReport: vi.fn(),
  updateOpsDecision: vi.fn(),
  markOpsNotificationRead: vi.fn(),
  mergeOpsDecision: vi.fn(),
  approveOpsProposal: vi.fn(),
  rejectOpsProposal: vi.fn(),
  fetchOpsDecisions: vi.fn(),
}));

vi.mock("../../operations-api", () => api);

const data = perfData();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsProjectGaps.mockResolvedValue(data.gaps);
  api.fetchOpsFlowSummary.mockResolvedValue({ agents: [] });
  api.fetchOpsChains.mockResolvedValue([]);
  api.fetchOpsChainRuns.mockResolvedValue([]);
  api.fetchOpsDecisions.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const state = operationsState({ projectOverviews: data.overviews, decisions: data.decisions, proposals: data.proposals, notifications: data.notifications });

const handlers = { onView: vi.fn(), onBack: vi.fn(), onOpenReport: vi.fn(), onOpenAgent: vi.fn(), onOpenProject: vi.fn(), onOpenSources: vi.fn(), onOpenAttention: vi.fn(), onOpenAgents: vi.fn(), onOpenChains: vi.fn(), onOpenFlow: vi.fn(), onOpenGaps: vi.fn() };

const mount = async (store: RemoteStore): Promise<number> => {
  const start = performance.now();
  let rendered: ReturnType<typeof render> | null = null;
  await act(async () => {
    rendered = render(
      <RemoteProvider value={store}>
        <HomeTab state={state} now={NOW} view="main" reportId={null} {...handlers} />
      </RemoteProvider>,
    );
  });
  const took = performance.now() - start;
  (rendered as unknown as ReturnType<typeof render>).unmount();
  return took;
};

test("Home with 1,800 series: a first mount stays far below the old 2.6 s and a second mount is cheaper", async () => {
  const store = new RemoteStore();
  const first = await mount(store);
  const again = [await mount(store), await mount(store), await mount(store)];
  const second = Math.min(...again);
  expect(first).toBeLessThan(1000);
  expect(second).toBeLessThan(300);
  expect(second).toBeLessThan(first);
});

test("returning to Home asks for nothing again and shows the last values at once", async () => {
  const store = new RemoteStore();
  await mount(store);
  const calls = Object.values(api).reduce((sum, mock) => sum + mock.mock.calls.length, 0);
  expect(calls).toBeGreaterThan(0);
  await act(async () => {
    render(
      <RemoteProvider value={store}>
        <HomeTab state={state} now={NOW} view="main" reportId={null} {...handlers} />
      </RemoteProvider>,
    );
  });
  expect(Object.values(api).reduce((sum, mock) => sum + mock.mock.calls.length, 0)).toBe(calls);
  expect(screen.getByRole("region", { name: "Projects at a glance" })).toBeTruthy();
  expect(screen.queryByText("Loading the status...")).toBeNull();
});
