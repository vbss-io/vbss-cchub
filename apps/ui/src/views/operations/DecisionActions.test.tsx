import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import { TaskLinkProvider } from "../../operations-task-link";
import type { OpsDecision, OpsDecisionAction, OpsDecisionActionRun } from "../../operations-types";
import { agent, decision, NOW, project } from "../../test-support/operations-fixtures";
import { DecisionCard, DecisionsInbox } from "./DecisionsInbox";
import { FollowUpCard } from "./FollowUpCard";

const api = vi.hoisted(() => ({
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  mergeOpsDecision: vi.fn(),
  fetchOpsDecisions: vi.fn<(filter?: unknown) => Promise<OpsDecision[]>>(),
  fetchOpsDecision: vi.fn<(id: string) => Promise<OpsDecision>>(),
}));

vi.mock("../../operations-api", () => api);

const investigate: OpsDecisionAction = { option: "Investigate now", kind: "investigate", agentId: "a1", question: "Why did the number drop 95.7% this week?" };
const delegatePrompt = "Reissue the certificate for the main domain.\nReport the new expiry date.";
const delegate: OpsDecisionAction = { option: "Force the reissue", kind: "delegate", workspace: "infra", repo: "certs", title: "Reissue the certificate", prompt: delegatePrompt };

const withActions = (actions: OpsDecisionAction[], overrides: Partial<OpsDecision> = {}): OpsDecision =>
  decision({ id: "d1", question: "Handle the expiring certificate?", options: ["Investigate now", "Force the reissue", "Wait a week"], actions, actionRun: null, ...overrides });

const run = (overrides: Partial<OpsDecisionActionRun> = {}): OpsDecisionActionRun => ({ option: "Investigate now", kind: "investigate", status: "running", startedAt: NOW - 125_000, finishedAt: null, agentRunId: "r1", agentId: "a1", reportId: null, taskId: null, error: null, ...overrides });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.updateOpsDecision.mockReset().mockResolvedValue({});
  api.fetchOpsDecision.mockReset();
  api.fetchOpsDecisions.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

const props = () => ({ agents: [agent()], projects: [project()], now: NOW, busy: false, onPatch: vi.fn(), onMerge: vi.fn(), onOpenReport: vi.fn() });

const renderCard = (item: OpsDecision, extra: Partial<Parameters<typeof DecisionCard>[0]> = {}) => {
  const shared = props();
  render(
    <ul>
      <DecisionCard decision={item} {...shared} {...extra} />
    </ul>,
  );
  return shared;
};

const settledWith = (actionRun: OpsDecisionActionRun, actions: OpsDecisionAction[] = [investigate]): OpsDecision =>
  withActions(actions, { status: "resolved", chosenOption: actionRun.option, resolution: `Chosen: ${actionRun.option}`, actionRun });

test("an option with an action shows a play mark and one quiet line under its text; others look as today", () => {
  renderCard(withActions([investigate, delegate]));
  const group = within(screen.getByRole("group", { name: "Resolve with an option" }));
  const first = group.getByRole("button", { name: /Investigate now/ });
  expect(first.textContent).toBe("Investigate nowInvestigates with Cost watcher");
  expect(first.querySelector("svg.ops__optionmark")).not.toBeNull();
  expect(group.getByRole("button", { name: /Force the reissue/ }).textContent).toBe("Force the reissueStarts a task in infra/certs");
  const plain = group.getByRole("button", { name: "Wait a week" });
  expect(plain.querySelector("svg")).toBeNull();
  expect(plain.querySelector(".ops__optionline")?.textContent).toBe("");
});

test("the action line is reserved only in decisions that have an action, and a long name keeps its full text in a tooltip", () => {
  const long = "x".repeat(90);
  const { unmount } = render(
    <ul>
      <DecisionCard decision={withActions([{ ...delegate, workspace: long }])} {...props()} />
    </ul>,
  );
  expect(screen.getByRole("group", { name: "Resolve with an option" }).className).toContain("ops__optionbtns--lined");
  expect(screen.getByTitle(`Starts a task in ${long}/certs`)).toBeTruthy();
  unmount();
  renderCard(withActions([]));
  expect(screen.getByRole("group", { name: "Resolve with an option" }).className).not.toContain("lined");
  expect(document.querySelector(".ops__optionline")).toBeNull();
});

test("a decision from an older server, with no actions, renders and a click on an option opens the choose dialog", async () => {
  const user = userEvent.setup();
  const shared = renderCard(decision({ id: "d9", question: "Keep it?", options: ["Keep", "Drop"] }));
  expect(document.querySelector(".ops__optionline")).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /Check the result in/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(shared.onPatch).not.toHaveBeenCalled();
  const dialog = within(screen.getByRole("dialog", { name: "Choose this option" }));
  await user.click(dialog.getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep" }));
});

test("on a server with actions a plain option opens the choose dialog and nothing resolves before Decide only", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate]));
  await user.click(screen.getByRole("button", { name: "Wait a week" }));
  expect(shared.onPatch).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "Choose this option" })).toBeTruthy();
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Wait a week", resolution: "Chosen: Wait a week" }));
});

test("clicking an option with an action opens a dialog with everything that will run and starts on Cancel", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate, delegate]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Decide and run" }));
  expect(dialog.getByText("Handle the expiring certificate?")).toBeTruthy();
  expect(dialog.getByText("Chosen option")).toBeTruthy();
  const what = within(dialog.getByRole("region", { name: "What will run" }));
  expect(what.getByText("infra/certs")).toBeTruthy();
  expect(what.getByText("Reissue the certificate")).toBeTruthy();
  const box = what.getByLabelText("Prompt");
  expect(box.tagName).toBe("PRE");
  expect(box.textContent).toBe(delegatePrompt);
  expect(box.tabIndex).toBe(0);
  expect(what.getByText("Starts a Claude task in that workspace.")).toBeTruthy();
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(shared.onPatch).not.toHaveBeenCalled();
});

test("the prompt box comes before the buttons in keyboard order and the run button is the last, primary one", async () => {
  const user = userEvent.setup();
  renderCard(withActions([delegate]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  const dialog = screen.getByRole("dialog");
  const nodes = [...dialog.querySelectorAll<HTMLElement>("button, textarea, input, pre[tabindex]")];
  const box = nodes.findIndex((node) => node.tagName === "PRE");
  const names = nodes.filter((node) => node.tagName === "BUTTON").map((node) => node.textContent);
  expect(box).toBe(0);
  expect(names).toEqual(["Cancel", "Decide only", "Decide and run"]);
  const buttons = within(dialog);
  expect(buttons.getByRole("button", { name: "Decide and run" }).className).toContain("act--focus");
  expect(buttons.getByRole("button", { name: "Decide only" }).className).not.toContain("act--focus");
});

test("Resolve and run sends the chosen option, the same option as the action and runAction", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate]));
  await user.click(screen.getByRole("button", { name: /Investigate now/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Cost watcher")).toBeTruthy();
  expect(dialog.getByLabelText("Question").textContent).toBe("Why did the number drop 95.7% this week?");
  expect(dialog.getByText("Runs an assistant: costs like one run.")).toBeTruthy();
  expect((dialog.getByRole("checkbox", { name: /Check the result in/ }) as HTMLInputElement).checked).toBe(true);
  await user.type(dialog.getByRole("textbox", { name: "Note (optional)" }), "Go");
  await user.click(dialog.getByRole("button", { name: "Decide and run" }));
  expect(shared.onPatch).toHaveBeenCalledTimes(1);
  expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Investigate now", resolution: "Chosen: Investigate now. Go", followUpInDays: 7, actionOption: "Investigate now", runAction: true, expectedUpdatedAt: NOW - 3_600_000 });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Resolve only resolves without running, and unticking the follow-up drops the days", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate]));
  await user.click(screen.getByRole("button", { name: /Investigate now/ }));
  const dialog = within(screen.getByRole("dialog"));
  await user.click(dialog.getByRole("checkbox", { name: /Check the result in/ }));
  await user.click(dialog.getByRole("button", { name: "Decide only" }));
  expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Investigate now", resolution: "Chosen: Investigate now" });
  expect(shared.onPatch.mock.calls[0]?.[0]).not.toHaveProperty("expectedUpdatedAt");
});

test("a bad number of days blocks both resolve buttons", async () => {
  const user = userEvent.setup();
  renderCard(withActions([investigate]));
  await user.click(screen.getByRole("button", { name: /Investigate now/ }));
  const dialog = within(screen.getByRole("dialog"));
  const days = dialog.getByRole("textbox", { name: "Days until the follow-up" });
  await user.clear(days);
  await user.type(days, "0");
  expect(dialog.getByRole("alert").textContent).toMatch(/Days must be/);
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(true);
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a prompt cut in the list is loaded in full from the decision before Resolve and run can be used", async () => {
  const user = userEvent.setup();
  const cut: OpsDecisionAction = { ...delegate, prompt: `${"a".repeat(298)}…` };
  const fullPrompt = `${"a".repeat(600)}\nreport back`;
  let release: (item: OpsDecision) => void = () => undefined;
  api.fetchOpsDecision.mockImplementation(() => new Promise<OpsDecision>((resolve) => (release = resolve)));
  const shared = renderCard(withActions([cut]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(api.fetchOpsDecision).toHaveBeenCalledWith("d1");
  expect(dialog.getByText("Loading the full text...")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(true);
  release(withActions([{ ...delegate, prompt: fullPrompt }], { updatedAt: 777 }));
  await waitFor(() => expect(dialog.getByLabelText("Prompt").textContent).toBe(fullPrompt));
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(false);
  await user.click(dialog.getByRole("button", { name: "Decide and run" }));
  expect(shared.onPatch).toHaveBeenCalledTimes(1);
  expect(shared.onPatch).toHaveBeenCalledWith(expect.objectContaining({ runAction: true, expectedUpdatedAt: 777 }));
});

test("a short prompt is not fetched again", async () => {
  const user = userEvent.setup();
  renderCard(withActions([delegate]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  expect(api.fetchOpsDecision).not.toHaveBeenCalled();
});

test("when the full text cannot be loaded Resolve and run stays unavailable and Resolve only still works", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecision.mockRejectedValue(new Error("boom"));
  const shared = renderCard(withActions([{ ...delegate, prompt: `${"a".repeat(298)}…` }]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect((await dialog.findByRole("alert")).textContent).toMatch(/boom.*Decide and run is unavailable/);
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(dialog.getByRole("button", { name: "Decide only" }));
  expect(shared.onPatch).toHaveBeenCalledWith(expect.not.objectContaining({ runAction: true }));
});

test("the action is gone from the full decision: the dialog says so and keeps the run blocked", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecision.mockResolvedValue(withActions([]));
  renderCard(withActions([{ ...delegate, prompt: `${"a".repeat(298)}…` }]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/no longer attached/);
  expect((screen.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a resolved card shows the running action with its elapsed time", () => {
  renderCard(settledWith(run()));
  const line = within(screen.getByRole("group", { name: "Action" }));
  expect(line.getByRole("status").textContent).toBe("Investigating with Cost watcher · started 2m ago · 2m 5s");
});

test("a finished investigation links to its report", async () => {
  const user = userEvent.setup();
  const shared = renderCard(settledWith(run({ status: "completed", finishedAt: NOW - 5_000, reportId: "rep9" })));
  expect(screen.getByText(/Action:/).textContent).toBe("Action: completed · 2m 0s");
  await user.click(screen.getByRole("button", { name: "Open full report" }));
  expect(shared.onOpenReport).toHaveBeenCalledWith("rep9");
});

test("a delegated task opens through the task link, or shows its id when the view has none", async () => {
  const user = userEvent.setup();
  const item = settledWith(run({ kind: "delegate", option: "Force the reissue", status: "completed", finishedAt: NOW, taskId: "t7" }), [delegate]);
  const openTask = vi.fn();
  const { unmount } = render(
    <TaskLinkProvider value={openTask}>
      <ul>
        <DecisionCard decision={item} {...props()} />
      </ul>
    </TaskLinkProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Open task" }));
  expect(openTask).toHaveBeenCalledWith("t7");
  unmount();
  renderCard(item);
  expect(screen.queryByRole("button", { name: "Open task" })).toBeNull();
  expect(screen.getByText("Task t7")).toBeTruthy();
});

test("a failed action shows its error text", () => {
  renderCard(settledWith(run({ status: "failed", finishedAt: NOW, error: "The agent was archived" })));
  expect(screen.getByText(/Action:/).textContent).toBe("Action: failed · 2m 5s");
  expect(screen.getByRole("alert").textContent).toBe("The agent was archived");
});

test("a card without a run shows no action line", () => {
  renderCard(withActions([investigate], { status: "resolved", chosenOption: "Wait a week", resolution: "x" }));
  expect(screen.queryByRole("group", { name: "Action" })).toBeNull();
});

const inbox = (item: OpsDecision, onChanged = vi.fn(async () => undefined)) => {
  api.fetchOpsDecisions.mockImplementation(async (filter) => ((filter as { followUp?: string }).followUp === undefined ? [item] : []));
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={onChanged} onOpenReport={vi.fn()} />);
  return onChanged;
};

const refusal = (message: string, code: string, status = 409) => new HubRequestError(message, status, { error: message, code });

const openAndRun = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide and run" }));
};

test("the dialog stays open and disabled while the request is in flight, and closes only on success", async () => {
  const user = userEvent.setup();
  let finish: (value: unknown) => void = () => undefined;
  api.updateOpsDecision.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const onChanged = inbox(withActions([investigate]));
  await openAndRun(user);
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("button", { name: "Starting..." })).toBeTruthy();
  for (const name of ["Cancel", "Decide only", "Starting..."]) expect((dialog.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeTruthy();
  finish({});
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Resolve only shows its own busy label while it is in flight", async () => {
  const user = userEvent.setup();
  let finish: (value: unknown) => void = () => undefined;
  api.updateOpsDecision.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  inbox(withActions([investigate]));
  await user.click(await screen.findByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide only" }));
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Deciding..." })).toBeTruthy();
  finish({});
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test.each([
  ["paused", "Operations is paused."],
  ["agent-unavailable", "That assistant is busy."],
  ["run-limit", "The daily run limit is reached."],
  ["workspace-missing", "The workspace is gone."],
  ["already-ran", "An action already ran for this decision."],
  ["start-failed", "The task could not be started."],
  ["invalid-transition", "The decision is already resolved."],
])("a %s refusal shows the server message inside the open dialog and leaves it usable", async (code, message) => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValue(refusal(message, code));
  const onChanged = inbox(withActions([investigate]));
  await openAndRun(user);
  const dialog = within(screen.getByRole("dialog"));
  const alert = await dialog.findByText(message);
  expect(alert.getAttribute("role")).toBe("alert");
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(false);
  expect((dialog.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(false);
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: /Investigate now/ })).toBeTruthy();
});

test("a failure that is not a refusal also shows inside the dialog", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValue(new Error("Network down"));
  inbox(withActions([investigate]));
  await openAndRun(user);
  expect((await within(screen.getByRole("dialog")).findByText("Network down")).getAttribute("role")).toBe("alert");
});

test("a failure without any message falls back to a plain sentence", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValue(new Error(""));
  inbox(withActions([investigate]));
  await openAndRun(user);
  expect(await within(screen.getByRole("dialog")).findByText("Could not complete the request.")).toBeTruthy();
});

test("a stale answer reloads the decision, keeps the dialog open, shows the new text and needs a new click", async () => {
  const user = userEvent.setup();
  const changed: OpsDecisionAction = { ...investigate, question: "A different question after the change" };
  api.updateOpsDecision.mockRejectedValueOnce(refusal("the decision changed after it was shown", "stale")).mockResolvedValue({});
  api.fetchOpsDecision.mockResolvedValue(withActions([changed], { updatedAt: 999 }));
  inbox(withActions([investigate]));
  await openAndRun(user);
  const dialog = within(screen.getByRole("dialog"));
  expect((await dialog.findByText("This decision changed since you opened it. Review what will run again.")).getAttribute("role")).toBe("alert");
  await waitFor(() => expect(dialog.getByLabelText("Question").textContent).toBe("A different question after the change"));
  expect(api.updateOpsDecision).toHaveBeenCalledTimes(1);
  await user.click(dialog.getByRole("button", { name: "Decide and run" }));
  expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", expect.objectContaining({ runAction: true, expectedUpdatedAt: 999 }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a stale answer where the action is gone blocks the run and says so", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValue(refusal("changed", "stale"));
  api.fetchOpsDecision.mockResolvedValue(withActions([]));
  inbox(withActions([investigate]));
  await openAndRun(user);
  const dialog = within(screen.getByRole("dialog"));
  await waitFor(() => expect(dialog.getAllByRole("alert").map((node) => node.textContent).join(" ")).toMatch(/no longer attached/));
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a stale answer when the reload fails also blocks the run", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValue(refusal("changed", "stale"));
  api.fetchOpsDecision.mockRejectedValue(new Error("offline"));
  inbox(withActions([investigate]));
  await openAndRun(user);
  const dialog = within(screen.getByRole("dialog"));
  await waitFor(() => expect(dialog.getAllByRole("alert").map((node) => node.textContent).join(" ")).toMatch(/offline/));
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(true);
});

test("Resolve only that is refused also stays inside the dialog", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValue(refusal("Already resolved.", "invalid-transition"));
  inbox(withActions([investigate]));
  await user.click(await screen.findByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide only" }));
  expect(await within(screen.getByRole("dialog")).findByText("Already resolved.")).toBeTruthy();
});

test("a reload that fails after a successful run does not undo the run", async () => {
  const user = userEvent.setup();
  const onChanged = vi.fn(async () => {
    throw new Error("reload down");
  });
  inbox(withActions([investigate]), onChanged);
  await openAndRun(user);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect((await screen.findByText("reload down")).getAttribute("role")).toBe("alert");
});

test("a follow-up whose action finished says so above the verdict buttons", () => {
  const item = withActions([investigate], { status: "resolved", chosenOption: "Investigate now", resolution: "Chosen: Investigate now", followUpAt: NOW - 1000, actionRun: run({ status: "completed", finishedAt: NOW - 1000, reportId: "rep2" }) });
  render(
    <ul>
      <FollowUpCard decision={item} projects={[project()]} now={NOW} busy={false} onPatch={vi.fn()} onOpenReport={vi.fn()} />
    </ul>,
  );
  const line = screen.getByRole("group", { name: "Action" });
  expect(line.textContent).toContain("Action finished: completed");
  const record = screen.getByRole("button", { name: "It worked" });
  expect(line.compareDocumentPosition(record) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a follow-up from an older server has no action line", () => {
  render(
    <ul>
      <FollowUpCard decision={decision({ status: "resolved", followUpAt: NOW - 1000 })} projects={[project()]} now={NOW} busy={false} onPatch={vi.fn()} onOpenReport={vi.fn()} />
    </ul>,
  );
  expect(screen.queryByRole("group", { name: "Action" })).toBeNull();
});

test("an action the server marks truncated is fetched in full even when its text looks short", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecision.mockResolvedValue(withActions([{ ...delegate, prompt: "The complete prompt", truncated: false }]));
  renderCard(withActions([{ ...delegate, prompt: "Short head", truncated: true }]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(api.fetchOpsDecision).toHaveBeenCalledWith("d1");
  await waitFor(() => expect(dialog.getByLabelText("Prompt").textContent).toBe("The complete prompt"));
});

test("an action the server marks as whole is not fetched even when its text ends in an ellipsis", async () => {
  const user = userEvent.setup();
  const text = `${"a".repeat(400)}…`;
  renderCard(withActions([{ ...delegate, prompt: text, truncated: false }]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  expect(api.fetchOpsDecision).not.toHaveBeenCalled();
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByLabelText("Prompt").textContent).toBe(text);
  expect((dialog.getByRole("button", { name: "Decide and run" }) as HTMLButtonElement).disabled).toBe(false);
});

test("the run sends the digest of the action shown, from the list item when nothing was fetched", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([{ ...investigate, digest: "digest-list" }]));
  await user.click(screen.getByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide and run" }));
  expect(shared.onPatch).toHaveBeenCalledWith(expect.objectContaining({ runAction: true, expectedUpdatedAt: NOW - 3_600_000, actionDigest: "digest-list" }));
});

test("when the full decision was fetched the digest of the fetched action is the one sent", async () => {
  const user = userEvent.setup();
  const cut: OpsDecisionAction = { ...delegate, prompt: `${"a".repeat(298)}…`, truncated: true, digest: "digest-list" };
  api.fetchOpsDecision.mockResolvedValue(withActions([{ ...delegate, truncated: false, digest: "digest-full" }], { updatedAt: 321 }));
  const shared = renderCard(withActions([cut]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  const dialog = within(screen.getByRole("dialog"));
  await waitFor(() => expect(dialog.getByLabelText("Prompt").textContent).toBe(delegatePrompt));
  await user.click(dialog.getByRole("button", { name: "Decide and run" }));
  expect(shared.onPatch).toHaveBeenCalledWith(expect.objectContaining({ expectedUpdatedAt: 321, actionDigest: "digest-full" }));
});

test("an action without a digest, from an older hub, is run without one", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate]));
  await user.click(screen.getByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide and run" }));
  expect(shared.onPatch.mock.calls[0]?.[0]).not.toHaveProperty("actionDigest");
});

test("Resolve only never sends a digest", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([{ ...investigate, digest: "digest-list" }]));
  await user.click(screen.getByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide only" }));
  expect(shared.onPatch.mock.calls[0]?.[0]).not.toHaveProperty("actionDigest");
});

test("after a stale answer the new click sends the new digest", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValueOnce(refusal("changed", "stale")).mockResolvedValue({});
  api.fetchOpsDecision.mockResolvedValue(withActions([{ ...investigate, question: "Changed?", digest: "digest-new" }], { updatedAt: 999 }));
  inbox(withActions([{ ...investigate, digest: "digest-old" }]));
  await openAndRun(user);
  expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", expect.objectContaining({ actionDigest: "digest-old" }));
  const dialog = within(screen.getByRole("dialog"));
  await waitFor(() => expect(dialog.getByLabelText("Question").textContent).toBe("Changed?"));
  await user.click(dialog.getByRole("button", { name: "Decide and run" }));
  expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", expect.objectContaining({ expectedUpdatedAt: 999, actionDigest: "digest-new" }));
});

test("the option is shown literally in quotes so trailing spaces and look-alikes can be told apart", async () => {
  const user = userEvent.setup();
  const spaced = "Investigate now  ";
  renderCard(withActions([{ ...investigate, option: spaced }], { options: [spaced, "Investigate now", "Wait"] }));
  await user.click(screen.getByRole("button", { name: /Investigates with/ }));
  const box = within(screen.getByRole("dialog")).getByLabelText("Option exactly as stored");
  expect(box.tagName).toBe("CODE");
  expect(box.textContent).toBe("Option: “Investigate now  ”");
  const prompt = within(screen.getByRole("dialog")).getByLabelText("Question");
  expect(box.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a long refusal message sits in the error band and the dialog keeps its buttons", async () => {
  const user = userEvent.setup();
  const message = `${"The assistant could not be started because ".repeat(8)}end.`;
  api.updateOpsDecision.mockRejectedValue(refusal(message, "start-failed"));
  inbox(withActions([investigate]));
  await openAndRun(user);
  const dialog = within(screen.getByRole("dialog"));
  const alert = await dialog.findByText(message);
  expect(alert.closest(".ops__actionerr")).not.toBeNull();
  expect(dialog.getByRole("button", { name: "Decide and run" })).toBeTruthy();
});
