import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { loadedOf } from "../../operations-model";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { exportSummaryText, SettingsTab } from "./SettingsTab";

const api = vi.hoisted(() => ({
  saveOpsLimits: vi.fn<(limits: unknown) => Promise<unknown>>(),
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  saveOpsPresetDirs: vi.fn<(limits: unknown, dirs: string[]) => Promise<unknown>>(),
  saveOpsReportDir: vi.fn<(dir: string | null) => Promise<unknown>>(),
  exportOpsReports: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const limits = { maxRunsPerDay: null, maxTokensPerDay: null };
const VAULT = "D:/vault/fontes/report";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.saveOpsReportDir.mockResolvedValue({ paused: false, limits });
});

afterEach(() => {
  vi.useRealTimers();
});

const stateWith = (reportDir: string | null | undefined, reload = vi.fn(async () => undefined)): OperationsState =>
  operationsState({ settings: loadedOf({ paused: false, limits, presetDirs: [], ...(reportDir === undefined ? {} : { reportDir }) }), reload });

const panel = () => within(screen.getByRole("region", { name: "Report files" }));
const field = () => panel().getByLabelText("Report folder") as HTMLInputElement;
const button = (name: string) => panel().getByRole("button", { name }) as HTMLButtonElement;

test("an older hub without a report folder setting shows no such section", () => {
  render(<SettingsTab state={stateWith(undefined)} />);
  expect(screen.queryByRole("region", { name: "Report files" })).toBeNull();
});

test("with no folder both buttons start off and the hint explains the files", () => {
  render(<SettingsTab state={stateWith(null)} />);
  expect(field().value).toBe("");
  expect(button("Save report folder").disabled).toBe(true);
  expect(button("Export existing reports").disabled).toBe(true);
  expect(panel().getByText(/one folder per agent/)).toBeTruthy();
});

test("a relative folder is refused before saving", async () => {
  const user = userEvent.setup();
  render(<SettingsTab state={stateWith(null)} />);
  await user.type(field(), "fontes/report");
  expect(panel().getByText('"fontes/report" is not an absolute folder path.')).toBeTruthy();
  expect(button("Save report folder").disabled).toBe(true);
});

test("saving sends the trimmed folder and reloads", async () => {
  const user = userEvent.setup();
  const reload = vi.fn(async () => undefined);
  render(<SettingsTab state={stateWith(null, reload)} />);
  await user.type(field(), `  ${VAULT}  `);
  expect(button("Export existing reports").disabled).toBe(true);
  await user.click(button("Save report folder"));
  expect(api.saveOpsReportDir).toHaveBeenCalledWith(VAULT);
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(await panel().findByText("Report folder saved.")).toBeTruthy();
});

test("emptying the field clears the folder", async () => {
  const user = userEvent.setup();
  render(<SettingsTab state={stateWith(VAULT)} />);
  expect(field().value).toBe(VAULT);
  await user.clear(field());
  await user.click(button("Save report folder"));
  expect(api.saveOpsReportDir).toHaveBeenCalledWith(null);
  expect(await panel().findByText("Reports stay only in the hub.")).toBeTruthy();
});

test("export writes the existing reports and shows the counts", async () => {
  const user = userEvent.setup();
  api.exportOpsReports.mockResolvedValue({ dir: VAULT, written: 12, skipped: 3, failed: [{ reportId: "r1", error: "EPERM" }] });
  render(<SettingsTab state={stateWith(VAULT)} />);
  expect(button("Save report folder").disabled).toBe(true);
  await user.click(button("Export existing reports"));
  expect(api.exportOpsReports).toHaveBeenCalledTimes(1);
  expect(await panel().findByText(`Exported to ${VAULT}: 12 written, 3 already there, 1 could not be written.`)).toBeTruthy();
});

test("a failed request shows the error and a new edit clears the last status", async () => {
  const user = userEvent.setup();
  api.exportOpsReports.mockRejectedValue(new Error("set reportDir in the operations settings first"));
  render(<SettingsTab state={stateWith(VAULT)} />);
  await user.click(button("Export existing reports"));
  expect(await panel().findByText(/set reportDir/)).toBeTruthy();
  api.exportOpsReports.mockResolvedValue({ dir: VAULT, written: 0, skipped: 2, failed: [] });
  await user.click(button("Export existing reports"));
  expect(await panel().findByText(`Exported to ${VAULT}: 0 written, 2 already there.`)).toBeTruthy();
  await user.type(field(), "/more");
  expect(panel().queryByRole("status")).toBeNull();
  expect(button("Export existing reports").disabled).toBe(true);
});

test("the summary text lists failures only when there are some", () => {
  expect(exportSummaryText({ dir: "/x", written: 1, skipped: 0, failed: [] })).toBe("Exported to /x: 1 written, 0 already there.");
});
