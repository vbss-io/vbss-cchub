import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { failedOf, LOADING } from "../../operations-model";
import type { OpsActivityFilter, OpsInvestigationStatus } from "../../operations-types";
import { activityItem, agent, investigation, investigationDetail, message, NOW, operationsState, project } from "../../test-support/operations-fixtures";
import { ActivityTab } from "./ActivityTab";

const api = vi.hoisted(() => ({
  fetchOpsActivity: vi.fn<(filter?: OpsActivityFilter) => Promise<unknown>>(),
  fetchOpsInvestigations: vi.fn<(filter?: { status?: OpsInvestigationStatus; agentId?: string; limit?: number }) => Promise<unknown>>(),
  fetchOpsInvestigation: vi.fn<(id: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const timeline = [
  activityItem({ kind: "run", id: "r1", at: NOW - 60_000, title: "Cost watcher: manual run", status: "completed", refs: { reportId: "rep1" } }),
  activityItem({ kind: "collection", id: "c1", at: NOW - 120_000, agentId: null, title: "Collection of Metrics server", status: "ok", refs: { sourceId: "s2", snapshotId: "snap1" } }),
  activityItem({ kind: "message", id: "m1", at: NOW - 180_000, title: "request: Can you confirm the traffic numbers?", status: "answered", investigationId: "inv1", refs: { runId: "r1", toAgent: "a2", messageKind: "request" } }),
  activityItem({ kind: "decision", id: "d1", at: NOW - 240_000, title: "Keep the item?", status: "open", refs: { reportId: "rep1" } }),
  activityItem({ kind: "notification", id: "n1", at: NOW - 300_000, title: "Spend doubled", status: "unread", refs: { runId: "r1", severity: "warning" } }),
  activityItem({ kind: "proposal", id: "pr1", at: NOW - 360_000, title: "Cap the batch size", status: "pending", refs: { runId: "r1", workspace: "main", taskId: null } }),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.fetchOpsActivity.mockReset().mockResolvedValue(timeline);
  api.fetchOpsInvestigations.mockReset().mockResolvedValue([investigation()]);
  api.fetchOpsInvestigation.mockReset().mockResolvedValue(investigationDetail());
});

afterEach(() => {
  vi.useRealTimers();
});

const base = (overrides: Parameters<typeof operationsState>[0] = {}) => operationsState({ agents: [agent(), agent({ id: "a2", name: "Usage reader" })], projects: [project()], ...overrides });

const setup = (state: OperationsState = base(), selectedId: string | null = null) => {
  const handlers = { onSelect: vi.fn(), onOpenReport: vi.fn(), onOpenProposals: vi.fn(), onOpenChain: vi.fn() };
  const view = render(<ActivityTab state={state} selectedId={selectedId} {...handlers} />);
  return { state, ...handlers, ...view };
};

const row = (name: string) => within(screen.getByRole("listitem", { name }));

test("the timeline lists every kind of event newest first with its status and agent", async () => {
  setup();
  const list = await screen.findByRole("list", { name: "Timeline" });
  const labels = within(list)
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));
  expect(labels).toEqual([
    "Run: Cost watcher: manual run",
    "Collection: Collection of Metrics server",
    "Message: request: Can you confirm the traffic numbers?",
    "Decision: Keep the item?",
    "Notification: Spend doubled",
    "Proposal: Cap the batch size",
  ]);
  expect(row("Run: Cost watcher: manual run").getByText("Completed")).toBeTruthy();
  expect(row("Collection: Collection of Metrics server").getByText("New data")).toBeTruthy();
  expect(row("Notification: Spend doubled").getByText("Unread")).toBeTruthy();
  expect(row("Message: request: Can you confirm the traffic numbers?").getByText("Cost watcher to Usage reader")).toBeTruthy();
  expect(row("Run: Cost watcher: manual run").getByText("1m ago")).toBeTruthy();
  expect(api.fetchOpsActivity).toHaveBeenCalledWith({ limit: 100 });
});

test("a waiting run reads as queued in the timeline", async () => {
  api.fetchOpsActivity.mockResolvedValue([activityItem({ status: "waiting" })]);
  setup();
  expect(await screen.findByText("Queued")).toBeTruthy();
});

test("an item without a status or an agent shows neither", async () => {
  api.fetchOpsActivity.mockResolvedValue([activityItem({ id: "x", status: null, agentId: null, title: "Something happened" })]);
  setup();
  await screen.findByRole("list", { name: "Timeline" });
  const item = row("Run: Something happened");
  expect(item.queryByText("Completed")).toBeNull();
  expect(item.queryByText("Cost watcher")).toBeNull();
});

test("chain runs show as Chain items, with a label that does not repeat the word and a button to the chain", async () => {
  const user = userEvent.setup();
  api.fetchOpsActivity.mockResolvedValue([
    activityItem({ kind: "chain", id: "cr1", at: NOW - 60_000, agentId: null, title: "Chain Weekly review: manual run started", status: "started", refs: { chainId: "c1", chainRunId: "cr1" } }),
    activityItem({ kind: "chain", id: "cr1:finished", at: NOW - 30_000, agentId: null, title: "Chain Weekly review: run finished", status: "partial", refs: { chainId: "c1", chainRunId: "cr1" } }),
    activityItem({ kind: "chain", id: "cr2", at: NOW - 20_000, agentId: null, title: "Chain Odd: run finished", status: null, refs: {} }),
  ]);
  const view = setup();
  const finished = await screen.findByRole("listitem", { name: "Chain Weekly review: run finished" });
  expect(within(finished).getByText("Chain", { selector: ".tag" })).toBeTruthy();
  expect(within(finished).getByText("Partial")).toBeTruthy();
  expect(within(screen.getByRole("listitem", { name: "Chain Weekly review: manual run started" })).getByText("Started")).toBeTruthy();
  await user.click(within(finished).getByRole("button", { name: "Open chain" }));
  expect(view.onOpenChain).toHaveBeenCalledWith("c1");
  expect(within(screen.getByRole("listitem", { name: "Chain Odd: run finished" })).queryByRole("button", { name: "Open chain" })).toBeNull();
});

test("items open the investigation, the report and the proposals", async () => {
  const user = userEvent.setup();
  const { onSelect, onOpenReport, onOpenProposals } = setup();
  await screen.findByRole("list", { name: "Timeline" });
  await user.click(row("Message: request: Can you confirm the traffic numbers?").getByRole("button", { name: "Open investigation" }));
  expect(onSelect).toHaveBeenCalledWith("inv1");
  await user.click(row("Run: Cost watcher: manual run").getByRole("button", { name: "Open report" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
  await user.click(row("Proposal: Cap the batch size").getByRole("button", { name: "Open proposals" }));
  expect(onOpenProposals).toHaveBeenCalled();
  expect(row("Notification: Spend doubled").queryByRole("button")).toBeNull();
  expect(row("Collection: Collection of Metrics server").queryByRole("button")).toBeNull();
});

test("filtering by agent asks the hub for that agent only", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Timeline" });
  await user.selectOptions(screen.getByLabelText("Agent"), "a2");
  await waitFor(() => expect(api.fetchOpsActivity).toHaveBeenLastCalledWith({ limit: 100, agentId: "a2" }));
});

test("filtering by project asks the hub for that project only, and both filters combine", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Timeline" });
  await user.selectOptions(screen.getByLabelText("Project"), "p1");
  await waitFor(() => expect(api.fetchOpsActivity).toHaveBeenLastCalledWith({ limit: 100, projectId: "p1" }));
  await user.selectOptions(screen.getByLabelText("Agent"), "a1");
  await waitFor(() => expect(api.fetchOpsActivity).toHaveBeenLastCalledWith({ limit: 100, agentId: "a1", projectId: "p1" }));
  await user.selectOptions(screen.getByLabelText("Agent"), "");
  await user.selectOptions(screen.getByLabelText("Project"), "");
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
  expect(api.fetchOpsActivity).toHaveBeenCalledTimes(3);
});

test("changing a filter shows a loading line, not the previous timeline", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Timeline" });
  api.fetchOpsActivity.mockReturnValue(new Promise(() => undefined));
  await user.selectOptions(screen.getByLabelText("Agent"), "a2");
  expect(screen.getByText("Loading the activity...")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Timeline" })).toBeNull();
});

test("a new version refetches the timeline", async () => {
  const state = base();
  const view = setup(state);
  await screen.findByRole("list", { name: "Timeline" });
  expect(api.fetchOpsActivity).toHaveBeenCalledTimes(1);
  view.rerender(<ActivityTab state={{ ...state, version: 2 }} selectedId={null} onSelect={view.onSelect} onOpenReport={view.onOpenReport} onOpenProposals={view.onOpenProposals} onOpenChain={view.onOpenChain} />);
  await waitFor(() => expect(api.fetchOpsActivity).toHaveBeenCalledTimes(2));
});

test("an empty timeline explains what appears here, and with a filter says nothing matches", async () => {
  const user = userEvent.setup();
  api.fetchOpsActivity.mockResolvedValue([]);
  setup();
  expect(await screen.findByText(/No activity yet/)).toBeTruthy();
  await user.selectOptions(screen.getByLabelText("Agent"), "a1");
  expect(await screen.findByText("Nothing matches these filters.")).toBeTruthy();
});

test("a full page of events says it is the latest hundred", async () => {
  api.fetchOpsActivity.mockResolvedValue(Array.from({ length: 100 }, (_, index) => activityItem({ id: `r${index}`, title: `Run ${index}` })));
  setup();
  expect(await screen.findByText(/Showing the latest 100 events/)).toBeTruthy();
});

test("timeline loading: a loading line and no empty text", () => {
  api.fetchOpsActivity.mockReturnValue(new Promise(() => undefined));
  setup();
  expect(screen.getByText("Loading the activity...")).toBeTruthy();
  expect(screen.queryByText(/No activity yet/)).toBeNull();
});

test("timeline failed with nothing earlier: the error and no empty text", async () => {
  api.fetchOpsActivity.mockRejectedValue(new Error("activity down"));
  setup();
  expect((await screen.findByRole("alert")).textContent).toBe("activity down");
  expect(screen.queryByText(/No activity yet|Loading/)).toBeNull();
});

test("timeline failing with a fallback message when the error has no text", async () => {
  api.fetchOpsActivity.mockRejectedValue("nope");
  setup();
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load the activity.");
});

test("timeline refresh that fails after a good load keeps the events under a banner", async () => {
  const state = base();
  const view = setup(state);
  await screen.findByRole("list", { name: "Timeline" });
  api.fetchOpsActivity.mockRejectedValue(new Error("blip"));
  view.rerender(<ActivityTab state={{ ...state, version: 2 }} selectedId={null} onSelect={view.onSelect} onOpenReport={view.onOpenReport} onOpenProposals={view.onOpenProposals} onOpenChain={view.onOpenChain} />);
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^Showing data from Today \d\d:\d\d; refresh failed: blip$/));
  expect(screen.getByRole("list", { name: "Timeline" })).toBeTruthy();
});

test("the filters warn when the agents or projects behind them are stale", async () => {
  setup(base({ agents: failedOf("agents down", [agent()]), projects: failedOf("projects down", [project()]) }));
  await screen.findByRole("list", { name: "Timeline" });
  const banners = screen.getAllByRole("status").map((node) => node.textContent);
  expect(banners).toEqual(["Showing the agents from Today 11:00; refresh failed: agents down", "Showing the projects from Today 11:00; refresh failed: projects down"]);
});

test("with the agents or projects still loading the filters offer only All and the timeline still loads", async () => {
  setup(base({ agents: LOADING, projects: LOADING }));
  await screen.findByRole("list", { name: "Timeline" });
  expect(within(screen.getByLabelText("Agent")).getAllByRole("option")).toHaveLength(1);
  expect(within(screen.getByLabelText("Project")).getAllByRole("option")).toHaveLength(1);
});

test("the Investigations view lists them with status, agent, request count and age", async () => {
  const user = userEvent.setup();
  api.fetchOpsInvestigations.mockResolvedValue([
    investigation(),
    investigation({ id: "inv2", question: "Which plan churns?", status: "partial", reason: "daily token limit reached", requests: 2, closedAt: null }),
    investigation({ id: "inv3", question: "Open question", status: "open", requests: 0, closedAt: null }),
  ]);
  setup();
  await user.click(screen.getByRole("button", { name: "Investigations" }));
  const list = await screen.findByRole("list", { name: "Investigations" });
  expect(within(list).getByText("Answered")).toBeTruthy();
  expect(within(list).getByText("2 requests")).toBeTruthy();
  expect(within(list).getByText("1 request")).toBeTruthy();
  expect(within(list).getByText("0 requests")).toBeTruthy();
  expect(within(list).getByText("daily token limit reached")).toBeTruthy();
  expect(api.fetchOpsInvestigations).toHaveBeenCalledWith({ limit: 50 });
  expect(screen.queryByLabelText("Project")).toBeNull();
});

test("the Investigations view follows the agent filter and opens an investigation", async () => {
  const user = userEvent.setup();
  const { onSelect } = setup();
  await user.click(screen.getByRole("button", { name: "Investigations" }));
  await screen.findByRole("list", { name: "Investigations" });
  await user.selectOptions(screen.getByLabelText("Agent"), "a2");
  await waitFor(() => expect(api.fetchOpsInvestigations).toHaveBeenLastCalledWith({ limit: 50, agentId: "a2" }));
  await user.click(await screen.findByRole("button", { name: "Why did spend grow?" }));
  expect(onSelect).toHaveBeenCalledWith("inv1");
});

test("investigations empty: with and without a filter", async () => {
  const user = userEvent.setup();
  api.fetchOpsInvestigations.mockResolvedValue([]);
  setup();
  await user.click(screen.getByRole("button", { name: "Investigations" }));
  expect(await screen.findByText(/No investigations yet/)).toBeTruthy();
  await user.selectOptions(screen.getByLabelText("Agent"), "a1");
  expect(await screen.findByText("This agent has no investigations.")).toBeTruthy();
});

test("investigations loading and failed states", async () => {
  const user = userEvent.setup();
  api.fetchOpsInvestigations.mockReturnValue(new Promise(() => undefined));
  const view = setup();
  await user.click(screen.getByRole("button", { name: "Investigations" }));
  expect(screen.getByText("Loading the investigations...")).toBeTruthy();
  expect(screen.queryByText(/No investigations yet/)).toBeNull();
  view.unmount();
  api.fetchOpsInvestigations.mockRejectedValue(new Error("investigations down"));
  setup();
  await user.click(screen.getByRole("button", { name: "Investigations" }));
  expect((await screen.findByText("investigations down")).getAttribute("role")).toBe("alert");
  expect(screen.queryByText(/No investigations yet/)).toBeNull();
});

test("a selected investigation replaces the tab with its detail, and Back goes to the timeline", async () => {
  const user = userEvent.setup();
  const { onSelect } = setup(base(), "inv1");
  expect(await screen.findByRole("heading", { name: "Why did spend grow?" })).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Timeline" })).toBeNull();
  expect(api.fetchOpsInvestigation).toHaveBeenCalledWith("inv1");
  await user.click(screen.getByRole("button", { name: "Back to activity" }));
  expect(onSelect).toHaveBeenCalledWith(null);
});

test("the investigation detail shows the question, status, ordered messages from and to, kind, and linked runs and reports", async () => {
  const user = userEvent.setup();
  api.fetchOpsInvestigation.mockResolvedValue(
    investigationDetail({
      messages: [
        message({ id: "m2", fromAgent: "a2", toAgent: "a1", kind: "answer", body: "Traffic grew 12% in the period.", runId: "run-two-abcdef", refs: { reportId: "rep2-abcdef" }, status: null, createdAt: NOW - 6_000_000 }),
        message({ id: "m1", fromAgent: "a1", toAgent: "a2", kind: "request", body: "Can you confirm the traffic numbers?", runId: "r1-0123456789", createdAt: NOW - 7_000_000 }),
      ],
      rootRunId: "r1-0123456789",
    }),
  );
  const { onOpenReport } = setup(base(), "inv1");
  await screen.findByRole("heading", { name: "Why did spend grow?" });
  expect(screen.getAllByText("Answered")).toHaveLength(2);
  const messages = within(screen.getByRole("list", { name: "Messages in order" })).getAllByRole("listitem");
  expect(messages.map((item) => item.getAttribute("aria-label"))).toEqual(["Request from Cost watcher to Usage reader", "Answer from Usage reader to Cost watcher"]);
  expect(within(messages[0] as HTMLElement).getByText("Cost watcher to Usage reader")).toBeTruthy();
  expect(within(messages[0] as HTMLElement).getByText("Answered")).toBeTruthy();
  expect(within(messages[1] as HTMLElement).getByText("Traffic grew 12% in the period.")).toBeTruthy();
  expect(screen.getByText("Root run r1-01234")).toBeTruthy();
  expect(screen.getByText("Run run-two-")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Open report rep2-abc" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep2-abcdef");
});

test("a partial investigation shows why, and one with no recorded reason says so", async () => {
  api.fetchOpsInvestigation.mockResolvedValue(investigationDetail({ status: "partial", reason: "daily token limit reached", closedAt: null }));
  const view = setup(base(), "inv1");
  expect((await screen.findByText(/Partial result: daily token limit reached\./)).getAttribute("role")).toBe("status");
  view.unmount();
  api.fetchOpsInvestigation.mockResolvedValue(investigationDetail({ status: "partial", reason: null }));
  setup(base(), "inv1");
  expect(await screen.findByText("Partial result: no reason was recorded.")).toBeTruthy();
});

test("an answered investigation shows no partial notice", async () => {
  setup(base(), "inv1");
  await screen.findByRole("heading", { name: "Why did spend grow?" });
  expect(screen.queryByText(/Partial result/)).toBeNull();
});

test("an investigation that is still open has no closing time and no messages yet", async () => {
  api.fetchOpsInvestigation.mockResolvedValue(investigationDetail({ status: "open", closedAt: null, requests: 0, rootRunId: null, messages: [] }));
  setup(base(), "inv1");
  expect(await screen.findByText(/No messages yet/)).toBeTruthy();
  expect(screen.getByText(/0 requests/)).toBeTruthy();
  expect(screen.queryByText(/Closed/)).toBeNull();
  expect(screen.getByText("Nothing is linked to this investigation yet.")).toBeTruthy();
});

test("a message with a problem shows it, and a hub message with no agent reads as Hub", async () => {
  api.fetchOpsInvestigation.mockResolvedValue(
    investigationDetail({ messages: [message({ fromAgent: null, toAgent: null, kind: "notify", status: "failed", error: "agent paused", runId: null, refs: {} })] }),
  );
  setup(base(), "inv1");
  const item = await screen.findByRole("listitem", { name: "Notification from Hub to Hub" });
  expect(within(item).getByText("Failed")).toBeTruthy();
  expect(within(item).getByText("Problem: agent paused")).toBeTruthy();
});

test("the investigation detail loading and failed states", async () => {
  api.fetchOpsInvestigation.mockReturnValue(new Promise(() => undefined));
  const view = setup(base(), "inv1");
  expect(screen.getByText("Loading the investigation...")).toBeTruthy();
  expect(screen.queryByText(/No messages yet/)).toBeNull();
  view.unmount();
  api.fetchOpsInvestigation.mockRejectedValue(new Error("investigation not found"));
  setup(base(), "inv1");
  expect((await screen.findByRole("alert")).textContent).toBe("investigation not found");
  expect(screen.getByRole("button", { name: "Back to activity" })).toBeTruthy();
});

test("a failed refresh keeps the investigation under a banner", async () => {
  const state = base();
  const view = setup(state, "inv1");
  await screen.findByRole("heading", { name: "Why did spend grow?" });
  api.fetchOpsInvestigation.mockRejectedValue(new Error("blip"));
  view.rerender(<ActivityTab state={{ ...state, version: 2 }} selectedId="inv1" onSelect={view.onSelect} onOpenReport={view.onOpenReport} onOpenProposals={view.onOpenProposals} onOpenChain={view.onOpenChain} />);
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/refresh failed: blip$/));
  expect(screen.getByRole("heading", { name: "Why did spend grow?" })).toBeTruthy();
});

test("switching between Timeline and Investigations keeps the agent filter and the pressed state", async () => {
  const user = userEvent.setup();
  setup();
  await screen.findByRole("list", { name: "Timeline" });
  await user.selectOptions(screen.getByLabelText("Agent"), "a2");
  await user.click(screen.getByRole("button", { name: "Investigations" }));
  expect(screen.getByRole("button", { name: "Investigations" }).getAttribute("aria-pressed")).toBe("true");
  expect((screen.getByLabelText("Agent") as HTMLSelectElement).value).toBe("a2");
  await user.click(screen.getByRole("button", { name: "Timeline" }));
  expect(screen.getByRole("button", { name: "Timeline" }).getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByRole("list", { name: "Timeline" })).toBeTruthy();
  expect(screen.getByLabelText("Project")).toBeTruthy();
});

test("the inner Back to activity is hidden when the Back moved to the Operations bar", async () => {
  render(<ActivityTab state={base()} selectedId="inv1" inlineBack={false} onSelect={vi.fn()} onOpenReport={vi.fn()} onOpenProposals={vi.fn()} onOpenChain={vi.fn()} />);
  expect(await screen.findByRole("heading", { name: "Why did spend grow?" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Back to activity" })).toBeNull();
});
