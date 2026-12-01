import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import type { HomeView } from "../../operations-nav";
import { agent, decision, notification, NOW, operationsState, proposal, report } from "../../test-support/operations-fixtures";
import { HomeTab } from "./HomeTab";

const api = vi.hoisted(() => ({
  markOpsReportRead: vi.fn<(id: string) => Promise<unknown>>(),
  followUpOpsReport: vi.fn<(id: string, question: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  markOpsNotificationRead: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: unknown) => Promise<unknown>>(),
  fetchOpsFlowSummary: vi.fn<() => Promise<unknown>>(),
  fetchOpsChains: vi.fn<() => Promise<unknown>>(),
  fetchOpsChainRuns: vi.fn<(id: string, limit?: number) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.markOpsReportRead.mockResolvedValue(report({ readAt: NOW }));
  api.followUpOpsReport.mockResolvedValue({ run: {} });
  api.updateOpsDecision.mockResolvedValue({});
  api.markOpsNotificationRead.mockResolvedValue({});
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsFlowSummary.mockResolvedValue(null);
  api.fetchOpsChains.mockResolvedValue([]);
  api.fetchOpsChainRuns.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

interface Options {
  view?: HomeView;
  reportId?: string | null;
  inlineBack?: boolean;
}

const setup = (state: OperationsState = operationsState(), { view = "needs", reportId = null, inlineBack }: Options = {}) => {
  const handlers = { onBack: vi.fn(), onOpenReport: vi.fn(), onOpenAgent: vi.fn(), onOpenProject: vi.fn() };
  const rendered = render(<HomeTab state={state} now={NOW} view={view} reportId={reportId} inlineBack={inlineBack} {...handlers} />);
  return { state, ...handlers, ...rendered };
};

const history = () => within(screen.getByRole("region", { name: "History" }));

const rowsOf = (list: HTMLElement) => Array.from(list.children).map((item) => item.querySelector("button")?.textContent);

const reports = (count: number) => Array.from({ length: count }, (_, index) => report({ id: `r${index}`, title: `Report ${index}`, createdAt: NOW - index * 60_000, readAt: index === 0 ? null : NOW }));

test("the Needs you view has Decisions, Proposals and Notifications and nothing else", () => {
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
  setup(operationsState({ decisions: [decision()], proposals: [proposal()], notifications: [notification({ id: "a" }), notification({ id: "b", title: "Second note" })] }));
  expect(screen.queryByRole("region", { name: "History" })).toBeNull();
  expect(screen.getByRole("region", { name: "Decisions" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Proposals" })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Notifications" })).getAllByRole("listitem")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
});

test("the Reports view lists every report with the agent, relative time and unread in bold", async () => {
  const user = userEvent.setup();
  const { onOpenReport } = setup(operationsState({ reports: reports(12), agents: [agent()] }), { view: "history" });
  const list = history().getByRole("list", { name: "Report list" });
  expect(Array.from(list.children)).toHaveLength(12);
  expect(rowsOf(list)[0]).toBe("Report 0");
  expect(history().getByRole("button", { name: "Report 0" }).className).toContain("ops__unread");
  expect(history().getByRole("button", { name: "Report 1" }).className).not.toContain("ops__unread");
  expect(within(list.children[1] as HTMLElement).getByText("Cost watcher")).toBeTruthy();
  expect(within(list.children[1] as HTMLElement).getByText("1m ago")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "See all" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  await user.click(history().getByRole("button", { name: "Report 3" }));
  expect(onOpenReport).toHaveBeenCalledWith("r3");
});

test("Reports sorts newest first whatever order the hub returned", () => {
  setup(operationsState({ reports: [report({ id: "old", title: "Old one", createdAt: NOW - 5_000_000 }), report({ id: "new", title: "New one", createdAt: NOW - 1_000 })] }), { view: "history" });
  expect(rowsOf(history().getByRole("list", { name: "Report list" }))).toEqual(["New one", "Old one"]);
});

test("Reports empty, loading and failed states", () => {
  const empty = setup(operationsState({ reports: [] }), { view: "history" });
  expect(screen.getByText(/No reports yet/)).toBeTruthy();
  empty.unmount();
  const loading = setup(operationsState({ reports: LOADING }), { view: "history" });
  expect(screen.getByText("Loading the reports...")).toBeTruthy();
  expect(screen.queryByText(/No reports yet/)).toBeNull();
  loading.unmount();
  const failed = setup(operationsState({ reports: failedOf("reports down") }), { view: "history" });
  expect(screen.getByText("reports down")).toBeTruthy();
  expect(screen.queryByText(/No reports yet/)).toBeNull();
  failed.unmount();
  setup(operationsState({ reports: failedOf("reports down", [report()]) }), { view: "history" });
  expect(screen.getByText("Showing data from Today 11:00; refresh failed: reports down")).toBeTruthy();
  expect(history().getByRole("button", { name: "Weekly cost review" })).toBeTruthy();
});

test("the Reports view has no link to decisions: Needs you is a tab of its own", () => {
  setup(operationsState({ decisions: [], proposals: [], notifications: [] }), { view: "history" });
  expect(screen.queryByRole("button", { name: "Decisions and proposals" })).toBeNull();
});

test("with the Back moved to the Operations bar the inner Back is hidden for a report", () => {
  const rep = setup(operationsState({ reports: [report({ readAt: NOW })] }), { reportId: "rep1", inlineBack: false });
  expect(screen.getByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  rep.unmount();
  setup(operationsState(), { reportId: "gone", inlineBack: false });
  expect(screen.getByText("The report is not available.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
});

test("an open report shows the existing detail with Back and Ask a follow-up, inside Home", async () => {
  const user = userEvent.setup();
  const { onBack } = setup(operationsState({ reports: [report({ readAt: NOW })] }), { reportId: "rep1" });
  expect(screen.getByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Ask a follow-up" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("opening an unread report marks it read", async () => {
  setup(operationsState(), { reportId: "rep1" });
  await waitFor(() => expect(api.markOpsReportRead).toHaveBeenCalledWith("rep1"));
});

test("an open report whose list went stale shows a banner above it", () => {
  setup(operationsState({ reports: failedOf("reports down", [report({ readAt: NOW })]) }), { reportId: "rep1" });
  expect(screen.getByText("Showing data from Today 11:00; refresh failed: reports down")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
});

test("a report that is not in the list says so and still offers Back", async () => {
  const user = userEvent.setup();
  const { onBack } = setup(operationsState(), { reportId: "gone" });
  expect(screen.getByText("The report is not available.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("a follow-up link inside a report opens the parent report", async () => {
  const user = userEvent.setup();
  const parent = report({ id: "rep0", title: "Original review", readAt: NOW });
  const child = report({ id: "rep2", title: "Deeper look", parentReportId: "rep0", readAt: NOW });
  const { onOpenReport } = setup(operationsState({ reports: [child, parent] }), { reportId: "rep2" });
  await user.click(screen.getByRole("button", { name: "Original review" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep0");
});
