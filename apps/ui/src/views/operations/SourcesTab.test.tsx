import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../../delegation";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import { check, collectSource, NOW, operationsState, project, source } from "../../test-support/operations-fixtures";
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

const workspaces = [
  { name: "main", file: "main.code-workspace", contextPath: null, repos: [], error: null },
  { name: "other", file: "other.code-workspace", contextPath: null, repos: [], error: null },
] as WorkspaceRecord[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.createOpsSource.mockResolvedValue(source());
  api.updateOpsSource.mockResolvedValue(source());
  api.archiveOpsSource.mockResolvedValue(source());
  api.testOpsSource.mockResolvedValue({ source: source(), check: check() });
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState = operationsState()) => {
  render(<SourcesTab state={state} workspaces={workspaces} filter={null} onShowAll={vi.fn()} />);
  return state;
};

test("lists sources with kind, projects, state, last check time and summary", () => {
  setup(
    operationsState({
      sources: [
        source({ lastCheck: check({ summary: "Server answered with 3 tools" }) }),
        source({ id: "s2", name: "Docs", kind: "path", config: { kind: "path", path: "/data", excludePaths: [] }, projects: [], state: "waiting-file", lastCheckAt: null, mode: "collect" }),
      ],
    }),
  );
  expect(screen.getByText("Billing server")).toBeTruthy();
  expect(screen.getByText("MCP server")).toBeTruthy();
  expect(screen.getByText("Folder")).toBeTruthy();
  expect(screen.getByText("Ready")).toBeTruthy();
  expect(screen.getByText("Waiting for files")).toBeTruthy();
  expect(screen.getByText(/Investigation · Platform/)).toBeTruthy();
  expect(screen.getByText(/Checked 10m ago · Server answered with 3 tools/)).toBeTruthy();
  expect(screen.getByText("Never checked")).toBeTruthy();
});

test("sources loaded and empty explains what a source is", () => {
  setup(operationsState({ sources: [] }));
  expect(screen.getByText(/No sources yet/)).toBeTruthy();
});

test("sources loading shows a loading line and no empty text", () => {
  setup(operationsState({ sources: LOADING }));
  expect(screen.getByText("Loading the sources...")).toBeTruthy();
  expect(screen.queryByText(/No sources yet/)).toBeNull();
});

test("sources failed with nothing earlier shows the error and no empty text", () => {
  setup(operationsState({ sources: failedOf("sources down") }));
  expect(screen.getByRole("alert").textContent).toBe("sources down");
  expect(screen.queryByText(/No sources yet/)).toBeNull();
  expect(screen.queryByText("Loading the sources...")).toBeNull();
});

test("sources failed with earlier data keeps the cards under a stale banner", () => {
  setup(operationsState({ sources: failedOf("sources down", [source()]) }));
  expect(screen.getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: sources down");
  expect(screen.getByText("Billing server")).toBeTruthy();
});

test("sources failed after an empty load keeps the empty text under a stale banner", () => {
  setup(operationsState({ sources: failedOf("sources down", []) }));
  expect(screen.getByRole("status").textContent).toContain("refresh failed: sources down");
  expect(screen.getByText(/No sources yet/)).toBeTruthy();
});

test("the source form says the projects are loading or failed, not that none exist", async () => {
  const user = userEvent.setup();
  setup(operationsState({ projects: LOADING }));
  await user.click(screen.getByRole("button", { name: "New source" }));
  expect(screen.getByText("Loading the projects...")).toBeTruthy();
  expect(screen.queryByText(/No projects yet/)).toBeNull();
});

test("the source form shows a stale banner when the projects behind its picker are stale", async () => {
  const user = userEvent.setup();
  setup(operationsState({ projects: failedOf("projects down", [project()]) }));
  await user.click(screen.getByRole("button", { name: "New source" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  expect(form.getByRole("status").textContent).toBe("Showing the projects from Today 11:00; refresh failed: projects down");
  expect(form.getByRole("checkbox", { name: "Platform" })).toBeTruthy();
});

test("the source form has no stale banner when the projects are fresh", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  expect(within(screen.getByRole("region", { name: "New source" })).queryByRole("status")).toBeNull();
});

test("creating an mcp source sends serverName, command, args, env and mode", async () => {
  const user = userEvent.setup();
  const state = setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  const form = within(screen.getByRole("region", { name: "New source" }));
  expect(form.getByText("Secrets go in the env file, never in the fields above.")).toBeTruthy();
  expect(form.getByText("Only values that are not secret. Secrets go in the env file.")).toBeTruthy();
  await user.type(form.getByLabelText("Name"), "Metrics");
  await user.type(form.getByLabelText(/^Server name/), "metrics");
  await user.type(form.getByLabelText("Command"), "npx");
  await user.click(form.getByRole("button", { name: "Add argument" }));
  await user.type(form.getByLabelText("Arguments 1"), "-y");
  await user.click(form.getByRole("button", { name: "Add variable" }));
  await user.type(form.getByLabelText("Variable name 1"), "REGION");
  await user.type(form.getByLabelText("Variable value 1"), "east");
  await user.type(form.getByLabelText(/^Env file/), "C:/secrets/metrics.env");
  await user.selectOptions(form.getByLabelText("Mode"), "collect");
  await user.click(form.getByRole("checkbox", { name: "Platform" }));
  await user.click(form.getByRole("button", { name: "Create source" }));
  await waitFor(() => expect(api.createOpsSource).toHaveBeenCalledTimes(1));
  expect(api.createOpsSource).toHaveBeenCalledWith({
    name: "Metrics",
    projects: ["p1"],
    mode: "collect",
    config: { kind: "mcp", serverName: "metrics", command: "npx", args: ["-y"], env: { REGION: "east" }, envFile: "C:/secrets/metrics.env", collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } },
  });
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(screen.queryByRole("region", { name: "New source" })).toBeNull();
});

test("removing an argument or variable drops its row", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  await user.click(screen.getByRole("button", { name: "Add argument" }));
  await user.click(screen.getByRole("button", { name: "Add variable" }));
  await user.click(screen.getByRole("button", { name: "Remove Arguments 1" }));
  await user.click(screen.getByRole("button", { name: "Remove variable 1" }));
  expect(screen.queryByLabelText("Arguments 1")).toBeNull();
  expect(screen.queryByLabelText("Variable name 1")).toBeNull();
});

test("the form blocks an invalid mcp source and says why", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  const create = screen.getByRole("button", { name: "Create source" }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  expect(screen.getByText("Give the source a name.")).toBeTruthy();
  await user.type(screen.getByLabelText("Name"), "X");
  expect(screen.getByText(/lowercase letters, numbers and dashes, and starts/)).toBeTruthy();
  await user.type(screen.getByLabelText(/^Server name/), "x");
  expect(screen.getByText(/command that starts the server/)).toBeTruthy();
  await user.type(screen.getByLabelText("Command"), "run");
  expect(create.disabled).toBe(false);
});

test("creating a path source sends the path and excluded paths", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  await user.selectOptions(screen.getByLabelText("Kind"), "path");
  await user.type(screen.getByLabelText("Name"), "Reports folder");
  await user.type(screen.getByLabelText("Path"), "C:/data/reports");
  await user.click(screen.getByRole("button", { name: "Add exclusion" }));
  expect(screen.getByText("Start with / to match from the source root.")).toBeTruthy();
  await user.type(screen.getByLabelText("Excluded paths 1"), "C:/data/reports/tmp");
  await user.click(screen.getByRole("button", { name: "Create source" }));
  await waitFor(() =>
    expect(api.createOpsSource).toHaveBeenCalledWith({
      name: "Reports folder",
      projects: [],
      mode: "investigation",
      config: { kind: "path", path: "C:/data/reports", excludePaths: ["C:/data/reports/tmp"] },
    }),
  );
});

test("creating a workspace source offers the hub workspaces and server names", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  await user.selectOptions(screen.getByLabelText("Kind"), "workspace");
  await user.type(screen.getByLabelText("Name"), "Main workspace");
  const select = screen.getByLabelText("Workspace") as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toEqual(["Pick a workspace", "main", "other"]);
  await user.selectOptions(select, "other");
  await user.click(screen.getByRole("button", { name: "Add server" }));
  await user.type(screen.getByLabelText("MCP server names 1"), "analytics");
  await user.click(screen.getByRole("button", { name: "Add exclusion" }));
  expect(screen.getByText("Start with / to match from the source root.")).toBeTruthy();
  await user.type(screen.getByLabelText("Excluded paths 1"), "dist");
  await user.click(screen.getByRole("button", { name: "Create source" }));
  await waitFor(() =>
    expect(api.createOpsSource).toHaveBeenCalledWith({
      name: "Main workspace",
      projects: [],
      mode: "investigation",
      config: { kind: "workspace", workspace: "other", mcpServers: ["analytics"], excludePaths: ["dist"] },
    }),
  );
});

test("shows the server 400 error inline and keeps the form open", async () => {
  const user = userEvent.setup();
  api.createOpsSource.mockRejectedValueOnce(new Error("config.env.TOKEN looks like a secret: keep it empty and put the value in envFile"));
  setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  await user.type(screen.getByLabelText("Name"), "X");
  await user.type(screen.getByLabelText(/^Server name/), "x");
  await user.type(screen.getByLabelText("Command"), "run");
  await user.click(screen.getByRole("button", { name: "Create source" }));
  expect((await screen.findByRole("alert")).textContent).toContain("looks like a secret");
  expect(screen.getByRole("region", { name: "New source" })).toBeTruthy();
  api.createOpsSource.mockRejectedValueOnce("x");
  await user.click(screen.getByRole("button", { name: "Create source" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not save the source."));
});

test("editing keeps the kind fixed, prefilled and saves through update", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit source" }));
  expect((form.getByLabelText("Kind") as HTMLSelectElement).disabled).toBe(true);
  expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("Billing server");
  expect((form.getByLabelText(/^Server name/) as HTMLInputElement).value).toBe("billing");
  expect((form.getByLabelText("Variable name 1") as HTMLInputElement).value).toBe("REGION");
  await user.clear(form.getByLabelText("Name"));
  await user.type(form.getByLabelText("Name"), "Billing v2");
  await user.click(form.getByRole("button", { name: "Save source" }));
  await waitFor(() => expect(api.updateOpsSource).toHaveBeenCalledTimes(1));
  expect(api.updateOpsSource.mock.calls[0]?.[0]).toBe("s1");
  expect(api.updateOpsSource.mock.calls[0]?.[1]).toMatchObject({ name: "Billing v2", config: { kind: "mcp", serverName: "billing", env: { REGION: "east" } } });
});

test("editing a workspace source whose workspace vanished keeps it selectable", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: [source({ kind: "workspace", config: { kind: "workspace", workspace: "gone", mcpServers: [], excludePaths: [] } })] }));
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const select = screen.getByLabelText("Workspace") as HTMLSelectElement;
  expect(select.value).toBe("gone");
  expect([...select.options].map((option) => option.textContent)).toEqual(["main", "other", "gone"]);
});

const manyProblems = (count: number) => Array.from({ length: count }, (_, index) => `Problem ${index + 1}`);

const reasonsRegion = () => screen.getByRole("region", { name: "Why it needs attention" });

const rawItems = (region: HTMLElement) => Array.from(region.querySelectorAll("details li")).map((item) => item.textContent);

test("a source whose last check failed shows one short message and keeps the summary and every problem behind Details", () => {
  const health = { ok: false, checkedAt: "2026-11-18T12:00:00Z", credential: { state: "valid" as const, expiresAt: null }, coverage: { from: null, to: null }, latestDataAt: null, details: {}, problems: ["Token expired", "Shared problem"] };
  setup(operationsState({ sources: [source({ state: "degraded", lastCheck: check({ ok: false, summary: "The source reported problems (2)", problems: ["Shared problem", "Missing tool"], health }) })] }));
  const region = reasonsRegion();
  expect(region.querySelector("p")?.textContent).toBe("Unexpected error");
  const details = region.querySelector("details");
  expect(details?.open).toBe(false);
  expect(rawItems(region)).toEqual(["The source reported problems (2)", "Shared problem", "Missing tool", "Token expired"]);
  expect(screen.getByText(/Checked 10m ago/).textContent).not.toContain("The source reported problems");
});

test("the same text reported twice is listed once behind Details", () => {
  const text = "The MCP server did not initialize: MCP server exited (code 1)";
  setup(operationsState({ sources: [source({ state: "degraded", lastCheck: check({ ok: false, summary: text, problems: [text, "MCP server exited (code 1)"] }) })] }));
  expect(rawItems(reasonsRegion())).toEqual([text]);
});

test("every problem is kept behind Details without a cap", () => {
  setup(operationsState({ sources: [source({ state: "degraded", lastCheck: check({ ok: false, summary: "Many problems", problems: manyProblems(8) }) })] }));
  expect(rawItems(reasonsRegion())).toHaveLength(9);
  expect(reasonsRegion().querySelector("p")?.textContent).toBe("Unexpected error");
});

test("a failed check with no problems shows its summary, and passing, unchecked or missing checks show no reasons", () => {
  setup(
    operationsState({
      sources: [
        source({ id: "s1", name: "Bare", state: "not-configured", lastCheck: check({ ok: false, summary: "Not configured yet", problems: [] }) }),
        source({ id: "s2", name: "Fine", lastCheck: check({ summary: "Server answered with 3 tools" }) }),
        source({ id: "s3", name: "Fresh", state: "not-configured", lastCheck: null, lastCheckAt: null }),
      ],
    }),
  );
  const regions = screen.getAllByRole("region", { name: "Why it needs attention" });
  expect(regions).toHaveLength(1);
  expect(within(regions[0] as HTMLElement).getByText("Unexpected error", { selector: "p" })).toBeTruthy();
  expect(rawItems(regions[0] as HTMLElement)).toEqual(["Not configured yet"]);
  expect(screen.getByText(/Server answered with 3 tools/)).toBeTruthy();
  expect(screen.getByText("Never checked")).toBeTruthy();
});

const setupText = (name: string) =>
  `The MCP server did not initialize: MCP server exited (code 1): file:///C:/x/${name}/src/config.js:9 throw new Error("${name.toUpperCase()}_TOKEN environment variable is required"); ^ Error: ${name.toUpperCase()}_TOKEN environment variable is required at loadConfig (file:///C:/x/${name}/src/config.js:9:1) Node.js v24.22.1`;

test("a source that only lacks a setting reads Needs setup, with the variable named and the raw text behind Details", () => {
  setup(operationsState({ sources: [collectSource({ state: "degraded", lastCollectionStatus: "failed", lastCheck: check({ ok: false, summary: setupText("stripe"), problems: [setupText("stripe")] }) })] }));
  expect(screen.getByText("Needs setup")).toBeTruthy();
  expect(screen.queryByText("Needs attention")).toBeNull();
  const region = screen.getByRole("region", { name: "What the source needs" });
  expect(region.querySelector("p")?.textContent).toBe("Needs setup: STRIPE_TOKEN");
  expect(region.querySelector("details")?.open).toBe(false);
  expect(rawItems(region)).toEqual([setupText("stripe")]);
  expect(screen.getByText("Not collecting until set up")).toBeTruthy();
  expect(screen.queryByText(/Failed/)).toBeNull();
  expect(screen.queryByText(/every 12 h/)).toBeNull();
});

test("a real failure keeps Needs attention and the collection line", () => {
  setup(operationsState({ sources: [collectSource({ state: "degraded", lastCollectionStatus: "failed", lastCheck: check({ ok: false, summary: "Request failed with status 500.", problems: ["Request failed with status 500."] }) })] }));
  expect(screen.getByText("Needs attention")).toBeTruthy();
  expect(screen.getByText(/Failed · every 12 h/)).toBeTruthy();
  expect(screen.queryByText("Not collecting until set up")).toBeNull();
});

test("the Needs attention filter hides a setup-only source and the Waiting filter shows it", () => {
  const sources = [
    collectSource({ id: "s2", name: "Needs a key", state: "degraded", lastCheck: check({ ok: false, summary: setupText("vercel"), problems: [setupText("vercel")] }) }),
    collectSource({ id: "s4", name: "Really broken", state: "degraded", lastCheck: check({ ok: false, summary: "Boom.", problems: ["Boom."] }) }),
  ];
  const view = render(<SourcesTab state={operationsState({ sources })} workspaces={workspaces} filter="attention" onShowAll={vi.fn()} />);
  expect(screen.queryByText("Needs a key")).toBeNull();
  expect(screen.getByText("Really broken")).toBeTruthy();
  view.rerender(<SourcesTab state={operationsState({ sources })} workspaces={workspaces} filter="waiting" onShowAll={vi.fn()} />);
  expect(screen.getByText("Needs a key")).toBeTruthy();
  expect(screen.queryByText("Really broken")).toBeNull();
});

test("after Test the fresh result replaces the earlier reasons, with the raw text behind Details", async () => {
  const user = userEvent.setup();
  api.testOpsSource.mockResolvedValue({ source: source({ state: "degraded" }), check: check({ ok: false, summary: "Still failing", problems: manyProblems(6) }) });
  setup(operationsState({ sources: [source({ state: "degraded", lastCheck: check({ ok: false, summary: "Old failure", problems: ["Old problem"] }) })] }));
  expect(reasonsRegion().querySelector("p")?.textContent).toBe("Unexpected error");
  await user.click(screen.getByRole("button", { name: "Test" }));
  const result = within(await screen.findByRole("region", { name: "Test result" }));
  expect(result.getByText("Unexpected error", { selector: "p" })).toBeTruthy();
  expect(result.queryByText("+1 more")).toBeNull();
  expect(Array.from(screen.getByRole("region", { name: "Test result" }).querySelectorAll("details li")).map((item) => item.textContent)).toEqual(["Still failing", ...manyProblems(6)]);
  expect(screen.queryByText("Old problem")).toBeNull();
  expect(screen.queryByRole("region", { name: "Why it needs attention" })).toBeNull();
});

test("cancel leaves the form", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New source" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "New source" })).toBeTruthy();
});

test("Test shows the summary, problems, tools and health details", async () => {
  const user = userEvent.setup();
  api.testOpsSource.mockResolvedValue({
    source: source(),
    check: check({
      ok: false,
      summary: "Missing one tool",
      problems: ["source_health is not available"],
      health: {
        ok: false,
        checkedAt: "2026-11-18T12:00:00Z",
        credential: { state: "expired", expiresAt: "2026-11-01" },
        coverage: { from: null, to: null },
        latestDataAt: null,
        details: { rows: 120, region: "east", stale: false, note: null },
        problems: ["Token expired"],
      },
    }),
  });
  const state = setup();
  await user.click(screen.getByRole("button", { name: "Test" }));
  const result = within(await screen.findByRole("region", { name: "Test result" }));
  expect(api.testOpsSource).toHaveBeenCalledWith("s1");
  expect(result.getByText("Failed")).toBeTruthy();
  expect(result.getByText("Unexpected error", { selector: "p" })).toBeTruthy();
  expect(result.getByText("Missing one tool", { selector: "li" })).toBeTruthy();
  expect(result.getByText("source_health is not available", { selector: "li" })).toBeTruthy();
  expect(result.getByText("list_costs")).toBeTruthy();
  expect(result.getByText("Sign-in expired")).toBeTruthy();
  expect(result.getByText("120")).toBeTruthy();
  expect(result.getByText("east")).toBeTruthy();
  expect(result.getByText("false")).toBeTruthy();
  expect(result.getByText("Token expired")).toBeTruthy();
  expect(result.getByText("- to -")).toBeTruthy();
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
});

test("a passing test with no tools or health is still shown", async () => {
  const user = userEvent.setup();
  api.testOpsSource.mockResolvedValue({ source: source(), check: check({ tools: [], health: null }) });
  setup();
  await user.click(screen.getByRole("button", { name: "Test" }));
  const result = within(await screen.findByRole("region", { name: "Test result" }));
  expect(result.getByText("Passed")).toBeTruthy();
  expect(result.getByText("No tools reported.")).toBeTruthy();
  expect(result.queryByText("Health")).toBeNull();
});

test("a failing test request shows an error", async () => {
  const user = userEvent.setup();
  api.testOpsSource.mockRejectedValueOnce(new Error("source not found"));
  setup();
  await user.click(screen.getByRole("button", { name: "Test" }));
  expect((await screen.findByRole("alert")).textContent).toBe("source not found");
  api.testOpsSource.mockRejectedValueOnce("x");
  await user.click(screen.getByRole("button", { name: "Test" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not test the source."));
});

test("archiving asks for confirmation and reports failures", async () => {
  const user = userEvent.setup();
  const state = setup();
  await user.click(screen.getByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(api.archiveOpsSource).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
  await waitFor(() => expect(api.archiveOpsSource).toHaveBeenCalledWith("s1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  api.archiveOpsSource.mockRejectedValueOnce(new Error("in use"));
  await user.click(screen.getByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
  expect((await screen.findByRole("alert")).textContent).toBe("in use");
  api.archiveOpsSource.mockRejectedValueOnce("x");
  await user.click(screen.getByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not archive the source."));
});

test("a source naming its project by slug or id in any case shows the project name in the list", () => {
  setup(
    operationsState({
      projects: [project({ id: "p1", name: "Platform", slug: "plat-form" }), project({ id: "P2", name: "Growth", slug: "growth" })],
      sources: [source({ id: "s1", name: "By slug", projects: ["  Plat-Form "] }), source({ id: "s2", name: "By id", projects: ["p2"] }), source({ id: "s3", name: "Unknown", projects: ["nope"] })],
    }),
  );
  expect(screen.getByText(/Investigation · Platform$/)).toBeTruthy();
  expect(screen.getByText(/Investigation · Growth$/)).toBeTruthy();
  expect(screen.getByText(/Investigation · nope$/)).toBeTruthy();
});

test("the source form shows the chip of a project referenced by slug as selected, once, and saves ids after a toggle", async () => {
  const user = userEvent.setup();
  setup(
    operationsState({
      projects: [project({ id: "p1", name: "Platform", slug: "plat-form" }), project({ id: "p2", name: "Growth", slug: "growth" })],
      sources: [source({ projects: ["plat-form", "P1", "ghost"] })],
    }),
  );
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit source" }));
  expect((form.getByRole("checkbox", { name: "Platform" }) as HTMLInputElement).checked).toBe(true);
  expect((form.getByRole("checkbox", { name: "Growth" }) as HTMLInputElement).checked).toBe(false);
  expect(form.getAllByRole("checkbox", { name: "Platform" })).toHaveLength(1);
  await user.click(form.getByRole("checkbox", { name: "Growth" }));
  await user.click(form.getByRole("button", { name: /Save/ }));
  await waitFor(() => expect(api.updateOpsSource).toHaveBeenCalledTimes(1));
  expect((api.updateOpsSource.mock.calls[0]?.[1] as { projects: string[] }).projects).toEqual(["p1", "ghost", "p2"]);
});

test("projects that no longer exist show their id", () => {
  setup(operationsState({ projects: [project({ id: "zzz", name: "Zed" })] }));
  expect(screen.getByText(/Investigation · p1/)).toBeTruthy();
});

const filterSetup = (filter: "attention" | "waiting" | null) => {
  const onShowAll = vi.fn();
  const state = operationsState({
    sources: [
      source({ id: "s1", name: "Ready one", state: "ready" }),
      source({ id: "s2", name: "Flaky one", state: "degraded" }),
      source({ id: "s3", name: "Unset one", state: "not-configured" }),
    ],
  });
  render(<SourcesTab state={state} workspaces={workspaces} filter={filter} onShowAll={onShowAll} />);
  return { onShowAll };
};

test("without a filter every source shows and there is no Show all", () => {
  filterSetup(null);
  expect(screen.getByText("Ready one")).toBeTruthy();
  expect(screen.getByText("Flaky one")).toBeTruthy();
  expect(screen.getByText("Unset one")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
});

test("the attention filter shows only the sources that need attention and Show all clears it", async () => {
  const user = userEvent.setup();
  const { onShowAll } = filterSetup("attention");
  expect(screen.getByText("Showing the sources that need attention.")).toBeTruthy();
  expect(screen.getByText("Flaky one")).toBeTruthy();
  expect(screen.queryByText("Ready one")).toBeNull();
  expect(screen.queryByText("Unset one")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show all" }));
  expect(onShowAll).toHaveBeenCalledTimes(1);
});

test("the waiting filter shows only the sources that are waiting", () => {
  filterSetup("waiting");
  expect(screen.getByText("Showing the sources that are waiting.")).toBeTruthy();
  expect(screen.getByText("Unset one")).toBeTruthy();
  expect(screen.queryByText("Flaky one")).toBeNull();
  expect(screen.queryByText("Ready one")).toBeNull();
});

test("a filter that matches nothing says so and keeps Show all", () => {
  render(<SourcesTab state={operationsState({ sources: [source({ state: "ready" })] })} workspaces={workspaces} filter="attention" onShowAll={vi.fn()} />);
  expect(screen.getByText("No source matches this filter.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show all" })).toBeTruthy();
});
