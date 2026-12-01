import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import { RemoteProvider, RemoteStore } from "../../operations-remote";
import { DecisionUndoProvider } from "../../operations-undo";
import type { OpsActBody, OpsActOptions, OpsDecision, OpsDecisionAction } from "../../operations-types";
import { agent, decision, NOW, project } from "../../test-support/operations-fixtures";
import { DecisionCard, DecisionsInbox } from "./DecisionsInbox";

const api = vi.hoisted(() => ({
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  mergeOpsDecision: vi.fn(),
  fetchOpsDecisions: vi.fn<(filter?: unknown) => Promise<OpsDecision[]>>(),
  fetchOpsDecision: vi.fn<(id: string) => Promise<OpsDecision>>(),
  fetchOpsActOptions: vi.fn<(id: string) => Promise<OpsActOptions | null>>(),
  actOnOpsDecision: vi.fn<(id: string, body: OpsActBody) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const options = (overrides: Partial<OpsActOptions> = {}): OpsActOptions => ({
  agents: [
    { id: "a2", name: "Zed", area: null, state: "active", suggested: false },
    { id: "a3", name: "Mira", area: "Finance", state: "active", suggested: true },
  ],
  workspaces: [{ name: "infra", repos: ["certs"] }],
  suggestedQuestion: "Keep the item?",
  suggestedTitle: "Keep the item?",
  suggestedPrompt: "Context: x\n\nTask: <describe what to do>\n\nReport back.",
  ...overrides,
});

const item = (overrides: Partial<OpsDecision> = {}): OpsDecision => decision({ id: "d1", question: "Keep the item?", options: ["Keep", "Remove"], actions: [], actionRun: null, ...overrides });

const stored: OpsDecisionAction = { option: "Keep", kind: "investigate", agentId: "a1", question: "Why?" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.updateOpsDecision.mockResolvedValue({});
  api.fetchOpsDecisions.mockResolvedValue([]);
  api.fetchOpsActOptions.mockResolvedValue(options());
  api.actOnOpsDecision.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

const props = () => ({ agents: [agent()], projects: [project()], now: NOW, busy: false, onPatch: vi.fn(), onMerge: vi.fn(), onOpenReport: vi.fn() });

const renderCard = (decisionItem: OpsDecision, extra: Partial<Parameters<typeof DecisionCard>[0]> = {}, wrap: (node: ReactNode) => ReactNode = (node) => node) => {
  const onAct = vi.fn(async (_body: OpsActBody) => undefined);
  const shared = { ...props(), canAct: true, onAct, ...extra };
  render(
    wrap(
      <ul>
        <DecisionCard decision={decisionItem} {...shared} />
      </ul>,
    ),
  );
  return shared;
};

const choose = () => within(screen.getByRole("dialog", { name: "Choose this option" }));

test("the choose dialog offers Investigate with the first suggested assistant and Delegate, and says nothing runs", async () => {
  const user = userEvent.setup();
  renderCard(item());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  const dialog = choose();
  expect(dialog.getByText("Nothing runs for this option.")).toBeTruthy();
  const block = within(await dialog.findByRole("region", { name: "Want something to run?" }));
  expect(block.getAllByRole("button").map((button) => button.textContent)).toEqual(["Investigate with Mira...", "Delegate..."]);
  expect(dialog.getAllByRole("button").map((button) => button.textContent)).toEqual(["Investigate with Mira...", "Delegate...", "Cancel", "Decide only"]);
  expect((dialog.getByRole("checkbox", { name: "Check the result in" }) as HTMLInputElement).checked).toBe(false);
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" }));
});

test("the Want something to run block is hidden on an older hub, when the card cannot act and when the options fail to load", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockResolvedValue(null);
  const { unmount } = render(
    <ul>
      <DecisionCard decision={item()} {...props()} canAct onAct={vi.fn()} />
    </ul>,
  );
  await user.click(screen.getByRole("button", { name: "Keep" }));
  await waitFor(() => expect(api.fetchOpsActOptions).toHaveBeenCalled());
  expect(screen.queryByRole("region", { name: "Want something to run?" })).toBeNull();
  expect(choose().getByRole("button", { name: "Decide only" })).toBeTruthy();
  unmount();
  api.fetchOpsActOptions.mockReset();
  render(
    <ul>
      <DecisionCard decision={item()} {...props()} />
    </ul>,
  );
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(api.fetchOpsActOptions).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Want something to run?" })).toBeNull();
  await user.click(choose().getByRole("button", { name: "Cancel" }));
  api.fetchOpsActOptions.mockRejectedValue(new HubRequestError("boom", 500, null));
  await user.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Want something to run?" })).toBeNull());
});

test("with no assistant the block still offers Delegate", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockResolvedValue(options({ agents: [] }));
  renderCard(item());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  const block = within(await choose().findByRole("region", { name: "Want something to run?" }));
  expect(block.getAllByRole("button").map((button) => button.textContent)).toEqual(["Delegate..."]);
});

test("Investigate with... switches to the Investigate dialog with Also decide this now UNTICKED, and ticking it brings the option, the note and the follow-up along", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  await user.click(screen.getByRole("button", { name: "Remove" }));
  const dialog = choose();
  await user.click(dialog.getByLabelText("Note (optional)"));
  await user.paste("Too costly");
  await user.click(dialog.getByRole("checkbox", { name: "Check the result in" }));
  await user.click(await dialog.findByRole("button", { name: "Investigate with Mira..." }));
  expect(screen.queryByRole("dialog", { name: "Choose this option" })).toBeNull();
  const investigate = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await investigate.findByLabelText("Question");
  const box = investigate.getByRole("checkbox", { name: "Also decide this now" }) as HTMLInputElement;
  expect(box.checked).toBe(false);
  expect(investigate.queryByLabelText("Chosen option")).toBeNull();
  await user.click(box);
  expect((investigate.getByLabelText("Chosen option") as HTMLSelectElement).value).toBe("Remove");
  expect((investigate.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Too costly");
  expect((investigate.getByRole("checkbox", { name: "Check the result in" }) as HTMLInputElement).checked).toBe(true);
  await user.click(investigate.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalledTimes(1));
  expect(shared.onAct).toHaveBeenCalledWith({ kind: "investigate", agentId: "a3", question: "Keep the item?", resolve: true, chosenOption: "Remove", resolution: "Chosen: Remove. Too costly", followUpInDays: 7 });
});

test("an investigation started from the choose dialog does not decide by default and sends only the investigation", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  await user.click(await choose().findByRole("button", { name: "Investigate with Mira..." }));
  const investigate = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await investigate.findByLabelText("Question");
  expect((investigate.getByRole("checkbox", { name: "Also decide this now" }) as HTMLInputElement).checked).toBe(false);
  expect(investigate.queryByLabelText("Chosen option")).toBeNull();
  await user.click(investigate.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalledWith({ kind: "investigate", agentId: "a3", question: "Keep the item?" }));
});

test("Delegate... switches to the Delegate dialog with the option preselected", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  await user.click(await choose().findByRole("button", { name: "Delegate..." }));
  const delegate = within(await screen.findByRole("dialog", { name: "Delegate" }));
  await delegate.findByLabelText("Prompt");
  expect((delegate.getByRole("checkbox", { name: "Also decide this now" }) as HTMLInputElement).checked).toBe(true);
  expect((delegate.getByLabelText("Chosen option") as HTMLSelectElement).value).toBe("Keep");
  await user.selectOptions(delegate.getByLabelText("Workspace"), "infra");
  const prompt = delegate.getByLabelText("Prompt");
  await user.clear(prompt);
  await user.click(prompt);
  await user.paste("Task: renew the certificate");
  await user.click(delegate.getByRole("button", { name: "Start task" }));
  await waitFor(() => expect(shared.onAct).toHaveBeenCalledTimes(1));
  expect(shared.onAct).toHaveBeenCalledWith({ kind: "delegate", workspace: "infra", title: "Keep the item?", prompt: "Task: renew the certificate", resolve: true, chosenOption: "Keep", resolution: "Chosen: Keep" });
});

const wrapUndo = (offer: (id: string, started: boolean) => void) => (node: ReactNode) => <DecisionUndoProvider value={offer}>{node}</DecisionUndoProvider>;

test("deciding offers the undo, as plain when nothing started", async () => {
  const user = userEvent.setup();
  const offer = vi.fn();
  renderCard(item(), { onPatchStrict: async () => undefined }, wrapUndo(offer));
  await user.click(screen.getByRole("button", { name: "Keep" }));
  await user.click(choose().getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(offer).toHaveBeenCalledWith("d1", false));
  expect(offer).toHaveBeenCalledTimes(1);
});

test("deciding with a stored action offers the undo as started only for Decide and run", async () => {
  const user = userEvent.setup();
  const offer = vi.fn();
  renderCard(item({ actions: [stored] }), { onPatchStrict: async () => undefined }, wrapUndo(offer));
  await user.click(screen.getByRole("button", { name: /Keep/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(offer).toHaveBeenLastCalledWith("d1", false));
  await user.click(screen.getByRole("button", { name: /Keep/ }));
  await user.click(await within(screen.getByRole("dialog")).findByRole("button", { name: "Decide and run" }));
  await waitFor(() => expect(offer).toHaveBeenLastCalledWith("d1", true));
  expect(offer).toHaveBeenCalledTimes(2);
});

test("the inline Decide offers the undo, and a refusal shows inside the card with no undo", async () => {
  const user = userEvent.setup();
  const offer = vi.fn();
  const onPatchStrict = vi.fn<(patch: unknown) => Promise<void>>().mockRejectedValueOnce(new HubRequestError("Not allowed", 409, null)).mockResolvedValue(undefined);
  renderCard(item(), { onPatchStrict }, wrapUndo(offer));
  await user.click(screen.getByRole("button", { name: "Decide" }));
  await user.click(screen.getByRole("button", { name: "Decide" }));
  expect((await screen.findByText("Not allowed")).getAttribute("role")).toBe("alert");
  expect(offer).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Decide" }));
  await waitFor(() => expect(offer).toHaveBeenCalledWith("d1", false));
});

test("an act that also decides offers the undo as started, one that does not decide offers none", async () => {
  const user = userEvent.setup();
  const offer = vi.fn();
  renderCard(item(), {}, wrapUndo(offer));
  await user.click(screen.getByRole("button", { name: "Keep" }));
  await user.click(await choose().findByRole("button", { name: "Investigate with Mira..." }));
  const first = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await first.findByLabelText("Question");
  await user.click(first.getByRole("checkbox", { name: "Also decide this now" }));
  await user.click(first.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(offer).toHaveBeenCalledWith("d1", true));
  offer.mockClear();
  await user.click(screen.getByRole("button", { name: "Investigate..." }));
  const second = within(await screen.findByRole("dialog", { name: "Investigate" }));
  await second.findByLabelText("Question");
  await user.click(second.getByRole("button", { name: "Run investigation" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(offer).not.toHaveBeenCalled();
});

test("a card without an undo provider decides without any toast", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  await user.click(choose().getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(shared.onPatch).toHaveBeenCalledTimes(1));
});

test("the card says what deciding does, puts Run something first right under the options and renames the buttons", () => {
  renderCard(item());
  const hint = screen.getByText("Deciding records your choice. Nothing runs unless an option shows ▶ or you use the buttons below.");
  const options = screen.getByRole("group", { name: "Resolve with an option" });
  const row = screen.getByRole("group", { name: "Run something first" });
  const decide = screen.getByRole("button", { name: "Decide" });
  expect(options.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(hint.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(row.compareDocumentPosition(decide) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: /Check the result in/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
  expect(within(row).getByRole("button", { name: "Investigate..." }).className).toContain("act--focus");
});

test("a decided card has no such sentence and a decision with no options has none either", () => {
  renderCard(item({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep" }));
  expect(screen.queryByText(/Deciding records your choice/)).toBeNull();
});

test("a decided card without an outcome offers It worked and It did not work, one with an outcome does not", async () => {
  const user = userEvent.setup();
  const shared = renderCard(item({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep" }));
  expect(screen.getByText("Reopens the decision")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "It worked" }));
  expect(shared.onPatch).toHaveBeenCalledWith({ status: "resolved", worked: true });
  await user.type(screen.getByPlaceholderText("What happened?"), "Still failing");
  await user.click(screen.getByRole("button", { name: "It did not work" }));
  expect(shared.onPatch).toHaveBeenLastCalledWith({ status: "resolved", worked: false, outcome: "Still failing" });
});

test("a decided card with an outcome, and a duplicate, offer no verdict", () => {
  const { unmount } = render(
    <ul>
      <DecisionCard decision={item({ status: "resolved", outcome: "Done by hand", outcomeAt: NOW })} {...props()} />
    </ul>,
  );
  expect(screen.queryByRole("button", { name: "It worked" })).toBeNull();
  unmount();
  render(
    <ul>
      <DecisionCard decision={item({ status: "resolved", duplicateOf: "d9" })} {...props()} />
    </ul>,
  );
  expect(screen.queryByRole("button", { name: "It worked" })).toBeNull();
});

test("a reopened card shows a collapsed Earlier attempts list with the date, the option and the outcome", async () => {
  const user = userEvent.setup();
  const attempts = [
    { at: Date.UTC(2026, 10, 28, 12), chosenOption: "Keep", resolution: "Chosen: Keep", outcome: "The drop continued", actionKind: "investigate" as const, actionStatus: "completed" as const },
    { at: Date.UTC(2026, 10, 20, 12), chosenOption: null, resolution: null, outcome: null, actionKind: null, actionStatus: null },
  ];
  renderCard(item({ attempts }));
  const details = screen.getByText("Earlier attempts (2)").closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  await user.click(screen.getByText("Earlier attempts (2)"));
  const rows = within(screen.getByRole("list", { name: "Earlier attempts" })).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual(["2026-11-28 · Chose Keep · The drop continued", "2026-11-20 · Chose no option · No note"]);
});

test("a decision from an older hub, with no done or attempts, renders as before", () => {
  renderCard(item());
  expect(screen.queryByText("Done")).toBeNull();
  expect(screen.queryByText(/Earlier attempts/)).toBeNull();
});

test("a done decision shows a Done chip next to Decided", () => {
  renderCard(item({ status: "resolved", done: true, outcome: "Worked.", outcomeAt: NOW }));
  expect(screen.getByText("Decided")).toBeTruthy();
  expect(screen.getByText("Done").className).toContain("chip");
});

const inbox = async (items: OpsDecision[]) => {
  api.fetchOpsDecisions.mockImplementation(async (filter) => ((filter as { followUp?: string }).followUp === undefined ? items.filter((entry) => (filter as { status?: string }).status === undefined || entry.status === (filter as { status?: string }).status) : []));
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={vi.fn(async () => undefined)} onOpenReport={vi.fn()} />);
  await screen.findByRole("group", { name: "Decision status" });
};

test("the filter row says Decided and has a Done filter that splits the resolved decisions", async () => {
  const user = userEvent.setup();
  await inbox([item({ id: "r1", question: "Decided one?", status: "resolved" }), item({ id: "r2", question: "Done one?", status: "resolved", done: true, outcome: "Worked.", outcomeAt: NOW }), item({ id: "o1", question: "Open one?" })]);
  const filter = within(screen.getByRole("group", { name: "Decision status" }));
  expect(filter.getAllByRole("button").map((button) => button.textContent?.replace(/\d+$/, ""))).toEqual(["Open", "Acknowledged", "Snoozed", "Decided", "Done"]);
  expect(filter.queryByRole("button", { name: /^Resolved/ })).toBeNull();
  await user.click(filter.getByRole("button", { name: /^Decided/ }));
  const decided = within(await screen.findByRole("list", { name: "Decided decisions" }));
  expect(decided.getAllByRole("listitem").map((row) => row.getAttribute("aria-label")).filter(Boolean)).toEqual(["Decided one?"]);
  expect(filter.getByRole("button", { name: /^Decided/ }).textContent).toBe("Decided1");
  await user.click(filter.getByRole("button", { name: /^Done/ }));
  const done = within(await screen.findByRole("list", { name: "Done decisions" }));
  expect(done.getAllByRole("listitem").map((row) => row.getAttribute("aria-label")).filter(Boolean)).toEqual(["Done one?"]);
  expect(filter.getByRole("button", { name: /^Done/ }).textContent).toBe("Done1");
});

test("the Done and Decided filters have their own empty messages", async () => {
  const user = userEvent.setup();
  await inbox([]);
  await user.click(screen.getByRole("button", { name: /^Done/ }));
  expect(await screen.findByText("No decisions are done yet.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Decided/ }));
  expect(await screen.findByText("No decisions have been decided yet.")).toBeTruthy();
});

test("a hub that sends no done flag lists every resolved decision under Decided and none under Done", async () => {
  const user = userEvent.setup();
  await inbox([item({ id: "r1", question: "Old resolved?", status: "resolved" })]);
  await user.click(screen.getByRole("button", { name: /^Decided/ }));
  expect(await screen.findByRole("listitem", { name: "Old resolved?" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Done/ }));
  expect(await screen.findByText("No decisions are done yet.")).toBeTruthy();
});

test("the inbox shows Run something first once the support probe answers", async () => {
  await inbox([item()]);
  expect(await screen.findByRole("group", { name: "Run something first" })).toBeTruthy();
});

test("the options are fetched once per decision when the card renders, so the block is there when the dialog opens", async () => {
  const user = userEvent.setup();
  const store = new RemoteStore();
  renderCard(item(), {}, (node) => <RemoteProvider value={store}>{node}</RemoteProvider>);
  await waitFor(() => expect(api.fetchOpsActOptions).toHaveBeenCalledTimes(1));
  expect(api.fetchOpsActOptions).toHaveBeenCalledWith("d1");
  await screen.findByRole("group", { name: "Run something first" });
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(screen.getByRole("button", { name: "Investigate with Mira..." })).toBeTruthy();
  expect((choose().getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(false);
  await user.click(screen.getByRole("button", { name: "Investigate with Mira..." }));
  await within(await screen.findByRole("dialog", { name: "Investigate" })).findByLabelText("Question");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Delegate..." }));
  await within(await screen.findByRole("dialog", { name: "Delegate" })).findByLabelText("Prompt");
  expect(api.fetchOpsActOptions).toHaveBeenCalledTimes(1);
});

test("while the options load the block shows Checking what can run... and Decide only waits", async () => {
  const user = userEvent.setup();
  let release: (value: OpsActOptions | null) => void = () => undefined;
  api.fetchOpsActOptions.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  renderCard(item());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  const dialog = choose();
  const block = within(dialog.getByRole("region", { name: "Want something to run?" }));
  expect(block.getByText("Checking what can run...")).toBeTruthy();
  expect(block.queryByRole("button")).toBeNull();
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(true);
  release(options());
  expect(await dialog.findByRole("button", { name: "Investigate with Mira..." })).toBeTruthy();
  expect(dialog.queryByText("Checking what can run...")).toBeNull();
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(false);
});

test("when the options turn out to be unavailable the placeholder goes, the block with it, and Decide only is enabled", async () => {
  const user = userEvent.setup();
  let release: (value: OpsActOptions | null) => void = () => undefined;
  api.fetchOpsActOptions.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  renderCard(item());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  const dialog = choose();
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(true);
  release(null);
  await waitFor(() => expect(dialog.queryByRole("region", { name: "Want something to run?" })).toBeNull());
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(false);
});

test("a failed options request is treated as unavailable and never blocks the decision", async () => {
  const user = userEvent.setup();
  api.fetchOpsActOptions.mockRejectedValue(new HubRequestError("boom", 500, null));
  renderCard(item());
  await waitFor(() => expect(api.fetchOpsActOptions).toHaveBeenCalled());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  const dialog = choose();
  await waitFor(() => expect(dialog.queryByRole("region", { name: "Want something to run?" })).toBeNull());
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(false);
});

test("the note is labelled Note (optional) in every decision dialog and in the inline form", async () => {
  const user = userEvent.setup();
  renderCard(item({ actions: [stored] }));
  await user.click(screen.getByRole("button", { name: /Keep/ }));
  expect(within(screen.getByRole("dialog")).getByLabelText("Note (optional)")).toBeTruthy();
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Remove" }));
  expect(choose().getByLabelText("Note (optional)")).toBeTruthy();
  await user.click(choose().getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Decide" }));
  expect(screen.getByLabelText("Note (optional)")).toBeTruthy();
  expect(screen.queryByText(/Resolution note/)).toBeNull();
});
