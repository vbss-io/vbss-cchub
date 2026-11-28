import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../../delegation";
import type { OperationsState } from "../../operations-hooks";
import type { OpsSnapshotRecord } from "../../operations-types";
import { check, collectionRun, collectSource, folderSource, NOW, operationsState, source } from "../../test-support/operations-fixtures";
import { SourcesTab } from "./SourcesTab";

const api = vi.hoisted(() => ({
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  createOpsEnvTemplate: vi.fn<(presetId: string, path: string) => Promise<unknown>>(),
  testOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  collectOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsCollections: vi.fn<(id: string, limit: number) => Promise<unknown>>(),
  fetchOpsSnapshot: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const workspaces = [] as WorkspaceRecord[];

const snapshot = (overrides: Partial<OpsSnapshotRecord> = {}): OpsSnapshotRecord => ({
  id: "snap1",
  sourceId: "s2",
  collectedAt: NOW,
  periodFrom: "2026-10-01",
  periodTo: "2026-11-17",
  revision: "r1",
  series: [{ metric: "net_revenue", unit: "USD", dimensions: { channel: "web" }, points: [{ from: "2026-11-01", to: "2026-11-17", value: 1250.5, completeness: "partial" }] }],
  notes: ["Instagram returned partial data"],
  rawRef: null,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.testOpsSource.mockResolvedValue({ source: source(), check: check() });
  api.collectOpsSource.mockResolvedValue({ sourceId: "s2", status: "running" });
  api.fetchOpsCollections.mockResolvedValue([collectionRun()]);
  api.fetchOpsSnapshot.mockResolvedValue(snapshot());
});

afterEach(() => {
  vi.useRealTimers();
});

const user = () => ({ click: (element: HTMLElement) => act(async () => void fireEvent.click(element)) });

const setup = (state: OperationsState = operationsState({ sources: [source(), collectSource(), folderSource()] })) => {
  const view = render(<SourcesTab state={state} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  return { state, ...view };
};

const card = (name: string) => within(screen.getByText(name).closest("li") as HTMLElement);

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

const running = () => collectionRun({ id: "c9", finishedAt: null, status: "ok", snapshotId: null });

test("while a Test runs the card says Testing... next to the disabled buttons, and stops saying it when done", async () => {
  let finish: (value: unknown) => void = () => undefined;
  api.testOpsSource.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  setup();
  await user().click(card("Billing server").getByRole("button", { name: "Test" }));
  expect(card("Billing server").getByText("Testing...")).toBeTruthy();
  expect(card("Metrics server").queryByText("Testing...")).toBeNull();
  expect((card("Billing server").getByRole("button", { name: "Test" }) as HTMLButtonElement).disabled).toBe(true);
  expect((card("Billing server").getByRole("button", { name: "Edit" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => finish({ source: source(), check: check() }));
  expect(card("Billing server").queryByText("Testing...")).toBeNull();
  expect((card("Billing server").getByRole("button", { name: "Test" }) as HTMLButtonElement).disabled).toBe(false);
});

test("the Test result can be closed and comes back with the next Test", async () => {
  const actor = user();
  setup();
  await actor.click(card("Billing server").getByRole("button", { name: "Test" }));
  expect(screen.getByRole("region", { name: "Test result" })).toBeTruthy();
  await actor.click(screen.getByRole("button", { name: "Close test result" }));
  expect(screen.queryByRole("region", { name: "Test result" })).toBeNull();
  await actor.click(card("Billing server").getByRole("button", { name: "Test" }));
  expect(screen.getByRole("region", { name: "Test result" })).toBeTruthy();
});

test("closing one Test result leaves the result of another source open", async () => {
  const actor = user();
  setup();
  await actor.click(card("Billing server").getByRole("button", { name: "Test" }));
  await actor.click(card("Metrics server").getByRole("button", { name: "Test" }));
  expect(screen.getAllByRole("region", { name: "Test result" })).toHaveLength(2);
  await actor.click(within(screen.getAllByRole("region", { name: "Test result" })[0] as HTMLElement).getByRole("button", { name: "Close test result" }));
  expect(screen.getAllByRole("region", { name: "Test result" })).toHaveLength(1);
});

test("a Test that proved the connection says Passed", async () => {
  setup();
  await user().click(card("Billing server").getByRole("button", { name: "Test" }));
  const result = within(screen.getByRole("region", { name: "Test result" }));
  expect(result.getByText("Passed")).toBeTruthy();
  expect(result.queryByText("Started, connection not checked")).toBeNull();
});

test("a Test that only started the server says so, in a neutral tone, and never Passed", async () => {
  api.testOpsSource.mockResolvedValue({ source: source(), check: check({ ok: true, connectionChecked: false, summary: "Server answered with 3 tools" }) });
  setup();
  await user().click(card("Billing server").getByRole("button", { name: "Test" }));
  const result = within(screen.getByRole("region", { name: "Test result" }));
  expect(result.getByText("Started, connection not checked").className).toContain("tag--muted");
  expect(result.queryByText("Passed")).toBeNull();
  expect(result.getByText(/Server answered with 3 tools/)).toBeTruthy();
});

test("the card of a source whose last check only started the server says so", () => {
  setup(operationsState({ sources: [source({ lastCheck: check({ connectionChecked: false, summary: "Server answered with 3 tools" }) })] }));
  expect(card("Billing server").getByText(/Server answered with 3 tools · Started, connection not checked/)).toBeTruthy();
});

test("the card of a source whose last check proved the connection adds nothing", () => {
  setup(operationsState({ sources: [source({ lastCheck: check({ summary: "Server answered with 3 tools" }) })] }));
  expect(card("Billing server").queryByText(/connection not checked/)).toBeNull();
});

const fresh = (overrides: Parameters<typeof collectionRun>[0] = {}) => collectionRun({ id: "c9", startedAt: NOW + 1000, finishedAt: NOW + 5000, ...overrides });

test("Collect now shows Collecting... and polls every 3 seconds until the new run, not an older one, has finished, then refreshes", async () => {
  api.fetchOpsCollections
    .mockResolvedValueOnce([collectionRun()])
    .mockResolvedValueOnce([collectionRun()])
    .mockResolvedValueOnce([fresh({ finishedAt: null })])
    .mockResolvedValue([fresh()]);
  const { state } = setup();
  await user().click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  expect(card("Metrics server").getByText("Collecting...")).toBeTruthy();
  expect((card("Metrics server").getByRole("button", { name: "Collect now" }) as HTMLButtonElement).disabled).toBe(true);
  expect(state.reload).toHaveBeenCalledTimes(1);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(1);
  await tick(2999);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(api.fetchOpsCollections).toHaveBeenLastCalledWith("s2", 1);
  expect(card("Metrics server").getByText("Collecting...")).toBeTruthy();
  await tick(3000);
  expect(card("Metrics server").getByText("Collecting...")).toBeTruthy();
  expect(state.reload).toHaveBeenCalledTimes(1);
  await tick(3000);
  expect(card("Metrics server").queryByText("Collecting...")).toBeNull();
  expect(state.reload).toHaveBeenCalledTimes(2);
  expect((card("Metrics server").getByRole("button", { name: "Collect now" }) as HTMLButtonElement).disabled).toBe(false);
});

test("a queued collection with no new run yet keeps polling", async () => {
  api.collectOpsSource.mockResolvedValue({ sourceId: "s2", status: "queued" });
  setup();
  await user().click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  await tick(9000);
  expect(card("Metrics server").getByText("Collecting...")).toBeTruthy();
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(4);
});

test("a collection that never finishes stops after three minutes and says to check History", async () => {
  api.fetchOpsCollections.mockResolvedValueOnce([collectionRun()]).mockResolvedValue([fresh({ finishedAt: null })]);
  const { state } = setup();
  await user().click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  await tick(179_000);
  expect(card("Metrics server").getByText("Collecting...")).toBeTruthy();
  expect(card("Metrics server").queryByText("Still collecting, check History later")).toBeNull();
  await tick(1000);
  expect(card("Metrics server").queryByText("Collecting...")).toBeNull();
  expect(card("Metrics server").getByText("Still collecting, check History later").className).toContain("muted");
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(61);
  expect(state.reload).toHaveBeenCalledTimes(2);
});

test("when the baseline cannot be read an hour-old finished run is not the new one, a run from the click is", async () => {
  const old = collectionRun({ id: "c1", startedAt: NOW - 3_600_000, finishedAt: NOW - 3_599_000 });
  api.fetchOpsCollections.mockRejectedValueOnce(new Error("blip")).mockResolvedValueOnce([old]).mockResolvedValueOnce([old]).mockResolvedValue([fresh()]);
  setup();
  await user().click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  await tick(6000);
  expect(card("Metrics server").getByText("Collecting...")).toBeTruthy();
  await tick(3000);
  expect(card("Metrics server").queryByText("Collecting...")).toBeNull();
});

test("a collection whose baseline cannot be read still starts and a run from the click ends it", async () => {
  api.fetchOpsCollections.mockRejectedValueOnce(new Error("blip")).mockResolvedValue([fresh()]);
  setup();
  await user().click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  expect(card("Metrics server").getByText("Collecting...")).toBeTruthy();
  await tick(3000);
  expect(card("Metrics server").queryByText("Collecting...")).toBeNull();
});

test("a refused collection never starts the Collecting... state", async () => {
  api.collectOpsSource.mockRejectedValue(new Error("operations are paused"));
  setup();
  await user().click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  expect(card("Metrics server").queryByText("Collecting...")).toBeNull();
  await tick(10_000);
  expect(api.fetchOpsCollections).toHaveBeenCalledTimes(1);
});

const openHistory = async (actor: ReturnType<typeof user>) => {
  setup();
  await actor.click(card("Metrics server").getByRole("button", { name: "History" }));
  return within(screen.getByRole("region", { name: "Collection history" }));
};

test("each run with a snapshot has a View data toggle, runs without one do not", async () => {
  api.fetchOpsCollections.mockResolvedValue([collectionRun(), collectionRun({ id: "c2", status: "failed", snapshotId: null, error: "timeout", changes: null })]);
  const history = await openHistory(user());
  expect(history.getAllByRole("button", { name: "View data" })).toHaveLength(1);
});

test("View data loads the snapshot once and shows the counts, period, notes, a series table and the raw JSON", async () => {
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  expect(api.fetchOpsSnapshot).toHaveBeenCalledWith("snap1");
  const data = within(screen.getByRole("region", { name: "Collected data" }));
  expect(data.getByText(/1 series · 1 point with a value · Period Oct 1 - Nov 17/)).toBeTruthy();
  expect(data.getByText("Instagram returned partial data")).toBeTruthy();
  const table = within(data.getByRole("table", { name: "Series in this collection" }));
  expect(table.getByText("net_revenue")).toBeTruthy();
  expect(table.getByText("Channel: web")).toBeTruthy();
  expect(table.getByText("$1,250.50")).toBeTruthy();
  expect(table.getByText("Partial")).toBeTruthy();
  const raw = data.getByText("Raw JSON").closest("details") as HTMLDetailsElement;
  expect(raw.open).toBe(false);
  expect(raw.querySelector("pre")?.textContent).toBe(JSON.stringify(snapshot(), null, 2));
  expect(data.queryByText(/Truncated/)).toBeNull();
});

test("hiding and showing the data again does not load it twice", async () => {
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  expect(history.getByRole("button", { name: "View data" }).getAttribute("aria-pressed")).toBe("true");
  await actor.click(history.getByRole("button", { name: "View data" }));
  expect(screen.queryByRole("region", { name: "Collected data" })).toBeNull();
  await actor.click(history.getByRole("button", { name: "View data" }));
  expect(screen.getByRole("region", { name: "Collected data" })).toBeTruthy();
  expect(api.fetchOpsSnapshot).toHaveBeenCalledTimes(1);
});

test("two runs can show their data side by side", async () => {
  api.fetchOpsCollections.mockResolvedValue([collectionRun(), collectionRun({ id: "c2", snapshotId: "snap2" })]);
  api.fetchOpsSnapshot.mockImplementation(async (id) => snapshot({ id }));
  const actor = user();
  const history = await openHistory(actor);
  const [first, second] = history.getAllByRole("button", { name: "View data" }) as HTMLElement[];
  await actor.click(first as HTMLElement);
  await actor.click(second as HTMLElement);
  expect(screen.getAllByRole("region", { name: "Collected data" })).toHaveLength(2);
  expect(api.fetchOpsSnapshot.mock.calls.map((call) => call[0])).toEqual(["snap1", "snap2"]);
});

test("a long series list shows the first 50 and says how many more are only in the raw JSON", async () => {
  const series = Array.from({ length: 53 }, (_, index) => ({ metric: `metric_${index}`, unit: "", dimensions: {}, points: [{ from: "2026-11-01", to: "2026-11-01", value: index, completeness: "complete" as const }] }));
  api.fetchOpsSnapshot.mockResolvedValue(snapshot({ series, notes: [] }));
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  const data = within(screen.getByRole("region", { name: "Collected data" }));
  expect(data.getAllByRole("row")).toHaveLength(51);
  expect(data.getByText("3 more series are in the raw JSON.")).toBeTruthy();
});

test("a snapshot with no series and no period shows only the counts and the raw JSON", async () => {
  api.fetchOpsSnapshot.mockResolvedValue(snapshot({ series: [], notes: [], periodFrom: null, periodTo: null }));
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  const data = within(screen.getByRole("region", { name: "Collected data" }));
  expect(data.getByText(/0 series · 0 points with a value · Period unknown/)).toBeTruthy();
  expect(data.queryByRole("table")).toBeNull();
  expect(data.getByText("Raw JSON")).toBeTruthy();
});

test("a snapshot bigger than 200 KB is cut at 200,000 characters in the raw JSON with a note", async () => {
  api.fetchOpsSnapshot.mockResolvedValue(snapshot({ notes: ["y".repeat(250_000)] }));
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  const data = within(screen.getByRole("region", { name: "Collected data" }));
  expect(data.getByText("Truncated at 200,000 characters.")).toBeTruthy();
  expect((data.getByText("Raw JSON").closest("details")?.querySelector("pre")?.textContent ?? "").length).toBe(200_000);
});

test("the summary and the raw JSON are computed once per record and only while visible", async () => {
  const record = snapshot();
  let finish: (value: unknown) => void = () => undefined;
  api.fetchOpsSnapshot.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const stringify = vi.spyOn(JSON, "stringify");
  const computed = () => stringify.mock.calls.filter((call) => call[0] === record).length;
  try {
    const actor = user();
    const history = await openHistory(actor);
    await actor.click(history.getByRole("button", { name: "View data" }));
    await actor.click(history.getByRole("button", { name: "View data" }));
    await act(async () => finish(record));
    expect(computed()).toBe(0);
    await actor.click(history.getByRole("button", { name: "View data" }));
    expect(computed()).toBe(1);
    await actor.click(history.getByRole("button", { name: "View data" }));
    await actor.click(history.getByRole("button", { name: "View data" }));
    expect(computed()).toBe(1);
    expect(screen.getByRole("region", { name: "Collected data" })).toBeTruthy();
  } finally {
    stringify.mockRestore();
  }
});

test("a long list of notes shows the first 50 and counts the rest", async () => {
  api.fetchOpsSnapshot.mockResolvedValue(snapshot({ notes: Array.from({ length: 53 }, (_, index) => `note ${index}`) }));
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  const data = within(screen.getByRole("region", { name: "Collected data" }));
  expect(data.getByText("note 49")).toBeTruthy();
  expect(data.queryByText("note 50")).toBeNull();
  expect(data.getByText("3 more notes are in the raw JSON.")).toBeTruthy();
});

test("a snapshot that cannot be loaded says so", async () => {
  api.fetchOpsSnapshot.mockRejectedValue(new Error("snapshot not found"));
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  expect(within(screen.getByRole("region", { name: "Collected data" })).getByRole("alert").textContent).toBe("snapshot not found");
});

test("while the snapshot loads the region says so", async () => {
  api.fetchOpsSnapshot.mockReturnValue(new Promise(() => undefined));
  const actor = user();
  const history = await openHistory(actor);
  await actor.click(history.getByRole("button", { name: "View data" }));
  expect(screen.getByText("Loading the collected data...")).toBeTruthy();
});

const failedSource = () => collectSource({ state: "ready", lastCollectionStatus: "failed" });

test("the failure reason stays on the card while a new collection is running and updates when a run finishes", async () => {
  api.fetchOpsCollections.mockResolvedValue([collectionRun({ status: "failed", error: "Request timed out after 30000ms" })]);
  const first = operationsState({ sources: [failedSource()], version: 1 });
  const view = setup(first);
  await act(async () => undefined);
  expect(card("Metrics server").getByText("Timed out")).toBeTruthy();
  api.fetchOpsCollections.mockResolvedValue([running()]);
  view.rerender(<SourcesTab state={{ ...first, version: 2 }} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  await act(async () => undefined);
  expect(card("Metrics server").getByText("Timed out")).toBeTruthy();
  expect(card("Metrics server").getByText("Stale")).toBeTruthy();
  api.fetchOpsCollections.mockResolvedValue([collectionRun({ status: "failed", error: "Request failed with status 500" })]);
  view.rerender(<SourcesTab state={{ ...first, version: 3 }} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  await act(async () => undefined);
  expect(card("Metrics server").queryByText("Timed out")).toBeNull();
  expect(card("Metrics server").getByText("Service error (500)")).toBeTruthy();
});

test("a collection that is running when the card first shows has no reason to keep yet", async () => {
  api.fetchOpsCollections.mockResolvedValue([running()]);
  setup(operationsState({ sources: [failedSource()] }));
  await act(async () => undefined);
  expect(card("Metrics server").getByText("Stale")).toBeTruthy();
  expect(card("Metrics server").queryByText("Timed out")).toBeNull();
});

test("when the last collection cannot be loaded the card still shows Stale without a reason", async () => {
  api.fetchOpsCollections.mockRejectedValue(new Error("hub down"));
  setup(operationsState({ sources: [failedSource()] }));
  await act(async () => undefined);
  expect(card("Metrics server").getByText("Stale")).toBeTruthy();
  expect(card("Metrics server").queryByText(/hub down/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
