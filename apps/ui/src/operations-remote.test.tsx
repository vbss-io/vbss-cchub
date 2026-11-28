import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
import { expect, test, vi } from "vitest";
import { RemoteProvider, RemoteStore, useRemote } from "./operations-remote";

const wrapperFor = (store: RemoteStore) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <RemoteProvider value={store}>{children}</RemoteProvider>;
  };

test("two consumers of one key in the same store make one request", async () => {
  const store = new RemoteStore();
  const load = vi.fn(async () => "one");
  const first = renderHook(() => useRemote(load, "k", 1, "failed"), { wrapper: wrapperFor(store) });
  const second = renderHook(() => useRemote(load, "k", 1, "failed"), { wrapper: wrapperFor(store) });
  await waitFor(() => expect(first.result.current.value).toEqual({ status: "loaded", data: "one" }));
  expect(second.result.current.value).toEqual({ status: "loaded", data: "one" });
  expect(load).toHaveBeenCalledTimes(1);
});

test("coming back with the same token shows the last value at once and asks for nothing", async () => {
  const store = new RemoteStore();
  const load = vi.fn(async () => "one");
  const first = renderHook(() => useRemote(load, "k", 1, "failed"), { wrapper: wrapperFor(store) });
  await waitFor(() => expect(first.result.current.value.status).toBe("loaded"));
  first.unmount();
  const back = renderHook(() => useRemote(load, "k", 1, "failed"), { wrapper: wrapperFor(store) });
  expect(back.result.current.value).toEqual({ status: "loaded", data: "one" });
  expect(back.result.current.since).not.toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
});

test("a new token refetches in the background and keeps showing the old value meanwhile", async () => {
  const store = new RemoteStore();
  let release: (value: string) => void = () => undefined;
  const load = vi.fn<() => Promise<string>>().mockResolvedValueOnce("one").mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
  const view = renderHook(({ token }) => useRemote(load, "k", token, "failed"), { wrapper: wrapperFor(store), initialProps: { token: 1 } });
  await waitFor(() => expect(view.result.current.value).toEqual({ status: "loaded", data: "one" }));
  view.rerender({ token: 2 });
  expect(view.result.current.value).toEqual({ status: "loaded", data: "one" });
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => release("two"));
  expect(view.result.current.value).toEqual({ status: "loaded", data: "two" });
});

test("a failed refresh keeps the last value as stale, and a failed entry is retried when its screen comes back", async () => {
  const store = new RemoteStore();
  const load = vi.fn<() => Promise<string>>().mockResolvedValueOnce("one").mockRejectedValueOnce(new Error("blip")).mockResolvedValueOnce("three");
  const view = renderHook(({ token }) => useRemote(load, "k", token, "failed"), { wrapper: wrapperFor(store), initialProps: { token: 1 } });
  await waitFor(() => expect(view.result.current.value.status).toBe("loaded"));
  view.rerender({ token: 2 });
  await waitFor(() => expect(view.result.current.value).toEqual({ status: "failed", error: "blip", last: "one" }));
  view.unmount();
  const back = renderHook(() => useRemote(load, "k", 2, "failed"), { wrapper: wrapperFor(store) });
  await waitFor(() => expect(back.result.current.value).toEqual({ status: "loaded", data: "three" }));
  expect(load).toHaveBeenCalledTimes(3);
});

test("an older answer that arrives after a newer request is ignored", async () => {
  const store = new RemoteStore();
  const releases: ((value: string) => void)[] = [];
  const load = () => new Promise<string>((resolve) => releases.push(resolve));
  const view = renderHook(({ token }) => useRemote(load, "k", token, "failed"), { wrapper: wrapperFor(store), initialProps: { token: 1 } });
  view.rerender({ token: 2 });
  await act(async () => releases[1]!("new"));
  await act(async () => releases[0]!("old"));
  expect(view.result.current.value).toEqual({ status: "loaded", data: "new" });
});

test("a failure that is not an Error uses the fallback text", async () => {
  const store = new RemoteStore();
  const view = renderHook(() => useRemote(() => Promise.reject("nope"), "k", 1, "Could not load it."), { wrapper: wrapperFor(store) });
  await waitFor(() => expect(view.result.current.value).toEqual({ status: "failed", error: "Could not load it.", last: null }));
});

test("different keys never share a value, and without a provider each hook has its own store", async () => {
  const store = new RemoteStore();
  const a = renderHook(() => useRemote(async () => "a", "a", 1, "failed"), { wrapper: wrapperFor(store) });
  const b = renderHook(() => useRemote(async () => 2, "b", 1, "failed"), { wrapper: wrapperFor(store) });
  await waitFor(() => expect(b.result.current.value.status).toBe("loaded"));
  expect(a.result.current.value).toEqual({ status: "loaded", data: "a" });
  expect(b.result.current.value).toEqual({ status: "loaded", data: 2 });
  const loneLoad = vi.fn(async () => "x");
  const one = renderHook(() => useRemote(loneLoad, "k", 1, "failed"));
  const two = renderHook(() => useRemote(loneLoad, "k", 1, "failed"));
  await waitFor(() => expect(two.result.current.value.status).toBe("loaded"));
  expect(one.result.current.value.status).toBe("loaded");
  expect(loneLoad).toHaveBeenCalledTimes(2);
});
