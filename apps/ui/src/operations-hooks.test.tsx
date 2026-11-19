import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useOperations } from "./operations-hooks";
import { agent, decision, overview, project, projectOverview, report, source } from "./test-support/operations-fixtures";

const api = vi.hoisted(() => ({
  fetchOpsOverview: vi.fn<() => Promise<unknown>>(),
  fetchOpsSettings: vi.fn<() => Promise<unknown>>(),
  fetchOpsAgents: vi.fn<() => Promise<unknown>>(),
  fetchOpsSources: vi.fn<() => Promise<unknown>>(),
  fetchOpsProjects: vi.fn<() => Promise<unknown>>(),
  fetchOpsReports: vi.fn<() => Promise<unknown>>(),
  fetchOpsProjectsOverview: vi.fn<() => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: { status?: string }) => Promise<unknown>>(),
}));

vi.mock("./operations-api", () => api);

const bus = () => {
  const listeners = new Set<() => void>();
  let unsubscribed = 0;
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        unsubscribed += 1;
        listeners.delete(listener);
      };
    },
    emit: () => listeners.forEach((listener) => listener()),
    unsubscribed: () => unsubscribed,
  };
};

let stable = bus();

beforeEach(() => {
  stable = bus();
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsOverview.mockResolvedValue(overview());
  api.fetchOpsSettings.mockResolvedValue({ paused: false, limits: { maxRunsPerDay: null, maxTokensPerDay: null } });
  api.fetchOpsAgents.mockResolvedValue([agent()]);
  api.fetchOpsSources.mockResolvedValue([source()]);
  api.fetchOpsProjects.mockResolvedValue([project()]);
  api.fetchOpsReports.mockResolvedValue([report()]);
  api.fetchOpsProjectsOverview.mockResolvedValue([projectOverview()]);
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
});

afterEach(() => {
  vi.useRealTimers();
});

test("loads everything when enabled", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  expect(result.current.loaded).toBe(false);
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(result.current.agents).toHaveLength(1);
  expect(result.current.sources).toHaveLength(1);
  expect(result.current.projects).toHaveLength(1);
  expect(result.current.reports).toHaveLength(1);
  expect(result.current.overview?.counts.agents).toBe(2);
  expect(result.current.settings?.paused).toBe(false);
  expect(result.current.error).toBeNull();
  expect(result.current.version).toBe(1);
  expect(api.fetchOpsAgents).toHaveBeenCalledWith(true);
});

test("does nothing while disabled", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, false));
  await act(async () => undefined);
  expect(api.fetchOpsOverview).not.toHaveBeenCalled();
  expect(result.current.loaded).toBe(false);
});

test("reports a load error and recovers on the next reload", async () => {
  api.fetchOpsOverview.mockRejectedValueOnce(new Error("hub down"));
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.error).toBe("hub down"));
  expect(result.current.loaded).toBe(true);
  await act(async () => result.current.reload());
  expect(result.current.error).toBeNull();
  expect(result.current.agents).toHaveLength(1);
});

test("falls back to a generic message for an error without text", async () => {
  api.fetchOpsOverview.mockRejectedValueOnce("nope");
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.error).toBe("Could not load Operations."));
});

test("coalesces stream events into one reload and unsubscribes on unmount", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const events = bus();
  const { result, unmount } = renderHook(() => useOperations(events.subscribe, true));
  await act(async () => undefined);
  expect(result.current.loaded).toBe(true);
  api.fetchOpsOverview.mockClear();
  act(() => {
    events.emit();
    events.emit();
    events.emit();
  });
  expect(api.fetchOpsOverview).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(api.fetchOpsOverview).toHaveBeenCalledTimes(1);
  act(() => events.emit());
  unmount();
  expect(events.unsubscribed()).toBe(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(api.fetchOpsOverview).toHaveBeenCalledTimes(1);
});

test("ignores the answer of a superseded reload", async () => {
  let release: (value: unknown) => void = () => undefined;
  api.fetchOpsOverview.mockReset();
  api.fetchOpsOverview.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
  api.fetchOpsOverview.mockResolvedValue(overview({ paused: true }));
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await act(async () => result.current.reload());
  expect(result.current.overview?.paused).toBe(true);
  await act(async () => release(overview({ paused: false })));
  expect(result.current.overview?.paused).toBe(true);
});

test("a stale failure does not overwrite a newer result", async () => {
  let fail: (reason: unknown) => void = () => undefined;
  api.fetchOpsOverview.mockReset();
  api.fetchOpsOverview.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
  api.fetchOpsOverview.mockResolvedValue(overview());
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await act(async () => result.current.reload());
  await act(async () => fail(new Error("late")));
  expect(result.current.error).toBeNull();
});

test("loads the project overviews and the decisions", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(result.current.projectOverviews).toHaveLength(1);
  expect(result.current.decisions).toHaveLength(1);
  expect(result.current.projectsError).toBeNull();
  expect(result.current.decisionsError).toBeNull();
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open" });
  expect(api.fetchOpsDecisions).toHaveBeenCalledTimes(1);
});

test("a failing decisions or projects call reports its own error and leaves the rest working", async () => {
  api.fetchOpsDecisions.mockRejectedValueOnce(new Error("decisions down"));
  api.fetchOpsProjectsOverview.mockRejectedValueOnce("nope");
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(result.current.decisionsError).toBe("decisions down");
  expect(result.current.projectsError).toBe("Could not load the project overview.");
  expect(result.current.error).toBeNull();
  expect(result.current.agents).toHaveLength(1);
  expect(result.current.decisions).toBeNull();
});

test("the decisions are not loaded before the first load finishes", () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, false));
  expect(result.current.decisions).toBeNull();
  expect(result.current.loaded).toBe(false);
});

test("a later decisions failure makes them unknown again and recovers after", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.decisions).toHaveLength(1));
  api.fetchOpsDecisions.mockRejectedValueOnce(new Error("blip"));
  await act(async () => result.current.reload());
  expect(result.current.decisions).toBeNull();
  expect(result.current.decisionsError).toBe("blip");
  await act(async () => result.current.reload());
  expect(result.current.decisions).toHaveLength(1);
  expect(result.current.decisionsError).toBeNull();
});
