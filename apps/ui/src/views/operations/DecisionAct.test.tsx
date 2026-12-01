import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import { TaskLinkProvider } from "../../operations-task-link";
import type { OpsActBody, OpsActOptions, OpsDecision, OpsDecisionActionRun } from "../../operations-types";
import { agent, decision, NOW, project } from "../../test-support/operations-fixtures";
import { DecisionCard, DecisionsInbox } from "./DecisionsInbox";
import { FollowUpCard } from "./FollowUpCard";

const api = vi.hoisted(() => ({
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  mergeOpsDecision: vi.fn(),
  fetchOpsDecisions: vi.fn<(filter?: unknown) => Promise<OpsDecision[]>>(),
  fetchOpsDecision: vi.fn<(id: string) => Promise<OpsDecision>>(),
  fetchOpsActOptions: vi.fn<(id: string) => Promise<OpsActOptions | null>>(),
  actOnOpsDecision: vi.fn<(id: string, body: OpsActBody) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const PLACEHOLDER = "<describe what to do>";
const suggestedPrompt = `Context: an Operations decision.\nQuestion: Handle the expiring certificate?\nOptions: Wait a week; Force the reissue\nChosen: not chosen yet\n\nTask: ${PLACEHOLDER}\n\nReport back what you changed and what you could not do.`;

const actOptions = (overrides: Partial<OpsActOptions> = {}): OpsActOptions => ({
  agents: [
    { id: "a2", name: "Zed", area: null, state: "active", suggested: false },
    { id: "a3", name: "Mira", area: "Finance", state: "active", suggested: true },
    { id: "a1", name: "Cost watcher", area: null, state: "draft", suggested: false },
  ],
  workspaces: [
    { name: "infra", repos: ["certs", "dns"] },
    { name: "web", repos: ["site"] },
  ],
  suggestedQuestion: "Handle the expiring certificate?",
  suggestedTitle: "Handle the expiring certificate?",
  suggestedPrompt,
  ...overrides,
});

const item = (overrides: Partial<OpsDecision> = {}): OpsDecision => decision({ id: "d1", question: "Handle the expiring certificate?", options: ["Wait a week", "Force the reissue"], actions: [], actionRun: null, ...overrides });

const ownerRun = (overrides: Partial<OpsDecisionActionRun> = {}): OpsDecisionActionRun => ({ option: null, origin: "owner", kind: "investigate", status: "running", startedAt: NOW - 125_000, finishedAt: null, agentRunId: "r1", reportId: null, taskId: null, error: null, ...overrides });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.updateOpsDecision.mockResolvedValue({});
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsActOptions.mockResolvedValue(actOptions());
  api.actOnOpsDecision.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const props = () => ({ agents: [agent()], projects: [project()], now: NOW, busy: false, onPatch: vi.fn(), onMerge: vi.fn(), onOpenReport: vi.fn() });

const renderCard = (decisionItem: OpsDecision, extra: Partial<Parameters<typeof DecisionCard>[0]> = {}) => {
  const onAct = vi.fn(async (_body: OpsActBody) => undefined);
  const shared = { ...props(), canAct: true, onAct, ...extra };
  render(
    <ul>
      <DecisionCard decision={decisionItem} {...shared} />
    </ul>,
  );
  return shared;
};

const inbox = (decisions: OpsDecision[], onChanged = vi.fn(async () => undefined)) => {
  api.fetchOpsDecisions.mockImplementation(async (filter) => ((filter as { followUp?: string }).followUp === undefined ? decisions : []));
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={onChanged} onOpenReport={vi.fn()} />);
  return onChanged;
};

const openInvestigate = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Investigate..." }));
  return within(await screen.findByRole("dialog", { name: "Investigate" }));
};

const openDelegate = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Delegate..." }));
  const dialog = within(await screen.findByRole("dialog", { name: "Delegate" }));
  await dialog.findByLabelText("Prompt");
  return dialog;
};

const fill = async (user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) => {
  await user.clear(field);
  await user.click(field);
  await user.paste(text);
};

test("a card gets a quiet Act on this row with Investigate and Delegate when the server supports it", () => {
  renderCard(item());
  const row = within(screen.getByRole("group", { name: "Run something first" }));
  expect(row.getByText("Run something first")).toBeTruthy();
  expect(row.getAllByRole("button").map((button) => button.textContent)).toEqual(["Investigate...", "Delegate..."]);
  expect(row.getByRole("button", { name: "Investigate..." }).className).toContain("act--focus");
});

test("the row is missing without server support, on a merged duplicate and without a handler", () => {
  const { unmount } = render(
    <ul>
      <DecisionCard decision={item()} {...props()} />
    </ul>,
  );
  expect(screen.queryByRole("group", { name: "Run something first" })).toBeNull();
  unmount();
  renderCard(item({ status: "resolved", duplicateOf: "d9", resolution: "Duplicate of d9" }));
  expect(screen.queryByRole("group", { name: "Run something first" })).toBeNull();
});

test("the row shows on every status except a merged duplicate", () => {
  for (const status of ["open", "acknowledged", "snoozed", "resolved"] as const) {
    const { unmount } = render(
      <ul>
        <DecisionCard decision={item({ status, chosenOption: status === "resolved" ? "Wait a week" : null, resolution: status === "resolved" ? "Chosen: Wait a week" : null, snoozedUntil: status === "snoozed" ? NOW + 86_400_000 : null })} {...props()} canAct onAct={vi.fn()} />
      </ul>,
    );
    expect(screen.getByRole("group", { name: "Run something first" })).toBeTruthy();
    unmount();
  }
});

test("the inbox shows the row once the support probe answers", async () => {
  inbox([item()]);
  expect(await screen.findByRole("group", { name: "Run something first" })).toBeTruthy();
  expect(api.fetchOpsActOptions).toHaveBeenCalledWith("d1");
});

test("the inbox hides the row when the server has no act-options route", async () => {
  api.fetchOpsActOptions.mockResolvedValue(null);
  inbox([item()]);
  await screen.findByRole("list", { name: "Open decisions" });
  await waitFor(() => expect(api.fetchOpsActOptions).toHaveBeenCalled());
  expect(screen.queryByRole("group", { name: "Run something first" })).toBeNull();
});

test("the inbox hides the row when the probe fails", async () => {
  api.fetchOpsActOptions.mockRejectedValue(new HubRequestError("boom", 500, null));
  inbox([item()]);
  await screen.findByRole("list", { name: "Open decisions" });
  await waitFor(() => expect(api.fetchOpsActOptions).toHaveBeenCalled());
  expect(screen.queryByRole("group", { name: "Run something first" })).toBeNull();
});

test("the investigate dialog is prefilled, orders the suggested assistants first and marks them", async () => {
  const user = userEvent.setup();
  renderCard(item());
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  const select = dialog.getByLabelText("Assistant") as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toEqual(["Mira · Finance (suggested)", "Zed", "Cost watcher (draft)"]);
  expect(select.value).toBe("a3");
  expect((dialog.getByLabelText("Question") as HTMLTextAreaElement).value).toBe("Handle the expiring certificate?");
  expect(dialog.getByText("32 of 1000 characters")).toBeTruthy();
  expect(dialog.getByText("Runs an assistant: costs like one run.")).toBeTruthy();
  expect(dialog.getAllByRole("button").map((button) => button.textContent)).toEqual(["Cancel", "Run investigation"]);
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" }));
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(false);
});

test("investigating sends the typed question to the chosen assistant and does not resolve", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  await user.selectOptions(dialog.getByLabelText("Assistant"), "a2");
  await fill(user, dialog.getByLabelText("Question"), "  Which region is behind the drop?  ");
  expect(dialog.queryByLabelText("Chosen option")).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalledTimes(1));
  expect(shared.onAct).toHaveBeenCalledWith({ kind: "investigate", agentId: "a2", question: "Which region is behind the drop?" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the question needs text and at most 1000 characters, with a counter", async () => {
  const user = userEvent.setup();
  renderCard(item());
  const dialog = await openInvestigate(user);
  const area = await dialog.findByLabelText("Question");
  await user.clear(area);
  expect(dialog.getByText("The question is required.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(area);
  await user.paste("q".repeat(1001));
  expect(dialog.getByText("1001 of 1000 characters")).toBeTruthy();
  expect(dialog.getByText("The question can have up to 1000 characters. It has 1001.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(true);
});

test("Also resolve is off by default, reveals the option, note and follow-up, and sends them", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  const checkbox = dialog.getByRole("checkbox", { name: "Also decide this now" }) as HTMLInputElement;
  expect(checkbox.checked).toBe(false);
  expect(dialog.queryByLabelText("Chosen option")).toBeNull();
  await user.click(checkbox);
  const option = dialog.getByLabelText("Chosen option") as HTMLSelectElement;
  expect([...option.options].map((entry) => entry.textContent)).toEqual(["No option (resolve without one)", "Wait a week", "Force the reissue"]);
  await user.selectOptions(option, "Force the reissue");
  await user.click(dialog.getByLabelText("Note (optional)"));
  await user.paste("Looking into it");
  const days = dialog.getByLabelText("Days until the follow-up") as HTMLInputElement;
  expect(days.value).toBe("7");
  await fill(user, days, "3");
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalled());
  expect(shared.onAct).toHaveBeenCalledWith({ kind: "investigate", agentId: "a3", question: "Handle the expiring certificate?", resolve: true, chosenOption: "Force the reissue", resolution: "Chosen: Force the reissue. Looking into it", followUpInDays: 3 });
});

test("resolving with no option and no follow-up sends only resolve", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  await user.click(dialog.getByRole("checkbox", { name: "Also decide this now" }));
  await user.click(dialog.getByRole("checkbox", { name: "Check the result in" }));
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalled());
  expect(shared.onAct).toHaveBeenCalledWith({ kind: "investigate", agentId: "a3", question: "Handle the expiring certificate?", resolve: true });
});

test("a bad follow-up or a long note blocks the run while Also resolve is on", async () => {
  const user = userEvent.setup();
  renderCard(item());
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  await user.click(dialog.getByRole("checkbox", { name: "Also decide this now" }));
  await fill(user, dialog.getByLabelText("Days until the follow-up"), "0");
  expect(dialog.getByText("Days must be a whole number from 1 to 365.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(true);
  await fill(user, dialog.getByLabelText("Days until the follow-up"), "2");
  await user.click(dialog.getByLabelText("Note (optional)"));
  await user.paste("n".repeat(2001));
  expect(dialog.getByText("The resolution note can have up to 2000 characters. It has 2001.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(true);
});

test("on a resolved decision the Also resolve block is not shown", async () => {
  const user = userEvent.setup();
  renderCard(item({ status: "resolved", chosenOption: "Wait a week", resolution: "Chosen: Wait a week" }));
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  expect(dialog.queryByRole("checkbox", { name: "Also decide this now" })).toBeNull();
  const delegate = within(document.body);
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await user.click(delegate.getByRole("button", { name: "Delegate..." }));
  const second = within(await screen.findByRole("dialog", { name: "Delegate" }));
  await second.findByLabelText("Prompt");
  expect(second.queryByRole("checkbox", { name: "Also decide this now" })).toBeNull();
});

test("the dialog says so and offers to try again when the options cannot be loaded", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockRejectedValue(new HubRequestError("The Hub is busy.", 500, null));
  renderCard(item());
  await user.click(screen.getByRole("button", { name: "Investigate..." }));
  const dialog = within(await screen.findByRole("dialog", { name: "Investigate" }));
  expect((await dialog.findByText("The Hub is busy.")).getAttribute("role")).toBe("alert");
  api.fetchOpsActOptions.mockResolvedValue(actOptions());
  await user.click(dialog.getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("Question")).toBeTruthy();
});

test("the dialog explains an older server that has no act-options route", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockResolvedValue(null);
  renderCard(item());
  await user.click(screen.getByRole("button", { name: "Investigate..." }));
  expect(await screen.findByText("This Hub version cannot start an action from a decision.")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the delegate dialog is prefilled, its repo list follows the workspace and the cost note is shown", async () => {
  const user = userEvent.setup();
  renderCard(item());
  const dialog = await openDelegate(user);
  const workspace = dialog.getByLabelText("Workspace") as HTMLSelectElement;
  expect([...workspace.options].map((option) => option.textContent)).toEqual(["Pick a workspace", "infra", "web"]);
  const repo = dialog.getByLabelText("Repo (optional)") as HTMLSelectElement;
  expect(repo.disabled).toBe(true);
  await user.selectOptions(workspace, "infra");
  expect([...repo.options].map((option) => option.textContent)).toEqual(["No repo (run in the workspace)", "certs", "dns"]);
  await user.selectOptions(repo, "dns");
  await user.selectOptions(workspace, "web");
  expect(repo.value).toBe("");
  expect([...repo.options].map((option) => option.textContent)).toEqual(["No repo (run in the workspace)", "site"]);
  expect((dialog.getByLabelText("Title") as HTMLInputElement).value).toBe("Handle the expiring certificate?");
  const prompt = dialog.getByLabelText("Prompt") as HTMLTextAreaElement;
  expect(prompt.value).toBe(suggestedPrompt);
  expect(prompt.className).toContain("ops__monoarea");
  expect(dialog.getByText("Starts a Claude task in that workspace with its own permissions.")).toBeTruthy();
  expect(dialog.getAllByRole("button").map((button) => button.textContent)).toEqual(["Cancel", "Start task"]);
});

test("Start task stays disabled while the Task line is the placeholder and until a workspace is picked", async () => {
  const user = userEvent.setup();
  renderCard(item());
  const dialog = await openDelegate(user);
  const start = dialog.getByRole("button", { name: "Start task" }) as HTMLButtonElement;
  await user.selectOptions(dialog.getByLabelText("Workspace"), "infra");
  expect(start.disabled).toBe(true);
  expect(dialog.getByText("Replace the line after “Task:” with what the task must do.")).toBeTruthy();
  const prompt = dialog.getByLabelText("Prompt") as HTMLTextAreaElement;
  await fill(user, prompt, suggestedPrompt.replace(PLACEHOLDER, ""));
  expect(start.disabled).toBe(true);
  await fill(user, prompt, suggestedPrompt.replace(PLACEHOLDER, "Reissue the certificate and report the expiry"));
  expect(start.disabled).toBe(false);
  expect(dialog.queryByText("Replace the line after “Task:” with what the task must do.")).toBeNull();
  await user.selectOptions(dialog.getByLabelText("Workspace"), "");
  expect(start.disabled).toBe(true);
});

test("a prompt written without a Task line is accepted once it has text, and an empty one is not", async () => {
  const user = userEvent.setup();
  renderCard(item());
  const dialog = await openDelegate(user);
  await user.selectOptions(dialog.getByLabelText("Workspace"), "infra");
  const prompt = dialog.getByLabelText("Prompt");
  await fill(user, prompt, "Rotate the certificate and report back");
  expect((dialog.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(false);
  await user.clear(prompt);
  expect((dialog.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(true);
  expect(dialog.getByText("The prompt is required.")).toBeTruthy();
});

test("delegating sends the workspace, repo, title and the edited prompt, and resolves when asked", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  const dialog = await openDelegate(user);
  await user.selectOptions(dialog.getByLabelText("Workspace"), "infra");
  await user.selectOptions(dialog.getByLabelText("Repo (optional)"), "certs");
  await fill(user, dialog.getByLabelText("Title"), "  Reissue it  ");
  const edited = suggestedPrompt.replace(PLACEHOLDER, "Reissue the certificate");
  await fill(user, dialog.getByLabelText("Prompt"), edited);
  await user.click(dialog.getByRole("checkbox", { name: "Also decide this now" }));
  await user.selectOptions(dialog.getByLabelText("Chosen option"), "Wait a week");
  await user.click(dialog.getByRole("button", { name: "Start task" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalled());
  expect(shared.onAct).toHaveBeenCalledWith({ kind: "delegate", workspace: "infra", repo: "certs", title: "Reissue it", prompt: edited, resolve: true, chosenOption: "Wait a week", resolution: "Chosen: Wait a week", followUpInDays: 7 });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("without a repo and without resolving only the task fields are sent", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  const dialog = await openDelegate(user);
  await user.selectOptions(dialog.getByLabelText("Workspace"), "web");
  const edited = suggestedPrompt.replace(PLACEHOLDER, "Fix it");
  await fill(user, dialog.getByLabelText("Prompt"), edited);
  await user.click(dialog.getByRole("button", { name: "Start task" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalled());
  expect(shared.onAct).toHaveBeenCalledWith({ kind: "delegate", workspace: "web", title: "Handle the expiring certificate?", prompt: edited });
});

test("the title is limited to 120 characters and the prompt to 20,000, with counters", async () => {
  const user = userEvent.setup();
  renderCard(item());
  const dialog = await openDelegate(user);
  await user.selectOptions(dialog.getByLabelText("Workspace"), "infra");
  await fill(user, dialog.getByLabelText("Title"), "t".repeat(121));
  expect(dialog.getByText("The title can have up to 120 characters. It has 121.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(true);
  await fill(user, dialog.getByLabelText("Title"), "ok");
  await fill(user, dialog.getByLabelText("Prompt"), `Task: do it\n${"p".repeat(20_000)}`);
  expect(dialog.getByText("20012 of 20000 characters")).toBeTruthy();
  expect(dialog.getByText("The prompt can have up to 20000 characters. It has 20012.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled).toBe(true);
});

test.each([
  ["investigate", "Run investigation"],
  ["delegate", "Start task"],
])("the %s dialog stays open and busy while in flight and closes on success", async (mode, label) => {
  const user = userEvent.setup();
  let finish: () => void = () => undefined;
  const onAct = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  renderCard(item(), { onAct });
  const dialog = mode === "investigate" ? await openInvestigate(user) : await openDelegate(user);
  if (mode === "delegate") {
    await user.selectOptions(dialog.getByLabelText("Workspace"), "infra");
    await fill(user, dialog.getByLabelText("Prompt"), suggestedPrompt.replace(PLACEHOLDER, "Do it"));
  } else await dialog.findByLabelText("Question");
  await user.click(dialog.getByRole("button", { name: label }));
  expect(dialog.getByRole("button", { name: "Starting..." })).toBeTruthy();
  for (const button of dialog.getAllByRole("button")) expect((button as HTMLButtonElement).disabled).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeTruthy();
  finish();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test.each([
  ["paused", "Operations is paused."],
  ["agent-unavailable", "That assistant is busy."],
  ["run-limit", "The daily run limit is reached."],
  ["workspace-missing", "The workspace is gone."],
  ["already-ran", "An action of this decision is still running."],
  ["start-failed", "The task could not be started."],
  ["invalid-transition", "The decision is already resolved."],
])("a %s refusal shows the server message inside the open dialog and leaves it usable", async (code, message) => {
  const user = userEvent.setup();
  const onAct = vi.fn(async () => {
    throw new HubRequestError(message, 409, { error: message, code });
  });
  renderCard(item(), { onAct });
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  const alert = await dialog.findByText(message);
  expect(alert.getAttribute("role")).toBe("alert");
  expect((dialog.getByRole("button", { name: "Run investigation" }) as HTMLButtonElement).disabled).toBe(false);
  expect((dialog.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(false);
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a refusal from the inbox keeps the dialog open, reloads the list and the card stays as it was", async () => {
  const user = userEvent.setup();
  api.actOnOpsDecision.mockRejectedValue(new HubRequestError("Operations is paused.", 409, { error: "Operations is paused.", code: "paused" }));
  const onChanged = inbox([item()]);
  await screen.findByRole("group", { name: "Run something first" });
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  expect(await dialog.findByText("Operations is paused.")).toBeTruthy();
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(api.actOnOpsDecision).toHaveBeenCalledWith("d1", { kind: "investigate", agentId: "a3", question: "Handle the expiring certificate?" });
});

test("a success from the inbox posts the body, reloads the list and closes the dialog", async () => {
  const user = userEvent.setup();
  const onChanged = inbox([item()]);
  await screen.findByRole("group", { name: "Run something first" });
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(api.actOnOpsDecision).toHaveBeenCalledTimes(1);
});

test("a run started by the owner shows the status line labelled Started by you, on an open decision too", () => {
  renderCard(item({ actionRun: ownerRun(), actionHistory: [ownerRun()] }));
  const line = within(screen.getByRole("group", { name: "Action" }));
  expect(line.getByRole("status").textContent).toBe("Investigating with an assistant · started 2m ago · 2m 5s");
  expect(line.getByText("Started by you")).toBeTruthy();
  expect(line.queryByText(/Earlier actions/)).toBeNull();
});

test("a run that came from an option, or from an older server, has no Started by you label", () => {
  const { unmount } = render(
    <ul>
      <DecisionCard decision={item({ status: "resolved", chosenOption: "Wait a week", resolution: "x", actionRun: ownerRun({ origin: "option", option: "Wait a week" }) })} {...props()} />
    </ul>,
  );
  expect(screen.queryByText("Started by you")).toBeNull();
  unmount();
  render(
    <ul>
      <DecisionCard decision={item({ status: "resolved", chosenOption: "Wait a week", resolution: "x", actionRun: { ...ownerRun(), origin: undefined, option: "Wait a week" } })} {...props()} />
    </ul>,
  );
  expect(screen.queryByText("Started by you")).toBeNull();
  expect(screen.getByText(/Investigating with/)).toBeTruthy();
});

test("a finished owner investigation links to its report and a delegated one to its task", async () => {
  const user = userEvent.setup();
  const done = ownerRun({ status: "completed", finishedAt: NOW - 5_000, reportId: "rep9" });
  const shared = renderCard(item({ actionRun: done, actionHistory: [done] }));
  await user.click(screen.getByRole("button", { name: "Open full report" }));
  expect(shared.onOpenReport).toHaveBeenCalledWith("rep9");
  const task = ownerRun({ kind: "delegate", status: "completed", finishedAt: NOW, agentRunId: null, taskId: "t7" });
  const openTask = vi.fn();
  render(
    <TaskLinkProvider value={openTask}>
      <ul>
        <DecisionCard decision={item({ id: "d2", question: "Another one?", actionRun: task, actionHistory: [task] })} {...props()} />
      </ul>
    </TaskLinkProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Open task" }));
  expect(openTask).toHaveBeenCalledWith("t7");
});

test("a collapsed Earlier actions list shows the older runs when the history has more than one entry", async () => {
  const user = userEvent.setup();
  const latest = ownerRun({ startedAt: NOW - 10_000, status: "failed", finishedAt: NOW - 1_000, error: "The agent was archived", agentRunId: "r3" });
  const second = ownerRun({ startedAt: NOW - 400_000, finishedAt: NOW - 300_000, status: "completed", reportId: "rep2", agentRunId: "r2" });
  const first = ownerRun({ origin: "option", option: "Wait a week", startedAt: NOW - 900_000, finishedAt: NOW - 800_000, status: "completed", kind: "delegate", agentRunId: null, taskId: "t1" });
  const shared = renderCard(item({ actionRun: latest, actionHistory: [latest, second, first] }));
  const details = screen.getByText("Earlier actions (2)").closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  await user.click(screen.getByText("Earlier actions (2)"));
  expect(details.open).toBe(true);
  const list = within(screen.getByRole("list", { name: "Earlier actions" }));
  const rows = list.getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual(["Investigation started by you: completed · 1m 40sOpen full report", "Task for Wait a week: completed · 1m 40s" + "Task t1"]);
  await user.click(list.getByRole("button", { name: "Open earlier report" }));
  expect(shared.onOpenReport).toHaveBeenCalledWith("rep2");
  expect(screen.queryAllByRole("button", { name: "Open full report" })).toHaveLength(0);
  expect(screen.getByText("The agent was archived")).toBeTruthy();
});

test("a decision from an older server, with no history, shows no Earlier actions", () => {
  renderCard(item({ status: "resolved", chosenOption: "Wait a week", resolution: "x", actionRun: { ...ownerRun(), origin: undefined, option: "Wait a week" } }));
  expect(screen.queryByText(/Earlier actions/)).toBeNull();
});

test("a follow-up card offers the same row and sends the action through its handler", async () => {
  const user = userEvent.setup();
  const onAct = vi.fn(async (_body: OpsActBody) => undefined);
  const done = item({ status: "resolved", chosenOption: "Wait a week", resolution: "x", followUpAt: NOW - 1000, actionRun: ownerRun({ status: "completed", finishedAt: NOW - 1000, reportId: "rep2" }) });
  render(
    <ul>
      <FollowUpCard decision={done} projects={[project()]} now={NOW} busy={false} canAct onAct={onAct} onPatch={vi.fn()} onOpenReport={vi.fn()} />
    </ul>,
  );
  const dialog = await openInvestigate(user);
  await dialog.findByLabelText("Question");
  expect(dialog.queryByRole("checkbox", { name: "Also decide this now" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(onAct).toHaveBeenCalledWith({ kind: "investigate", agentId: "a3", question: "Handle the expiring certificate?" }));
});

test("a follow-up card without support shows no row", () => {
  render(
    <ul>
      <FollowUpCard decision={item({ status: "resolved", followUpAt: NOW - 1000 })} projects={[project()]} now={NOW} busy={false} onPatch={vi.fn()} onOpenReport={vi.fn()} />
    </ul>,
  );
  expect(screen.queryByRole("group", { name: "Run something first" })).toBeNull();
});

test("a decision question with its own Task: line does not confuse the check of the template's Task line", async () => {
  const user = userEvent.setup();
  const tricky = `Context: an Operations decision.\nQuestion: Handle it?\nTask: rotate the key by hand\nOptions: Wait a week; Force the reissue\nChosen: not chosen yet\n\nTask: ${PLACEHOLDER}\n\nReport back what you changed and what you could not do.`;
  api.fetchOpsActOptions.mockResolvedValue(actOptions({ suggestedPrompt: tricky }));
  renderCard(item());
  const dialog = await openDelegate(user);
  await user.selectOptions(dialog.getByLabelText("Workspace"), "infra");
  const start = dialog.getByRole("button", { name: "Start task" }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  expect(dialog.getByText("Replace the line after “Task:” with what the task must do.")).toBeTruthy();
  const edited = tricky.replace(`Task: ${PLACEHOLDER}`, "Task: Reissue the certificate");
  await fill(user, dialog.getByLabelText("Prompt"), edited);
  expect(start.disabled).toBe(false);
  await fill(user, dialog.getByLabelText("Prompt"), tricky.replace(`Task: ${PLACEHOLDER}`, "Task: "));
  expect(start.disabled).toBe(true);
});
