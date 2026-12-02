import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../../delegation";
import { buildSourcePayload, emptySourceForm, formFromSource } from "../../operations-model";
import { collectionRun, folderSource, NOW, operationsState, project } from "../../test-support/operations-fixtures";
import { SourcesTab } from "./SourcesTab";

const api = vi.hoisted(() => ({
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  createOpsSource: vi.fn<(input: unknown) => Promise<unknown>>(),
  updateOpsSource: vi.fn<(id: string, input: unknown) => Promise<unknown>>(),
  archiveOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  testOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  collectOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsCollections: vi.fn<(id: string, limit: number) => Promise<unknown>>(),
  uploadOpsSourceFile: vi.fn<(id: string, input: unknown) => Promise<unknown>>(),
  fetchOpsTableFiles: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsTableTemplate: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const workspaces = [] as WorkspaceRecord[];

const tableSource = () => folderSource({ mode: "collect", lastCollectedAt: NOW - 3_600_000, lastCollectionStatus: "ok", config: { kind: "path", path: "C:/data", excludePaths: [], collect: { everyHours: 6, lookbackDays: 35, changeThresholdPct: 10 } } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.fetchOpsCollections.mockResolvedValue([collectionRun()]);
  api.fetchOpsTableFiles.mockResolvedValue({
    collecting: true,
    notes: [],
    files: [
      { name: "costs.metrics.csv", bytes: 400, rows: 12, rowsSkipped: 2, series: 4, skipped: null, notes: ["costs.metrics.csv: 2 rows skipped (line 3: value is not a number)"] },
      { name: "huge.metrics.csv", bytes: 9_000_000, rows: 0, rowsSkipped: 0, series: 0, skipped: "the file is 8.6 MB and at most 5 MB is allowed", notes: [] },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (sources = [tableSource()]) => render(<SourcesTab state={operationsState({ sources, projects: [project()] })} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);

test("a folder source in collect mode gets Collect now and History", () => {
  setup();
  const card = within(screen.getByText("Exports folder").closest("li") as HTMLElement);
  expect(card.getByRole("button", { name: "Collect now" })).toBeTruthy();
  expect(card.getByRole("button", { name: "History" })).toBeTruthy();
  expect(card.getByText(/every 6 h/)).toBeTruthy();
});

test("a folder source in investigation mode keeps no collect buttons and no file list", () => {
  setup([folderSource()]);
  const card = within(screen.getByText("Exports folder").closest("li") as HTMLElement);
  expect(card.queryByRole("button", { name: "Collect now" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Table files" })).toBeNull();
  expect(api.fetchOpsTableFiles).not.toHaveBeenCalled();
});

test("after a collection the card lists the detected files with rows, series, skipped rows and notes", async () => {
  setup();
  const region = within(await screen.findByRole("region", { name: "Table files" }));
  expect(await region.findByText("costs.metrics.csv")).toBeTruthy();
  expect(region.getByText("12 rows · 4 series · 2 skipped")).toBeTruthy();
  expect(region.getByText("costs.metrics.csv: 2 rows skipped (line 3: value is not a number)")).toBeTruthy();
  expect(region.getByText("Skipped: the file is 8.6 MB and at most 5 MB is allowed")).toBeTruthy();
  expect(api.fetchOpsTableFiles).toHaveBeenCalledWith("s3");
});

test("a folder that was never collected shows no file list yet", () => {
  setup([folderSource({ mode: "collect", lastCollectedAt: null })]);
  expect(screen.queryByRole("region", { name: "Table files" })).toBeNull();
});

test("an empty folder says how to add the first file", async () => {
  api.fetchOpsTableFiles.mockResolvedValue({ files: [], notes: [], collecting: true });
  setup();
  expect(await screen.findByText(/No \*\.metrics\.csv file in this folder yet/)).toBeTruthy();
});

test("the edit form explains the format in four lines and downloads the template", async () => {
  vi.useRealTimers();
  const created = vi.fn(() => "blob:template");
  const revoked = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  api.fetchOpsTableTemplate.mockResolvedValue({ fileName: "example.metrics.csv", content: "metric,value,from\n" });
  const user = userEvent.setup();
  setup();
  await user.click(within(screen.getByText("Exports folder").closest("li") as HTMLElement).getByRole("button", { name: "Edit" }));
  const help = within(screen.getByRole("group", { name: "Numbers from files" }));
  expect(help.getAllByRole("listitem")).toHaveLength(4);
  await user.click(help.getByRole("button", { name: "Download template" }));
  await waitFor(() => expect(click).toHaveBeenCalled());
  expect(api.fetchOpsTableTemplate).toHaveBeenCalled();
  expect(created).toHaveBeenCalled();
  expect(revoked).toHaveBeenCalledWith("blob:template");
  click.mockRestore();
});

test("a failed template download says so", async () => {
  vi.useRealTimers();
  api.fetchOpsTableTemplate.mockRejectedValue(new Error("offline"));
  const user = userEvent.setup();
  setup();
  await user.click(within(screen.getByText("Exports folder").closest("li") as HTMLElement).getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Download template" }));
  expect((await screen.findByRole("alert")).textContent).toBe("offline");
});

test("the form keeps the collect schedule of a folder and drops it when the mode is investigation", () => {
  const form = formFromSource(tableSource());
  expect(form.collectEveryHours).toBe("6");
  const built = buildSourcePayload(form);
  expect(typeof built === "string" ? null : built.config).toMatchObject({ kind: "path", collect: { everyHours: 6, lookbackDays: 35, changeThresholdPct: 10 } });
  const back = buildSourcePayload({ ...form, mode: "investigation" });
  expect(typeof back === "string" ? null : "collect" in back.config).toBe(false);
  const bad = buildSourcePayload({ ...form, collectEveryHours: "0" });
  expect(typeof bad).toBe("string");
});

test("a new folder form collects with the default schedule", () => {
  const built = buildSourcePayload({ ...emptySourceForm("path"), name: "Numbers", path: "C:/numbers", mode: "collect" });
  expect(typeof built === "string" ? null : built.config).toMatchObject({ kind: "path", path: "C:/numbers", collect: { everyHours: 24 } });
});
