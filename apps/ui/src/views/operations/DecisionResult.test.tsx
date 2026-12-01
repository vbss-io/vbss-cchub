import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TaskLinkProvider } from "../../operations-task-link";
import type { OpsActBody, OpsActOptions, OpsDecision, OpsDecisionActionRun } from "../../operations-types";
import { agent, decision, NOW, project } from "../../test-support/operations-fixtures";
import { DecisionCard, DecisionsInbox } from "./DecisionsInbox";
import { FollowUpCard } from "./FollowUpCard";

const api = vi.hoisted(() => ({
  updateOpsDecision: vi.fn(),
  mergeOpsDecision: vi.fn(),
  fetchOpsDecisions: vi.fn<(filter?: unknown) => Promise<OpsDecision[]>>(),
  fetchOpsDecision: vi.fn(),
  fetchOpsActOptions: vi.fn<(id: string) => Promise<OpsActOptions | null>>(),
  actOnOpsDecision: vi.fn(),
}));

vi.mock("../../operations-api", () => api);

const options = (overrides: Partial<OpsActOptions> = {}): OpsActOptions => ({
  agents: [
    { id: "a3", name: "Mira", area: null, state: "active", suggested: true, busy: true },
    { id: "a2", name: "Zed", area: null, state: "active", suggested: false, busy: false },
  ],
  workspaces: [],
  suggestedQuestion: "Keep the item?",
  suggestedTitle: "Keep the item?",
  suggestedPrompt: "Task: <describe what to do>",
  ...overrides,
});

const item = (overrides: Partial<OpsDecision> = {}): OpsDecision => decision({ id: "d1", question: "Keep the item?", options: ["Keep", "Remove"], actions: [], actionRun: null, ...overrides });

const finished = (overrides: Partial<OpsDecisionActionRun> = {}): OpsDecisionActionRun => ({ option: null, origin: "owner", kind: "investigate", status: "completed", startedAt: NOW - 180_000, finishedAt: NOW - 60_000, agentRunId: "r1", agentId: "a1", reportId: "rep1", taskId: null, summary: "The drop is in the checkout of one region.", error: null, ...overrides });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsActOptions.mockResolvedValue(options());
});

afterEach(() => {
  vi.useRealTimers();
});

const props = () => ({ agents: [agent()], projects: [project()], now: NOW, busy: false, onPatch: vi.fn(), onMerge: vi.fn(), onOpenReport: vi.fn() });

const renderCard = (decisionItem: OpsDecision, extra: Partial<Parameters<typeof DecisionCard>[0]> = {}) => {
  const shared = { ...props(), ...extra };
  render(
    <ul>
      <DecisionCard decision={decisionItem} {...shared} />
    </ul>,
  );
  return shared;
};

test("a running investigation shows a status strip right under the question with the assistant, the start and the elapsed time", () => {
  renderCard(item({ actionRun: finished({ status: "running", finishedAt: null, summary: null }) }));
  const strip = screen.getByRole("status");
  expect(strip.textContent).toBe("Investigating with Cost watcher · started 3m ago · 3m 0s");
  expect(strip.querySelector(".ops__spin")).not.toBeNull();
  const head = screen.getByText("Keep the item?").closest(".ops__cardhead") as HTMLElement;
  const group = screen.getByRole("group", { name: "Action" });
  expect(head.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(group.compareDocumentPosition(screen.getByRole("group", { name: "Resolve with an option" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Result" })).toBeNull();
});

test("a running task and a run from an older server say what they can", () => {
  const { unmount } = render(
    <ul>
      <DecisionCard decision={item({ actionRun: finished({ kind: "delegate", status: "running", finishedAt: null, agentRunId: null, agentId: null, taskId: "t1", summary: null }) })} {...props()} />
    </ul>,
  );
  expect(screen.getByRole("status").textContent).toBe("Task running · started 3m ago · 3m 0s");
  unmount();
  render(
    <ul>
      <DecisionCard decision={item({ actionRun: { ...finished({ status: "running", finishedAt: null }), agentId: undefined, summary: undefined } })} {...props()} />
    </ul>,
  );
  expect(screen.getByRole("status").textContent).toBe("Investigating with an assistant · started 3m ago · 3m 0s");
});

test("a finished investigation shows the Result block with the summary, the status and Open full report", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item({ actionRun: finished() }));
  const result = within(screen.getByRole("region", { name: "Result" }));
  expect(result.getByText("The drop is in the checkout of one region.")).toBeTruthy();
  expect(result.getByText(/Action:/).textContent).toBe("Action: completed · 2m 0s");
  expect(result.queryByRole("button", { name: "Show more" })).toBeNull();
  await user.click(result.getByRole("button", { name: "Open full report" }));
  expect(shared.onOpenReport).toHaveBeenCalledWith("rep1");
});

test("a finished task shows Open task", async () => {
  const user = userEvent.setup();
  const openTask = vi.fn();
  render(
    <TaskLinkProvider value={openTask}>
      <ul>
        <DecisionCard decision={item({ actionRun: finished({ kind: "delegate", agentRunId: null, agentId: null, reportId: null, taskId: "t9", summary: "Reissued the certificate." }) })} {...props()} />
      </ul>
    </TaskLinkProvider>,
  );
  await user.click(within(screen.getByRole("region", { name: "Result" })).getByRole("button", { name: "Open task" }));
  expect(openTask).toHaveBeenCalledWith("t9");
  expect(screen.queryByRole("button", { name: "Open full report" })).toBeNull();
});

test("a failed run shows its error inside the Result block", () => {
  renderCard(item({ actionRun: finished({ status: "failed", summary: null, reportId: null, error: "The agent was archived" }) }));
  const result = within(screen.getByRole("region", { name: "Result" }));
  expect(result.getByText(/Action:/).textContent).toBe("Action: failed · 2m 0s");
  expect(result.getByRole("alert").textContent).toBe("The agent was archived");
  expect(result.queryByRole("button", { name: "Open full report" })).toBeNull();
});

test("a long summary is clamped to four lines with Show more and Show less", async () => {
  const user = userEvent.setup();
  const long = `${"The checkout of one region fails after the update. ".repeat(10)}End.`;
  renderCard(item({ actionRun: finished({ summary: long }) }));
  const text = screen.getByText(long);
  expect(text.className).toContain("ops__summary--clamped");
  await user.click(screen.getByRole("button", { name: "Show more" }));
  expect(text.className).not.toContain("clamped");
  expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Show less" }));
  expect(text.className).toContain("ops__summary--clamped");
});

test("a result with no summary, from an older server, still shows the block with the links", () => {
  renderCard(item({ actionRun: { ...finished(), summary: undefined, agentId: undefined } }));
  const result = within(screen.getByRole("region", { name: "Result" }));
  expect(result.getByRole("button", { name: "Open full report" })).toBeTruthy();
  expect(document.querySelector(".ops__summary")).toBeNull();
});

const followUp = (overrides: Partial<OpsDecision> = {}): OpsDecision =>
  item({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep", followUpAt: NOW - 60_000, actionRun: finished(), updatedAt: NOW - 60_000, ...overrides });

const renderFollowUp = (decisionItem: OpsDecision) =>
  render(
    <ul>
      <FollowUpCard decision={decisionItem} agents={[agent()]} projects={[project()]} now={NOW} busy={false} onPatch={vi.fn()} onOpenReport={vi.fn()} />
    </ul>,
  );

test("a follow-up that is due because the action finished says Result ready and shows the Result above the verdict buttons", () => {
  renderFollowUp(followUp());
  const card = screen.getByRole("listitem", { name: "Result ready: Keep the item?" });
  expect(within(card).getByText("Result ready", { selector: ".tag" })).toBeTruthy();
  const result = within(card).getByRole("region", { name: "Result" });
  expect(within(result).getByText("The drop is in the checkout of one region.")).toBeTruthy();
  expect(result.compareDocumentPosition(within(card).getByRole("button", { name: "It worked" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a follow-up due on the date the person chose keeps the Follow up heading and still shows the Result", () => {
  renderFollowUp(followUp({ followUpAt: NOW - 3_600_000, actionRun: finished({ finishedAt: NOW - 5_000_000, startedAt: NOW - 5_100_000 }) }));
  expect(screen.getByRole("listitem", { name: "Follow up: Keep the item?" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Result" })).toBeTruthy();
});

test("a follow-up with no action keeps the Follow up heading", () => {
  renderFollowUp(followUp({ actionRun: null }));
  expect(screen.getByRole("listitem", { name: "Follow up: Keep the item?" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Result" })).toBeNull();
});

test("an open card with a result nobody has acted on yet carries a Result ready chip", () => {
  renderCard(item({ updatedAt: NOW - 59_500, actionRun: finished() }));
  expect(screen.getByText("Result ready", { selector: ".chip" })).toBeTruthy();
});

test("no Result ready chip when the person touched the decision after the result, when it has an outcome, when it is decided or still running", () => {
  const cases: Partial<OpsDecision>[] = [
    { updatedAt: NOW - 10_000 },
    { updatedAt: NOW - 59_500, outcome: "Seen", outcomeAt: NOW },
    { updatedAt: NOW - 59_500, status: "resolved" },
    { updatedAt: NOW - 59_500, actionRun: finished({ status: "running", finishedAt: null }) },
    { updatedAt: NOW - 59_500, actionRun: null },
  ];
  for (const extra of cases) {
    const { unmount } = render(
      <ul>
        <DecisionCard decision={item({ actionRun: finished(), ...extra })} {...props()} />
      </ul>,
    );
    expect(screen.queryByText("Result ready", { selector: ".chip" })).toBeNull();
    unmount();
  }
});

test("the Open list puts decisions with a fresh result first, keeping the due order inside each group", async () => {
  const items = [
    item({ id: "o1", question: "Plain older?", createdAt: NOW - 9_000, due: "2026-12-01" }),
    item({ id: "o2", question: "Result ready one?", createdAt: NOW - 5_000, due: "2026-12-20", updatedAt: NOW - 59_500, actionRun: finished() }),
    item({ id: "o3", question: "Plain due sooner?", createdAt: NOW - 7_000, due: "2026-11-30" }),
  ];
  api.fetchOpsDecisions.mockImplementation(async (filter) => ((filter as { followUp?: string }).followUp === undefined ? items : []));
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={vi.fn(async () => undefined)} onOpenReport={vi.fn()} />);
  const list = await screen.findByRole("list", { name: "Open decisions" });
  const names = within(list)
    .getAllByRole("listitem")
    .map((row) => row.getAttribute("aria-label"))
    .filter(Boolean);
  expect(names).toEqual(["Result ready one?", "Plain due sooner?", "Plain older?"]);
});

test("the history of an older server that repeats the current run does not count it", async () => {
  const user = userEvent.setup();
  const current = finished();
  const earlier = finished({ startedAt: NOW - 900_000, finishedAt: NOW - 800_000, agentRunId: "r0", reportId: "rep0" });
  renderCard(item({ actionRun: current, actionHistory: [current, earlier] }));
  expect(screen.getByText("Earlier actions (1)")).toBeTruthy();
  await user.click(screen.getByText("Earlier actions (1)"));
  expect(within(screen.getByRole("list", { name: "Earlier actions" })).getAllByRole("listitem")).toHaveLength(1);
});

test("a history that only repeats the current run shows no Earlier actions", () => {
  const current = finished();
  renderCard(item({ actionRun: current, actionHistory: [current] }));
  expect(screen.queryByText(/Earlier actions/)).toBeNull();
});

test("a busy assistant is marked running now, the first free one is the default and Run investigation waits for a free one", async () => {
  const user = userEvent.setup();
  const onAct = vi.fn(async (_body: OpsActBody) => undefined);
  renderCard(item(), { canAct: true, onAct });
  await user.click(await screen.findByRole("button", { name: "Investigate..." }));
  const dialog = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await dialog.findByLabelText("Question");
  const select = dialog.getByLabelText("Assistant") as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toEqual(["Mira (suggested) (running now)", "Zed"]);
  expect(select.value).toBe("a2");
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(false);
  expect(dialog.queryByText("Wait for it to finish or pick another assistant")).toBeNull();
  await user.selectOptions(select, "a3");
  expect(dialog.getByText("Wait for it to finish or pick another assistant")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(true);
  await user.selectOptions(select, "a2");
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(onAct).toHaveBeenCalledWith({ kind: "investigate", agentId: "a2", question: "Keep the item?" }));
});

test("when every assistant is busy the first one is the default and the dialog stays blocked", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockResolvedValue(options({ agents: [{ id: "a3", name: "Mira", area: null, state: "active", suggested: true, busy: true }] }));
  renderCard(item(), { canAct: true, onAct: vi.fn() });
  await user.click(await screen.findByRole("button", { name: "Investigate..." }));
  const dialog = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await dialog.findByLabelText("Question");
  expect((dialog.getByLabelText("Assistant") as HTMLSelectElement).value).toBe("a3");
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(true);
});

test("an older server with no busy flag keeps every assistant selectable", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockResolvedValue(options({ agents: [{ id: "a3", name: "Mira", area: null, state: "active", suggested: true }] }));
  renderCard(item(), { canAct: true, onAct: vi.fn() });
  await user.click(await screen.findByRole("button", { name: "Investigate..." }));
  const dialog = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await dialog.findByLabelText("Question");
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(false);
});
