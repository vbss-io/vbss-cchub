import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { failedOf, LOADING } from "../../operations-model";
import { agent, agentConfig, agentDetail, NOW, operationsState, overview, pauseControls, project, run, source, stats, withoutNextRuns } from "../../test-support/operations-fixtures";
import { HubRequestError } from "../../hub-request";
import type { OperationsState } from "../../operations-hooks";
import { AgentsTab } from "./AgentsTab";

const api = vi.hoisted(() => ({
  fetchOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDeferredQuestions: vi.fn<(filter: unknown) => Promise<unknown>>(),
  dismissOpsDeferredQuestion: vi.fn<(id: string) => Promise<unknown>>(),
  deleteOpsAgentNote: vi.fn<(id: string, noteId: string) => Promise<unknown>>(),
  clearOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  createOpsAgent: vi.fn<(name: string, config: unknown) => Promise<unknown>>(),
  updateOpsAgent: vi.fn<(id: string, name: string, config: unknown) => Promise<unknown>>(),
  fetchOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsRuns: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsStats: vi.fn<(id: string, days: number) => Promise<unknown>>(),
  runOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  setOpsAgentState: vi.fn<(id: string, state: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsAgentMemory.mockResolvedValue(null);
  api.fetchOpsDeferredQuestions.mockResolvedValue(null);
  api.createOpsAgent.mockResolvedValue(agentDetail({ id: "new1" }));
  api.updateOpsAgent.mockResolvedValue(agentDetail());
  api.fetchOpsAgent.mockResolvedValue(agentDetail());
  api.fetchOpsRuns.mockResolvedValue([]);
  api.fetchOpsStats.mockResolvedValue(stats());
  api.runOpsAgent.mockResolvedValue({ run: run() });
  api.setOpsAgentState.mockResolvedValue(agentDetail());
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState = operationsState(), selectedId: string | null = null) => {
  const onSelect = vi.fn();
  const view = render(<AgentsTab state={withoutNextRuns(state)} now={NOW} pause={pauseControls()} selectedId={selectedId} onSelect={onSelect} onOpenChain={vi.fn()} />);
  return { state, onSelect, ...view };
};

test("lists agents with their state and schedule", async () => {
  const user = userEvent.setup();
  const { onSelect } = setup(
    operationsState({ agents: [agent(), agent({ id: "a2", name: "Draft one", state: "draft", config: agentConfig({ schedule: { kind: "daily", time: "09:00" }, sources: [] }) })] }),
  );
  expect(screen.getByText("Cost watcher")).toBeTruthy();
  expect(screen.getByText("Active")).toBeTruthy();
  expect(screen.getByText("Draft")).toBeTruthy();
  expect(screen.getByText(/No schedule · 1 sources/)).toBeTruthy();
  expect(screen.getByText(/Every day/)).toBeTruthy();
  await user.click(screen.getAllByRole("button", { name: "Open" })[0] as HTMLElement);
  expect(onSelect).toHaveBeenCalledWith("a1");
});

test("with no agents it invites the user to create one", () => {
  setup(operationsState({ agents: [] }));
  expect(screen.getByText(/No agents yet/)).toBeTruthy();
});

test("a template prefills the form and creating sends the right payload", async () => {
  const user = userEvent.setup();
  const { state, onSelect } = setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  const picker = within(screen.getByRole("region", { name: "Choose a template" }));
  expect(picker.getByText("Cost monitor")).toBeTruthy();
  expect(picker.getByText("Product health")).toBeTruthy();
  expect(picker.getByText("Content insights")).toBeTruthy();
  expect(picker.getByText("Blank")).toBeTruthy();
  await user.click(picker.getByRole("button", { name: /Cost monitor/ }));
  const form = within(screen.getByRole("region", { name: "New agent" }));
  expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("Cost monitor");
  expect((form.getByLabelText(/^Objective/) as HTMLTextAreaElement).value).toMatch(/Track spending/);
  expect((form.getByLabelText("Expected outcomes 1") as HTMLInputElement).value).toBe("Spend per period compared with the previous period");
  expect((form.getByLabelText("Output format") as HTMLInputElement).value).toBe("markdown");
  await user.click(form.getByRole("checkbox", { name: "Platform" }));
  await user.click(form.getByRole("checkbox", { name: "Billing server" }));
  await user.type(form.getByLabelText("Model (optional)"), "model-x");
  await user.clear(form.getByLabelText("Max turns"));
  await user.type(form.getByLabelText("Max turns"), "20");
  await user.type(form.getByLabelText("Tokens per run"), "9000");
  await user.type(form.getByLabelText("Runs per day"), "4");
  await user.type(form.getByLabelText("Audience"), "ops team");
  await user.click(form.getByRole("button", { name: "Add stop condition" }));
  await user.type(form.getByLabelText("Stop conditions 1"), "Stop when data is missing");
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  const [name, config] = api.createOpsAgent.mock.calls[0] as [string, Record<string, unknown>];
  expect(name).toBe("Cost monitor");
  expect(config).toMatchObject({
    projects: ["p1"],
    sources: ["s1"],
    model: "model-x",
    audience: "ops team",
    outputFormat: "markdown",
    stopConditions: ["Stop when data is missing"],
    schedule: null,
    limits: { maxTurns: 20, maxDurationMin: 10, maxTokensPerRun: 9000, maxRunsPerDay: 4 },
  });
  expect((config.expectedOutcomes as string[]).length).toBe(3);
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith("new1"));
  expect(state.reload).toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "New agent" })).toBeNull();
});

test("other templates fill their own wording", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Product health/ }));
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Product health");
  expect((screen.getByLabelText(/^Objective/) as HTMLTextAreaElement).value).toMatch(/availability, errors and usage/);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Content insights/ }));
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Content insights");
});

test("a blank agent needs a name and an objective before it can be created", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  const create = screen.getByRole("button", { name: "Create agent" }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  expect(screen.getByText("Give the agent a name.")).toBeTruthy();
  await user.type(screen.getByLabelText("Name"), "Mine");
  expect(screen.getByText("Describe the objective.")).toBeTruthy();
  await user.type(screen.getByLabelText(/^Objective/), "Watch things");
  expect(create.disabled).toBe(false);
  await user.type(screen.getByLabelText(/^Instructions/), "Be brief");
  await user.click(screen.getByRole("button", { name: "Add outcome" }));
  await user.type(screen.getByLabelText("Expected outcomes 1"), "One");
  await user.click(screen.getByRole("button", { name: "Add outcome" }));
  await user.type(screen.getByLabelText("Expected outcomes 2"), "Two");
  await user.click(screen.getByRole("button", { name: "Remove Expected outcomes 1" }));
  await user.click(create);
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalled());
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ expectedOutcomes: ["Two"], instructions: "Be brief" });
});

test("shows the server 400 error inline and keeps the form", async () => {
  const user = userEvent.setup();
  api.createOpsAgent.mockRejectedValueOnce(new Error('config.sources references unknown source "s9"'));
  setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Cost monitor/ }));
  await user.click(screen.getByRole("button", { name: "Create agent" }));
  expect((await screen.findByRole("alert")).textContent).toBe('config.sources references unknown source "s9"');
  expect(screen.getByRole("region", { name: "New agent" })).toBeTruthy();
  api.createOpsAgent.mockRejectedValueOnce("x");
  await user.click(screen.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not save the agent."));
});

test("the schedule editor builds daily, chosen-day and interval schedules and explains Routines", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Cost monitor/ }));
  expect(screen.getByText("Schedules run through Routines; they fire only while the Delegated plugin is on.")).toBeTruthy();
  expect(screen.queryByLabelText("Repeats")).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Run on a schedule" }));
  await user.selectOptions(screen.getByLabelText("Repeats"), "weekdays");
  const days = within(screen.getByRole("group", { name: "Days" }));
  await user.click(days.getByRole("button", { name: "Fri" }));
  await user.click(days.getByRole("button", { name: "Sat" }));
  await user.click(screen.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ schedule: { kind: "weekdays", days: [1, 2, 3, 4, 6], time: "09:00" } });
});

test("the interval schedule asks for hours", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Cost monitor/ }));
  await user.click(screen.getByRole("checkbox", { name: "Run on a schedule" }));
  await user.selectOptions(screen.getByLabelText("Repeats"), "interval");
  expect(screen.getByText(/From 1 to 168 hours/)).toBeTruthy();
  const hours = screen.getByLabelText("Every (hours)");
  await user.clear(hours);
  await user.type(hours, "0");
  expect(screen.getByText(/Hours must be a whole number/)).toBeTruthy();
  await user.clear(hours);
  await user.type(hours, "8");
  await user.click(screen.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ schedule: { kind: "interval", everyHours: 8 } }));
});

test("the daily schedule takes a time", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Cost monitor/ }));
  await user.click(screen.getByRole("checkbox", { name: "Run on a schedule" }));
  const time = screen.getByLabelText("Time") as HTMLInputElement;
  await user.clear(time);
  await user.type(time, "07:30");
  await user.click(screen.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ schedule: { kind: "daily", time: "07:30" } }));
});

test("project and source pickers explain themselves when empty and keep unknown ids", async () => {
  const user = userEvent.setup();
  setup(operationsState({ projects: [], sources: [] }));
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  expect(screen.getByText("No projects yet. Add them in Settings.")).toBeTruthy();
  expect(screen.getByText("No sources yet. Add one in the Sources tab.")).toBeTruthy();
});

test("archived sources are not offered to an agent", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: [source(), source({ id: "s2", name: "Old source", archivedAt: NOW })] }));
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  expect(screen.getByRole("checkbox", { name: "Billing server" })).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Old source" })).toBeNull();
});

test("the detail shows runs with plain stop reasons, unknown cost and sources used", async () => {
  api.fetchOpsRuns.mockResolvedValue([
    run({ id: "r1" }),
    run({ id: "r2", status: "partial", stopReason: "token-limit", costUsd: null, tokensIn: null, tokensOut: null, durationMs: null, sourcesUsed: [], trigger: "schedule" }),
    run({ id: "r3", status: "partial", stopReason: "turn-limit", trigger: "catch-up" }),
    run({ id: "r4", status: "partial", stopReason: "time-limit" }),
    run({ id: "r5", status: "failed", stopReason: "run-limit" }),
    run({ id: "r6", status: "cancelled", stopReason: "cancelled" }),
    run({ id: "r7", status: "failed", stopReason: "error" }),
    run({ id: "r8", status: "waiting", stopReason: "paused" }),
  ]);
  setup(operationsState(), "a1");
  const table = await screen.findByRole("table");
  const body = within(table);
  expect(body.getAllByText("Token limit reached")).toHaveLength(1);
  expect(body.getByText("Turn limit reached")).toBeTruthy();
  expect(body.getByText("Time limit reached")).toBeTruthy();
  expect(body.getByText("Daily limit reached")).toBeTruthy();
  expect(body.getByText("Error")).toBeTruthy();
  const rows = table.querySelectorAll("tbody tr");
  const unpriced = rows[1] as HTMLElement;
  expect(within(unpriced).getAllByText("unknown", { selector: "td" })).toHaveLength(2);
  expect(unpriced.textContent).not.toContain("$0");
  expect(within(rows[0] as HTMLElement).getByText("$0.42")).toBeTruthy();
  expect(within(rows[0] as HTMLElement).getByText("12k in / 3.4k out")).toBeTruthy();
  expect(within(rows[0] as HTMLElement).getByText("2m 05s")).toBeTruthy();
  expect(within(rows[0] as HTMLElement).getByText("Billing server")).toBeTruthy();
  expect(within(rows[1] as HTMLElement).getByText("Schedule")).toBeTruthy();
});

test("the stats panel shows averages over priced runs and follows the day window", async () => {
  const user = userEvent.setup();
  api.fetchOpsRuns.mockResolvedValue([run()]);
  setup(operationsState(), "a1");
  const panel = within(await screen.findByRole("region", { name: "Stats" }));
  await waitFor(() => expect(panel.getByText("3 priced, 1 unpriced")).toBeTruthy());
  expect(panel.getByText("over 3 priced runs")).toBeTruthy();
  expect(panel.getByText("$1.50")).toBeTruthy();
  expect(panel.getByText("10k in / 2k out")).toBeTruthy();
  expect(panel.getByText("1m 30s")).toBeTruthy();
  expect(panel.getByText("in 4 runs")).toBeTruthy();
  expect(api.fetchOpsStats).toHaveBeenLastCalledWith("a1", 30);
  await user.click(panel.getByRole("button", { name: "7 days" }));
  await waitFor(() => expect(api.fetchOpsStats).toHaveBeenLastCalledWith("a1", 7));
  expect(panel.getByRole("button", { name: "7 days" }).getAttribute("aria-pressed")).toBe("true");
  await user.click(panel.getByRole("button", { name: "90 days" }));
  await waitFor(() => expect(api.fetchOpsStats).toHaveBeenLastCalledWith("a1", 90));
});

test("stats with no priced run say unknown, never zero", async () => {
  api.fetchOpsStats.mockResolvedValue(stats({ runs: 1, pricedRuns: 0, unpricedRuns: 1, totalCostUsd: null, avgCostUsd: null, avgTokensIn: null, avgTokensOut: null, avgDurationMs: null, sourcesUsed: [] }));
  setup(operationsState(), "a1");
  const panel = within(await screen.findByRole("region", { name: "Stats" }));
  await waitFor(() => expect(panel.getByText("0 priced, 1 unpriced")).toBeTruthy());
  expect(panel.getAllByText("unknown")).toHaveLength(3);
  expect(panel.getByText("No source use recorded in this window.")).toBeTruthy();
  expect(panel.queryByText(/\$0/)).toBeNull();
});

test("stats, runs and revisions that fail to load show their errors, never empty or loading text", async () => {
  api.fetchOpsRuns.mockRejectedValue(new Error("runs down"));
  api.fetchOpsStats.mockRejectedValue(new Error("stats down"));
  api.fetchOpsAgent.mockRejectedValue(new Error("agent down"));
  setup(operationsState(), "a1");
  expect(await screen.findByText("runs down")).toBeTruthy();
  expect(screen.getByText("stats down")).toBeTruthy();
  expect(screen.getByText("agent down")).toBeTruthy();
  expect(screen.queryByText(/No runs yet/)).toBeNull();
  expect(screen.queryByText("Loading the stats...")).toBeNull();
  expect(screen.queryByText("Loading the runs...")).toBeNull();
  expect(screen.queryByText("Loading the revisions...")).toBeNull();
  expect(screen.queryByText(/No revisions/)).toBeNull();
});

test("agent detail while loading shows loading lines and no empty text", () => {
  api.fetchOpsRuns.mockReturnValue(new Promise(() => undefined));
  api.fetchOpsStats.mockReturnValue(new Promise(() => undefined));
  api.fetchOpsAgent.mockReturnValue(new Promise(() => undefined));
  setup(operationsState(), "a1");
  expect(screen.getByText("Loading the stats...")).toBeTruthy();
  expect(screen.getByText("Loading the runs...")).toBeTruthy();
  expect(screen.getByText("Loading the revisions...")).toBeTruthy();
  expect(screen.queryByText(/No runs yet|No revisions|No source use/)).toBeNull();
});

test("agent detail loaded and empty says so for runs and revisions", async () => {
  api.fetchOpsAgent.mockResolvedValue(agentDetail({ revisions: [] }));
  setup(operationsState(), "a1");
  expect(await screen.findByText(/No runs yet/)).toBeTruthy();
  expect(await screen.findByText("No revisions recorded.")).toBeTruthy();
});

test("agent detail loaded with data lists runs, stats and revisions without a banner", async () => {
  api.fetchOpsRuns.mockResolvedValue([run()]);
  setup(operationsState(), "a1");
  expect(await screen.findByRole("table")).toBeTruthy();
  expect(await screen.findByText("Revision 1")).toBeTruthy();
  expect(await screen.findByText("Average cost")).toBeTruthy();
  expect(screen.queryByText(/refresh failed/)).toBeNull();
});

test("the agent form shows a stale banner for each picker whose data is stale", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: failedOf("sources down", [source()]), projects: failedOf("projects down", [project()]) }));
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  const form = within(screen.getByRole("region", { name: "New agent" }));
  const banners = form.getAllByRole("status").map((node) => node.textContent);
  expect(banners).toEqual([
    "Showing the sources from Today 11:00; refresh failed: sources down",
    "Showing the projects from Today 11:00; refresh failed: projects down",
  ]);
});

test("the agent form has no stale banner when its pickers are fresh", async () => {
  const user = userEvent.setup();
  setup(operationsState());
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  expect(within(screen.getByRole("region", { name: "New agent" })).queryByRole("status")).toBeNull();
});

test("agent detail that fails after a good load keeps runs, stats and revisions under banners with a stale runs count", async () => {
  api.fetchOpsRuns.mockResolvedValue([run()]);
  const state = operationsState();
  const view = setup(state, "a1");
  await screen.findByRole("table");
  await screen.findByText("Revision 1");
  await screen.findByText("Average cost");
  api.fetchOpsRuns.mockRejectedValue(new Error("runs blip"));
  api.fetchOpsStats.mockRejectedValue(new Error("stats blip"));
  api.fetchOpsAgent.mockRejectedValue(new Error("agent blip"));
  view.rerender(<AgentsTab state={withoutNextRuns({ ...state, version: 2 })} now={NOW} pause={pauseControls()} selectedId="a1" onSelect={view.onSelect} onOpenChain={vi.fn()} />);
  await waitFor(() => expect(screen.getAllByRole("status")).toHaveLength(3));
  const banners = screen.getAllByRole("status").map((node) => node.textContent ?? "");
  expect(banners.every((text) => text.startsWith("Showing data from Today "))).toBe(true);
  expect(banners.some((text) => text.endsWith("refresh failed: runs blip"))).toBe(true);
  expect(banners.some((text) => text.endsWith("refresh failed: stats blip"))).toBe(true);
  expect(banners.some((text) => text.endsWith("refresh failed: agent blip"))).toBe(true);
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.getByText("Revision 1")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Stats" })).getAllByText("stale")).toHaveLength(5);
});

test("agent stats with nothing stale carry no stale badge on the counts", async () => {
  setup(operationsState(), "a1");
  await screen.findByText("Average cost");
  const stats = within(screen.getByRole("region", { name: "Stats" }));
  expect(stats.queryByText("stale")).toBeNull();
  expect(stats.getByText("3 priced, 1 unpriced")).toBeTruthy();
  expect(stats.getByText("over 3 priced runs")).toBeTruthy();
  expect(stats.getByText("in 4 runs")).toBeTruthy();
});

test("changing the stats window does not show the other window's numbers while it loads", async () => {
  const user = userEvent.setup();
  setup(operationsState(), "a1");
  await screen.findByText("Average cost");
  api.fetchOpsStats.mockReturnValue(new Promise(() => undefined));
  await user.click(screen.getByRole("button", { name: "7 days" }));
  expect(screen.getByText("Loading the stats...")).toBeTruthy();
  expect(screen.queryByText("Average cost")).toBeNull();
});

test("agents loading: a loading line and an unknown archived count, no empty text", () => {
  setup(operationsState({ agents: LOADING }));
  expect(screen.getByText("Loading the agents...")).toBeTruthy();
  expect(screen.getByText(/Show archived \(unknown\)/)).toBeTruthy();
  expect(screen.queryByText(/No agents yet|No active agents/)).toBeNull();
});

test("agents failed with nothing earlier: the error and an unknown count, no empty text", () => {
  setup(operationsState({ agents: failedOf("agents down") }));
  expect(screen.getByRole("alert").textContent).toBe("agents down");
  expect(screen.getByText(/Show archived \(unknown\)/)).toBeTruthy();
  expect(screen.queryByText(/No agents yet|No active agents/)).toBeNull();
});

test("agents failed with earlier data: the agents, a banner and a stale archived count", async () => {
  const user = userEvent.setup();
  setup(operationsState({ agents: failedOf("agents down", [agent(), agent({ id: "a2", name: "Old agent", state: "archived" })]) }));
  expect(screen.getByRole("status").textContent).toBe("Showing data from Today 11:00; refresh failed: agents down");
  expect(screen.getByText("Cost watcher")).toBeTruthy();
  expect(screen.getByText(/Show archived \(1/)).toBeTruthy();
  expect(screen.getByText("stale")).toBeTruthy();
  await user.click(screen.getByRole("checkbox"));
  expect(screen.getByText("Old agent")).toBeTruthy();
});

test("agents failed after an empty load keeps the empty text under a banner", () => {
  setup(operationsState({ agents: failedOf("agents down", []) }));
  expect(screen.getByRole("status").textContent).toContain("refresh failed: agents down");
  expect(screen.getByText(/No agents yet/)).toBeTruthy();
});

test("an open agent whose list went stale shows a banner above the detail", async () => {
  setup(operationsState({ agents: failedOf("agents down", [agent()]) }), "a1");
  expect(screen.getAllByRole("status")[0]?.textContent).toBe("Showing data from Today 11:00; refresh failed: agents down");
  expect(await screen.findByText("Revision 1")).toBeTruthy();
});

test("the agent form says the sources and projects are loading or failed, not that none exist", async () => {
  const user = userEvent.setup();
  setup(operationsState({ sources: LOADING, projects: failedOf("projects down") }));
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  expect(screen.getAllByText("Loading the sources...").length).toBeGreaterThan(0);
  expect(screen.getByText("projects down")).toBeTruthy();
  expect(screen.queryByText(/No sources yet|No projects yet/)).toBeNull();
});

test("lists the revisions and marks the current one", async () => {
  setup(operationsState(), "a1");
  expect(await screen.findByText("Revision 1")).toBeTruthy();
  const current = screen.getByText("Current").closest("li") as HTMLElement;
  expect(within(current).getByText("Revision 2")).toBeTruthy();
  expect(screen.getByText("Older objective")).toBeTruthy();
});

test("the detail notes that schedules run through Routines", async () => {
  setup(operationsState(), "a1");
  expect(await screen.findByText("Schedules run through Routines; they fire only while the Delegated plugin is on.")).toBeTruthy();
});

test("Run now starts a run and a refused run shows the server message", async () => {
  const user = userEvent.setup();
  const { state } = setup(operationsState(), "a1");
  await user.click(await screen.findByRole("button", { name: "Run now" }));
  await waitFor(() => expect(api.runOpsAgent).toHaveBeenCalledWith("a1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  api.runOpsAgent.mockRejectedValueOnce(new Error("Operations are paused"));
  await user.click(screen.getByRole("button", { name: "Run now" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Operations are paused");
  api.runOpsAgent.mockRejectedValueOnce("nope");
  await user.click(screen.getByRole("button", { name: "Run now" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not start the run."));
});

test("an active agent can be paused, a paused or draft one activated", async () => {
  const user = userEvent.setup();
  const first = setup(operationsState(), "a1");
  await user.click(await screen.findByRole("button", { name: "Pause" }));
  await waitFor(() => expect(api.setOpsAgentState).toHaveBeenCalledWith("a1", "paused"));
  expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();
  first.unmount();
  const second = setup(operationsState({ agents: [agent({ state: "paused" })] }), "a1");
  await user.click(await screen.findByRole("button", { name: "Activate" }));
  await waitFor(() => expect(api.setOpsAgentState).toHaveBeenLastCalledWith("a1", "active"));
  second.unmount();
  setup(operationsState({ agents: [agent({ state: "draft" })] }), "a1");
  expect(await screen.findByRole("button", { name: "Activate" })).toBeTruthy();
});

test("archiving asks for confirmation", async () => {
  const user = userEvent.setup();
  setup(operationsState(), "a1");
  await user.click(await screen.findByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(api.setOpsAgentState).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
  await waitFor(() => expect(api.setOpsAgentState).toHaveBeenCalledWith("a1", "archived"));
});

test("an agent that is part of a chain is refused by the server and the message naming the chains is shown as is", async () => {
  const user = userEvent.setup();
  const message = 'This agent is part of the chains "Weekly review" and "Morning round". Remove it from them first.';
  api.setOpsAgentState.mockRejectedValueOnce(new HubRequestError(message, 409, { error: message, code: "in-chain" }));
  setup(operationsState(), "a1");
  await user.click(await screen.findByRole("button", { name: "Archive" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("an archived agent opens read-only with its runs, stats and revisions", async () => {
  api.fetchOpsRuns.mockResolvedValue([run()]);
  setup(operationsState({ agents: [agent({ state: "archived" })] }), "a1");
  expect(await screen.findByText(/archived and read-only/)).toBeTruthy();
  for (const name of ["Run now", "Edit", "Archive", "Activate", "Pause"]) expect(screen.queryByRole("button", { name })).toBeNull();
  expect(await screen.findByText("Manual")).toBeTruthy();
  expect(await screen.findByText("Average cost")).toBeTruthy();
  expect(await screen.findByText("Revision 1")).toBeTruthy();
});

test("archived agents are hidden until Show archived is on", async () => {
  const user = userEvent.setup();
  const { onSelect } = setup(operationsState({ agents: [agent(), agent({ id: "a2", name: "Old agent", state: "archived" })] }));
  expect(screen.queryByText("Old agent")).toBeNull();
  expect(screen.getByText(/Show archived \(1\)/)).toBeTruthy();
  await user.click(screen.getByRole("checkbox"));
  expect(screen.getByText("Old agent")).toBeTruthy();
  expect(screen.getByText("Archived")).toBeTruthy();
  await user.click(screen.getAllByRole("button", { name: "Open" })[1] as HTMLElement);
  expect(onSelect).toHaveBeenCalledWith("a2");
});

test("when only archived agents exist the list points at Show archived", async () => {
  const user = userEvent.setup();
  setup(operationsState({ agents: [agent({ state: "archived" })] }));
  expect(screen.getByText(/No active agents/)).toBeTruthy();
  await user.click(screen.getByRole("checkbox"));
  expect(screen.getByText("Cost watcher")).toBeTruthy();
});

test("a state change failure is shown inline", async () => {
  const user = userEvent.setup();
  api.setOpsAgentState.mockRejectedValueOnce(new Error("agent not found"));
  setup(operationsState(), "a1");
  await user.click(await screen.findByRole("button", { name: "Pause" }));
  expect((await screen.findByRole("alert")).textContent).toBe("agent not found");
});

test("Back returns to the list", async () => {
  const user = userEvent.setup();
  const { onSelect } = setup(operationsState(), "a1");
  await user.click(await screen.findByRole("button", { name: "Back to agents" }));
  expect(onSelect).toHaveBeenCalledWith(null);
});

test("an unknown selected agent falls back to the list", () => {
  setup(operationsState(), "gone");
  expect(screen.getByRole("button", { name: "New agent" })).toBeTruthy();
});

test("editing an agent prefills the form and saves through update", async () => {
  const user = userEvent.setup();
  const withAudience = agent({ config: agentConfig({ audience: "finance", schedule: { kind: "daily", time: "06:00" } }) });
  const { onSelect } = setup(operationsState({ agents: [withAudience] }), "a1");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit agent" }));
  expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("Cost watcher");
  expect((form.getByLabelText("Audience") as HTMLInputElement).value).toBe("finance");
  expect((form.getByRole("checkbox", { name: "Platform" }) as HTMLInputElement).checked).toBe(true);
  expect((form.getByLabelText("Time") as HTMLInputElement).value).toBe("06:00");
  await user.clear(form.getByLabelText("Name"));
  await user.type(form.getByLabelText("Name"), "Renamed");
  await user.click(form.getByRole("button", { name: "Save agent" }));
  await waitFor(() => expect(api.updateOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.updateOpsAgent.mock.calls[0]?.[0]).toBe("a1");
  expect(api.updateOpsAgent.mock.calls[0]?.[1]).toBe("Renamed");
  expect(api.updateOpsAgent.mock.calls[0]?.[2]).toMatchObject({ audience: "finance", schedule: { kind: "daily", time: "06:00" } });
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith("a1"));
});

test("cancelling the form or the picker returns to the list", async () => {
  const user = userEvent.setup();
  setup();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(within(screen.getByRole("region", { name: "Choose a template" })).getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "New agent" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "New agent" })).toBeTruthy();
});

test("a project selected on an agent keeps working after the project was removed", async () => {
  const user = userEvent.setup();
  setup(operationsState({ projects: [project({ id: "other", name: "Other" })], agents: [agent()] }), "a1");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const orphan = screen.getByRole("checkbox", { name: "p1" }) as HTMLInputElement;
  expect(orphan.checked).toBe(true);
  await user.click(orphan);
  expect(screen.queryByRole("checkbox", { name: "p1" })).toBeNull();
});

test("Next runs lists the scheduled agents at the top and opens the agent", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(<AgentsTab state={operationsState({ agents: [agent({ name: "Weekly one" })] })} now={NOW} pause={pauseControls()} selectedId={null} onSelect={onSelect} onOpenChain={vi.fn()} />);
  const runs = within(screen.getByRole("region", { name: "Next runs" }));
  expect(runs.getByText("Today 13:00")).toBeTruthy();
  await user.click(runs.getByRole("button", { name: "Cost watcher" }));
  expect(onSelect).toHaveBeenCalledWith("a1");
});

test("a chain in Next runs is labelled Chain and opens the chain, whatever agent fields it lacks", async () => {
  const user = userEvent.setup();
  const onOpenChain = vi.fn();
  const state = operationsState({
    overview: overview({
      nextRuns: [
        { kind: "chain", chainId: "c1", chainName: "Weekly review", routineId: "rt9", nextFireAt: NOW + 1_800_000 },
        { kind: "agent", agentId: "a1", agentName: "Cost watcher", routineId: "rt1", nextFireAt: NOW + 3_600_000 },
        { kind: "chain", routineId: "rt8", nextFireAt: NOW + 7_200_000 },
        { routineId: "rt7", nextFireAt: NOW + 9_000_000 },
      ],
    }),
  });
  render(<AgentsTab state={state} now={NOW} pause={pauseControls()} selectedId={null} onSelect={vi.fn()} onOpenChain={onOpenChain} />);
  const runs = within(screen.getByRole("region", { name: "Next runs" }));
  await user.click(runs.getByRole("button", { name: "Chain · Weekly review" }));
  expect(onOpenChain).toHaveBeenCalledWith("c1");
  expect((runs.getByRole("button", { name: "Chain · Unnamed chain" }) as HTMLButtonElement).disabled).toBe(true);
  expect((runs.getByRole("button", { name: "Agent" }) as HTMLButtonElement).disabled).toBe(true);
  expect(runs.getByRole("button", { name: "Cost watcher" })).toBeTruthy();
});

test("Next runs says when nothing is scheduled and when the overview is unavailable", () => {
  const view = render(<AgentsTab state={withoutNextRuns(operationsState())} now={NOW} pause={pauseControls()} selectedId={null} onSelect={vi.fn()} onOpenChain={vi.fn()} />);
  expect(screen.getByText(/Nothing is scheduled/)).toBeTruthy();
  view.unmount();
  render(<AgentsTab state={operationsState({ overview: failedOf("hub down") })} now={NOW} pause={pauseControls()} selectedId={null} onSelect={vi.fn()} onOpenChain={vi.fn()} />);
  expect(screen.getByText("Unavailable until Operations loads.")).toBeTruthy();
});

test("the header has Pause all, which asks first through the pause controls", async () => {
  const user = userEvent.setup();
  const pause = pauseControls({ paused: false });
  render(<AgentsTab state={withoutNextRuns(operationsState())} now={NOW} pause={pause} selectedId={null} onSelect={vi.fn()} onOpenChain={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  expect(pause.ask).toHaveBeenCalledTimes(1);
});

test("when operations are paused the header shows Resume instead of Pause all", async () => {
  const user = userEvent.setup();
  const pause = pauseControls({ paused: true });
  render(<AgentsTab state={withoutNextRuns(operationsState())} now={NOW} pause={pause} selectedId={null} onSelect={vi.fn()} onOpenChain={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Resume" }));
  expect(pause.resume).toHaveBeenCalledTimes(1);
});

test("the header shows neither pause button while the state is unknown and disables them while busy", () => {
  const view = render(<AgentsTab state={withoutNextRuns(operationsState())} now={NOW} pause={pauseControls({ paused: null })} selectedId={null} onSelect={vi.fn()} onOpenChain={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  view.unmount();
  render(<AgentsTab state={withoutNextRuns(operationsState())} now={NOW} pause={pauseControls({ paused: false, busy: true })} selectedId={null} onSelect={vi.fn()} onOpenChain={vi.fn()} />);
  expect((screen.getByRole("button", { name: "Pause all" }) as HTMLButtonElement).disabled).toBe(true);
});

test("the pause buttons and Next runs belong to the list, not to an open agent", async () => {
  setup(operationsState(), "a1");
  await screen.findByRole("button", { name: "Back to agents" });
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Next runs" })).toBeNull();
});

test("the inner Back to agents is hidden when the Back moved to the Operations bar", async () => {
  render(<AgentsTab state={withoutNextRuns(operationsState())} now={NOW} pause={pauseControls()} inlineBack={false} selectedId="a1" onSelect={vi.fn()} onOpenChain={vi.fn()} />);
  await screen.findByRole("button", { name: "Edit" });
  expect(screen.queryByRole("button", { name: "Back to agents" })).toBeNull();
});
