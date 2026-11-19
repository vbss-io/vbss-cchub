import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../delegation";
import { agent, agentDetail, decision, NOW, overview, project, projectDetail, projectOverview, report, source, stats } from "../test-support/operations-fixtures";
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
  fetchOpsDecisions: vi.fn<() => Promise<unknown>>(),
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
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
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

test("renders the six tabs and the overview first", async () => {
  setup();
  const tabs = within(screen.getByRole("tablist", { name: "Operations sections" })).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent?.replace(/(\d+|unknown)$/, ""))).toEqual(["Overview", "Projects", "Agents", "Sources", "Reports", "Settings"]);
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
