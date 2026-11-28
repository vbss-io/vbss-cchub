import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsImportPlan } from "../../operations-types";
import { failedOf, LOADING } from "../../operations-model";
import { NOW, operationsState, project } from "../../test-support/operations-fixtures";
import { SettingsTab } from "./SettingsTab";

const api = vi.hoisted(() => ({
  saveOpsLimits: vi.fn<(limits: unknown) => Promise<unknown>>(),
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  exportOpsPack: vi.fn<() => Promise<unknown>>(),
  importOpsPack: vi.fn<(pack: unknown, dryRun: boolean) => Promise<unknown>>(),
  createOpsProject: vi.fn<(name: string) => Promise<unknown>>(),
  updateOpsProject: vi.fn<(id: string, patch: { name: string; slug: string }) => Promise<unknown>>(),
  deleteOpsProject: vi.fn<(id: string) => Promise<unknown>>(),
}));

const clipboard = vi.hoisted(() => ({ copyText: vi.fn<(text: string) => Promise<boolean>>(async () => true) }));

vi.mock("../../operations-api", () => api);
vi.mock("../../memory-clipboard", () => clipboard);

const plan = (): OpsImportPlan => ({
  projects: { create: ["p2"], update: [], unchanged: ["p1"] },
  sources: { create: [], update: ["s1"], unchanged: [] },
  agents: { create: ["a2"], update: ["a1"], unchanged: [] },
  audiences: { create: [], update: [], unchanged: [] },
  timezone: { current: "UTC", next: "UTC", changed: false },
});

const PACK = '{"format":"cchub-operations-pack","version":1,"timezone":"UTC","projects":[],"sources":[],"agents":[],"audiences":[],"warnings":[{"x":1}]}';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.saveOpsLimits.mockResolvedValue({ paused: false, limits: { maxRunsPerDay: 5, maxTokensPerDay: 100000 } });
  api.exportOpsPack.mockResolvedValue({ format: "cchub-operations-pack", version: 1, timezone: "UTC", projects: [], sources: [], agents: [], audiences: [], warnings: [] });
  api.importOpsPack.mockResolvedValue({ dryRun: true, plan: plan() });
  api.createOpsProject.mockResolvedValue(project());
  api.updateOpsProject.mockResolvedValue(project());
  clipboard.copyText.mockClear();
  api.deleteOpsProject.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const setup = (state: OperationsState = operationsState()) => {
  render(<SettingsTab state={state} />);
  return state;
};

const section = (name: string) => within(screen.getByRole("region", { name }));

test("the global limits are prefilled and saved as numbers or null", async () => {
  const user = userEvent.setup();
  const state = setup();
  const limits = section("Global limits");
  expect((limits.getByLabelText("Runs per day") as HTMLInputElement).value).toBe("10");
  expect((limits.getByLabelText("Tokens per day") as HTMLInputElement).value).toBe("");
  await user.clear(limits.getByLabelText("Runs per day"));
  await user.type(limits.getByLabelText("Runs per day"), "5");
  await user.type(limits.getByLabelText("Tokens per day"), "100000");
  await user.click(limits.getByRole("button", { name: "Save limits" }));
  await waitFor(() => expect(api.saveOpsLimits).toHaveBeenCalledWith({ maxRunsPerDay: 5, maxTokensPerDay: 100000 }));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect((await limits.findByRole("status")).textContent).toBe("Limits saved.");
  await user.clear(limits.getByLabelText("Runs per day"));
  await user.click(limits.getByRole("button", { name: "Save limits" }));
  await waitFor(() => expect(api.saveOpsLimits).toHaveBeenLastCalledWith({ maxRunsPerDay: null, maxTokensPerDay: 100000 }));
});

test("invalid limits are refused locally and server errors are shown", async () => {
  const user = userEvent.setup();
  setup();
  const limits = section("Global limits");
  await user.clear(limits.getByLabelText("Runs per day"));
  await user.type(limits.getByLabelText("Runs per day"), "abc");
  await user.click(limits.getByRole("button", { name: "Save limits" }));
  expect(limits.getByRole("alert").textContent).toMatch(/Runs per day must be a whole number/);
  expect(api.saveOpsLimits).not.toHaveBeenCalled();
  await user.clear(limits.getByLabelText("Runs per day"));
  await user.type(limits.getByLabelText("Tokens per day"), "-4");
  await user.click(limits.getByRole("button", { name: "Save limits" }));
  expect(limits.getByRole("alert").textContent).toMatch(/Tokens per day must be a whole number/);
  await user.clear(limits.getByLabelText("Tokens per day"));
  api.saveOpsLimits.mockRejectedValueOnce(new Error("limits.maxRunsPerDay must be a positive integer or null"));
  await user.click(limits.getByRole("button", { name: "Save limits" }));
  expect((await limits.findByRole("alert")).textContent).toBe("limits.maxRunsPerDay must be a positive integer or null");
  api.saveOpsLimits.mockRejectedValueOnce("x");
  await user.click(limits.getByRole("button", { name: "Save limits" }));
  await waitFor(() => expect(limits.getByRole("alert").textContent).toBe("Could not save the limits."));
});

const limitsBox = () => section("Global limits");

test("limits while the settings load show a loading line and no fields", () => {
  setup(operationsState({ settings: LOADING }));
  expect(limitsBox().getByText("Loading the limits...")).toBeTruthy();
  expect(limitsBox().queryByLabelText("Runs per day")).toBeNull();
  expect(limitsBox().queryByRole("button", { name: "Save limits" })).toBeNull();
});

test("limits failed with nothing earlier show the error and no fields", () => {
  setup(operationsState({ settings: failedOf("settings down") }));
  expect(limitsBox().getByRole("alert").textContent).toBe("settings down");
  expect(limitsBox().queryByLabelText("Runs per day")).toBeNull();
  expect(limitsBox().queryByRole("button", { name: "Save limits" })).toBeNull();
});

test("limits failed with earlier settings keep the values under a stale banner", () => {
  setup(operationsState({ settings: failedOf("settings down", { paused: false, limits: { maxRunsPerDay: 7, maxTokensPerDay: null } }) }));
  expect(limitsBox().getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: settings down");
  expect((limitsBox().getByLabelText("Runs per day") as HTMLInputElement).value).toBe("7");
});

test("limits loaded show the values", () => {
  setup();
  expect((limitsBox().getByLabelText("Runs per day") as HTMLInputElement).value).toBe("10");
  expect(limitsBox().queryByText(/refresh failed/)).toBeNull();
});

test("an import check in flight shows a loading line and no plan buckets", async () => {
  const user = userEvent.setup();
  api.importOpsPack.mockReturnValue(new Promise(() => undefined));
  setup();
  const pack = section("Pack");
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  await user.click(pack.getByRole("button", { name: "Check import" }));
  expect(await pack.findByText("Checking the import...")).toBeTruthy();
  expect(pack.queryByText("Nothing in the pack.")).toBeNull();
  expect(pack.queryByRole("list", { name: "Import plan" })).toBeNull();
});

test("an import check that fails shows the error and no plan buckets", async () => {
  const user = userEvent.setup();
  api.importOpsPack.mockRejectedValue(new Error("pack refused"));
  setup();
  const pack = section("Pack");
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  await user.click(pack.getByRole("button", { name: "Check import" }));
  expect((await pack.findByRole("alert")).textContent).toBe("pack refused");
  expect(pack.queryByText("Nothing in the pack.")).toBeNull();
  expect(pack.queryByRole("list", { name: "Import plan" })).toBeNull();
  expect(pack.queryByText("Checking the import...")).toBeNull();
});

test("an apply that fails after a good check keeps the plan under a stale banner", async () => {
  const user = userEvent.setup();
  setup();
  const pack = section("Pack");
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  await user.click(pack.getByRole("button", { name: "Check import" }));
  await screen.findByRole("list", { name: "Import plan" });
  api.importOpsPack.mockRejectedValue(new Error("apply blip"));
  await user.click(pack.getByRole("button", { name: "Apply import" }));
  await waitFor(() => expect(pack.getByText(/refresh failed: apply blip$/)).toBeTruthy());
  expect(pack.getByRole("list", { name: "Import plan" })).toBeTruthy();
  expect(pack.getByText("Create: p2")).toBeTruthy();
});

test("a plan bucket with nothing says so only when the plan loaded", async () => {
  const user = userEvent.setup();
  setup();
  const pack = section("Pack");
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  await user.click(pack.getByRole("button", { name: "Check import" }));
  expect(await pack.findByText("Nothing in the pack.")).toBeTruthy();
});

test("export downloads the pack as a json file without the warnings and lists them", async () => {
  const user = userEvent.setup();
  const created: Blob[] = [];
  vi.stubGlobal("URL", { createObjectURL: (blob: Blob) => (created.push(blob), "blob:pack"), revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe("operations-pack.json");
    expect(this.href).toBe("blob:pack");
  });
  api.exportOpsPack.mockResolvedValue({
    format: "cchub-operations-pack",
    version: 1,
    timezone: "UTC",
    projects: [],
    sources: [],
    agents: [],
    audiences: [],
    warnings: [{ source: "s1", location: "config.env.TOKEN", reason: "looks like a secret" }],
  });
  setup();
  await user.click(section("Pack").getByRole("button", { name: "Export pack" }));
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  const saved = JSON.parse(await created[0]!.text()) as Record<string, unknown>;
  expect(saved.format).toBe("cchub-operations-pack");
  expect(saved).not.toHaveProperty("warnings");
  const warnings = within(await screen.findByRole("region", { name: "Export warnings" }));
  expect(warnings.getByText("s1: config.env.TOKEN looks like a secret")).toBeTruthy();
});

test("an export with no warnings says so and a failed export shows an error", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("URL", { createObjectURL: () => "blob:pack", revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  setup();
  await user.click(section("Pack").getByRole("button", { name: "Export pack" }));
  expect(await screen.findByText("Exported with no warnings.")).toBeTruthy();
  api.exportOpsPack.mockRejectedValueOnce(new Error("export failed"));
  await user.click(section("Pack").getByRole("button", { name: "Export pack" }));
  expect((await screen.findByRole("alert")).textContent).toBe("export failed");
  api.exportOpsPack.mockRejectedValueOnce("x");
  await user.click(section("Pack").getByRole("button", { name: "Export pack" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not export the pack."));
});

test("import checks first with a dry run, shows the plan, then applies", async () => {
  const user = userEvent.setup();
  const state = setup();
  const pack = section("Pack");
  const check = pack.getByRole("button", { name: "Check import" }) as HTMLButtonElement;
  expect(check.disabled).toBe(true);
  expect(pack.queryByRole("button", { name: "Apply import" })).toBeNull();
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  await user.click(check);
  await waitFor(() => expect(api.importOpsPack).toHaveBeenCalledTimes(1));
  const sent = api.importOpsPack.mock.calls[0] as [Record<string, unknown>, boolean];
  expect(sent[1]).toBe(true);
  expect(sent[0]).not.toHaveProperty("warnings");
  const planList = within(await screen.findByRole("list", { name: "Import plan" }));
  expect(planList.getByText("1 to create, 0 to update, 1 unchanged")).toBeTruthy();
  expect(planList.getByText("0 to create, 1 to update, 0 unchanged")).toBeTruthy();
  expect(planList.getByText("1 to create, 1 to update, 0 unchanged")).toBeTruthy();
  expect(planList.getByText("Nothing in the pack.")).toBeTruthy();
  expect(planList.getByText("Create: p2")).toBeTruthy();
  expect(planList.getByText("Update: a1")).toBeTruthy();
  expect(planList.queryByText(/^Timezone:/)).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("Nothing is changed yet");
  expect(state.reload).not.toHaveBeenCalled();
  api.importOpsPack.mockResolvedValue({ dryRun: false, plan: plan() });
  await user.click(pack.getByRole("button", { name: "Apply import" }));
  await waitFor(() => expect(api.importOpsPack).toHaveBeenCalledTimes(2));
  expect(api.importOpsPack.mock.calls[1]?.[1]).toBe(false);
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(screen.getByRole("status").textContent).toBe("Import applied.");
  expect(pack.queryByRole("button", { name: "Apply import" })).toBeNull();
});

test("a pack that changes the time zone shows the current and the new one in the plan", async () => {
  const user = userEvent.setup();
  api.importOpsPack.mockResolvedValue({ dryRun: true, plan: { ...plan(), timezone: { current: "UTC", next: "America/Sao_Paulo", changed: true } } });
  setup();
  const pack = section("Pack");
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  await user.click(pack.getByRole("button", { name: "Check import" }));
  const planList = within(await screen.findByRole("list", { name: "Import plan" }));
  expect(planList.getByText("Timezone: UTC -> America/Sao_Paulo")).toBeTruthy();
});

test("editing the pack text after a check drops the plan", async () => {
  const user = userEvent.setup();
  setup();
  const pack = section("Pack");
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  await user.click(pack.getByRole("button", { name: "Check import" }));
  await screen.findByRole("list", { name: "Import plan" });
  await user.type(pack.getByLabelText("Or paste the pack"), " ");
  expect(screen.queryByRole("list", { name: "Import plan" })).toBeNull();
  expect(pack.queryByRole("button", { name: "Apply import" })).toBeNull();
});

test("a pack can be loaded from a file", async () => {
  const user = userEvent.setup();
  setup();
  const pack = section("Pack");
  await user.upload(pack.getByLabelText("Pack file"), new File([PACK], "pack.json", { type: "application/json" }));
  await waitFor(() => expect((pack.getByLabelText("Or paste the pack") as HTMLTextAreaElement).value).toBe(PACK));
  await user.upload(pack.getByLabelText("Pack file"), []);
});

test("invalid json is refused before any request and server errors are shown", async () => {
  const user = userEvent.setup();
  setup();
  const pack = section("Pack");
  await user.click(pack.getByLabelText("Or paste the pack"));
  await user.paste("{nope");
  await user.click(pack.getByRole("button", { name: "Check import" }));
  expect(pack.getByRole("alert").textContent).toBe("That is not valid JSON.");
  expect(api.importOpsPack).not.toHaveBeenCalled();
  await user.clear(pack.getByLabelText("Or paste the pack"));
  await user.paste(PACK);
  api.importOpsPack.mockRejectedValueOnce(new Error('agent "a2" references unknown source "s9"'));
  await user.click(pack.getByRole("button", { name: "Check import" }));
  expect((await pack.findByRole("alert")).textContent).toBe('agent "a2" references unknown source "s9"');
  api.importOpsPack.mockRejectedValueOnce("x");
  await user.click(pack.getByRole("button", { name: "Check import" }));
  await waitFor(() => expect(pack.getByRole("alert").textContent).toBe("Could not import the pack."));
});

test("projects can be added, edited and deleted", async () => {
  const user = userEvent.setup();
  const state = setup();
  const projects = section("Projects");
  expect(projects.getByText("Platform")).toBeTruthy();
  const add = projects.getByRole("button", { name: "Add project" }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  await user.type(projects.getByLabelText("New project name"), "  Growth ");
  await user.click(add);
  await waitFor(() => expect(api.createOpsProject).toHaveBeenCalledWith("Growth"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect((projects.getByLabelText("New project name") as HTMLInputElement).value).toBe("");

  await user.click(projects.getByRole("button", { name: "Edit" }));
  await user.clear(projects.getByLabelText("Name of Platform"));
  await user.type(projects.getByLabelText("Name of Platform"), "Core");
  await user.click(projects.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { name: "Core", slug: "platform" }));

  await user.click(projects.getByRole("button", { name: "Delete" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(api.deleteOpsProject).not.toHaveBeenCalled();
  await user.click(projects.getByRole("button", { name: "Delete" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(api.deleteOpsProject).toHaveBeenCalledWith("p1"));
});

test("cancelling an edit restores the name and slug and an empty name cannot be saved", async () => {
  const user = userEvent.setup();
  setup();
  const projects = section("Projects");
  await user.click(projects.getByRole("button", { name: "Edit" }));
  await user.clear(projects.getByLabelText("Name of Platform"));
  expect((projects.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  await user.type(projects.getByLabelText("Name of Platform"), "Temp");
  await user.clear(projects.getByLabelText("Slug of Platform"));
  await user.type(projects.getByLabelText("Slug of Platform"), "temp");
  await user.click(projects.getByRole("button", { name: "Cancel" }));
  expect(projects.getByText("Platform")).toBeTruthy();
  await user.click(projects.getByRole("button", { name: "Edit" }));
  expect((projects.getByLabelText("Name of Platform") as HTMLInputElement).value).toBe("Platform");
  expect((projects.getByLabelText("Slug of Platform") as HTMLInputElement).value).toBe("platform");
});

test("each project shows its slug with the sources hint and a copy button", async () => {
  const user = userEvent.setup();
  setup(operationsState({ projects: [project(), project({ id: "p2", name: "Growth", slug: "growth-2" })] }));
  const projects = section("Projects");
  expect(projects.getByText("platform")).toBeTruthy();
  expect(projects.getByText("growth-2")).toBeTruthy();
  expect(projects.getAllByText(/Use in sources:/)).toHaveLength(2);
  await user.click(projects.getByRole("button", { name: "Copy slug growth-2" }));
  expect(clipboard.copyText).toHaveBeenCalledWith("growth-2");
  expect(await projects.findByRole("button", { name: "Copy slug growth-2" })).toHaveProperty("textContent", "Copied");
});

test("copy stays on Copy when the clipboard refuses", async () => {
  const user = userEvent.setup();
  clipboard.copyText.mockResolvedValueOnce(false);
  setup();
  await user.click(section("Projects").getByRole("button", { name: "Copy slug platform" }));
  expect(clipboard.copyText).toHaveBeenCalledWith("platform");
  expect(section("Projects").getByRole("button", { name: "Copy slug platform" }).textContent).toBe("Copy");
});

test("the slug is edited with the name, validated before saving and a server clash is shown inline", async () => {
  const user = userEvent.setup();
  api.updateOpsProject.mockRejectedValueOnce(new Error('slug "core" is already used by project "Core"'));
  setup();
  const projects = section("Projects");
  await user.click(projects.getByRole("button", { name: "Edit" }));
  const slug = projects.getByLabelText("Slug of Platform");
  await user.clear(slug);
  await user.type(slug, "Bad Slug");
  expect((projects.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  expect(projects.getByText(/The slug can have up to 40 lowercase letters/)).toBeTruthy();
  await user.clear(slug);
  await user.type(slug, " core ");
  await user.click(projects.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { name: "Platform", slug: "core" }));
  expect((await projects.findByRole("alert")).textContent).toBe('slug "core" is already used by project "Core"');
});

test("project errors are shown inline and an empty list says so", async () => {
  const user = userEvent.setup();
  api.createOpsProject.mockRejectedValueOnce(new Error("name is required"));
  setup();
  const projects = section("Projects");
  await user.type(projects.getByLabelText("New project name"), "X");
  await user.click(projects.getByRole("button", { name: "Add project" }));
  expect((await projects.findByRole("alert")).textContent).toBe("name is required");
  expect((projects.getByLabelText("New project name") as HTMLInputElement).value).toBe("X");
  api.createOpsProject.mockRejectedValueOnce("x");
  await user.click(projects.getByRole("button", { name: "Add project" }));
  await waitFor(() => expect(projects.getByRole("alert").textContent).toBe("Could not add the project."));
});

const projectsBox = () => section("Projects");

test("projects loaded and empty says so", () => {
  setup(operationsState({ projects: [] }));
  expect(projectsBox().getByText("No projects yet.")).toBeTruthy();
});

test("projects loading shows a loading line and no empty text", () => {
  setup(operationsState({ projects: LOADING }));
  expect(projectsBox().getByText("Loading the projects...")).toBeTruthy();
  expect(projectsBox().queryByText("No projects yet.")).toBeNull();
});

test("projects failed with nothing earlier show the error and no empty text", () => {
  setup(operationsState({ projects: failedOf("projects down") }));
  expect(projectsBox().getByRole("alert").textContent).toBe("projects down");
  expect(projectsBox().queryByText("No projects yet.")).toBeNull();
});

test("projects failed with earlier data keep the list under a stale banner", () => {
  setup(operationsState({ projects: failedOf("projects down", [project()]) }));
  expect(projectsBox().getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: projects down");
  expect(projectsBox().getByText("Platform")).toBeTruthy();
});

test("projects failed after an empty load keep the empty text under a stale banner", () => {
  setup(operationsState({ projects: failedOf("projects down", []) }));
  expect(projectsBox().getByRole("status").textContent).toContain("refresh failed: projects down");
  expect(projectsBox().getByText("No projects yet.")).toBeTruthy();
});

test("projects loaded with data list them", () => {
  setup();
  expect(projectsBox().getByText("Platform")).toBeTruthy();
});

test("pressing Enter in the new project name adds the project like the Add button", async () => {
  const user = userEvent.setup();
  const state = setup();
  const projects = section("Projects");
  await user.type(projects.getByLabelText("New project name"), " Growth {Enter}");
  await waitFor(() => expect(api.createOpsProject).toHaveBeenCalledWith("Growth"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect((projects.getByLabelText("New project name") as HTMLInputElement).value).toBe("");
});

test("Enter in an empty new project name adds nothing", async () => {
  const user = userEvent.setup();
  setup();
  const projects = section("Projects");
  await user.type(projects.getByLabelText("New project name"), "   {Enter}");
  expect(api.createOpsProject).not.toHaveBeenCalled();
});

test("Enter while the project is being added does not add it twice", async () => {
  const user = userEvent.setup();
  api.createOpsProject.mockReturnValue(new Promise(() => undefined));
  setup();
  const projects = section("Projects");
  await user.type(projects.getByLabelText("New project name"), "Growth{Enter}{Enter}");
  expect(api.createOpsProject).toHaveBeenCalledTimes(1);
});

test("Enter in the name or the slug of a project being edited saves it, another key does not", async () => {
  const user = userEvent.setup();
  setup();
  const projects = section("Projects");
  await user.click(projects.getByRole("button", { name: "Edit" }));
  await user.type(projects.getByLabelText("Name of Platform"), "{Shift}");
  expect(api.updateOpsProject).not.toHaveBeenCalled();
  await user.clear(projects.getByLabelText("Name of Platform"));
  await user.type(projects.getByLabelText("Name of Platform"), "Core{Enter}");
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenCalledWith("p1", { name: "Core", slug: "platform" }));
  expect(projects.queryByLabelText("Name of Platform")).toBeNull();
  await user.click(projects.getByRole("button", { name: "Edit" }));
  await user.clear(projects.getByLabelText("Slug of Platform"));
  await user.type(projects.getByLabelText("Slug of Platform"), "core-team{Enter}");
  await waitFor(() => expect(api.updateOpsProject).toHaveBeenLastCalledWith("p1", { name: "Core", slug: "core-team" }));
});

test("Enter in the slug does not save while the slug or the name is not valid", async () => {
  const user = userEvent.setup();
  setup();
  const projects = section("Projects");
  await user.click(projects.getByRole("button", { name: "Edit" }));
  await user.clear(projects.getByLabelText("Slug of Platform"));
  await user.type(projects.getByLabelText("Slug of Platform"), "Bad Slug{Enter}");
  expect(api.updateOpsProject).not.toHaveBeenCalled();
  expect(projects.getByLabelText("Slug of Platform")).toBeTruthy();
  await user.clear(projects.getByLabelText("Slug of Platform"));
  await user.type(projects.getByLabelText("Slug of Platform"), "platform");
  await user.clear(projects.getByLabelText("Name of Platform"));
  await user.type(projects.getByLabelText("Name of Platform"), "{Enter}");
  expect(api.updateOpsProject).not.toHaveBeenCalled();
});
