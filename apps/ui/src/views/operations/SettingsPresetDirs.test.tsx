import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { loadedOf } from "../../operations-model";
import { NOW, operationsState } from "../../test-support/operations-fixtures";
import { presetDirsProblem, SettingsTab } from "./SettingsTab";

const api = vi.hoisted(() => ({
  saveOpsLimits: vi.fn<(limits: unknown) => Promise<unknown>>(),
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  saveOpsPresetDirs: vi.fn<(limits: unknown, dirs: string[]) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const limits = { maxRunsPerDay: 10, maxTokensPerDay: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.saveOpsPresetDirs.mockResolvedValue({ paused: false, limits });
});

afterEach(() => {
  vi.useRealTimers();
});

const stateWith = (presetDirs: string[] | undefined, reload = vi.fn(async () => undefined)): OperationsState =>
  operationsState({ settings: loadedOf({ paused: false, limits, ...(presetDirs === undefined ? {} : { presetDirs }) }), reload });

const panel = () => within(screen.getByRole("region", { name: "Preset folders" }));

test("an older hub whose settings have no preset folders shows no such section", () => {
  render(<SettingsTab state={stateWith(undefined)} />);
  expect(screen.queryByRole("region", { name: "Preset folders" })).toBeNull();
  expect(screen.getByRole("region", { name: "Global limits" })).toBeTruthy();
});

test("lists the folders the hub has and starts with Save off", () => {
  render(<SettingsTab state={stateWith(["/presets/team", "C:/presets/shared"])} />);
  expect((panel().getByLabelText("Folder 1") as HTMLInputElement).value).toBe("/presets/team");
  expect((panel().getByLabelText("Folder 2") as HTMLInputElement).value).toBe("C:/presets/shared");
  expect((panel().getByRole("button", { name: "Save preset folders" }) as HTMLButtonElement).disabled).toBe(true);
  expect(panel().getByText(/each one ends in .preset.json/)).toBeTruthy();
});

test("an empty list says nothing is added and adding a folder enables Save", async () => {
  const user = userEvent.setup();
  render(<SettingsTab state={stateWith([])} />);
  expect(panel().queryByLabelText("Folder 1")).toBeNull();
  await user.click(panel().getByRole("button", { name: "Add folder" }));
  await user.type(panel().getByLabelText("Folder 1"), "/presets/team");
  expect((panel().getByRole("button", { name: "Save preset folders" }) as HTMLButtonElement).disabled).toBe(false);
});

test("Save sends the cleaned, de-duplicated folders together with the current limits, then reloads", async () => {
  const user = userEvent.setup();
  const reload = vi.fn(async () => undefined);
  render(<SettingsTab state={stateWith(["/presets/team"], reload)} />);
  await user.click(panel().getByRole("button", { name: "Add folder" }));
  await user.type(panel().getByLabelText("Folder 2"), "  /presets/more  ");
  await user.click(panel().getByRole("button", { name: "Add folder" }));
  await user.type(panel().getByLabelText("Folder 3"), "/presets/team");
  await user.click(panel().getByRole("button", { name: "Add folder" }));
  await user.click(panel().getByRole("button", { name: "Save preset folders" }));
  expect(api.saveOpsPresetDirs).toHaveBeenCalledWith(limits, ["/presets/team", "/presets/more"]);
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(await panel().findByText("Preset folders saved.")).toBeTruthy();
});

test("removing a folder and saving sends the rest", async () => {
  const user = userEvent.setup();
  render(<SettingsTab state={stateWith(["/a", "/b"])} />);
  await user.click(panel().getByRole("button", { name: "Remove Folder 1" }));
  await user.click(panel().getByRole("button", { name: "Save preset folders" }));
  expect(api.saveOpsPresetDirs).toHaveBeenCalledWith(limits, ["/b"]);
});

test("a folder that is not absolute is named and blocks Save", async () => {
  const user = userEvent.setup();
  render(<SettingsTab state={stateWith([])} />);
  await user.click(panel().getByRole("button", { name: "Add folder" }));
  await user.type(panel().getByLabelText("Folder 1"), "relative/path");
  expect(panel().getByText('"relative/path" is not an absolute folder path.')).toBeTruthy();
  expect((panel().getByRole("button", { name: "Save preset folders" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a refused save shows the hub message and no saved note", async () => {
  const user = userEvent.setup();
  api.saveOpsPresetDirs.mockRejectedValue(new Error("That folder does not exist."));
  render(<SettingsTab state={stateWith([])} />);
  await user.click(panel().getByRole("button", { name: "Add folder" }));
  await user.type(panel().getByLabelText("Folder 1"), "/missing");
  await user.click(panel().getByRole("button", { name: "Save preset folders" }));
  expect((await panel().findByRole("alert")).textContent).toBe("That folder does not exist.");
  expect(panel().queryByText("Preset folders saved.")).toBeNull();
});

test("what the hub saved replaces the draft when the settings reload", () => {
  const view = render(<SettingsTab state={stateWith(["/a"])} />);
  view.rerender(<SettingsTab state={stateWith(["/a", "/b"])} />);
  expect((panel().getByLabelText("Folder 2") as HTMLInputElement).value).toBe("/b");
});

test("absolute paths are recognised on every system", () => {
  expect(presetDirsProblem(["/etc/presets", "C:/presets", "C:\\presets", "\\\\server\\share\\presets"])).toBeNull();
  expect(presetDirsProblem(["/ok", "presets"])).toBe('"presets" is not an absolute folder path.');
  expect(presetDirsProblem(["./presets"])).toMatch(/not an absolute/);
  expect(presetDirsProblem([])).toBeNull();
});

test("preset files the hub could not load are listed with the file and the reason", async () => {
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [{ file: "/presets/team/broken.preset.json", reason: "env is not a list" }] });
  render(<SettingsTab state={stateWith(["/presets/team"])} />);
  const notice = await screen.findByRole("status", { name: "Preset problems" });
  expect(within(notice).getByText("1 preset file could not be loaded")).toBeTruthy();
  expect(within(notice).getByText("/presets/team/broken.preset.json")).toBeTruthy();
  expect(within(notice).getByText(/env is not a list/)).toBeTruthy();
});

test("no problems means no notice, and a failing presets request does not break the section", async () => {
  api.fetchOpsPresets.mockRejectedValue(new Error("down"));
  render(<SettingsTab state={stateWith(["/presets/team"])} />);
  await waitFor(() => expect(api.fetchOpsPresets).toHaveBeenCalled());
  expect(screen.queryByRole("status", { name: "Preset problems" })).toBeNull();
  expect(screen.getByRole("region", { name: "Preset folders" })).toBeTruthy();
});
