import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../../delegation";
import type { OperationsState } from "../../operations-hooks";
import type { OpsPresets, OpsSourcePreset } from "../../operations-types";
import { NOW, operationsState, project, source } from "../../test-support/operations-fixtures";
import { SourcesTab } from "./SourcesTab";

const api = vi.hoisted(() => ({
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  createOpsEnvTemplate: vi.fn<(presetId: string, path: string) => Promise<unknown>>(),
  createOpsSource: vi.fn<(input: unknown) => Promise<unknown>>(),
  updateOpsSource: vi.fn<(id: string, input: unknown) => Promise<unknown>>(),
  archiveOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
  testOpsSource: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const workspaces = [] as WorkspaceRecord[];

const analytics: OpsSourcePreset = {
  id: "web-analytics",
  name: "Web analytics",
  description: "Page views and visitors from an analytics server.",
  kind: "mcp",
  mode: "collect",
  mcp: { serverName: "web-analytics", command: "npx", args: ["-y", "analytics-mcp"], collect: { everyHours: 12, lookbackDays: 60 }, agentAccess: "snapshots" },
  env: [
    { key: "ANALYTICS_PROPERTY", description: "The property to read.", required: true, secret: false, example: "12345" },
    { key: "ANALYTICS_TOKEN", description: "Access token.", required: true, secret: true },
    { key: "ANALYTICS_REGION", description: "Data region.", required: false, secret: false },
  ],
  steps: ["Create an access token in the analytics console.", "Create the env file below and fill in the values.", "Save, then press Test."],
  docsUrl: "https://example.com/analytics-setup",
};

const folder: OpsSourcePreset = { id: "folder", name: "Folder of files", description: "Read the files in one folder.", kind: "path", mode: "investigation", env: [], steps: ["Pick the folder."] };

const catalog = (extra: Partial<OpsPresets> = {}): OpsPresets => ({ presets: [folder, analytics], problems: [], ...extra });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue(catalog());
  api.createOpsSource.mockResolvedValue(source());
  api.createOpsEnvTemplate.mockResolvedValue({ path: "/home/me/analytics.env" });
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = async (state: OperationsState = operationsState({ sources: [source()], projects: [project()] })) => {
  render(<SourcesTab state={state} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  await waitFor(() => expect(api.fetchOpsPresets).toHaveBeenCalled());
  await act(async () => undefined);
};

const openPicker = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "New source" }));
  return within(screen.getByRole("region", { name: "Pick a preset" }));
};

test("New source starts with a card per preset, with its name, kind, mode and description", async () => {
  const user = userEvent.setup();
  await setup();
  const picker = await openPicker(user);
  const cards = picker.getAllByRole("listitem");
  expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(["Folder of files", "Web analytics"]);
  const card = within(cards[1] as HTMLElement);
  expect(card.getByText("Page views and visitors from an analytics server.")).toBeTruthy();
  expect(card.getByText("MCP server")).toBeTruthy();
  expect(card.getByText("Collect")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "New source" })).toBeNull();
});

test("picking a preset prefills the form and shows its steps, the env keys with their marks and the docs link", async () => {
  const user = userEvent.setup();
  await setup();
  const picker = await openPicker(user);
  await user.click(picker.getByRole("button", { name: "Use the Web analytics preset" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("Web analytics");
  expect((form.getByLabelText(/^Server name/) as HTMLInputElement).value).toBe("web-analytics");
  expect((form.getByLabelText("Command") as HTMLInputElement).value).toBe("npx");
  expect((form.getByLabelText("Arguments 1") as HTMLInputElement).value).toBe("-y");
  expect((form.getByLabelText("Arguments 2") as HTMLInputElement).value).toBe("analytics-mcp");
  expect((form.getByLabelText("Mode") as HTMLSelectElement).value).toBe("collect");
  expect((form.getByLabelText(/^Collect every/) as HTMLInputElement).value).toBe("12");
  expect((form.getByLabelText(/^Look back/) as HTMLInputElement).value).toBe("60");
  expect((form.getByLabelText(/^Agent access/) as HTMLSelectElement).value).toBe("snapshots");
  const guide = within(form.getByRole("region", { name: "Web analytics preset" }));
  expect(within(guide.getByRole("list", { name: "Preset steps" })).getAllByRole("listitem").map((item) => item.textContent)).toEqual(analytics.steps);
  const keys = within(guide.getByRole("list", { name: "Environment keys" })).getAllByRole("listitem");
  expect(keys).toHaveLength(3);
  const property = within(keys[0] as HTMLElement);
  expect(property.getByText("ANALYTICS_PROPERTY")).toBeTruthy();
  expect(property.getByText("Required")).toBeTruthy();
  expect(property.queryByText("Secret")).toBeNull();
  expect(property.getByText(/Example: 12345/)).toBeTruthy();
  expect(within(keys[1] as HTMLElement).getByText("Secret")).toBeTruthy();
  expect(within(keys[2] as HTMLElement).getByText("Optional")).toBeTruthy();
  expect(guide.getByRole("link", { name: "https://example.com/analytics-setup" }).getAttribute("href")).toBe("https://example.com/analytics-setup");
});

test("a saved preset source goes to the hub as a normal source payload", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click((await openPicker(user)).getByRole("button", { name: "Use the Web analytics preset" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  await user.click(form.getByRole("button", { name: "Create source" }));
  await waitFor(() => expect(api.createOpsSource).toHaveBeenCalledTimes(1));
  expect(api.createOpsSource.mock.calls[0]?.[0]).toMatchObject({
    name: "Web analytics",
    mode: "collect",
    config: { kind: "mcp", serverName: "web-analytics", command: "npx", args: ["-y", "analytics-mcp"], collect: { everyHours: 12, lookbackDays: 60 }, agentAccess: "snapshots" },
  });
});

test("a folder preset opens the folder form and has no env section", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click((await openPicker(user)).getByRole("button", { name: "Use the Folder of files preset" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  expect((form.getByLabelText("Kind") as HTMLSelectElement).value).toBe("path");
  expect(form.getByLabelText("Path")).toBeTruthy();
  const guide = within(form.getByRole("region", { name: "Folder of files preset" }));
  expect(guide.getByText("Pick the folder.")).toBeTruthy();
  expect(guide.queryByRole("list", { name: "Environment keys" })).toBeNull();
  expect(guide.queryByRole("link")).toBeNull();
});

test("Create env file template sends the path, confirms it and fills the env file of the form", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click((await openPicker(user)).getByRole("button", { name: "Use the Web analytics preset" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  const button = form.getByRole("button", { name: "Create env file template" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await user.type(form.getByLabelText("Env file location"), "  /home/me/analytics.env  ");
  await user.click(button);
  expect(api.createOpsEnvTemplate).toHaveBeenCalledWith("web-analytics", "/home/me/analytics.env");
  expect((await form.findByRole("status")).textContent).toContain("Created /home/me/analytics.env");
  expect((form.getByLabelText(/^Env file(?! location)/) as HTMLInputElement).value).toBe("/home/me/analytics.env");
});

test("a template never replaces an env file the person already typed", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click((await openPicker(user)).getByRole("button", { name: "Use the Web analytics preset" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  await user.type(form.getByLabelText(/^Env file(?! location)/), "/secrets/mine.env");
  await user.type(form.getByLabelText("Env file location"), "/home/me/analytics.env");
  await user.click(form.getByRole("button", { name: "Create env file template" }));
  await form.findByRole("status");
  expect((form.getByLabelText(/^Env file(?! location)/) as HTMLInputElement).value).toBe("/secrets/mine.env");
});

test("a refused template shows the hub message and creates nothing in the form", async () => {
  const user = userEvent.setup();
  api.createOpsEnvTemplate.mockRejectedValue(new Error("That file already exists."));
  await setup();
  await user.click((await openPicker(user)).getByRole("button", { name: "Use the Web analytics preset" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  await user.type(form.getByLabelText("Env file location"), "/home/me/analytics.env");
  await user.click(form.getByRole("button", { name: "Create env file template" }));
  expect((await form.findByRole("alert")).textContent).toBe("That file already exists.");
  expect(form.queryByRole("status")).toBeNull();
  expect((form.getByLabelText(/^Env file(?! location)/) as HTMLInputElement).value).toBe("");
});

test("Start from scratch keeps today's blank form with no preset guide", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click((await openPicker(user)).getByRole("button", { name: "Start from scratch" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("");
  expect((form.getByLabelText("Kind") as HTMLSelectElement).value).toBe("mcp");
  expect(form.queryByRole("region", { name: /preset$/ })).toBeNull();
});

test("Cancel on the picker returns to the list", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click((await openPicker(user)).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("region", { name: "Pick a preset" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Sources" })).toBeTruthy();
});

test("preset files that could not be loaded are listed, never hidden", async () => {
  const user = userEvent.setup();
  api.fetchOpsPresets.mockResolvedValue(catalog({ problems: [{ file: "/presets/broken.preset.json", reason: "Invalid JSON" }, { file: "/presets/big.preset.json", reason: "Larger than 64 KB" }] }));
  await setup();
  const picker = await openPicker(user);
  expect(picker.getByText("2 preset files could not be loaded")).toBeTruthy();
  expect(picker.getByText("Invalid JSON", { exact: false })).toBeTruthy();
  expect(picker.getByText("/presets/broken.preset.json")).toBeTruthy();
});

test("one unreadable file reads in the singular", async () => {
  const user = userEvent.setup();
  api.fetchOpsPresets.mockResolvedValue(catalog({ problems: [{ file: "/presets/broken.preset.json", reason: "Invalid JSON" }] }));
  await setup();
  expect((await openPicker(user)).getByText("1 preset file could not be loaded")).toBeTruthy();
});

test("while the presets are still loading the picker shows a loading line instead of jumping to the blank form", async () => {
  const user = userEvent.setup();
  let release: (value: OpsPresets) => void = () => undefined;
  api.fetchOpsPresets.mockReturnValue(new Promise<OpsPresets>((resolve) => (release = resolve)));
  await setup();
  const picker = await openPicker(user);
  expect(picker.getByText("Loading the presets...")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "New source" })).toBeNull();
  expect(picker.getByRole("button", { name: "Start from scratch" })).toBeTruthy();
  await act(async () => release(catalog()));
  expect(await screen.findByRole("list", { name: "Source presets" })).toBeTruthy();
  expect(screen.queryByText("Loading the presets...")).toBeNull();
});

test("the loading picker can start from scratch or be cancelled", async () => {
  const user = userEvent.setup();
  api.fetchOpsPresets.mockReturnValue(new Promise<OpsPresets>(() => undefined));
  await setup();
  const picker = await openPicker(user);
  await user.click(picker.getByRole("button", { name: "Start from scratch" }));
  expect(screen.getByRole("region", { name: "New source" })).toBeTruthy();
});

test("when every preset file failed the picker still opens and shows the problems with a way forward", async () => {
  const user = userEvent.setup();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [{ file: "/presets/broken.preset.json", reason: "Invalid JSON" }] });
  await setup();
  const picker = await openPicker(user);
  expect(picker.getByText(/No presets are available yet/)).toBeTruthy();
  expect(picker.getByText("/presets/broken.preset.json")).toBeTruthy();
  expect(picker.getByText(/Invalid JSON/)).toBeTruthy();
  await user.click(picker.getByRole("button", { name: "Start from scratch" }));
  expect(screen.getByRole("region", { name: "New source" })).toBeTruthy();
});

test("without presets, or on an older hub, New source opens the blank form straight away", async () => {
  const user = userEvent.setup();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  await setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  expect(screen.getByRole("region", { name: "New source" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Pick a preset" })).toBeNull();
});

test("a presets request that fails also falls back to the blank form", async () => {
  const user = userEvent.setup();
  api.fetchOpsPresets.mockRejectedValue(new Error("presets down"));
  await setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  expect(screen.getByRole("region", { name: "New source" })).toBeTruthy();
});

test("editing an existing source never shows the picker or a preset guide", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit source" }));
  expect(form.queryByRole("region", { name: /preset$/ })).toBeNull();
  expect(screen.queryByRole("region", { name: "Pick a preset" })).toBeNull();
});
