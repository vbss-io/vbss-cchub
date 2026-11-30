import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../delegation";
import { activityItem, agent, agentDetail, decision, investigation, investigationDetail, metric, notification, NOW, overview, project, projectDetail, projectOverview, proposal, report, source, stats } from "../test-support/operations-fixtures";
import { OPS_NEEDS_EVENT } from "../operations-nav";
import { chainFixture } from "../test-support/operations-flow-fixtures";
import { flowAgent, flowChain, flowFixture, flowSource } from "../test-support/operations-flow-fixtures";
import { OperationsView } from "./OperationsView";

const api = vi.hoisted(() => ({
  fetchOpsOverview: vi.fn<() => Promise<unknown>>(),
  fetchOpsSettings: vi.fn<() => Promise<unknown>>(),
  fetchOpsAgents: vi.fn<() => Promise<unknown>>(),
  fetchOpsSources: vi.fn<() => Promise<unknown>>(),
  fetchOpsProjects: vi.fn<() => Promise<unknown>>(),
  fetchOpsReports: vi.fn<() => Promise<unknown>>(),
  fetchOpsProjectsOverview: vi.fn<() => Promise<unknown>>(),
  fetchOpsProjectDetail: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsProjectGaps: vi.fn<() => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<() => Promise<unknown>>(),
  fetchOpsProposals: vi.fn<() => Promise<unknown>>(),
  fetchOpsNotifications: vi.fn<() => Promise<unknown>>(),
  fetchOpsActivity: vi.fn<() => Promise<unknown>>(),
  fetchOpsInvestigations: vi.fn<() => Promise<unknown>>(),
  fetchOpsInvestigation: vi.fn<(id: string) => Promise<unknown>>(),
  approveOpsProposal: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsRuns: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsStats: vi.fn<(id: string, days: number) => Promise<unknown>>(),
  markOpsReportRead: vi.fn<(id: string) => Promise<unknown>>(),
  pauseOperations: vi.fn<(cancel: boolean) => Promise<unknown>>(),
  resumeOperations: vi.fn<() => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  fetchOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDeferredQuestions: vi.fn<(filter: unknown) => Promise<unknown>>(),
  dismissOpsDeferredQuestion: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsPresets: vi.fn<() => Promise<unknown>>(),
  fetchOpsFlowSummary: vi.fn<() => Promise<unknown>>(),
  fetchOpsChains: vi.fn<() => Promise<unknown>>(),
  fetchOpsChainsIfAvailable: vi.fn<() => Promise<unknown>>(),
  fetchOpsFlow: vi.fn<() => Promise<unknown>>(),
  runOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
}));

vi.mock("../operations-api", () => api);

const workspaces = [] as WorkspaceRecord[];

let listeners: Set<() => void>;
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  listeners = new Set();
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsOverview.mockResolvedValue(overview());
  api.fetchOpsSettings.mockResolvedValue({ paused: false, limits: { maxRunsPerDay: null, maxTokensPerDay: null } });
  api.fetchOpsAgents.mockResolvedValue([agent()]);
  api.fetchOpsSources.mockResolvedValue([source()]);
  api.fetchOpsProjects.mockResolvedValue([project()]);
  api.fetchOpsReports.mockResolvedValue([report()]);
  api.fetchOpsProjectsOverview.mockResolvedValue([projectOverview()]);
  api.fetchOpsProjectDetail.mockResolvedValue(projectDetail());
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [] });
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
  api.fetchOpsProposals.mockResolvedValue([proposal()]);
  api.fetchOpsNotifications.mockResolvedValue([notification()]);
  api.fetchOpsActivity.mockResolvedValue([activityItem({ kind: "message", id: "m1", title: "request: Confirm the numbers", investigationId: "inv1", refs: { reportId: "rep1" } })]);
  api.fetchOpsInvestigations.mockResolvedValue([investigation()]);
  api.fetchOpsInvestigation.mockResolvedValue(investigationDetail());
  api.approveOpsProposal.mockResolvedValue(proposal({ status: "approved", taskId: "t1" }));
  api.fetchOpsAgent.mockResolvedValue(agentDetail());
  api.fetchOpsRuns.mockResolvedValue([]);
  api.fetchOpsStats.mockResolvedValue(stats());
  api.markOpsReportRead.mockResolvedValue(report({ readAt: NOW }));
  api.pauseOperations.mockResolvedValue({ paused: true, cancelled: 0 });
  api.resumeOperations.mockResolvedValue({ paused: false, cancelled: 0 });
  api.fetchOpsAgentMemory.mockResolvedValue(null);
  api.fetchOpsDeferredQuestions.mockResolvedValue(null);
  api.fetchOpsPresets.mockResolvedValue({ presets: [], problems: [] });
  api.fetchOpsFlowSummary.mockResolvedValue(null);
  api.fetchOpsChains.mockResolvedValue([]);
  api.fetchOpsChainsIfAvailable.mockResolvedValue([]);
  api.fetchOpsFlow.mockResolvedValue(null);
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (props: Partial<Parameters<typeof OperationsView>[0]> = {}) => render(<OperationsView workspaces={workspaces} subscribe={subscribe} enabled {...props} />);

const loaded = async () => screen.findByRole("region", { name: "What changed" });

const status = () => within(screen.getByRole("group", { name: "Status" }));

const reloadFromStream = async () => {
  await act(async () => {
    listeners.forEach((listener) => listener());
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
};

const mixedSources = () => [
  source({ id: "s1", name: "Ready one", state: "ready", lastCollectedAt: NOW - 3_600_000 }),
  source({ id: "s2", name: "Flaky one", state: "degraded" }),
  source({ id: "s3", name: "Unset one", state: "not-configured" }),
  source({ id: "s4", name: "Files one", state: "waiting-file" }),
];

test("when the hub is not running or in sample mode the view says so", () => {
  setup({ enabled: false });
  expect(screen.getByText("The hub is not running, so Operations is unavailable. It needs a live hub and is not shown with sample data.")).toBeTruthy();
  expect(api.fetchOpsOverview).not.toHaveBeenCalled();
});

test("renders four areas, Home first, with What changed on it", async () => {
  setup();
  const tabs = within(screen.getByRole("tablist", { name: "Operations sections" })).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent?.replace(/(\d+|unknown)$/, ""))).toEqual(["Home", "Projects", "Flow", "Setup"]);
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  expect(await loaded()).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Reports" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "Proposals" })).toBeNull();
});

test("the Home badge counts the open decisions, pending proposals and unread notifications", async () => {
  setup();
  await loaded();
  expect(screen.getByRole("tab", { name: /Home/ }).textContent).toBe("Home3");
  expect(screen.getByRole("tab", { name: "Projects" }).textContent).toBe("Projects");
  expect(screen.getByRole("tab", { name: "Setup" }).textContent).toBe("Setup");
});

test("the Home badge reads unknown while loading and is absent when nothing needs the person", async () => {
  api.fetchOpsDecisions.mockReturnValue(new Promise(() => undefined));
  const view = setup();
  expect(screen.getByRole("tab", { name: /Home/ }).textContent).toBe("Homeunknown");
  view.unmount();
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsProposals.mockResolvedValue([]);
  api.fetchOpsNotifications.mockResolvedValue([]);
  setup();
  await loaded();
  expect(screen.getByRole("tab", { name: /Home/ }).textContent).toBe("Home");
});

test("the Home badge goes stale when a refresh fails after a good load", async () => {
  setup();
  await loaded();
  api.fetchOpsProposals.mockRejectedValue(new Error("blip"));
  await reloadFromStream();
  await waitFor(() => expect(screen.getByRole("tab", { name: /Home/ }).textContent).toBe("Home3 stale"));
});

test("Setup has its own sub navigation and Sources comes first", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  const sub = within(screen.getByRole("tablist", { name: "Setup sections" })).getAllByRole("tab");
  expect(sub.map((tab) => tab.textContent)).toEqual(["Sources", "Agents", "Chains", "Activity", "Data gaps", "Settings"]);
  expect(sub[0]?.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("button", { name: "New source" })).toBeTruthy();
});

test("each Setup section renders today's component for it", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  expect(screen.getByRole("button", { name: "New agent" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Next runs" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Data gaps" }));
  expect(await screen.findByText("Every number has data.")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Settings" }));
  expect(screen.getByRole("region", { name: "Global limits" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Projects" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Sources" }));
  expect(screen.getByRole("button", { name: "New source" })).toBeTruthy();
});

test("the Projects area lists the projects", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  expect(screen.getByRole("list", { name: "Projects" })).toBeTruthy();
});

test("the status line shows the source counts and the last collection above every area", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  await waitFor(() => expect(status().getByText("1 source ready")).toBeTruthy());
  expect(status().getByRole("button", { name: "1 needs attention" })).toBeTruthy();
  expect(status().getByRole("button", { name: "2 waiting" })).toBeTruthy();
  expect(status().getByText("Last collection 1h ago")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  expect(status().getByText("1 source ready")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  expect(status().getByText("1 source ready")).toBeTruthy();
});

test("need attention opens Setup, Sources, filtered, and Show all clears the filter", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  await user.click(await status().findByRole("button", { name: "1 needs attention" }));
  expect(screen.getByRole("tab", { name: "Setup" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByText("Showing the sources that need attention.")).toBeTruthy();
  expect(screen.getByText("Flaky one")).toBeTruthy();
  expect(screen.queryByText("Ready one")).toBeNull();
  expect(screen.queryByText("Unset one")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show all" }));
  expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
  expect(screen.getByText("Ready one")).toBeTruthy();
  expect(screen.getByText("Unset one")).toBeTruthy();
});

test("waiting opens the sources that are not ready and not failed", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  await user.click(await status().findByRole("button", { name: "2 waiting" }));
  expect(screen.getByText("Showing the sources that are waiting.")).toBeTruthy();
  expect(screen.getByText("Unset one")).toBeTruthy();
  expect(screen.getByText("Files one")).toBeTruthy();
  expect(screen.queryByText("Flaky one")).toBeNull();
});

test("picking another Setup section drops the source filter", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  await user.click(await status().findByRole("button", { name: "2 waiting" }));
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  await user.click(screen.getByRole("tab", { name: "Sources" }));
  expect(screen.queryByText("Showing the sources that are waiting.")).toBeNull();
  expect(screen.getByText("Flaky one")).toBeTruthy();
});

test("Back after the status line returns to Home", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  await user.click(await status().findByRole("button", { name: "1 needs attention" }));
  const back = screen.getByRole("button", { name: "Back to Home" });
  const subbar = back.closest(".ops__subbar");
  expect(subbar).not.toBeNull();
  expect(subbar?.querySelector('[role="tablist"][aria-label="Setup sections"]')).not.toBeNull();
  expect(screen.getAllByRole("button", { name: "Back to Home" })).toHaveLength(1);
  await user.click(back);
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  expect(await loaded()).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
});

test("a paused hub shows one banner under the status line with Resume, and no Pause all on Home", async () => {
  const user = userEvent.setup();
  api.fetchOpsOverview.mockResolvedValue(overview({ paused: true }));
  setup();
  await loaded();
  const banner = await screen.findByText("Operations are paused.");
  expect(banner.closest("[role=status]")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
  api.fetchOpsOverview.mockResolvedValue(overview({ paused: false }));
  await user.click(screen.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(api.resumeOperations).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByText("Operations are paused.")).toBeNull());
});

test("a running hub shows no banner and Pause all lives in the Agents header with its confirm dialog", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  expect(screen.queryByText("Operations are paused.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  const dialog = screen.getByRole("dialog", { name: "Pause all agents?" });
  await user.click(within(dialog).getByRole("checkbox", { name: "Also cancel running" }));
  await user.click(within(dialog).getByRole("button", { name: "Pause all" }));
  await waitFor(() => expect(api.pauseOperations).toHaveBeenCalledWith(true));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("cancelling the Pause all dialog pauses nothing, and a refused pause shows the message", async () => {
  const user = userEvent.setup();
  api.pauseOperations.mockRejectedValueOnce(new Error("hub busy"));
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.pauseOperations).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Pause all" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause all" }));
  expect((await screen.findByRole("alert")).textContent).toBe("hub busy");
});

test("when paused the Agents header offers Resume", async () => {
  const user = userEvent.setup();
  api.fetchOpsOverview.mockResolvedValue(overview({ paused: true }));
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  expect(screen.getAllByRole("button", { name: "Resume" })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Pause all" })).toBeNull();
});

test("a History report opens inside Home with one Back to Home, marks it read, and Back returns to Home", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(within(screen.getByRole("region", { name: "History" })).getByRole("button", { name: "Weekly cost review" }));
  expect(await screen.findByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  await waitFor(() => expect(api.markOpsReportRead).toHaveBeenCalledWith("rep1"));
  expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Back to Home" }));
  expect(await loaded()).toBeTruthy();
});

test("History See all opens the full list inside Home and Back returns to Home", async () => {
  const user = userEvent.setup();
  api.fetchOpsReports.mockResolvedValue(Array.from({ length: 12 }, (_, index) => report({ id: `r${index}`, title: `Report ${index}`, createdAt: NOW - index * 1000, readAt: NOW })));
  setup();
  await loaded();
  await user.click(within(await screen.findByRole("region", { name: "History" })).getByRole("button", { name: "See all" }));
  expect(Array.from(screen.getByRole("list", { name: "Report list" }).children)).toHaveLength(12);
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(await loaded()).toBeTruthy();
  expect(Array.from(screen.getByRole("list", { name: "Report list" }).children)).toHaveLength(10);
});

test("a report opened from the full history goes Back to the full history", async () => {
  const user = userEvent.setup();
  api.fetchOpsReports.mockResolvedValue(Array.from({ length: 12 }, (_, index) => report({ id: `r${index}`, title: `Report ${index}`, createdAt: NOW - index * 1000, readAt: NOW })));
  setup();
  await loaded();
  await user.click(within(await screen.findByRole("region", { name: "History" })).getByRole("button", { name: "See all" }));
  await user.click(screen.getByRole("button", { name: "Report 11" }));
  expect(await screen.findByRole("heading", { name: "Report 11" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back to History" }));
  expect(Array.from(screen.getByRole("list", { name: "Report list" }).children)).toHaveLength(12);
});

test("Needs you See all opens the complete view inside Home with an inner Back, and Back returns", async () => {
  const user = userEvent.setup();
  api.fetchOpsNotifications.mockResolvedValue([notification({ id: "a" }), notification({ id: "b", title: "Second note" })]);
  setup();
  await loaded();
  const needs = within(await screen.findByRole("region", { name: "Needs you" }));
  await user.click(needs.getByRole("button", { name: "See all (4)" }));
  expect(screen.getByRole("region", { name: "Decisions" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Proposals" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Notifications" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(await loaded()).toBeTruthy();
});
test("Open project on a what-changed card lands in the project and Back returns to Home", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(await within(screen.getByRole("region", { name: "What changed" })).findByRole("button", { name: "Open Platform" }));
  expect(screen.getByRole("tab", { name: "Projects" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("heading", { name: "Platform", level: 2 })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back to projects" })).toBeNull();
  expect(api.fetchOpsProjectDetail).toHaveBeenCalledWith("p1");
  await user.click(screen.getByRole("button", { name: "Back to Home" }));
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  expect(await loaded()).toBeTruthy();
});

test("the Projects area opens a project, goes back to the list and keeps the global Back away", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  await user.click(screen.getByRole("button", { name: "Open project" }));
  expect(await screen.findByRole("button", { name: "Back to projects" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Back$/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Back to projects" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back to projects" }));
  expect(screen.getByRole("list", { name: "Projects" })).toBeTruthy();
});

test("a report opened from a project lands in Home and Back returns to that project", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  await user.click(screen.getByRole("button", { name: "Open project" }));
  await user.click(within(await screen.findByRole("region", { name: "Latest reports" })).getByRole("button", { name: "Weekly cost review" }));
  expect(await screen.findByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Back to Platform" }));
  expect(screen.getByRole("tab", { name: "Projects" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("button", { name: "Back to projects" })).toBeTruthy();
});

test("a proposal's agent opens in Setup, Agents, and Back returns to Home", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  const needs = within(await screen.findByRole("region", { name: "Needs you" }));
  await user.click(needs.getByRole("listitem", { name: "Cap the batch size" }).querySelector("button") as HTMLElement);
  await user.click(within(screen.getByRole("listitem", { name: "Cap the batch size" })).getByRole("button", { name: "Cost watcher" }));
  expect(screen.getByRole("tab", { name: "Setup" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "Agents" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back to agents" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Back to Home" }));
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  expect(await loaded()).toBeTruthy();
});

test("approving a proposal from Needs you asks first and reloads the proposals", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  const needs = within(await screen.findByRole("region", { name: "Needs you" }));
  await user.click(within(needs.getByRole("listitem", { name: "Cap the batch size" })).getByRole("button", { name: "Review" }));
  await user.click(within(screen.getByRole("listitem", { name: "Cap the batch size" })).getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  await waitFor(() => expect(api.approveOpsProposal).toHaveBeenCalledWith("pr1"));
  await waitFor(() => expect(api.fetchOpsProposals).toHaveBeenCalledTimes(2));
});

test("the Activity section opens an investigation, goes back inside Setup and keeps the section", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open investigation" }));
  expect(await screen.findByRole("heading", { name: "Why did spend grow?" })).toBeTruthy();
  expect(api.fetchOpsInvestigation).toHaveBeenCalledWith("inv1");
  await user.click(screen.getByRole("button", { name: "Back to activity" }));
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
});

test("a report opened from Activity lands in Home and Back returns to Setup, Activity", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open report" }));
  expect(await screen.findByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Back to Activity" }));
  expect(screen.getByRole("tab", { name: "Setup" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
});

test("the Activity proposal link opens the complete Needs you view and Back returns to Activity", async () => {
  const user = userEvent.setup();
  api.fetchOpsActivity.mockResolvedValue([activityItem({ kind: "proposal", id: "pr1", title: "Cap the batch size", status: "pending", refs: { workspace: "main" } })]);
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open proposals" }));
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("region", { name: "Proposals" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Back to Activity" }));
  expect(screen.getByRole("tab", { name: "Activity" }).getAttribute("aria-selected")).toBe("true");
});

test("See data gaps on Home opens Setup, Data gaps, and Back returns to Home", async () => {
  const user = userEvent.setup();
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [{ id: "m1", name: "Payments API", state: "not-configured", reason: "Not set up", projectIds: ["p1"] }] });
  setup();
  await loaded();
  await user.click(await screen.findByRole("button", { name: "See data gaps" }));
  expect(screen.getByRole("tab", { name: "Data gaps" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("region", { name: "Missing data" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back to Home" }));
  expect(await loaded()).toBeTruthy();
});

test("Open source on a shared change opens Setup, Sources", async () => {
  const user = userEvent.setup();
  const shared = [{ sourceId: "s9", sourceName: "Billing server", metrics: [metric({ sourceId: "s9", completeDelta: { kind: "change", pct: 60, abs: 5, reason: null } })] }];
  api.fetchOpsProjectsOverview.mockResolvedValue([projectOverview({ metrics: [], shared })]);
  setup();
  await loaded();
  await user.click(await within(screen.getByRole("region", { name: "What changed" })).findByRole("button", { name: "Open source Billing server" }));
  expect(screen.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("button", { name: "Back to Home" })).toBeTruthy();
});

test("picking an area tab clears the Back and Home returns to its main view", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(within(screen.getByRole("region", { name: "History" })).getByRole("button", { name: "Weekly cost review" }));
  await screen.findByRole("heading", { name: "Weekly cost review" });
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: /Home/ }));
  expect(await loaded()).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Weekly cost review" })).toBeNull();
});

test("refreshes when the stream says operations or routines changed", async () => {
  setup();
  await loaded();
  expect(api.fetchOpsOverview).toHaveBeenCalledTimes(1);
  api.fetchOpsOverview.mockResolvedValue(overview({ paused: true }));
  expect(listeners.size).toBe(1);
  await reloadFromStream();
  await waitFor(() => expect(api.fetchOpsOverview).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("button", { name: "Resume" })).toBeTruthy();
});

test("a failed reload after a good load keeps the data and shows a banner", async () => {
  setup();
  await loaded();
  api.fetchOpsProjectsOverview.mockRejectedValue(new Error("blip"));
  await reloadFromStream();
  await waitFor(() => expect(screen.getByText(/refresh failed: blip/)).toBeTruthy());
  expect(within(screen.getByRole("region", { name: "What changed" })).getByRole("listitem", { name: "Platform" })).toBeTruthy();
});

test("unsubscribes on unmount", async () => {
  const view = setup();
  await loaded();
  view.unmount();
  expect(listeners.size).toBe(0);
});

test("the clock ticks every minute so relative times stay current", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
  setup();
  await act(async () => undefined);
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(screen.getByRole("tab", { name: /Home/ })).toBeTruthy();
});

const byStatus = (items: ReturnType<typeof decision>[]) => async (filter: { status?: string } = {}) => items.filter((item) => filter.status === undefined || item.status === filter.status);

test("a decision acknowledged on Home is resolved later from See all, and one with no project is reachable", async () => {
  const user = userEvent.setup();
  const items = [decision({ id: "d1", question: "Keep the item?" }), decision({ id: "d2", question: "Loose one?", projects: [] })];
  api.fetchOpsDecisions.mockImplementation(async (filter?: unknown) => byStatus(items)(filter as { status?: string }));
  api.updateOpsDecision.mockImplementation(async (id: string, patch: unknown) => {
    const found = items.find((item) => item.id === id);
    if (found !== undefined) Object.assign(found, patch);
    return found;
  });
  setup();
  await loaded();
  const needs = within(await screen.findByRole("region", { name: "Needs you" }));
  await user.click(within(needs.getByRole("listitem", { name: "Keep the item?" })).getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  await waitFor(() => expect(within(screen.getByRole("region", { name: "Needs you" })).queryByRole("listitem", { name: "Keep the item?" })).toBeNull());
  await user.click(within(screen.getByRole("region", { name: "Needs you" })).getByRole("button", { name: /^See all/ }));
  const decisions = within(screen.getByRole("region", { name: "Decisions" }));
  expect(await decisions.findByText("Loose one?")).toBeTruthy();
  await user.click(decisions.getByRole("button", { name: /^Acknowledged/ }));
  await user.click(within(await screen.findByRole("listitem", { name: "Keep the item?" })).getByRole("button", { name: "Decide" }));
  await user.click(screen.getByRole("button", { name: "Decide" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", followUpInDays: 7 }));
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "acknowledged" });
});

test("Activity to a report to its parent report and Back, Back returns to Activity", async () => {
  const user = userEvent.setup();
  api.fetchOpsReports.mockResolvedValue([report({ id: "rep1", title: "Deeper look", parentReportId: "rep0", readAt: NOW }), report({ id: "rep0", title: "Original review", readAt: NOW })]);
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open report" }));
  expect(await screen.findByRole("heading", { name: "Deeper look" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Original review" }));
  expect(await screen.findByRole("heading", { name: "Original review" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Back to Deeper look" }));
  expect(await screen.findByRole("heading", { name: "Deeper look" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back to Activity" }));
  expect(screen.getByRole("tab", { name: "Activity" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
});

test("moving within an area shows only the inner Back and no Operations Back", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  await user.click(screen.getByRole("button", { name: "Open" }));
  expect(await screen.findByRole("button", { name: "Back to agents" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open investigation" }));
  expect(await screen.findByRole("button", { name: "Back to activity" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
});

test("going to the place you are already in adds no extra step to Back", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  await user.click(await status().findByRole("button", { name: "1 needs attention" }));
  await user.click(status().getByRole("button", { name: "1 needs attention" }));
  await user.click(screen.getByRole("button", { name: "Back to Home" }));
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
});

test("an overview that failed with nothing earlier is explained in the status area", async () => {
  api.fetchOpsOverview.mockRejectedValue(new Error("hub down"));
  setup();
  await loaded();
  expect((await screen.findAllByText("hub down")).length).toBe(1);
  expect(screen.getByText("hub down").getAttribute("role")).toBe("alert");
  expect(screen.queryByText("Operations are paused.")).toBeNull();
});

test("an overview that failed after a good load keeps the banner away from the status area", async () => {
  setup();
  await loaded();
  api.fetchOpsOverview.mockRejectedValue(new Error("blip"));
  await reloadFromStream();
  await waitFor(() => expect(api.fetchOpsOverview).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("blip")).toBeNull();
});

test("with nothing open the History link still reaches the complete Needs you view", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsProposals.mockResolvedValue([proposal({ status: "approved", taskId: "t1", decidedAt: NOW })]);
  api.fetchOpsNotifications.mockResolvedValue([]);
  setup();
  await loaded();
  await user.click(await within(screen.getByRole("region", { name: "History" })).findByRole("button", { name: "Decisions and proposals" }));
  expect(screen.getByRole("region", { name: "Decisions" })).toBeTruthy();
  expect(screen.getByText("Past proposals (1)")).toBeTruthy();
});

test("the inner Back shows after an in-area move even when the Operations Back is on the bar", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  await user.click(await status().findByRole("button", { name: "1 needs attention" }));
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  await user.click(screen.getByRole("button", { name: "Open" }));
  expect(await screen.findByRole("button", { name: "Back to agents" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Back to Home" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back to agents" }));
  expect(screen.queryByRole("button", { name: "Back to agents" })).toBeNull();
  expect(screen.getByRole("button", { name: "Back to Home" })).toBeTruthy();
});

test("Back cuts a long report title at 40 characters", async () => {
  const user = userEvent.setup();
  const long = "A very long report title that keeps going well past forty characters";
  api.fetchOpsReports.mockResolvedValue([report({ id: "rep1", title: long, parentReportId: "rep0", readAt: NOW }), report({ id: "rep0", title: "Original review", readAt: NOW })]);
  setup();
  await loaded();
  await user.click(within(screen.getByRole("region", { name: "History" })).getByRole("button", { name: long }));
  await user.click(await screen.findByRole("button", { name: "Original review" }));
  await screen.findByRole("heading", { name: "Original review" });
  const back = screen.getByRole("button", { name: /^Back to A very long/ });
  expect(back.textContent).toBe(`Back to ${long.slice(0, 39).trimEnd()}…`);
  expect(back.textContent?.length).toBeLessThanOrEqual("Back to ".length + 40);
});

test("Back restores the cross-navigation state of the place it returns to", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(await within(screen.getByRole("region", { name: "What changed" })).findByRole("button", { name: "Open Platform" }));
  await screen.findByRole("heading", { name: "Platform", level: 2 });
  await user.click(within(await screen.findByRole("region", { name: "Latest reports" })).getByRole("button", { name: "Weekly cost review" }));
  expect(await screen.findByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back to Platform" }));
  expect(await screen.findByRole("heading", { name: "Platform", level: 2 })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Back/ })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Back to Home" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back to projects" })).toBeNull();
});

test("the global alert event opens Home on the full Needs you list from anywhere", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  expect(screen.queryByRole("heading", { name: "Needs you" })).toBeNull();
  await act(async () => {
    window.dispatchEvent(new CustomEvent(OPS_NEEDS_EVENT));
  });
  expect(screen.getByRole("tab", { name: /Home/ }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("heading", { name: "Needs you" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
});

test("the Home summary opens Setup, Agents from the next run tile", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  const summary = within(screen.getByRole("region", { name: "Operation summary" }));
  await user.click(summary.getByText("Next run").closest("button") as HTMLElement);
  expect(screen.getByRole("tab", { name: "Setup" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "Agents" }).getAttribute("aria-selected")).toBe("true");
});

test("the Home summary opens the sources that need attention", async () => {
  const user = userEvent.setup();
  api.fetchOpsSources.mockResolvedValue(mixedSources());
  setup();
  await loaded();
  const summary = within(screen.getByRole("region", { name: "Operation summary" }));
  await user.click(summary.getByRole("button", { name: /need attention|needs attention/ }));
  expect(screen.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByText("Showing the sources that need attention.")).toBeTruthy();
});

test("Setup offers a Set up with Claude box on every tab", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  expect(screen.queryByText("Set up with Claude")).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Setup" }));
  expect(screen.getByText("Set up with Claude")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  expect(screen.getByText("Set up with Claude")).toBeTruthy();
});

const flowWithOneAgent = () =>
  flowFixture({
    agents: [flowAgent({ id: "a1", name: "Cost watcher", sources: ["s1"] })],
    sources: [flowSource({ id: "s1", name: "Billing server" })],
    chains: [flowChain({ id: "c1", name: "Weekly review", stages: [{ agents: ["a1"] }] })],
  });

test("Flow is its own area, and the agent buttons in it lead to the right places", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowWithOneAgent());
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Flow" }));
  expect(screen.getByRole("tab", { name: "Flow" }).getAttribute("aria-selected")).toBe("true");
  await user.click(await screen.findByRole("button", { name: /^Cost watcher\./ }));
  await user.click(screen.getByRole("button", { name: "Open agent" }));
  expect(screen.getByRole("tab", { name: "Agents" }).getAttribute("aria-selected")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Back to Flow" }));
  await user.click(await screen.findByRole("button", { name: /^Billing server\./ }));
  await user.click(screen.getByRole("button", { name: "Open sources" }));
  expect(screen.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Back to Flow" }));
  await user.click(await screen.findByRole("button", { name: /^Chain Weekly review/ }));
  await user.click(screen.getByRole("button", { name: "Open chain" }));
  expect(screen.getByRole("tab", { name: "Chains" }).getAttribute("aria-selected")).toBe("true");
});

test("the Show choice of the Flow area is kept while switching to another area and back", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowWithOneAgent());
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Flow" }));
  await user.selectOptions(await screen.findByRole("combobox", { name: "Show" }), "Chain: Weekly review");
  await user.click(screen.getByRole("tab", { name: /^Home/ }));
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Flow" }));
  expect(((await screen.findByRole("combobox", { name: "Show" })) as HTMLSelectElement).value).toBe("chain:c1");
});

test("the Flow area with no agents sends you to Setup", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowFixture());
  setup();
  await loaded();
  await user.click(screen.getByRole("tab", { name: "Flow" }));
  await user.click(await screen.findByRole("button", { name: "Go to Setup" }));
  expect(screen.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")).toBe("true");
});

test("the Home Running now tile opens Flow and the chain tiles open the chains", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlowSummary.mockResolvedValue({ agents: [{ id: "a1", running: { runId: "r1", status: "analyzing", trigger: "manual", startedAt: NOW } }] });
  api.fetchOpsFlow.mockResolvedValue(flowWithOneAgent());
  api.fetchOpsChains.mockResolvedValue([chainFixture()]);
  api.fetchOpsChainRuns.mockResolvedValue([{ id: "cr1", chainId: "c1", trigger: "manual", status: "completed", stage: 0, steps: [], startedAt: NOW - 7_200_000, finishedAt: NOW - 3_600_000 }]);
  api.fetchOpsChainsIfAvailable.mockResolvedValue([chainFixture()]);
  setup();
  await loaded();
  const summary = within(screen.getByRole("region", { name: "Operation summary" }));
  await user.click((await summary.findByText("Running now")).closest("button") as HTMLElement);
  expect(screen.getByRole("tab", { name: "Flow" }).getAttribute("aria-selected")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Back to Home" }));
  await user.click((await within(screen.getByRole("region", { name: "Operation summary" })).findByText("Last chain run")).closest("button") as HTMLElement);
  expect(screen.getByRole("tab", { name: "Chains" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("heading", { name: "Weekly review" })).toBeTruthy();
});

test("going to Projects or Flow and back to Home asks for nothing again and shows Home at once", async () => {
  const user = userEvent.setup();
  api.fetchOpsFlow.mockResolvedValue(flowWithOneAgent());
  api.fetchOpsFlowSummary.mockResolvedValue({ agents: [{ id: "a1", running: null }] });
  setup();
  await loaded();
  await waitFor(() => expect(api.fetchOpsProjectGaps).toHaveBeenCalled());
  await waitFor(() => expect(api.fetchOpsFlowSummary).toHaveBeenCalled());
  const gaps = api.fetchOpsProjectGaps.mock.calls.length;
  const pulse = api.fetchOpsFlowSummary.mock.calls.length;
  const chains = api.fetchOpsChains.mock.calls.length;
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  await user.click(screen.getByRole("tab", { name: "Flow" }));
  await screen.findByRole("group", { name: "Map of your agents, sources and chains" });
  const flow = api.fetchOpsFlow.mock.calls.length;
  await user.click(screen.getByRole("tab", { name: /^Home/ }));
  expect(screen.getByRole("region", { name: "What changed" })).toBeTruthy();
  expect(screen.queryByText("Loading the status...")).toBeNull();
  expect(api.fetchOpsProjectGaps.mock.calls.length).toBe(gaps);
  expect(api.fetchOpsFlowSummary.mock.calls.length).toBe(pulse);
  expect(api.fetchOpsChains.mock.calls.length).toBe(chains);
  await user.click(screen.getByRole("tab", { name: "Flow" }));
  await screen.findByRole("group", { name: "Map of your agents, sources and chains" });
  expect(api.fetchOpsFlow.mock.calls.length).toBe(flow);
});

test("after the operations stream says something changed, returning to Home shows the old values and refreshes them behind", async () => {
  const user = userEvent.setup();
  setup();
  await loaded();
  await waitFor(() => expect(api.fetchOpsProjectGaps).toHaveBeenCalled());
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  const before = api.fetchOpsProjectGaps.mock.calls.length;
  await reloadFromStream();
  await user.click(screen.getByRole("tab", { name: /^Home/ }));
  expect(screen.getByRole("region", { name: "What changed" })).toBeTruthy();
  await waitFor(() => expect(api.fetchOpsProjectGaps.mock.calls.length).toBeGreaterThan(before));
});

test("deciding from Needs you raises an undo toast that reopens the decision, and says so when an action started", async () => {
  const user = userEvent.setup();
  const onToast = vi.fn();
  const items = [decision({ id: "d1", question: "Keep the item?", actions: [{ option: "Keep", kind: "investigate", agentId: "a1", question: "Why?" }] })];
  api.fetchOpsDecisions.mockImplementation(async (filter?: unknown) => byStatus(items)(filter as { status?: string }));
  api.updateOpsDecision.mockResolvedValue({});
  setup({ onToast });
  await loaded();
  const needs = within(await screen.findByRole("region", { name: "Needs you" }));
  await user.click(within(needs.getByRole("listitem", { name: "Keep the item?" })).getByRole("button", { name: "Remove" }));
  await user.click(within(screen.getByRole("dialog", { name: "Choose this option" })).getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(onToast).toHaveBeenCalledTimes(1));
  expect(onToast.mock.calls[0]?.[0]).toBe("Decided.");
  expect(onToast.mock.calls[0]?.[1].label).toBe("Undo");
  expect(onToast.mock.calls[0]?.[2]).toBeUndefined();
  const fetched = api.fetchOpsDecisions.mock.calls.length;
  onToast.mock.calls[0]?.[1].run();
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "open" }));
  await waitFor(() => expect(api.fetchOpsDecisions.mock.calls.length).toBeGreaterThan(fetched));
  onToast.mockClear();
  await user.click(within(screen.getByRole("region", { name: "Needs you" })).getByRole("button", { name: /Keep/ }));
  await user.click(await within(screen.getByRole("dialog")).findByRole("button", { name: "Decide and run" }));
  await waitFor(() => expect(onToast).toHaveBeenCalledTimes(1));
  expect(onToast.mock.calls[0]?.[0]).toBe("Decided and started · Undo decision");
  expect(onToast.mock.calls[0]?.[2]).toBe("Undo only reopens the decision. It does not cancel the run that was started.");
});

test("without a toast handler deciding still works and offers no undo", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockResolvedValue({});
  setup();
  await loaded();
  const needs = within(await screen.findByRole("region", { name: "Needs you" }));
  await user.click(within(needs.getByRole("listitem", { name: "Keep the item?" })).getByRole("button", { name: "Keep" }));
  await user.click(within(screen.getByRole("dialog", { name: "Choose this option" })).getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledTimes(1));
});
