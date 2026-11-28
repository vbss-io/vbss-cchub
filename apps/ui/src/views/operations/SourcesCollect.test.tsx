import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../../delegation";
import type { OperationsState } from "../../operations-hooks";
import { UPLOAD_MAX_BYTES } from "../../operations-upload";
import { HubRequestError } from "../../hub-request";
import { check, collectionRun, collectSource, folderSource, NOW, operationsState, project, source } from "../../test-support/operations-fixtures";
import { SourcesTab } from "./SourcesTab";

const api = vi.hoisted(() => ({
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  createOpsEnvTemplate: vi.fn<(presetId: string, path: string) => Promise<unknown>>(),
  createOpsSource: vi.fn<(input: unknown) => Promise<unknown>>(),
  updateOpsSource: vi.fn<(id: string, input: unknown) => Promise<unknown>>(),
  archiveOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  testOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  collectOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsCollections: vi.fn<(id: string, limit: number) => Promise<unknown>>(),
  uploadOpsSourceFile: vi.fn<(id: string, input: unknown) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const workspaces = [] as WorkspaceRecord[];

const uploaded = (overrides: { fileName?: string; size?: number; replaced?: boolean; source?: unknown; check?: unknown } = {}) => ({
  file: { fileName: overrides.fileName ?? "data.csv", size: overrides.size ?? 8, replaced: overrides.replaced ?? false },
  source: overrides.source ?? folderSource(),
  check: overrides.check ?? check(),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.updateOpsSource.mockResolvedValue(source());
  api.collectOpsSource.mockResolvedValue({ sourceId: "s2", status: "running" });
  api.fetchOpsCollections.mockResolvedValue([collectionRun()]);
  api.uploadOpsSourceFile.mockResolvedValue(uploaded());
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState = operationsState({ sources: [collectSource(), folderSource(), source()], projects: [project()] })) => {
  render(<SourcesTab state={state} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  return state;
};

const card = (name: string) => within(screen.getByText(name).closest("li") as HTMLElement);

test("only collect mcp sources get Collect now and History, only folders get Upload file", () => {
  setup();
  expect(card("Metrics server").getByRole("button", { name: "Collect now" })).toBeTruthy();
  expect(card("Metrics server").getByRole("button", { name: "History" })).toBeTruthy();
  expect(card("Metrics server").queryByRole("button", { name: "Upload file" })).toBeNull();
  expect(card("Exports folder").getByRole("button", { name: "Upload file" })).toBeTruthy();
  expect(card("Exports folder").queryByRole("button", { name: "Collect now" })).toBeNull();
  expect(card("Billing server").queryByRole("button", { name: "Collect now" })).toBeNull();
  expect(card("Billing server").queryByRole("button", { name: "Upload file" })).toBeNull();
});

test("a collect source shows when it was collected, the result and its interval", () => {
  setup();
  expect(card("Metrics server").getByText(/Collected 2h ago · New data · every 12 h/)).toBeTruthy();
});

test("a collect source never collected says so", () => {
  setup(operationsState({ sources: [collectSource({ lastCollectedAt: null, lastCollectionStatus: null })] }));
  expect(screen.getByText(/Never collected/)).toBeTruthy();
});

test("Collect now starts the collection, says so and reloads", async () => {
  const user = userEvent.setup();
  const state = setup();
  await user.click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  expect(api.collectOpsSource).toHaveBeenCalledWith("s2");
  expect(await screen.findByText("Collection of Metrics server started.")).toBeTruthy();
  expect(state.reload).toHaveBeenCalled();
});

test("Collect now says when the collection is queued", async () => {
  const user = userEvent.setup();
  api.collectOpsSource.mockResolvedValue({ sourceId: "s2", status: "queued" });
  setup();
  await user.click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  expect(await screen.findByText("Collection of Metrics server is queued behind another one.")).toBeTruthy();
});

test("a refused collection shows the server message", async () => {
  const user = userEvent.setup();
  api.collectOpsSource.mockRejectedValue(new Error("operations are paused"));
  setup();
  await user.click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  expect((await screen.findByRole("alert")).textContent).toBe("operations are paused");
});

test("a collection failure without text falls back to a friendly message", async () => {
  const user = userEvent.setup();
  api.collectOpsSource.mockRejectedValue("nope");
  setup();
  await user.click(card("Metrics server").getByRole("button", { name: "Collect now" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not start the collection.");
});

test("the history lists runs with status, duration, a summary and the changes with units", async () => {
  const user = userEvent.setup();
  api.fetchOpsCollections.mockResolvedValue([
    collectionRun(),
    collectionRun({ id: "c2", status: "failed", error: "timeout after 120 s", changes: null, durationMs: null }),
    collectionRun({ id: "c3", status: "unchanged", changes: { newPoints: 0, removedPoints: 0, changedValues: 0, total: 0, items: [], truncated: false } }),
  ]);
  setup();
  await user.click(card("Metrics server").getByRole("button", { name: "History" }));
  const history = within(await screen.findByRole("region", { name: "Collection history" }));
  expect(api.fetchOpsCollections).toHaveBeenCalledWith("s2", 20);
  expect(history.getByText("New data")).toBeTruthy();
  expect(history.getByText("1 new, 1 changed")).toBeTruthy();
  expect(history.getByText("Failed")).toBeTruthy();
  expect(history.getByText("timeout after 120 s")).toBeTruthy();
  expect(history.getByText("No change")).toBeTruthy();
  expect(history.getByText("No changes")).toBeTruthy();
  expect(history.getByText("New: Net revenue - Channel: web, 2026-11-01 to 2026-11-17, unknown to $1,250.50")).toBeTruthy();
  expect(history.getByText("Changed: Visits, 2026-10-01 to 2026-10-31, 100 to 120 (+20%)")).toBeTruthy();
  await user.click(card("Metrics server").getByRole("button", { name: "History" }));
  expect(screen.queryByRole("region", { name: "Collection history" })).toBeNull();
});

test("the history truncates long change lists", async () => {
  const user = userEvent.setup();
  const item = collectionRun().changes?.items[0];
  if (item === undefined) throw new Error("fixture");
  api.fetchOpsCollections.mockResolvedValue([collectionRun({ changes: { newPoints: 7, removedPoints: 0, changedValues: 0, total: 7, truncated: false, items: Array.from({ length: 7 }, () => item) } })]);
  setup();
  await user.click(card("Metrics server").getByRole("button", { name: "History" }));
  const history = within(await screen.findByRole("region", { name: "Collection history" }));
  expect(history.getAllByText(/^New: Net revenue/)).toHaveLength(5);
  expect(history.getByText("and more changes")).toBeTruthy();
});

test("an empty history explains how to start", async () => {
  const user = userEvent.setup();
  api.fetchOpsCollections.mockResolvedValue([]);
  setup();
  await user.click(card("Metrics server").getByRole("button", { name: "History" }));
  expect(await screen.findByText(/No collections yet/)).toBeTruthy();
});

test("a history that cannot load shows the error", async () => {
  const user = userEvent.setup();
  api.fetchOpsCollections.mockRejectedValueOnce(new Error("hub down")).mockRejectedValueOnce("nope");
  const view = render(<SourcesTab state={operationsState({ sources: [collectSource()] })} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "History" }));
  expect((await screen.findByRole("alert")).textContent).toBe("hub down");
  view.rerender(<SourcesTab state={operationsState({ sources: [collectSource()], version: 2 })} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not load the collection history."));
});

test("a history still loading shows a loading line and no empty text", async () => {
  const user = userEvent.setup();
  api.fetchOpsCollections.mockReturnValue(new Promise(() => undefined));
  setup(operationsState({ sources: [collectSource()] }));
  await user.click(screen.getByRole("button", { name: "History" }));
  expect(screen.getByText("Loading the history...")).toBeTruthy();
  expect(screen.queryByText(/No collections yet/)).toBeNull();
});

test("a history that failed after a good load keeps the runs under a stale banner", async () => {
  const user = userEvent.setup();
  const state = operationsState({ sources: [collectSource()] });
  const view = render(<SourcesTab state={state} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "History" }));
  await screen.findByText("1 new, 1 changed");
  api.fetchOpsCollections.mockRejectedValue(new Error("blip"));
  view.rerender(<SourcesTab state={{ ...state, version: 2 }} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^Showing data from Today \d\d:\d\d; refresh failed: blip$/));
  expect(screen.getByText("1 new, 1 changed")).toBeTruthy();
  expect(screen.queryByText(/No collections yet/)).toBeNull();
});

test("the source form shows the collect settings only in collect mode and sends them", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: [collectSource()] }));
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit source" }));
  expect((form.getByLabelText(/^Collect every/) as HTMLInputElement).value).toBe("12");
  expect((form.getByLabelText(/^Look back/) as HTMLInputElement).value).toBe("60");
  expect((form.getByLabelText(/^Change threshold/) as HTMLInputElement).value).toBe("5");
  await user.clear(form.getByLabelText(/^Collect every/));
  await user.type(form.getByLabelText(/^Collect every/), "6");
  await user.click(form.getByRole("button", { name: "Save source" }));
  await waitFor(() => expect(api.updateOpsSource).toHaveBeenCalledTimes(1));
  expect(api.updateOpsSource.mock.calls[0]?.[1]).toMatchObject({ mode: "collect", config: { collect: { everyHours: 6, lookbackDays: 60, changeThresholdPct: 5 } } });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.selectOptions(within(screen.getByRole("region", { name: "Edit source" })).getByLabelText("Mode"), "investigation");
  expect(screen.queryByLabelText(/^Collect every/)).toBeNull();
});

test("a snapshots-only source shows a chip that other sources do not", () => {
  const payments = collectSource({ id: "s9", name: "Payments server", config: { ...collectSource().config, agentAccess: "snapshots" } as never });
  setup(operationsState({ sources: [payments, collectSource(), folderSource()] }));
  expect(card("Payments server").getByText("Snapshots only")).toBeTruthy();
  expect(card("Metrics server").queryByText("Snapshots only")).toBeNull();
  expect(card("Exports folder").queryByText("Snapshots only")).toBeNull();
});

test("the agent access select shows in collect mode, keeps unknown fields and sends snapshots only", async () => {
  const user = userEvent.setup();
  const loaded = collectSource({ config: { ...collectSource().config, futureField: { keep: true } } as never });
  setup(operationsState({ sources: [loaded] }));
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit source" }));
  const select = form.getByLabelText(/^Agent access/) as HTMLSelectElement;
  expect(select.value).toBe("tools");
  expect([...select.options].map((option) => option.textContent)).toEqual(["Tools and snapshots", "Snapshots only (recommended for personal or payment data)"]);
  await user.selectOptions(select, "snapshots");
  await user.click(form.getByRole("button", { name: "Save source" }));
  await waitFor(() => expect(api.updateOpsSource).toHaveBeenCalledTimes(1));
  expect(api.updateOpsSource.mock.calls[0]?.[1]).toMatchObject({ mode: "collect", config: { agentAccess: "snapshots", futureField: { keep: true }, collect: { everyHours: 12 } } });
});

test("a snapshots-only source cannot leave collect mode until its access is changed", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: [collectSource({ config: { ...collectSource().config, agentAccess: "snapshots" } as never })] }));
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit source" }));
  expect((form.getByLabelText(/^Agent access/) as HTMLSelectElement).value).toBe("snapshots");
  const mode = form.getByLabelText("Mode") as HTMLSelectElement;
  const investigation = [...mode.options].find((option) => option.value === "investigation");
  expect(investigation?.disabled).toBe(true);
  expect(form.getByText("Set agent access to tools and snapshots before leaving collect mode.")).toBeTruthy();
  await user.selectOptions(form.getByLabelText(/^Agent access/), "tools");
  expect(investigation?.disabled).toBe(false);
  expect(form.queryByText("Set agent access to tools and snapshots before leaving collect mode.")).toBeNull();
  await user.selectOptions(mode, "investigation");
  expect(form.queryByLabelText(/^Agent access/)).toBeNull();
  await user.click(form.getByRole("button", { name: "Save source" }));
  await waitFor(() => expect(api.updateOpsSource).toHaveBeenCalledTimes(1));
  const sent = api.updateOpsSource.mock.calls[0]?.[1] as { mode: string; config: Record<string, unknown> };
  expect(sent.mode).toBe("investigation");
  expect("agentAccess" in sent.config).toBe(false);
});

test("changing the kind of a new source resets a snapshots-only choice", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: [] }));
  await user.click(screen.getByRole("button", { name: "New source" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  await user.selectOptions(form.getByLabelText("Mode"), "collect");
  await user.selectOptions(form.getByLabelText(/^Agent access/), "snapshots");
  await user.selectOptions(form.getByLabelText("Kind"), "path");
  const mode = form.getByLabelText("Mode") as HTMLSelectElement;
  expect([...mode.options].every((option) => !option.disabled)).toBe(true);
  expect(form.queryByText("Set agent access to tools and snapshots before leaving collect mode.")).toBeNull();
});

test("an invalid collect setting blocks saving and says why", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: [collectSource()] }));
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit source" }));
  await user.clear(form.getByLabelText(/^Collect every/));
  await user.type(form.getByLabelText(/^Collect every/), "500");
  expect(form.getByText("Collect every (hours) must be a number from 1 to 168.")).toBeTruthy();
  expect((form.getByRole("button", { name: "Save source" }) as HTMLButtonElement).disabled).toBe(true);
});

const openUpload = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(card("Exports folder").getByRole("button", { name: "Upload file" }));
  return within(screen.getByRole("group", { name: "Upload a file to Exports folder" }));
};

const pick = (box: HTMLElement, file: File) => fireEvent.change(box, { target: { files: [file] } });

test("uploading reads the file in the browser and sends it as base64", async () => {
  const user = userEvent.setup();
  const state = setup();
  const upload = await openUpload(user);
  expect((upload.getByRole("button", { name: "Send file" }) as HTMLButtonElement).disabled).toBe(true);
  pick(upload.getByLabelText("File for Exports folder"), new File(["a,b\n1,2\n"], "data.csv", { type: "text/csv" }));
  await user.click(upload.getByRole("button", { name: "Send file" }));
  await waitFor(() => expect(api.uploadOpsSourceFile).toHaveBeenCalledTimes(1));
  expect(api.uploadOpsSourceFile).toHaveBeenCalledWith("s3", { fileName: "data.csv", contentBase64: "YSxiCjEsMgo=" });
  expect(await screen.findByText("Uploaded data.csv (8 B).")).toBeTruthy();
  expect(state.reload).toHaveBeenCalled();
  expect((upload.getByRole("button", { name: "Send file" }) as HTMLButtonElement).disabled).toBe(true);
});

test("the upload confirmation comes from the server answer and the returned check is shown", async () => {
  const user = userEvent.setup();
  api.uploadOpsSourceFile.mockResolvedValueOnce(uploaded({ fileName: "data.csv", size: 2048, replaced: true, check: check({ summary: "Folder holds 4 files" }) }));
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["a,b\n1,2\n"], "data.csv", { type: "text/csv" }));
  await user.click(upload.getByRole("button", { name: "Send file" }));
  expect(await screen.findByText("Replaced data.csv (2.0 KB).")).toBeTruthy();
  expect(screen.queryByText(/^Uploaded/)).toBeNull();
  const result = within(await screen.findByRole("region", { name: "Test result" }));
  expect(result.getByText(/Folder holds 4 files/)).toBeTruthy();
});

test("the source state comes from the returned source until the list catches up", async () => {
  const user = userEvent.setup();
  const stale = folderSource({ state: "waiting-file", updatedAt: NOW - 1000 });
  api.uploadOpsSourceFile.mockResolvedValueOnce(uploaded({ source: folderSource({ state: "ready", updatedAt: NOW }) }));
  setup(operationsState({ sources: [stale], projects: [project()] }));
  expect(card("Exports folder").getByText("Waiting for files")).toBeTruthy();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["x"], "data.csv"));
  await user.click(upload.getByRole("button", { name: "Send file" }));
  await waitFor(() => expect(card("Exports folder").getByText("Ready")).toBeTruthy());
});

test("a 413 from the hub says the file is too large for the hub upload limit", async () => {
  const user = userEvent.setup();
  api.uploadOpsSourceFile.mockRejectedValueOnce(new HubRequestError("the file is larger than 2 MB", 413, null));
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["x"], "data.csv"));
  await user.click(upload.getByRole("button", { name: "Send file" }));
  expect((await screen.findByRole("alert")).textContent).toBe("That file is too large for the hub upload limit.");
});

test.each([
  ["CON.csv", /reserved/],
  ["lpt3.txt", /reserved/],
  ["CONIN$.txt", /reserved/],
  ["report..csv", /two dots/],
  ["report.csv.", /end with a dot/],
  ["report .csv ", /end with a dot or a space/],
  ["REPORT~1.csv", /tilde/],
  ["a:b.csv", /cannot contain folders/],
  [".csv", /Only csv/],
])("the file name %s is refused before anything is sent", async (name, message) => {
  const user = userEvent.setup();
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["x"], name));
  expect((await screen.findByRole("alert")).textContent).toMatch(message);
  expect((upload.getByRole("button", { name: "Send file" }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.uploadOpsSourceFile).not.toHaveBeenCalled();
});

test("replace is sent only when asked for", async () => {
  const user = userEvent.setup();
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["x"], "data.json"));
  await user.click(upload.getByRole("checkbox", { name: "Replace a file with the same name" }));
  await user.click(upload.getByRole("button", { name: "Send file" }));
  await waitFor(() => expect(api.uploadOpsSourceFile).toHaveBeenCalledTimes(1));
  expect(api.uploadOpsSourceFile).toHaveBeenCalledWith("s3", { fileName: "data.json", contentBase64: "eA==", replace: true });
});

test("a file with a wrong extension is refused before anything is sent", async () => {
  const user = userEvent.setup();
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["x"], "run.exe"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/Only csv, json/);
  expect((upload.getByRole("button", { name: "Send file" }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.uploadOpsSourceFile).not.toHaveBeenCalled();
});

test("a file over 10 MB is refused client-side", async () => {
  const user = userEvent.setup();
  setup();
  const upload = await openUpload(user);
  const big = new File(["x"], "big.csv");
  Object.defineProperty(big, "size", { value: UPLOAD_MAX_BYTES + 1 });
  pick(upload.getByLabelText("File for Exports folder"), big);
  expect((await screen.findByRole("alert")).textContent).toBe("That file is larger than 10 MB.");
  expect(api.uploadOpsSourceFile).not.toHaveBeenCalled();
});

test("an empty file is refused", async () => {
  const user = userEvent.setup();
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File([], "empty.csv"));
  expect((await screen.findByRole("alert")).textContent).toBe("That file is empty.");
});

test("clearing the selection clears the problem", async () => {
  const user = userEvent.setup();
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["x"], "run.exe"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.change(upload.getByLabelText("File for Exports folder"), { target: { files: [] } });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an upload the server refuses shows its message and keeps the file", async () => {
  const user = userEvent.setup();
  api.uploadOpsSourceFile.mockRejectedValueOnce(new Error("data.csv already exists")).mockRejectedValueOnce("nope");
  setup();
  const upload = await openUpload(user);
  pick(upload.getByLabelText("File for Exports folder"), new File(["x"], "data.csv"));
  await user.click(upload.getByRole("button", { name: "Send file" }));
  expect((await screen.findByRole("alert")).textContent).toBe("data.csv already exists");
  await user.click(upload.getByRole("button", { name: "Send file" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not upload the file."));
});

test("a file that cannot be read shows the error", async () => {
  const user = userEvent.setup();
  const original = FileReader.prototype.readAsDataURL;
  FileReader.prototype.readAsDataURL = function failing(this: FileReader) {
    queueMicrotask(() => this.onerror?.(new ProgressEvent("error") as ProgressEvent<FileReader>));
  };
  try {
    setup();
    const upload = await openUpload(user);
    pick(upload.getByLabelText("File for Exports folder"), new File(["x"], "data.csv"));
    await user.click(upload.getByRole("button", { name: "Send file" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not read that file.");
    expect(api.uploadOpsSourceFile).not.toHaveBeenCalled();
  } finally {
    FileReader.prototype.readAsDataURL = original;
  }
});

test("the upload panel toggles", async () => {
  const user = userEvent.setup();
  setup();
  await openUpload(user);
  await user.click(card("Exports folder").getByRole("button", { name: "Upload file" }));
  expect(screen.queryByRole("group", { name: "Upload a file to Exports folder" })).toBeNull();
});

const failedSource = (overrides: Parameters<typeof collectSource>[0] = {}) => collectSource({ state: "ready", lastCollectionStatus: "failed", ...overrides });

test("a ready source whose last collection failed shows Stale and the short reason of the last error", async () => {
  api.fetchOpsCollections.mockResolvedValue([collectionRun({ status: "failed", error: "Request timed out after 30000ms at fetch (node:internal)" })]);
  setup(operationsState({ sources: [failedSource()] }));
  expect(await card("Metrics server").findByText("Timed out")).toBeTruthy();
  expect(card("Metrics server").getByText("Stale")).toBeTruthy();
  expect(api.fetchOpsCollections).toHaveBeenCalledWith("s2", 1);
});

test("a failed last collection with no recorded error shows Stale alone", async () => {
  api.fetchOpsCollections.mockResolvedValue([collectionRun({ status: "failed", error: null })]);
  setup(operationsState({ sources: [failedSource()] }));
  await waitFor(() => expect(api.fetchOpsCollections).toHaveBeenCalled());
  expect(card("Metrics server").getByText("Stale")).toBeTruthy();
  expect(card("Metrics server").queryByText("Timed out")).toBeNull();
});

test("a source whose last collection worked shows no Stale and loads no failure", () => {
  setup(operationsState({ sources: [collectSource()] }));
  expect(card("Metrics server").queryByText("Stale")).toBeNull();
  expect(api.fetchOpsCollections).not.toHaveBeenCalled();
});
