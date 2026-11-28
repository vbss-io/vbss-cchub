import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsKeyMetricRef, OpsOverviewMetric, OpsPinnedMetric, OpsProjectDetail } from "../../operations-types";
import { collectSource, decision, metric, NOW, operationsState, project, projectDetail, source } from "../../test-support/operations-fixtures";
import { ProjectsTab } from "./ProjectsTab";

const api = vi.hoisted(() => ({
  fetchOpsProjectDetail: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsProjectGaps: vi.fn<() => Promise<unknown>>(),
  collectOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: unknown) => Promise<unknown>>(),
  updateOpsProject: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [] });
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.updateOpsProject.mockResolvedValue(project());
});

afterEach(() => {
  vi.useRealTimers();
});

const quiet = (name: string, overrides: Partial<OpsOverviewMetric> = {}) => metric({ metric: name, sourceId: "s2", dimensions: { channel: "web" }, completeDelta: { kind: "no_change", pct: 0, abs: 0, reason: null }, ...overrides });

const refOf = (name: string, label?: string): OpsKeyMetricRef => ({ sourceId: "s2", metric: name, dimensions: { channel: "web" }, ...(label === undefined ? {} : { label }) });

const pinOf = (name: string, label?: string): OpsPinnedMetric => ({ ref: refOf(name, label), label: label ?? null, matched: 1, combined: "single", note: null, metric: quiet(name) });

function open(refs: OpsKeyMetricRef[], metrics: string[] = ["alpha", "beta", "gamma"], extra: Partial<OpsProjectDetail> = {}) {
  const detail = projectDetail({
    project: { id: "p1", name: "Platform", slug: "platform", keyMetrics: refs },
    metrics: metrics.map((name) => quiet(name)),
    pinned: refs.map((ref) => pinOf(ref.metric, ref.label)),
    ...extra,
  });
  api.fetchOpsProjectDetail.mockResolvedValue(detail);
  const reload = vi.fn(async () => undefined);
  const state = operationsState({ projects: [project()], sources: [source(), collectSource()], projectOverviews: [detail], reload });
  render(<ProjectsTab state={state} now={NOW} selectedId="p1" onSelect={vi.fn()} onOpenReport={vi.fn()} />);
  return { reload };
}

const keyNumbers = () => within(screen.getByRole("region", { name: "Key numbers" }));

const pinnedList = () => within(screen.getByRole("list", { name: "Pinned numbers" }));

const rowOf = (name: string) => within(keyNumbers().getByText(name).closest("li") as HTMLElement);

test("every metric row has a quiet Pin to Home toggle and there is no Pinned section without pins", async () => {
  open([]);
  await screen.findByRole("region", { name: "Key numbers" });
  expect(keyNumbers().getAllByRole("button", { name: "Pin to Home" })).toHaveLength(3);
  expect(screen.queryByRole("region", { name: "Pinned" })).toBeNull();
  expect(keyNumbers().getAllByRole("button", { name: "Pin to Home" })[0]!.className).toContain("act--ghost");
});

test("pinning a row saves the project with the exact series, keeping the pins already there", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { reload } = open([refOf("beta")]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(rowOf("Alpha").getByRole("button", { name: "Pin to Home" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { keyMetrics: [refOf("beta"), refOf("alpha")] }));
  await waitFor(() => expect(reload).toHaveBeenCalled());
});

test("a pinned row says Unpin, is pressed, and unpinning saves the list without it", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([refOf("alpha"), refOf("beta")]);
  const toggle = await within(await screen.findByRole("region", { name: "Key numbers" })).findAllByRole("button", { name: "Unpin" });
  expect(toggle[0]!.getAttribute("aria-pressed")).toBe("true");
  await user.click(rowOf("Beta").getByRole("button", { name: "Unpin" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { keyMetrics: [refOf("alpha")] }));
});

test("the Pinned section lists the pins in order with the label, and the figures of each", async () => {
  open([refOf("gamma", "Sign-ups"), refOf("alpha")]);
  await screen.findByRole("region", { name: "Pinned" });
  const rows = pinnedList().getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect((within(rows[0]!).getByLabelText(/Label for/) as HTMLInputElement).value).toBe("Sign-ups");
  expect((within(rows[1]!).getByLabelText(/Label for/) as HTMLInputElement).value).toBe("");
  expect((within(rows[1]!).getByLabelText(/Label for/) as HTMLInputElement).placeholder).toBe("Alpha · Channel: web");
});

test("the up and down buttons reorder the pins and the ends cannot move further", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([refOf("alpha"), refOf("beta"), refOf("gamma")]);
  await screen.findByRole("region", { name: "Pinned" });
  expect((pinnedList().getByRole("button", { name: "Move Alpha · Channel: web up" }) as HTMLButtonElement).disabled).toBe(true);
  expect((pinnedList().getByRole("button", { name: "Move Gamma · Channel: web down" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(pinnedList().getByRole("button", { name: "Move Beta · Channel: web up" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenLastCalledWith("p1", { keyMetrics: [refOf("beta"), refOf("alpha"), refOf("gamma")] }));
  await user.click(pinnedList().getByRole("button", { name: "Move Alpha · Channel: web down" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenLastCalledWith("p1", { keyMetrics: [refOf("beta"), refOf("alpha"), refOf("gamma")] }));
  await user.click(pinnedList().getByRole("button", { name: "Move Gamma · Channel: web up" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenLastCalledWith("p1", { keyMetrics: [refOf("alpha"), refOf("gamma"), refOf("beta")] }));
});

test("renaming saves the label on blur and on Enter, clears it when emptied and ignores an unchanged label", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([refOf("alpha", "Old name"), refOf("beta")]);
  await screen.findByRole("region", { name: "Pinned" });
  const first = pinnedList().getAllByLabelText(/Label for/)[0] as HTMLInputElement;
  await user.click(first);
  await user.tab();
  expect(api.updateOpsProject).not.toHaveBeenCalled();
  await user.clear(first);
  await user.type(first, "Traffic{Enter}");
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenLastCalledWith("p1", { keyMetrics: [refOf("alpha", "Traffic"), refOf("beta")] }));
  await user.clear(first);
  await user.tab();
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenLastCalledWith("p1", { keyMetrics: [refOf("alpha"), refOf("beta")] }));
  expect(first.maxLength).toBe(40);
});

test("the Unpin button of the Pinned section removes that pin", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([refOf("alpha"), refOf("beta")]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(pinnedList().getByRole("button", { name: "Unpin Alpha · Channel: web" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { keyMetrics: [refOf("beta")] }));
});

test("a project cannot pin more than six numbers and says why", async () => {
  const names = ["a1", "a2", "a3", "a4", "a5", "a6"];
  open(names.map((name) => refOf(name)), [...names, "extra"]);
  await screen.findByRole("region", { name: "Pinned" });
  const toggle = rowOf("Extra").getByRole("button", { name: "Pin to Home" }) as HTMLButtonElement;
  expect(toggle.disabled).toBe(true);
  expect(toggle.title).toBe("A project can pin at most 6 numbers. Unpin one first.");
  expect((rowOf("A1").getByRole("button", { name: "Unpin" }) as HTMLButtonElement).disabled).toBe(false);
});

test("a pin that matches nothing stays listed as unknown with its reason, so it can be unpinned", async () => {
  const missing: OpsPinnedMetric = { ...pinOf("refunds"), matched: 0, combined: "none", metric: quiet("refunds", { latest: null, previous: null, latestComplete: null, previousComplete: null, current: null, missing: { code: "no_pin_match", detail: "no series matches this pin" } }) };
  open([refOf("refunds")], ["alpha"], { pinned: [missing] });
  await screen.findByRole("region", { name: "Pinned" });
  expect(pinnedList().getByText("no series matches this pin")).toBeTruthy();
  expect(pinnedList().getByText("unknown")).toBeTruthy();
});

test("a pin that combines several series shows how", async () => {
  const summed: OpsPinnedMetric = { ...pinOf("alpha"), matched: 2, combined: "sum", note: "2 series match this pin; their values are added together" };
  open([refOf("alpha")], ["alpha"], { pinned: [summed] });
  await screen.findByRole("region", { name: "Pinned" });
  expect(pinnedList().getByText("2 series match this pin; their values are added together")).toBeTruthy();
});

test("a failed save shows the error and enables the controls again", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  api.updateOpsProject.mockRejectedValue(new Error("source is gone"));
  open([]);
  await screen.findByRole("region", { name: "Key numbers" });
  await user.click(keyNumbers().getAllByRole("button", { name: "Pin to Home" })[0]!);
  expect(await screen.findByText("source is gone")).toBeTruthy();
  await waitFor(() => expect((keyNumbers().getAllByRole("button", { name: "Pin to Home" })[0] as HTMLButtonElement).disabled).toBe(false));
});

test("shared source-level numbers can be pinned too", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([], [], { shared: [{ sourceId: "s2", sourceName: "Metrics server", metrics: [quiet("orders")] }] });
  await screen.findByRole("region", { name: "Key numbers" });
  await user.click(keyNumbers().getByRole("button", { name: "Pin to Home" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { keyMetrics: [refOf("orders")] }));
});

test("an older hub that sends no pins still shows the toggles", async () => {
  const detail = projectDetail({ metrics: [quiet("alpha")] });
  api.fetchOpsProjectDetail.mockResolvedValue(detail);
  render(<ProjectsTab state={operationsState({ projects: [project()], sources: [source(), collectSource()], projectOverviews: [detail], decisions: [decision()] })} now={NOW} selectedId="p1" onSelect={vi.fn()} onOpenReport={vi.fn()} />);
  await screen.findByRole("region", { name: "Key numbers" });
  expect(keyNumbers().getByRole("button", { name: "Pin to Home" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Pinned" })).toBeNull();
});
