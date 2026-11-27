import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COLLECT_POLL_MAX, COLLECT_POLL_MS, useCollecting } from "./operations-hooks";
import { collectionRun } from "./test-support/operations-fixtures";

const api = vi.hoisted(() => ({
  fetchOpsCollections: vi.fn<(id: string, limit: number) => Promise<unknown>>(),
}));

vi.mock("./operations-api", () => api);

const running = () => collectionRun({ finishedAt: null, status: "ok" });

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  api.fetchOpsCollections.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

test("nothing is polled before the first interval and the source is marked collecting from the start", async () => {
  api.fetchOpsCollections.mockResolvedValue([collectionRun()]);
  const settled = vi.fn(async () => undefined);
  const { result } = renderHook(() => useCollecting(settled));
  act(() => result.current.start("s2"));
  expect(result.current.collecting.has("s2")).toBe(true);
  await tick(COLLECT_POLL_MS - 1);
  expect(api.fetchOpsCollections).not.toHaveBeenCalled();
  await tick(1);
  expect(api.fetchOpsCollections).toHaveBeenCalledWith("s2", 1);
  expect(result.current.collecting.has("s2")).toBe(false);
  expect(settled).toHaveBeenCalledTimes(1);
});

test("it keeps polling while the newest run is still running and stops when it finishes", async () => {
  api.fetchOpsCollections.mockResolvedValueOnce([running()]).mockResolvedValueOnce([running()]).mockResolvedValue([collectionRun()]);
  const settled = vi.fn(async () => undefined);
  const { result } = renderHook(() => useCollecting(settled));
  act(() => result.current.start("s2"));
  await tick(COLLECT_POLL_MS);
  await tick(COLLECT_POLL_MS);
  expect(result.current.collecting.has("s2")).toBe(true);
  expect(settled).not.toHaveBeenCalled();
  await tick(COLLECT_POLL_MS);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(3);
  expect(result.current.collecting.has("s2")).toBe(false);
  expect(settled).toHaveBeenCalledTimes(1);
  await tick(COLLECT_POLL_MS * 5);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(3);
});

test("a source with no run at all counts as not running", async () => {
  api.fetchOpsCollections.mockResolvedValue([]);
  const { result } = renderHook(() => useCollecting(async () => undefined));
  act(() => result.current.start("s2"));
  await tick(COLLECT_POLL_MS);
  expect(result.current.collecting.size).toBe(0);
});

test("it gives up after three minutes of runs that never finish and still refreshes", async () => {
  api.fetchOpsCollections.mockResolvedValue([running()]);
  const settled = vi.fn(async () => undefined);
  const { result } = renderHook(() => useCollecting(settled));
  act(() => result.current.start("s2"));
  await tick(COLLECT_POLL_MS * (COLLECT_POLL_MAX - 1));
  expect(result.current.collecting.has("s2")).toBe(true);
  await tick(COLLECT_POLL_MS);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(COLLECT_POLL_MAX);
  expect(COLLECT_POLL_MS * COLLECT_POLL_MAX).toBe(180_000);
  expect(result.current.collecting.has("s2")).toBe(false);
  expect(settled).toHaveBeenCalledTimes(1);
});

test("a failing poll is retried until a run settles", async () => {
  api.fetchOpsCollections.mockRejectedValueOnce(new Error("blip")).mockResolvedValue([collectionRun()]);
  const settled = vi.fn(async () => undefined);
  const { result } = renderHook(() => useCollecting(settled));
  act(() => result.current.start("s2"));
  await tick(COLLECT_POLL_MS);
  expect(result.current.collecting.has("s2")).toBe(true);
  expect(settled).not.toHaveBeenCalled();
  await tick(COLLECT_POLL_MS);
  expect(result.current.collecting.has("s2")).toBe(false);
  expect(settled).toHaveBeenCalledTimes(1);
});

test("polls that keep failing also stop at the limit", async () => {
  api.fetchOpsCollections.mockRejectedValue(new Error("down"));
  const settled = vi.fn(async () => undefined);
  const { result } = renderHook(() => useCollecting(settled));
  act(() => result.current.start("s2"));
  await tick(COLLECT_POLL_MS * COLLECT_POLL_MAX);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(COLLECT_POLL_MAX);
  expect(result.current.collecting.size).toBe(0);
  expect(settled).toHaveBeenCalledTimes(1);
});

test("several sources are tracked independently", async () => {
  api.fetchOpsCollections.mockImplementation(async (id) => (id === "a" ? [collectionRun()] : [running()]));
  const { result } = renderHook(() => useCollecting(async () => undefined));
  act(() => {
    result.current.start("a");
    result.current.start("b");
  });
  await tick(COLLECT_POLL_MS);
  expect([...result.current.collecting]).toEqual(["b"]);
});

test("leaving the screen stops the polling and ignores answers still in flight", async () => {
  let answer: (runs: unknown) => void = () => undefined;
  api.fetchOpsCollections.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const settled = vi.fn(async () => undefined);
  const { result, unmount } = renderHook(() => useCollecting(settled));
  act(() => result.current.start("s2"));
  await tick(COLLECT_POLL_MS);
  unmount();
  await act(async () => answer([running()]));
  await tick(COLLECT_POLL_MS * 3);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(1);
  expect(settled).not.toHaveBeenCalled();
});

test("an answer in flight after unmount with a failure is ignored too", async () => {
  let fail: (error: unknown) => void = () => undefined;
  api.fetchOpsCollections.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  const { result, unmount } = renderHook(() => useCollecting(async () => undefined));
  act(() => result.current.start("s2"));
  await tick(COLLECT_POLL_MS);
  unmount();
  await act(async () => fail(new Error("late")));
  await tick(COLLECT_POLL_MS * 3);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(1);
});
