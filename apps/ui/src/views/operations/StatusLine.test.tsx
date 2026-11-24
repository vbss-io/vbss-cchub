import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import { check, NOW, operationsState, pauseControls, source } from "../../test-support/operations-fixtures";
import { PausedBanner, StatusLine } from "./StatusLine";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState) => {
  const onOpenSources = vi.fn();
  render(<StatusLine state={state} onOpenSources={onOpenSources} />);
  return { onOpenSources };
};

const line = () => within(screen.getByRole("group", { name: "Status" }));

const mixed = () =>
  operationsState({
    sources: [
      source({ id: "a", state: "ready", lastCollectedAt: NOW - 2 * 3_600_000 }),
      source({ id: "b", state: "ready", lastCollectedAt: NOW - 3_600_000 }),
      source({ id: "c", state: "degraded" }),
      source({ id: "d", state: "credential-expired" }),
      source({ id: "e", state: "not-configured" }),
      source({ id: "f", state: "waiting-file" }),
      source({ id: "g", state: "paused" }),
    ],
  });

test("one line says how many sources are ready, need attention and wait, and when the last collection ran", () => {
  setup(mixed());
  expect(line().getByText("2 sources ready")).toBeTruthy();
  expect(line().getByRole("button", { name: "2 need attention" })).toBeTruthy();
  expect(line().getByRole("button", { name: "3 waiting" })).toBeTruthy();
  expect(line().getByText("Last collection 1h ago")).toBeTruthy();
});

test("need attention and waiting open the sources with that filter", async () => {
  const user = userEvent.setup();
  const { onOpenSources } = setup(mixed());
  await user.click(line().getByRole("button", { name: "2 need attention" }));
  expect(onOpenSources).toHaveBeenLastCalledWith("attention");
  await user.click(line().getByRole("button", { name: "3 waiting" }));
  expect(onOpenSources).toHaveBeenLastCalledWith("waiting");
});

test("need attention and waiting are absent when there are none, and the grammar follows the count", () => {
  setup(operationsState({ sources: [source({ id: "a", state: "ready" })] }));
  expect(line().getByText("1 source ready")).toBeTruthy();
  expect(line().queryByRole("button")).toBeNull();
  expect(line().queryByText(/Last collection/)).toBeNull();
});

test("one source needing attention reads in the singular", () => {
  setup(operationsState({ sources: [source({ state: "degraded" })] }));
  expect(line().getByRole("button", { name: "1 needs attention" })).toBeTruthy();
  expect(line().getByText("0 sources ready")).toBeTruthy();
});

test("archived sources are not counted", () => {
  setup(operationsState({ sources: [source({ id: "a", state: "ready" }), source({ id: "b", state: "degraded", archivedAt: NOW })] }));
  expect(line().getByText("1 source ready")).toBeTruthy();
  expect(line().queryByRole("button")).toBeNull();
});

test("while the sources load the line says so, and when they fail with nothing earlier it is quiet", () => {
  const loading = render(<StatusLine state={operationsState({ sources: LOADING })} onOpenSources={vi.fn()} />);
  expect(line().getByText("Loading the sources...")).toBeTruthy();
  loading.unmount();
  render(<StatusLine state={operationsState({ sources: failedOf("sources down") })} onOpenSources={vi.fn()} />);
  expect(line().getByText("Unavailable until Operations loads.")).toBeTruthy();
  expect(line().queryByText(/sources ready/)).toBeNull();
});

test("counts from a failed refresh keep showing with a stale tag", () => {
  setup(operationsState({ sources: failedOf("sources down", [source({ state: "ready" })]) }));
  expect(line().getByText("1 source ready")).toBeTruthy();
  expect(line().getByText("stale")).toBeTruthy();
});

test("fresh counts carry no stale tag", () => {
  setup(operationsState());
  expect(line().queryByText("stale")).toBeNull();
});

test("the paused banner says operations are paused and Resume resumes", async () => {
  const user = userEvent.setup();
  const pause = pauseControls({ paused: true });
  render(<PausedBanner pause={pause} />);
  expect(screen.getByRole("status").textContent).toContain("Operations are paused.");
  await user.click(screen.getByRole("button", { name: "Resume" }));
  expect(pause.resume).toHaveBeenCalledTimes(1);
});

test("the paused banner disables Resume while it works", () => {
  render(<PausedBanner pause={pauseControls({ paused: true, busy: true })} />);
  expect((screen.getByRole("button", { name: "Resume" }) as HTMLButtonElement).disabled).toBe(true);
});

test("no banner when operations are running or the state is unknown", () => {
  const running = render(<PausedBanner pause={pauseControls({ paused: false })} />);
  expect(running.container.textContent).toBe("");
  running.unmount();
  const unknown = render(<PausedBanner pause={pauseControls({ paused: null })} />);
  expect(unknown.container.textContent).toBe("");
});

test("a source that only lacks a setting counts as waiting and not as needing attention", async () => {
  const user = userEvent.setup();
  const text = "FOO_TOKEN environment variable is required";
  const setupOnly = source({ id: "s", state: "degraded", lastCheck: check({ ok: false, summary: `The MCP server did not initialize: ${text}`, problems: [text] }) });
  const broken = source({ id: "b", state: "degraded", lastCheck: check({ ok: false, summary: "Boom.", problems: ["Boom."] }) });
  const { onOpenSources } = setup(operationsState({ sources: [source({ id: "a", state: "ready" }), setupOnly, broken] }));
  expect(line().getByRole("button", { name: "1 needs attention" })).toBeTruthy();
  await user.click(line().getByRole("button", { name: "1 waiting" }));
  expect(onOpenSources).toHaveBeenLastCalledWith("waiting");
});

test("with only setup-only sources there is nothing that needs attention", () => {
  const text = "FOO_TOKEN environment variable is required";
  setup(operationsState({ sources: [source({ id: "s", state: "degraded", lastCheck: check({ ok: false, summary: text, problems: [text] }) })] }));
  expect(line().queryByRole("button", { name: /attention/ })).toBeNull();
  expect(line().getByRole("button", { name: "1 waiting" })).toBeTruthy();
});
