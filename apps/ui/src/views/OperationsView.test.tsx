import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../delegation";
import { activityItem, agent, agentDetail, decision, investigation, investigationDetail, notification, NOW, overview, project, projectDetail, projectOverview, proposal, report, source, stats } from "../test-support/operations-fixtures";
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
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (props: Partial<Parameters<typeof OperationsView>[0]> = {}) => render(<OperationsView workspaces={workspaces} subscribe={subscribe} enabled {...props} />);

test("when the hub is not running or in sample mode the view says so", () => {
  setup({ enabled: false });
  expect(screen.getByText("The hub is not running, so Operations is unavailable. It needs a live hub and is not shown with sample data.")).toBeTruthy();
  expect(api.fetchOpsOverview).not.toHaveBeenCalled();
});

test("renders the eight tabs and the overview first", async () => {
  setup();
  const tabs = within(screen.getByRole("tablist", { name: "Operations sections" })).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent?.replace(/(\d+|unknown)$/, ""))).toEqual(["Overview", "Projects", "Agents", "Sources", "Reports", "Activity", "Proposals", "Settings"]);
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("list", { name: "Counts" })).toBeTruthy();
});

test("the Reports tab shows the unread count", async () => {
  setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(screen.getByRole("tab", { name: /Reports/ }).textContent).toBe("Reports4");
});

test("each tab renders its content", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  expect(screen.getByRole("list", { name: "Projects" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Agents" }));
  expect(screen.getByRole("button", { name: "New agent" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Sources" }));
  expect(screen.getByRole("button", { name: "New source" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: /Reports/ }));
  expect(screen.getByRole("list", { name: "Report list" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: /Proposals/ }));
  expect(screen.getByRole("list", { name: "Proposals" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Settings" }));
  expect(screen.getByRole("region", { name: "Global limits" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Projects" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Overview" }));
  expect(screen.getByRole("list", { name: "Counts" })).toBeTruthy();
});

test("the overview links open the agent, the report and the sources tab", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("button", { name: "Cost watcher" }));
  expect(screen.getByRole("tab", { name: "Agents" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("button", { name: "Back to agents" })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Overview" }));
  await user.click(screen.getByRole("button", { name: "Weekly cost review" }));
  expect(await screen.findByRole("button", { name: "Back to reports" })).toBeTruthy();
  await waitFor(() => expect(api.markOpsReportRead).toHaveBeenCalledWith("rep1"));
  await user.click(screen.getByRole("tab", { name: "Overview" }));
  await user.click(screen.getByRole("button", { name: "All sources" }));
  expect(screen.getByRole("tab", { name: "Sources" }).getAttribute("aria-selected")).toBe("true");
});

test("refreshes when the stream says operations or routines changed", async () => {
  setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(api.fetchOpsOverview).toHaveBeenCalledTimes(1);
  api.fetchOpsOverview.mockResolvedValue(overview({ paused: true }));
  expect(listeners.size).toBe(1);
  await act(async () => {
    listeners.forEach((listener) => listener());
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await waitFor(() => expect(api.fetchOpsOverview).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("button", { name: "Resume" })).toBeTruthy();
});

test("a failed overview shows its error in the overview sections and an unknown unread count", async () => {
  api.fetchOpsOverview.mockRejectedValue(new Error("hub down"));
  setup();
  expect((await screen.findAllByText("hub down")).length).toBe(1);
  expect(screen.getByRole("tab", { name: /Reports/ }).textContent).toBe("Reportsunknown");
  expect(screen.queryByText(/Nothing is scheduled|No reports yet/)).toBeNull();
});

test("a failed reload after a good load keeps the data, a banner and a stale unread count", async () => {
  setup();
  await screen.findByRole("list", { name: "Counts" });
  api.fetchOpsOverview.mockRejectedValue(new Error("blip"));
  await act(async () => {
    listeners.forEach((listener) => listener());
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await waitFor(() => expect(screen.getByText(/refresh failed: blip/)).toBeTruthy());
  expect(screen.getByRole("tab", { name: /Reports/ }).textContent).toBe("Reports4 stale");
  expect(screen.getByRole("button", { name: "Cost watcher" })).toBeTruthy();
});

test("the unread count reads unknown while loading and is absent when nothing is unread", async () => {
  api.fetchOpsOverview.mockReturnValue(new Promise(() => undefined));
  const view = setup();
  expect(screen.getByRole("tab", { name: /Reports/ }).textContent).toBe("Reportsunknown");
  view.unmount();
  api.fetchOpsOverview.mockResolvedValue(overview({ counts: { agents: 0, activeAgents: 0, sources: 0, readySources: 0, unreadReports: 0 } }));
  setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(screen.getByRole("tab", { name: /Reports/ }).textContent).toBe("Reports");
});

test("unsubscribes on unmount", async () => {
  const view = setup();
  await screen.findByRole("list", { name: "Counts" });
  view.unmount();
  expect(listeners.size).toBe(0);
});

test("the clock ticks every minute so next runs stay current", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
  setup();
  await act(async () => undefined);
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(screen.getByRole("tab", { name: "Overview" })).toBeTruthy();
});

test("the Projects tab opens a project and goes back", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  await user.click(screen.getByRole("button", { name: "Open project" }));
  expect(await screen.findByRole("button", { name: "Back to projects" })).toBeTruthy();
  expect(api.fetchOpsProjectDetail).toHaveBeenCalledWith("p1");
  await user.click(screen.getByRole("button", { name: "Back to projects" }));
  expect(screen.getByRole("list", { name: "Projects" })).toBeTruthy();
});

test("a report opened from a project card lands in the Reports tab", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: "Projects" }));
  await user.click(within(screen.getByRole("listitem", { name: "Platform" })).getByRole("button", { name: "Weekly cost review" }));
  expect(await screen.findByRole("button", { name: "Back to reports" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Reports/ }).getAttribute("aria-selected")).toBe("true");
});

test("the overview lists the open decisions and counts them", async () => {
  setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(within(screen.getByRole("list", { name: "Counts" })).getByText("Open decisions")).toBeTruthy();
  expect(screen.getByRole("list", { name: "Open decisions" })).toBeTruthy();
  expect(screen.getByText("Keep the item?")).toBeTruthy();
});

test("a decisions failure is shown without breaking the rest", async () => {
  api.fetchOpsDecisions.mockRejectedValue(new Error("decisions down"));
  setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(await screen.findByText("decisions down")).toBeTruthy();
  expect(screen.getByRole("list", { name: "Counts" })).toBeTruthy();
});

test("the Proposals tab shows the pending count", async () => {
  setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(screen.getByRole("tab", { name: /Proposals/ }).textContent).toBe("Proposals1");
});

test("the Proposals pill reads unknown while the proposals load", () => {
  api.fetchOpsProposals.mockReturnValue(new Promise(() => undefined));
  setup();
  expect(screen.getByRole("tab", { name: /Proposals/ }).textContent).toBe("Proposalsunknown");
});

test("the Proposals pill is absent when nothing is pending and stale when the proposals failed after a good load", async () => {
  api.fetchOpsProposals.mockResolvedValue([proposal({ status: "approved" })]);
  const view = setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(screen.getByRole("tab", { name: /Proposals/ }).textContent).toBe("Proposals");
  view.unmount();
  api.fetchOpsProposals.mockResolvedValue([proposal()]);
  setup();
  await screen.findByRole("list", { name: "Counts" });
  api.fetchOpsProposals.mockRejectedValue(new Error("blip"));
  await act(async () => {
    listeners.forEach((listener) => listener());
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await waitFor(() => expect(screen.getByRole("tab", { name: /Proposals/ }).textContent).toBe("Proposals1 stale"));
});

test("Needs you in the overview leads to the Proposals tab", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(within(screen.getByRole("list", { name: "Pending proposals" })).getByRole("button", { name: "Review" }));
  expect(screen.getByRole("tab", { name: /Proposals/ }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("list", { name: "Proposals" })).toBeTruthy();
});

test("a proposal's agent opens the agent detail from the Proposals tab", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: /Proposals/ }));
  await user.click(within(screen.getByRole("listitem", { name: "Cap the batch size" })).getByRole("button", { name: "Cost watcher" }));
  expect(screen.getByRole("tab", { name: "Agents" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByRole("button", { name: "Back to agents" })).toBeTruthy();
});

test("approving a proposal asks first and reloads the proposals", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: /Proposals/ }));
  await user.click(within(screen.getByRole("listitem", { name: "Cap the batch size" })).getByRole("button", { name: "Approve" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve and start" }));
  await waitFor(() => expect(api.approveOpsProposal).toHaveBeenCalledWith("pr1"));
  await waitFor(() => expect(api.fetchOpsProposals).toHaveBeenCalledTimes(2));
});

test("the Activity tab opens an investigation and goes back, keeping the tab", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open investigation" }));
  expect(await screen.findByRole("heading", { name: "Why did spend grow?" })).toBeTruthy();
  expect(api.fetchOpsInvestigation).toHaveBeenCalledWith("inv1");
  await user.click(screen.getByRole("button", { name: "Back to activity" }));
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
});

test("a report opened from the Activity tab lands in the Reports tab", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open report" }));
  expect(await screen.findByRole("button", { name: "Back to reports" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Reports/ }).getAttribute("aria-selected")).toBe("true");
});

test("the Activity tab sends the user to Proposals from a proposal event", async () => {
  const user = userEvent.setup();
  api.fetchOpsActivity.mockResolvedValue([activityItem({ kind: "proposal", id: "pr1", title: "Cap the batch size", status: "pending", refs: { workspace: "main" } })]);
  setup();
  await screen.findByRole("list", { name: "Counts" });
  await user.click(screen.getByRole("tab", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Open proposals" }));
  expect(screen.getByRole("tab", { name: /Proposals/ }).getAttribute("aria-selected")).toBe("true");
});

test("a notifications failure is shown inside Needs you without breaking the rest", async () => {
  api.fetchOpsNotifications.mockRejectedValue(new Error("notifications down"));
  setup();
  await screen.findByRole("list", { name: "Counts" });
  expect(await screen.findByText("notifications down")).toBeTruthy();
  expect(screen.getByRole("list", { name: "Counts" })).toBeTruthy();
});
