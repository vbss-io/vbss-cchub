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

const pinOf = (name: string, label?: string, extra: Partial<OpsPinnedMetric> = {}): OpsPinnedMetric => ({ ref: refOf(name, label), label: label ?? null, matched: 1, combined: "single", note: null, metric: quiet(name), ...extra });

function open(refs: OpsKeyMetricRef[], metrics: string[] = ["alpha", "beta", "gamma"], extra: Partial<OpsProjectDetail> = {}) {
  const detail = projectDetail({
    project: { id: "p1", name: "Platform", slug: "platform", keyMetrics: refs },
    metrics: metrics.map((name) => quiet(name)),
    pinned: refs.map((ref) => ({ ...pinOf(ref.metric, ref.label), ref })),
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

test("a pin that cannot be compared with its other number says so on its row", async () => {
  const detail = { ...refOf("alpha") };
  open([detail], ["alpha"], { pinned: [pinOf("alpha", undefined, { cannotEvaluate: "cannot evaluate: no value is known for s2/budget" })] });
  await screen.findByRole("region", { name: "Pinned" });
  expect(within(pinnedList().getAllByRole("listitem")[0] as HTMLElement).getByText("cannot evaluate: no value is known for s2/budget")).toBeTruthy();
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

test("a project cannot pin more than twelve numbers and says why", async () => {
  const names = Array.from({ length: 12 }, (_, at) => `a${at + 1}`);
  open(names.map((name, at) => ({ ...refOf(name), ...(at >= 6 ? { showOnHome: false } : {}) })), ["a1", "extra"]);
  await screen.findByRole("region", { name: "Pinned" });
  const toggle = rowOf("Extra").getByRole("button", { name: "Pin as watch" }) as HTMLButtonElement;
  expect(toggle.disabled).toBe(true);
  expect(toggle.title).toBe("A project can pin at most 12 numbers. Unpin one first.");
  expect((rowOf("A1").getByRole("button", { name: "Unpin" }) as HTMLButtonElement).disabled).toBe(false);
});

test("with six pins on Home the next pin is kept as a watch and the button says so", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const names = ["a1", "a2", "a3", "a4", "a5", "a6"];
  open(names.map((name) => refOf(name)), [...names, "extra"]);
  await screen.findByRole("region", { name: "Pinned" });
  const toggle = rowOf("Extra").getByRole("button", { name: "Pin as watch" }) as HTMLButtonElement;
  expect(toggle.disabled).toBe(false);
  expect(toggle.title).toContain("kept as a watch");
  await user.click(toggle);
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { keyMetrics: [...names.map((name) => refOf(name)), { ...refOf("extra"), showOnHome: false }] }));
});

test("the Pinned section counts the pins and how many are on Home", async () => {
  open([refOf("alpha"), { ...refOf("beta"), showOnHome: false }, { ...refOf("gamma"), showOnHome: false }]);
  await screen.findByRole("region", { name: "Pinned" });
  expect(within(screen.getByRole("region", { name: "Pinned" })).getByRole("status").textContent).toBe("3 of 12 pins, 1 of 6 on Home");
});

test("pins that are not shown on Home are listed apart as Watches and can still be moved inside their list", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const refs = [refOf("alpha"), { ...refOf("beta"), showOnHome: false }, refOf("gamma"), { ...refOf("delta"), showOnHome: false }];
  open(refs, ["alpha", "beta", "gamma", "delta"]);
  await screen.findByRole("region", { name: "Pinned" });
  const watches = within(screen.getByRole("list", { name: "Watches" }));
  expect(watches.getAllByRole("listitem")).toHaveLength(2);
  expect(pinnedList().getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("heading", { name: "Watches" })).toBeTruthy();
  expect((watches.getByRole("button", { name: "Move Beta · Channel: web up" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(watches.getByRole("button", { name: "Move Delta · Channel: web up" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenLastCalledWith("p1", { keyMetrics: [refs[0], refs[3], refs[2], refs[1]] }));
});

test("no Watches heading when every pin is on Home", async () => {
  open([refOf("alpha")]);
  await screen.findByRole("region", { name: "Pinned" });
  expect(screen.queryByRole("heading", { name: "Watches" })).toBeNull();
});

test("a pin with limits shows its state as a word and a sentence, and the goal and limits as a summary", async () => {
  const refs = [{ ...refOf("alpha"), limits: { max: 1000, criticalMax: 2000 }, goal: { value: 5000, direction: "at-least" as const, by: "2026-12-31" } }];
  open(refs, ["alpha"], { pinned: [pinOf("alpha", undefined, { ref: refs[0]!, state: "warning", since: NOW - 3_600_000, limits: refs[0]!.limits })] });
  await screen.findByRole("region", { name: "Pinned" });
  const mark = pinnedList().getByRole("img", { name: /^Warning: / });
  expect(mark.textContent).toContain("Warning");
  expect(mark.getAttribute("title")).toBe(mark.getAttribute("aria-label"));
  expect(pinnedList().getByText(/^Goal: at least \$5,000\.00 by 2026-12-31/)).toBeTruthy();
});

test("an ok pin with limits says Within limits, an unknown one says Unknown and a pin with no limits shows no state", async () => {
  const limited = { ...refOf("alpha"), limits: { max: 5 } };
  open([limited, { ...refOf("beta"), limits: { max: 5 } }, refOf("gamma")], ["alpha", "beta", "gamma"], {
    pinned: [pinOf("alpha", undefined, { ref: limited, state: "ok", limits: limited.limits }), pinOf("beta", undefined, { ref: { ...refOf("beta"), limits: { max: 5 } }, state: "unknown", limits: { max: 5 } }), pinOf("gamma", undefined, { state: "ok" })],
  });
  await screen.findByRole("region", { name: "Pinned" });
  expect(pinnedList().getAllByRole("img", { name: /^Within limits/ })).toHaveLength(1);
  expect(pinnedList().getAllByRole("img", { name: /^Unknown:/ })).toHaveLength(1);
  expect(pinnedList().getAllByRole("img", { name: /limits|Unknown|Warning|Critical/ })).toHaveLength(2);
});

test("the Edit disclosure opens a form with goal, four limits and Show on Home, and closes with Cancel", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([refOf("alpha")]);
  await screen.findByRole("region", { name: "Pinned" });
  const edit = pinnedList().getByRole("button", { name: "Edit Alpha · Channel: web" });
  expect(edit.getAttribute("aria-expanded")).toBe("false");
  await user.click(edit);
  expect(edit.getAttribute("aria-expanded")).toBe("true");
  const form = within(screen.getByRole("group", { name: "Edit Alpha · Channel: web" }));
  for (const label of ["Value", "Direction", "By (optional)", "Warn below", "Warn above", "Critical below", "Critical above"]) expect(form.getByLabelText(label)).toBeTruthy();
  expect((form.getByRole("checkbox", { name: "Show on Home" }) as HTMLInputElement).checked).toBe(true);
  await user.click(form.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("group", { name: "Edit Alpha · Channel: web" })).toBeNull();
  expect(api.updateOpsProject).not.toHaveBeenCalled();
});

test("saving the edit form sends the goal and the limits with the pin and closes the form", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { reload } = open([refOf("alpha"), refOf("beta")]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(pinnedList().getByRole("button", { name: "Edit Alpha · Channel: web" }));
  const form = within(screen.getByRole("group", { name: "Edit Alpha · Channel: web" }));
  await user.type(form.getByLabelText("Value"), "5000");
  await user.selectOptions(form.getByLabelText("Direction"), "at-most");
  await user.type(form.getByLabelText("Warn above"), "1000");
  await user.type(form.getByLabelText("Critical above"), "2000");
  await user.click(form.getByRole("checkbox", { name: "Show on Home" }));
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(api.updateOpsProject).toHaveBeenCalledWith("p1", {
      keyMetrics: [{ ...refOf("alpha"), limits: { max: 1000, criticalMax: 2000 }, goal: { value: 5000, direction: "at-most" }, showOnHome: false }, refOf("beta")],
    }),
  );
  await waitFor(() => expect(reload).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByRole("group", { name: "Edit Alpha · Channel: web" })).toBeNull());
});

test("the edit form starts from what is stored and shows the validation message without saving", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const stored = { ...refOf("alpha"), limits: { min: 10, max: 20 }, goal: { value: 3, direction: "at-least" as const, by: "2026-12-31" } };
  open([stored]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(pinnedList().getByRole("button", { name: "Edit Alpha · Channel: web" }));
  const form = within(screen.getByRole("group", { name: "Edit Alpha · Channel: web" }));
  expect((form.getByLabelText("Warn below") as HTMLInputElement).value).toBe("10");
  expect((form.getByLabelText("Warn above") as HTMLInputElement).value).toBe("20");
  expect((form.getByLabelText("Value") as HTMLInputElement).value).toBe("3");
  expect((form.getByLabelText("By (optional)") as HTMLInputElement).value).toBe("2026-12-31");
  await user.clear(form.getByLabelText("Warn above"));
  await user.type(form.getByLabelText("Warn above"), "5");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByRole("alert")).toBeTruthy();
  expect(form.getByRole("alert").textContent).toBe("Warn below cannot be above warn above.");
  expect(api.updateOpsProject).not.toHaveBeenCalled();
  await user.clear(form.getByLabelText("Warn below"));
  expect(form.queryByRole("alert")).toBeNull();
});

test("turning Show on Home back on is refused while six other pins are on Home", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const names = ["a1", "a2", "a3", "a4", "a5", "a6"];
  open([...names.map((name) => refOf(name)), { ...refOf("w"), showOnHome: false }], [...names, "w"]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(within(screen.getByRole("list", { name: "Watches" })).getByRole("button", { name: "Edit W · Channel: web" }));
  const form = within(screen.getByRole("group", { name: "Edit W · Channel: web" }));
  await user.click(form.getByRole("checkbox", { name: "Show on Home" }));
  await user.click(form.getByRole("button", { name: "Save" }));
  expect((await form.findByRole("alert")).textContent).toBe("Home shows at most 6 pins. Turn another one off first.");
  expect(api.updateOpsProject).not.toHaveBeenCalled();
});

test("a failed save keeps the edit form open and shows the error", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  api.updateOpsProject.mockRejectedValue(new Error("limits are out of order"));
  open([refOf("alpha")]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(pinnedList().getByRole("button", { name: "Edit Alpha · Channel: web" }));
  const form = within(screen.getByRole("group", { name: "Edit Alpha · Channel: web" }));
  await user.type(form.getByLabelText("Warn above"), "1");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("limits are out of order")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Edit Alpha · Channel: web" })).toBeTruthy();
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

test("More rules holds the change watch and the comparison with another number, collapsed unless one is set", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([refOf("alpha")]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(pinnedList().getByRole("button", { name: "Edit Alpha · Channel: web" }));
  const form = within(screen.getByRole("group", { name: "Edit Alpha · Channel: web" }));
  const more = form.getByText("More rules").closest("details") as HTMLDetailsElement;
  expect(more.open).toBe(false);
  await user.type(form.getByLabelText("Change of at least (%)"), "20");
  await user.selectOptions(form.getByLabelText("Watch direction"), "up");
  await user.type(form.getByLabelText("Only when the previous value is at least (optional)"), "100");
  await user.selectOptions(form.getByLabelText("Compare source"), "s1");
  await user.type(form.getByLabelText("Compare number"), "budget");
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(api.updateOpsProject).toHaveBeenCalledWith("p1", {
      keyMetrics: [{ ...refOf("alpha"), watch: { changePct: 20, direction: "up", minBase: 100 }, limits: { maxMetric: { sourceId: "s1", metric: "budget" } } }],
    }),
  );
});

test("a pin that already has a rule opens More rules, and a bad watch or half a comparison blocks the save", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  open([{ ...refOf("alpha"), watch: { changePct: 10, direction: "any" } }]);
  await screen.findByRole("region", { name: "Pinned" });
  await user.click(pinnedList().getByRole("button", { name: "Edit Alpha · Channel: web" }));
  const form = within(screen.getByRole("group", { name: "Edit Alpha · Channel: web" }));
  expect((form.getByText("More rules").closest("details") as HTMLDetailsElement).open).toBe(true);
  expect((form.getByLabelText("Change of at least (%)") as HTMLInputElement).value).toBe("10");
  await user.clear(form.getByLabelText("Change of at least (%)"));
  await user.type(form.getByLabelText("Change of at least (%)"), "5000");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByText(/at most 1000/)).toBeTruthy();
  await user.clear(form.getByLabelText("Change of at least (%)"));
  await user.selectOptions(form.getByLabelText("Compare source"), "s1");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByText("Pick both the source and the number to compare with.")).toBeTruthy();
  expect(api.updateOpsProject).not.toHaveBeenCalled();
});
