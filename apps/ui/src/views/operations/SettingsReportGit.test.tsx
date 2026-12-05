import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { loadedOf } from "../../operations-model";
import type { OpsReportGit } from "../../operations-types";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { SettingsTab } from "./SettingsTab";

const api = vi.hoisted(() => ({
  saveOpsLimits: vi.fn<(limits: unknown) => Promise<unknown>>(),
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  saveOpsPresetDirs: vi.fn<(limits: unknown, dirs: string[]) => Promise<unknown>>(),
  saveOpsReportDir: vi.fn<(dir: string | null) => Promise<unknown>>(),
  saveOpsReportGit: vi.fn<(change: Partial<OpsReportGit>) => Promise<unknown>>(),
  exportOpsReports: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const limits = { maxRunsPerDay: null, maxTokensPerDay: null };
const VAULT = "D:/vault/fontes/report";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.saveOpsReportGit.mockResolvedValue({ paused: false, limits });
});

afterEach(() => {
  vi.useRealTimers();
});

const stateWith = (reportDir: string | null, reportGit: OpsReportGit | undefined, reload = vi.fn(async () => undefined)): OperationsState =>
  operationsState({ settings: loadedOf({ paused: false, limits, presetDirs: [], reportDir, ...(reportGit === undefined ? {} : { reportGit }) }), reload });

const panel = () => within(screen.getByRole("region", { name: "Report files" }));
const commit = () => panel().getByRole("checkbox", { name: "Commit each report to git" }) as HTMLInputElement;
const push = () => panel().getByRole("checkbox", { name: "Push after committing" }) as HTMLInputElement;

test("an older hub without the git setting shows no git controls", () => {
  render(<SettingsTab state={stateWith(VAULT, undefined)} />);
  expect(panel().queryByRole("checkbox", { name: "Commit each report to git" })).toBeNull();
});

test("with no report folder both git options are off and disabled and the hint asks for a folder", () => {
  render(<SettingsTab state={stateWith(null, { commit: false, push: false })} />);
  expect(commit().checked).toBe(false);
  expect(commit().disabled).toBe(true);
  expect(push().disabled).toBe(true);
  expect(panel().getByText("Set a report folder first. It must be inside a git repository.")).toBeTruthy();
});

test("with a folder, push stays disabled until commit is on, and the hint says only the report is committed", () => {
  render(<SettingsTab state={stateWith(VAULT, { commit: false, push: false })} />);
  expect(commit().disabled).toBe(false);
  expect(push().disabled).toBe(true);
  expect(panel().getByText(/with only that report file, plus the day's daily note for agents that opt in/)).toBeTruthy();
});

test("turning commit on saves just that and reloads", async () => {
  const user = userEvent.setup();
  const reload = vi.fn(async () => undefined);
  render(<SettingsTab state={stateWith(VAULT, { commit: false, push: false }, reload)} />);
  await user.click(commit());
  expect(api.saveOpsReportGit).toHaveBeenCalledWith({ commit: true });
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(await panel().findByText("Git setting saved.")).toBeTruthy();
});

test("with commit on, push can be switched and saves on its own", async () => {
  const user = userEvent.setup();
  render(<SettingsTab state={stateWith(VAULT, { commit: true, push: false })} />);
  expect(commit().checked).toBe(true);
  expect(push().disabled).toBe(false);
  await user.click(push());
  expect(api.saveOpsReportGit).toHaveBeenCalledWith({ push: true });
});

test("turning commit off also turns push off so the saved pair stays consistent", async () => {
  const user = userEvent.setup();
  render(<SettingsTab state={stateWith(VAULT, { commit: true, push: true })} />);
  expect(push().checked).toBe(true);
  await user.click(commit());
  expect(api.saveOpsReportGit).toHaveBeenCalledWith({ commit: false, push: false });
});

test("a refused save shows the hub message", async () => {
  const user = userEvent.setup();
  api.saveOpsReportGit.mockRejectedValue(new Error("reportGit.commit must be true or false"));
  render(<SettingsTab state={stateWith(VAULT, { commit: false, push: false })} />);
  await user.click(commit());
  expect((await panel().findByRole("alert")).textContent).toBe("reportGit.commit must be true or false");
});
