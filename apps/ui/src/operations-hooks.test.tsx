import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OPS_ALERTS_EVENT } from "./operations-nav";
import { useCriticalAlerts, useOperations, usePauseControls, useRemote } from "./operations-hooks";
import { dataOf, isLoaded } from "./operations-model";
import { agent, decision, notification, overview, project, projectOverview, proposal, report, source } from "./test-support/operations-fixtures";

const api = vi.hoisted(() => ({
  fetchOpsOverview: vi.fn<() => Promise<unknown>>(),
  fetchOpsSettings: vi.fn<() => Promise<unknown>>(),
  fetchOpsAgents: vi.fn<() => Promise<unknown>>(),
  fetchOpsSources: vi.fn<() => Promise<unknown>>(),
  fetchOpsProjects: vi.fn<() => Promise<unknown>>(),
  fetchOpsReports: vi.fn<() => Promise<unknown>>(),
  fetchOpsProjectsOverview: vi.fn<() => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: { status?: string }) => Promise<unknown>>(),
  fetchOpsProposals: vi.fn<(filter?: { limit?: number }) => Promise<unknown>>(),
  fetchOpsNotifications: vi.fn<(filter?: { unread?: boolean; limit?: number }) => Promise<unknown>>(),
  pauseOperations: vi.fn<(cancelActive: boolean) => Promise<unknown>>(),
  resumeOperations: vi.fn<() => Promise<unknown>>(),
  fetchOpsAlerts: vi.fn<() => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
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
  api.fetchOpsProposals.mockResolvedValue([proposal()]);
  api.fetchOpsNotifications.mockResolvedValue([notification()]);
  api.pauseOperations.mockResolvedValue({ paused: true, cancelled: 0 });
  api.resumeOperations.mockResolvedValue({ paused: false, cancelled: 0 });
  api.fetchOpsAlerts.mockResolvedValue({ critical: [] });
  api.markOpsNotificationRead.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const SECTION_KEYS = ["overview", "settings", "agents", "sources", "projects", "reports", "projectOverviews", "decisions", "proposals", "notifications"] as const;

test("everything is loading before the first answer and nothing is requested while disabled", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, false));
  await act(async () => undefined);
  expect(api.fetchOpsOverview).not.toHaveBeenCalled();
  for (const key of SECTION_KEYS) expect(result.current[key]).toEqual({ status: "loading" });
  expect(result.current.since.agents).toBeNull();
  expect(result.current.version).toBe(0);
});

test("loads every section when enabled", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  expect(result.current.agents.status).toBe("loading");
  await waitFor(() => expect(result.current.version).toBe(1));
  expect(dataOf(result.current.agents)).toHaveLength(1);
  expect(dataOf(result.current.sources)).toHaveLength(1);
  expect(dataOf(result.current.projects)).toHaveLength(1);
  expect(dataOf(result.current.reports)).toHaveLength(1);
  expect(dataOf(result.current.projectOverviews)).toHaveLength(1);
  expect(dataOf(result.current.decisions)).toHaveLength(1);
  expect(dataOf(result.current.proposals)).toHaveLength(1);
  expect(dataOf(result.current.notifications)).toHaveLength(1);
  expect(api.fetchOpsProposals).toHaveBeenCalledWith({ limit: 100 });
  expect(api.fetchOpsNotifications).toHaveBeenCalledWith({ unread: true, limit: 100 });
  expect(dataOf(result.current.overview)?.counts.agents).toBe(2);
  expect(dataOf(result.current.settings)?.paused).toBe(false);
  expect(result.current.since.overview).not.toBeNull();
  expect(api.fetchOpsAgents).toHaveBeenCalledWith(true);
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open" });
  expect(api.fetchOpsDecisions).toHaveBeenCalledTimes(1);
});

test("a section that fails with nothing earlier is failed without data and the others stay loaded", async () => {
  api.fetchOpsOverview.mockRejectedValueOnce(new Error("hub down"));
  api.fetchOpsAgents.mockRejectedValueOnce("nope");
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.version).toBe(1));
  expect(result.current.overview).toEqual({ status: "failed", error: "hub down", last: null });
  expect(result.current.agents).toEqual({ status: "failed", error: "Could not load the agents.", last: null });
  expect(result.current.since.overview).toBeNull();
  expect(isLoaded(result.current.sources)).toBe(true);
});

test("every section has its own fallback message", async () => {
  for (const mock of Object.values(api)) mock.mockRejectedValue("nope");
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.version).toBe(1));
  const errors = SECTION_KEYS.map((key) => {
    const value = result.current[key];
    return value.status === "failed" ? value.error : null;
  });
  expect(errors).toEqual([
    "Could not load Operations.",
    "Could not load the settings.",
    "Could not load the agents.",
    "Could not load the sources.",
    "Could not load the projects.",
    "Could not load the reports.",
    "Could not load the project overview.",
    "Could not load the decisions.",
    "Could not load the proposals.",
    "Could not load the notifications.",
  ]);
});

test("a failed reload keeps the earlier data as last and the earlier time, and a later success replaces it", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.version).toBe(1));
  const before = result.current.since.decisions;
  api.fetchOpsDecisions.mockRejectedValueOnce(new Error("blip"));
  api.fetchOpsAgents.mockRejectedValueOnce(new Error("agents blip"));
  await act(async () => result.current.reload());
  expect(result.current.decisions).toEqual({ status: "failed", error: "blip", last: [decision()] });
  expect(result.current.agents).toEqual({ status: "failed", error: "agents blip", last: [agent()] });
  expect(result.current.since.decisions).toBe(before);
  expect(isLoaded(result.current.sources)).toBe(true);
  await act(async () => result.current.reload());
  expect(isLoaded(result.current.decisions)).toBe(true);
  expect(isLoaded(result.current.agents)).toBe(true);
});

test("a failure after a failure keeps the last good data", async () => {
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await waitFor(() => expect(result.current.version).toBe(1));
  api.fetchOpsReports.mockRejectedValue(new Error("down"));
  await act(async () => result.current.reload());
  await act(async () => result.current.reload());
  expect(result.current.reports).toEqual({ status: "failed", error: "down", last: [report()] });
});

test("coalesces stream events into one reload and unsubscribes on unmount", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const events = bus();
  const { result, unmount } = renderHook(() => useOperations(events.subscribe, true));
  await act(async () => undefined);
  expect(result.current.version).toBe(1);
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
  expect(dataOf(result.current.overview)?.paused).toBe(true);
  await act(async () => release(overview({ paused: false })));
  expect(dataOf(result.current.overview)?.paused).toBe(true);
});

test("a stale failure does not overwrite a newer result", async () => {
  let fail: (reason: unknown) => void = () => undefined;
  api.fetchOpsOverview.mockReset();
  api.fetchOpsOverview.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
  api.fetchOpsOverview.mockResolvedValue(overview());
  const { result } = renderHook(() => useOperations(stable.subscribe, true));
  await act(async () => result.current.reload());
  await act(async () => fail(new Error("late")));
  expect(isLoaded(result.current.overview)).toBe(true);
});

test("useRemote goes from loading to loaded", async () => {
  const load = vi.fn(async () => [1, 2]);
  const { result } = renderHook(() => useRemote(load, "k", 0, "failed"));
  expect(result.current).toEqual({ value: { status: "loading" }, since: null });
  await waitFor(() => expect(result.current.value).toEqual({ status: "loaded", data: [1, 2] }));
  expect(result.current.since).not.toBeNull();
});

test("useRemote fails without data when nothing loaded before, with the fallback message for non errors", async () => {
  const { result } = renderHook(() => useRemote(() => Promise.reject("nope"), "k", 0, "Could not load it."));
  await waitFor(() => expect(result.current.value).toEqual({ status: "failed", error: "Could not load it.", last: null }));
  expect(result.current.since).toBeNull();
});

test("useRemote keeps the last data when a refresh of the same key fails and recovers after", async () => {
  const load = vi.fn<() => Promise<string>>().mockResolvedValueOnce("one").mockRejectedValueOnce(new Error("blip")).mockResolvedValueOnce("two");
  const { result, rerender } = renderHook(({ refresh }) => useRemote(load, "k", refresh, "failed"), { initialProps: { refresh: 0 } });
  await waitFor(() => expect(result.current.value).toEqual({ status: "loaded", data: "one" }));
  const since = result.current.since;
  rerender({ refresh: 1 });
  await waitFor(() => expect(result.current.value).toEqual({ status: "failed", error: "blip", last: "one" }));
  expect(result.current.since).toBe(since);
  rerender({ refresh: 2 });
  await waitFor(() => expect(result.current.value).toEqual({ status: "loaded", data: "two" }));
});

test("useRemote drops the data of another key instead of showing it as last", async () => {
  const load = vi.fn<() => Promise<string>>().mockResolvedValueOnce("one").mockRejectedValueOnce(new Error("blip"));
  const { result, rerender } = renderHook(({ key }) => useRemote(load, key, 0, "failed"), { initialProps: { key: "a" } });
  await waitFor(() => expect(result.current.value).toEqual({ status: "loaded", data: "one" }));
  rerender({ key: "b" });
  expect(result.current).toEqual({ value: { status: "loading" }, since: null });
  await waitFor(() => expect(result.current.value).toEqual({ status: "failed", error: "blip", last: null }));
});

test("useRemote ignores an answer that arrives after unmount", async () => {
  let release: (value: string) => void = () => undefined;
  const { result, unmount } = renderHook(() => useRemote(() => new Promise<string>((resolve) => (release = resolve)), "k", 0, "failed"));
  unmount();
  await act(async () => release("late"));
  expect(result.current.value).toEqual({ status: "loading" });
});

test("useRemote ignores a failure that arrives after unmount", async () => {
  let fail: (reason: unknown) => void = () => undefined;
  const { result, unmount } = renderHook(() => useRemote(() => new Promise<string>((_resolve, reject) => (fail = reject)), "k", 0, "failed"));
  unmount();
  await act(async () => fail(new Error("late")));
  expect(result.current.value).toEqual({ status: "loading" });
});

test("pausing asks first, then pauses with the cancel choice and reloads", async () => {
  const reload = vi.fn(async () => undefined);
  const { result } = renderHook(() => usePauseControls(false, reload));
  expect(result.current.paused).toBe(false);
  expect(result.current.confirming).toBe(false);
  act(() => result.current.ask());
  expect(result.current.confirming).toBe(true);
  act(() => result.current.cancel());
  expect(result.current.confirming).toBe(false);
  expect(api.pauseOperations).not.toHaveBeenCalled();
  act(() => result.current.ask());
  await act(async () => result.current.pause(true));
  expect(api.pauseOperations).toHaveBeenCalledWith(true);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(result.current.confirming).toBe(false);
  expect(result.current.busy).toBe(false);
  expect(result.current.error).toBeNull();
});

test("resuming calls the hub and reloads", async () => {
  const reload = vi.fn(async () => undefined);
  const { result } = renderHook(() => usePauseControls(true, reload));
  await act(async () => result.current.resume());
  expect(api.resumeOperations).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
});

test("a refused pause or resume keeps the server message, then a fallback, and does not reload", async () => {
  const reload = vi.fn(async () => undefined);
  api.pauseOperations.mockRejectedValueOnce(new Error("hub busy"));
  api.resumeOperations.mockRejectedValueOnce("nope");
  const { result } = renderHook(() => usePauseControls(false, reload));
  await act(async () => result.current.pause(false));
  expect(result.current.error).toBe("hub busy");
  await act(async () => result.current.resume());
  expect(result.current.error).toBe("Could not resume Operations.");
  expect(reload).not.toHaveBeenCalled();
  api.pauseOperations.mockRejectedValueOnce("nope");
  await act(async () => result.current.pause(false));
  expect(result.current.error).toBe("Could not pause Operations.");
  expect(result.current.busy).toBe(false);
});

test("critical alerts load once, name their agents and refresh on the operations event", async () => {
  api.fetchOpsAlerts.mockResolvedValue({ critical: [notification({ id: "n1", severity: "critical" })] });
  const { result } = renderHook(() => useCriticalAlerts(stable.subscribe, true));
  await waitFor(() => expect(result.current.alerts).toHaveLength(1));
  expect(result.current.agentNames).toEqual({ a1: "Cost watcher" });
  expect(api.fetchOpsAlerts).toHaveBeenCalledTimes(1);
  api.fetchOpsAlerts.mockResolvedValue({ critical: [] });
  await act(async () => {
    stable.emit();
    stable.emit();
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expect(api.fetchOpsAlerts).toHaveBeenCalledTimes(2);
  expect(result.current.alerts).toEqual([]);
});

test("critical alerts reload at once when something in Operations marks an alert read or changes a decision", async () => {
  api.fetchOpsAlerts.mockResolvedValue({ critical: [notification({ id: "n1", severity: "critical" })] });
  const { result, unmount } = renderHook(() => useCriticalAlerts(stable.subscribe, true));
  await waitFor(() => expect(result.current.alerts).toHaveLength(1));
  api.fetchOpsAlerts.mockResolvedValue({ critical: [] });
  await act(async () => {
    window.dispatchEvent(new Event(OPS_ALERTS_EVENT));
  });
  await waitFor(() => expect(result.current.alerts).toEqual([]));
  const calls = api.fetchOpsAlerts.mock.calls.length;
  unmount();
  window.dispatchEvent(new Event(OPS_ALERTS_EVENT));
  expect(api.fetchOpsAlerts.mock.calls.length).toBe(calls);
});

test("critical alerts ask for nothing while disabled and clear when switched off", async () => {
  api.fetchOpsAlerts.mockResolvedValue({ critical: [notification({ severity: "critical" })] });
  const { result, rerender } = renderHook(({ on }) => useCriticalAlerts(stable.subscribe, on), { initialProps: { on: false } });
  await act(async () => undefined);
  expect(api.fetchOpsAlerts).not.toHaveBeenCalled();
  rerender({ on: true });
  await waitFor(() => expect(result.current.alerts).toHaveLength(1));
  rerender({ on: false });
  await waitFor(() => expect(result.current.alerts).toEqual([]));
});

test("critical alerts stay quiet when the request fails, the answer is odd or the agents cannot be read", async () => {
  api.fetchOpsAlerts.mockRejectedValue(new Error("down"));
  const failing = renderHook(() => useCriticalAlerts(stable.subscribe, true));
  await act(async () => undefined);
  expect(failing.result.current.alerts).toEqual([]);
  failing.unmount();
  api.fetchOpsAlerts.mockResolvedValue({});
  const odd = renderHook(() => useCriticalAlerts(stable.subscribe, true));
  await act(async () => undefined);
  expect(odd.result.current.alerts).toEqual([]);
  odd.unmount();
  api.fetchOpsAlerts.mockResolvedValue({ critical: [notification({ severity: "critical" })] });
  api.fetchOpsAgents.mockRejectedValue(new Error("agents down"));
  const nameless = renderHook(() => useCriticalAlerts(stable.subscribe, true));
  await waitFor(() => expect(nameless.result.current.alerts).toHaveLength(1));
  expect(nameless.result.current.agentNames).toEqual({});
});

test("marking an alert read calls the route and reloads, and a failure is reported", async () => {
  api.fetchOpsAlerts.mockResolvedValueOnce({ critical: [notification({ severity: "critical" })] }).mockResolvedValue({ critical: [] });
  const { result } = renderHook(() => useCriticalAlerts(stable.subscribe, true));
  await waitFor(() => expect(result.current.alerts).toHaveLength(1));
  await act(async () => {
    await result.current.markRead("n1");
  });
  expect(api.markOpsNotificationRead).toHaveBeenCalledWith("n1");
  expect(result.current.alerts).toEqual([]);
  expect(result.current.error).toBeNull();
  api.markOpsNotificationRead.mockRejectedValue(new Error("nope"));
  await act(async () => {
    await result.current.markRead("n2");
  });
  expect(result.current.error).toBe("nope");
  expect(result.current.busy).toBe(false);
});
