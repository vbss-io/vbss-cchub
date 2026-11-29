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

const run = (overrides: Partial<OpsDecisionActionRun> = {}): OpsDecisionActionRun => ({ option: "Investigate now", kind: "investigate", status: "running", startedAt: NOW - 125_000, finishedAt: null, agentRunId: "r1", reportId: null, taskId: null, error: null, ...overrides });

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

test("a decision from an older server, with no actions, renders and resolves exactly as before", async () => {
  const user = userEvent.setup();
  const shared = renderCard(decision({ id: "d9", question: "Keep it?", options: ["Keep", "Drop"] }));
  expect(document.querySelector(".ops__optionline")).toBeNull();
  expect((screen.getByRole("checkbox", { name: /Check the result in/ }) as HTMLInputElement).checked).toBe(true);
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep", followUpInDays: 7 });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("on a server with actions the card-level follow-up starts unticked, and a plain option resolves directly", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate]));
  expect((screen.getByRole("checkbox", { name: /Check the result in/ }) as HTMLInputElement).checked).toBe(false);
  await user.click(screen.getByRole("button", { name: "Wait a week" }));
  expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Wait a week", resolution: "Chosen: Wait a week" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("clicking an option with an action opens a dialog with everything that will run and starts on Cancel", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate, delegate]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Resolve and run" }));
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
  expect(names).toEqual(["Cancel", "Resolve only", "Resolve and run"]);
  const buttons = within(dialog);
  expect(buttons.getByRole("button", { name: "Resolve and run" }).className).toContain("act--focus");
  expect(buttons.getByRole("button", { name: "Resolve only" }).className).not.toContain("act--focus");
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
  await user.type(dialog.getByRole("textbox", { name: /Resolution note/ }), "Go");
  await user.click(dialog.getByRole("button", { name: "Resolve and run" }));
  expect(shared.onPatch).toHaveBeenCalledTimes(1);
  expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Investigate now", resolution: "Chosen: Investigate now. Go", followUpInDays: 7, actionOption: "Investigate now", runAction: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Resolve only resolves without running, and unticking the follow-up drops the days", async () => {
  const user = userEvent.setup();
  const shared = renderCard(withActions([investigate]));
  await user.click(screen.getByRole("button", { name: /Investigate now/ }));
  const dialog = within(screen.getByRole("dialog"));
  await user.click(dialog.getByRole("checkbox", { name: /Check the result in/ }));
  await user.click(dialog.getByRole("button", { name: "Resolve only" }));
  expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", chosenOption: "Investigate now", resolution: "Chosen: Investigate now" });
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
  expect((dialog.getByRole("button", { name: "Resolve and run" }) as HTMLButtonElement).disabled).toBe(true);
  expect((dialog.getByRole("button", { name: "Resolve only" }) as HTMLButtonElement).disabled).toBe(true);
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
  expect((dialog.getByRole("button", { name: "Resolve and run" }) as HTMLButtonElement).disabled).toBe(true);
  release(withActions([{ ...delegate, prompt: fullPrompt }]));
  await waitFor(() => expect(dialog.getByLabelText("Prompt").textContent).toBe(fullPrompt));
  expect((dialog.getByRole("button", { name: "Resolve and run" }) as HTMLButtonElement).disabled).toBe(false);
  await user.click(dialog.getByRole("button", { name: "Resolve and run" }));
  expect(shared.onPatch).toHaveBeenCalledTimes(1);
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
  expect((await dialog.findByRole("alert")).textContent).toMatch(/boom.*Resolve and run is unavailable/);
  expect((dialog.getByRole("button", { name: "Resolve and run" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(dialog.getByRole("button", { name: "Resolve only" }));
  expect(shared.onPatch).toHaveBeenCalledWith(expect.not.objectContaining({ runAction: true }));
});

test("the action is gone from the full decision: the dialog says so and keeps the run blocked", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecision.mockResolvedValue(withActions([]));
  renderCard(withActions([{ ...delegate, prompt: `${"a".repeat(298)}…` }]));
  await user.click(screen.getByRole("button", { name: /Force the reissue/ }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/no longer attached/);
  expect((screen.getByRole("button", { name: "Resolve and run" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a resolved card shows the running action with its elapsed time", () => {
  renderCard(settledWith(run()));
  const line = within(screen.getByRole("group", { name: "Action" }));
  expect(line.getByText(/Action:/).textContent).toBe("Action: running · 2m 5s");
});

test("a finished investigation links to its report", async () => {
  const user = userEvent.setup();
  const shared = renderCard(settledWith(run({ status: "completed", finishedAt: NOW - 5_000, reportId: "rep9" })));
  expect(screen.getByText(/Action:/).textContent).toBe("Action: completed · 2m 0s");
  await user.click(screen.getByRole("button", { name: "Open action report" }));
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
  await user.click(screen.getByRole("button", { name: "Open action task" }));
  expect(openTask).toHaveBeenCalledWith("t7");
  unmount();
  renderCard(item);
  expect(screen.queryByRole("button", { name: "Open action task" })).toBeNull();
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

test("a 409 refusal shows the server message next to the options and leaves the decision open", async () => {
  const user = userEvent.setup();
  const item = withActions([investigate]);
  api.fetchOpsDecisions.mockImplementation(async (filter) => ((filter as { followUp?: string }).followUp === undefined ? [item] : []));
  api.updateOpsDecision.mockRejectedValue(new HubRequestError("Operations is paused.", 409, { error: "Operations is paused.", code: "paused" }));
  const onChanged = vi.fn(async () => undefined);
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={onChanged} onOpenReport={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Resolve and run" }));
  const message = await screen.findByText("Operations is paused.");
  expect(message.getAttribute("role")).toBe("alert");
  const card = screen.getByRole("listitem", { name: item.question });
  expect(card.contains(message)).toBe(true);
  expect(onChanged).not.toHaveBeenCalled();
  expect(within(card).getByRole("button", { name: /Investigate now/ })).toBeTruthy();
});

test("a failure that is not a refusal still goes to the list error line", async () => {
  const user = userEvent.setup();
  const item = withActions([investigate]);
  api.fetchOpsDecisions.mockImplementation(async (filter) => ((filter as { followUp?: string }).followUp === undefined ? [item] : []));
  api.updateOpsDecision.mockRejectedValue(new Error("Network down"));
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={vi.fn(async () => undefined)} onOpenReport={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: /Investigate now/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Resolve and run" }));
  expect((await screen.findByText("Network down")).getAttribute("role")).toBe("alert");
});

test("a follow-up whose action finished says so above Record outcome", () => {
  const item = withActions([investigate], { status: "resolved", chosenOption: "Investigate now", resolution: "Chosen: Investigate now", followUpAt: NOW - 1000, actionRun: run({ status: "completed", finishedAt: NOW - 1000, reportId: "rep2" }) });
  render(
    <ul>
      <FollowUpCard decision={item} projects={[project()]} now={NOW} busy={false} onPatch={vi.fn()} onOpenReport={vi.fn()} />
    </ul>,
  );
  const line = screen.getByRole("group", { name: "Action" });
  expect(line.textContent).toContain("Action finished: completed");
  const record = screen.getByRole("button", { name: "Record outcome" });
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
  expect((dialog.getByRole("button", { name: "Resolve and run" }) as HTMLButtonElement).disabled).toBe(false);
});
