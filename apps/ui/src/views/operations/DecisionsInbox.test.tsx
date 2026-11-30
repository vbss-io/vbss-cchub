import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpsDecision, OpsDecisionStatus } from "../../operations-types";
import { agent, decision, NOW, project } from "../../test-support/operations-fixtures";
import { DecisionsInbox } from "./DecisionsInbox";

type Filter = { status?: OpsDecisionStatus; projectId?: string; followUp?: "due" };

const api = vi.hoisted(() => ({
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  mergeOpsDecision: vi.fn<(id: string, into: string) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: Filter) => Promise<OpsDecision[]>>(),
}));

vi.mock("../../operations-api", () => api);

const all: OpsDecision[] = [
  decision({ id: "d1", question: "Keep the item?", status: "open" }),
  decision({ id: "d2", question: "Raise the limit?", status: "open", options: [], owner: null, due: null, projects: [], updatedAt: NOW - 10 }),
  decision({ id: "d3", question: "Switch vendor?", status: "acknowledged" }),
  decision({ id: "d4", question: "Pause the campaign?", status: "snoozed", snoozedUntil: NOW + 3 * 86_400_000 }),
  decision({ id: "d5", question: "Drop the report?", status: "resolved", resolution: "Dropped it" }),
  decision({ id: "d6", question: "Archive the folder?", status: "resolved", resolution: null }),
  decision({ id: "d7", question: "Wake me later?", status: "snoozed", snoozedUntil: null }),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.updateOpsDecision.mockReset().mockResolvedValue(decision());
  api.mergeOpsDecision.mockReset().mockResolvedValue(decision());
  api.fetchOpsDecisions.mockReset().mockImplementation(async (filter = {}) => (filter.followUp !== undefined ? [] : all).filter((item) => (filter.status === undefined || item.status === filter.status) && (filter.projectId === undefined || item.projects.includes(filter.projectId))));
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = async (props: Partial<Parameters<typeof DecisionsInbox>[0]> = {}) => {
  const onChanged = vi.fn(async () => undefined);
  const onOpenReport = vi.fn();
  const view = render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={onChanged} onOpenReport={onOpenReport} {...props} />);
  await screen.findByRole("list", { name: /decisions$/ }).catch(() => undefined);
  return { onChanged, onOpenReport, view };
};

const card = (question: string) => within(screen.getByRole("listitem", { name: question }));

const openTab = async (user: ReturnType<typeof userEvent.setup>, name: RegExp, listLabel: string) => {
  await user.click(screen.getByRole("button", { name }));
  await screen.findByRole("list", { name: listLabel });
};

test("the inbox asks the hub for one status at a time, starting on open, and counts the tab on screen", async () => {
  await setup();
  expect(api.fetchOpsDecisions).toHaveBeenCalledTimes(2);
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open" });
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ followUp: "due" });
  const filter = within(screen.getByRole("group", { name: "Decision status" }));
  expect(filter.getByRole("button", { name: /^Open/ }).textContent).toBe("Open2");
  expect(filter.getByRole("button", { name: /^Acknowledged/ }).textContent).toBe("Acknowledged");
  expect(screen.getByText("Keep the item?")).toBeTruthy();
  expect(screen.getByText("Raise the limit?")).toBeTruthy();
  expect(screen.queryByText("Switch vendor?")).toBeNull();
});

test("each tab fetches its own status and shows a loading line until it answers", async () => {
  const user = userEvent.setup();
  await setup();
  await openTab(user, /^Acknowledged/, "Acknowledged decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "acknowledged" });
  await openTab(user, /^Snoozed/, "Snoozed decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "snoozed" });
  await openTab(user, /^Decided/, "Decided decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "resolved" });
  expect(screen.getByRole("button", { name: /^Decided/ }).textContent).toBe("Decided2");
});

test("a tab shows a loading line while its request is in flight", async () => {
  const user = userEvent.setup();
  await setup();
  let release: (items: OpsDecision[]) => void = () => undefined;
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise<OpsDecision[]>((resolve) => (release = resolve)));
  await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  release([all[3] as OpsDecision]);
  expect(await screen.findByText("Pause the campaign?")).toBeTruthy();
});

test("a project inbox sends the project filter with every status", async () => {
  const user = userEvent.setup();
  await setup({ projectId: "p1" });
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open", projectId: "p1" });
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ followUp: "due", projectId: "p1" });
  expect(screen.queryByText("Raise the limit?")).toBeNull();
  await openTab(user, /^Acknowledged/, "Acknowledged decisions");
  expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "acknowledged", projectId: "p1" });
});

test("a new version refetches the active tab", async () => {
  const { view, onChanged, onOpenReport } = await setup();
  api.fetchOpsDecisions.mockResolvedValue([decision({ id: "fresh", question: "Fresh one?" })]);
  view.rerender(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={2} onChanged={onChanged} onOpenReport={onOpenReport} />);
  expect(await screen.findByText("Fresh one?")).toBeTruthy();
  expect(api.fetchOpsDecisions).toHaveBeenCalledTimes(4);
});

test("a failed fetch shows the message and keeps the tabs usable", async () => {
  api.fetchOpsDecisions.mockRejectedValueOnce(new Error("hub down")).mockResolvedValueOnce([]).mockRejectedValueOnce("nope");
  const user = userEvent.setup();
  await setup();
  expect((await screen.findByRole("alert")).textContent).toBe("hub down");
  expect(screen.queryByText("Loading decisions...")).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not load the decisions."));
});

test("an answer that arrives after the tab changed is ignored", async () => {
  const user = userEvent.setup();
  let release: (items: OpsDecision[]) => void = () => undefined;
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise<OpsDecision[]>((resolve) => (release = resolve)));
  const onChanged = vi.fn(async () => undefined);
  render(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={1} onChanged={onChanged} onOpenReport={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: /^Decided/ }));
  await screen.findByRole("list", { name: "Decided decisions" });
  release([decision({ id: "late", question: "Late open one?" })]);
  await Promise.resolve();
  expect(screen.queryByText("Late open one?")).toBeNull();
});

test("a decision shows its options, agent, project, owner, due date and the age", async () => {
  await setup();
  const first = card("Keep the item?");
  expect(first.getByText("Keep")).toBeTruthy();
  expect(first.getByText("Remove")).toBeTruthy();
  expect(first.getByText(/Cost watcher · .*Owner: Alex · Due: 2026-12-01 · Asked 1h ago/)).toBeTruthy();
  expect(first.getByText("Platform").className).toBe("chip");
});

test("missing owner and due date read as not set, and no options means no list", async () => {
  await setup();
  const second = card("Raise the limit?");
  expect(second.getByText(/Owner: not set · Due: not set/)).toBeTruthy();
  expect(second.queryByRole("list")).toBeNull();
});

test("each status has its own empty message", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecisions.mockResolvedValue([]);
  await setup();
  expect(await screen.findByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Acknowledged/ }));
  expect(await screen.findByText("No acknowledged decisions.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Decided/ }));
  expect(await screen.findByText("No decisions have been decided yet.")).toBeTruthy();
});

test("Acknowledge sends only the status and reloads", async () => {
  const user = userEvent.setup();
  const { onChanged } = await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  expect(onChanged).toHaveBeenCalled();
});

test("Snooze sends the chosen duration from now", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "snoozed", snoozedUntil: NOW + 86_400_000 }));
  await user.selectOptions(first.getByLabelText("Snooze for"), "7");
  await user.click(first.getByRole("button", { name: "Snooze" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenLastCalledWith("d1", { status: "snoozed", snoozedUntil: NOW + 7 * 86_400_000 }));
});

test("Resolve asks for an optional note and sends it trimmed", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Decide" }));
  await user.type(first.getByLabelText("Resolution note (optional)"), "  Kept for now ");
  await user.click(first.getByRole("button", { name: "Decide" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", resolution: "Kept for now", followUpInDays: 7 }));
});

test("a resolution note over 2000 characters is refused before sending, 2000 is accepted, for a decision without options", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Raise the limit?");
  await user.click(first.getByRole("button", { name: "Decide" }));
  const note = first.getByLabelText("Resolution note (optional)");
  await user.click(note);
  await user.paste("x".repeat(2001));
  expect(first.getByRole("alert").textContent).toBe("The resolution note can have up to 2000 characters. It has 2001.");
  expect(first.getByText("2001 of 2000 characters")).toBeTruthy();
  expect((first.getByRole("button", { name: "Decide" }) as HTMLButtonElement).disabled).toBe(true);
  await user.type(note, "{Backspace}");
  expect(first.queryByRole("alert")).toBeNull();
  await user.click(first.getByRole("button", { name: "Decide" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d2", { status: "resolved", resolution: "x".repeat(2000) }));
});

const chooseDialog = () => within(screen.getByRole("dialog", { name: "Choose this option" }));

test("with options the note is checked per option, so the combined text never passes 2000", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Remove" }));
  const dialog = chooseDialog();
  const note = dialog.getByLabelText("Resolution note (optional)");
  await user.click(note);
  await user.paste("x".repeat(1985));
  expect(dialog.getByText("1985 of 2000 characters")).toBeTruthy();
  expect(dialog.getByText("The note is too long to go with this option. Shorten it.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(true);
  await user.type(note, "{Backspace}");
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(false);
  await user.click(dialog.getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledTimes(1));
  const sent = api.updateOpsDecision.mock.calls[0]![1] as { resolution: string; chosenOption: string };
  expect(sent.chosenOption).toBe("Remove");
  expect(sent.resolution).toBe(`Chosen: Remove. ${"x".repeat(1984)}`);
  expect(sent.resolution.length).toBe(2000);
});

test("a very long option never disables the option buttons: the dialog sends it whole as chosenOption and cuts it with an ellipsis in the note", async () => {
  const user = userEvent.setup();
  const huge = "y".repeat(1995);
  all.push(decision({ id: "d30", question: "Pick one?", options: ["Keep", huge] }));
  try {
    await setup();
    const item = card("Pick one?");
    const buttons = () => item.getAllByRole("button").filter((button) => button.closest("[aria-label='Resolve with an option']") !== null) as HTMLButtonElement[];
    expect(buttons().map((button) => button.disabled)).toEqual([false, false]);
    await user.click(buttons()[1]!);
    let dialog = chooseDialog();
    await user.click(dialog.getByLabelText("Resolution note (optional)"));
    await user.paste("a short reason");
    expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.getByText(/too long to go with this option/)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await user.click(buttons()[0]!);
    dialog = chooseDialog();
    await user.click(dialog.getByLabelText("Resolution note (optional)"));
    await user.paste("a short reason");
    await user.click(dialog.getByRole("button", { name: "Decide only" }));
    await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d30", { status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep. a short reason" }));
  } finally {
    all.pop();
  }
});

test("a very long option with no note is decided with the option cut so the text is exactly 2000", async () => {
  const user = userEvent.setup();
  const huge = "y".repeat(2500);
  all.push(decision({ id: "d31", question: "Pick big?", options: [huge] }));
  try {
    await setup();
    await user.click(card("Pick big?").getByRole("button", { name: new RegExp(`^y{20}`) }));
    await user.click(chooseDialog().getByRole("button", { name: "Decide only" }));
    await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledTimes(1));
    const sent = api.updateOpsDecision.mock.calls[0]![1] as { resolution: string; chosenOption: string };
    expect(sent.chosenOption).toBe(huge);
    expect(sent.resolution.length).toBe(2000);
    expect(sent.resolution.startsWith("Chosen: yyy")).toBe(true);
    expect(sent.resolution.endsWith("…")).toBe(true);
  } finally {
    all.pop();
  }
});

test("Resolve without a note sends no resolution, and Cancel backs out", async () => {
  const user = userEvent.setup();
  await setup();
  const first = card("Keep the item?");
  await user.click(first.getByRole("button", { name: "Decide" }));
  await user.click(first.getByRole("button", { name: "Cancel" }));
  expect(first.queryByLabelText("Resolution note (optional)")).toBeNull();
  await user.click(first.getByRole("button", { name: "Decide" }));
  await user.click(first.getByRole("button", { name: "Decide" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", followUpInDays: 7 }));
});

test("an acknowledged decision can be snoozed, resolved or reopened but not acknowledged again", async () => {
  const user = userEvent.setup();
  await setup();
  await openTab(user, /^Acknowledged/, "Acknowledged decisions");
  const item = card("Switch vendor?");
  expect(item.queryByRole("button", { name: "Acknowledge" })).toBeNull();
  expect(item.getByRole("button", { name: "Snooze" })).toBeTruthy();
  expect(item.getByRole("button", { name: "Decide" })).toBeTruthy();
  await user.click(item.getByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d3", { status: "open" }));
});

test("a snoozed decision shows until when, and can be resolved or reopened", async () => {
  const user = userEvent.setup();
  await setup();
  await openTab(user, /^Snoozed/, "Snoozed decisions");
  const item = card("Pause the campaign?");
  expect(item.getByText(/Snoozed until/)).toBeTruthy();
  expect(item.queryByRole("button", { name: "Snooze" })).toBeNull();
  expect(item.getByRole("button", { name: "Decide" })).toBeTruthy();
  expect(item.getByRole("button", { name: "Reopen" })).toBeTruthy();
  expect(card("Wake me later?").getByText("Snoozed until unknown")).toBeTruthy();
});

test("a resolved decision shows its note or says there is none, and can only be reopened", async () => {
  const user = userEvent.setup();
  await setup();
  await openTab(user, /^Decided/, "Decided decisions");
  expect(card("Drop the report?").getByText("Dropped it")).toBeTruthy();
  expect(card("Archive the folder?").getByText("No resolution note.")).toBeTruthy();
  const item = card("Drop the report?");
  expect(item.queryByRole("button", { name: "Decide" })).toBeNull();
  expect(item.queryByRole("button", { name: "Snooze" })).toBeNull();
  await user.click(item.getByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d5", { status: "open" }));
});

test("Open report hands over the report id", async () => {
  const user = userEvent.setup();
  const { onOpenReport } = await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Open report" }));
  expect(onOpenReport).toHaveBeenCalledWith("rep1");
});

test("a refused update shows the server message, then a fallback, and does not reload", async () => {
  const user = userEvent.setup();
  api.updateOpsDecision.mockRejectedValueOnce(new Error("decision not found")).mockRejectedValueOnce("nope");
  const { onChanged } = await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  expect((await screen.findByRole("alert")).textContent).toBe("decision not found");
  await user.click(card("Keep the item?").getByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not update the decision."));
  expect(onChanged).not.toHaveBeenCalled();
});

test("the inbox shows a loading line and an unknown count until the tab answers", async () => {
  let release: (items: OpsDecision[]) => void = () => undefined;
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
  await setup();
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  expect(screen.queryByText(/No open decisions/)).toBeNull();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Openunknown");
  await act(async () => release([decision()]));
  expect(screen.getByText("Keep the item?")).toBeTruthy();
});

test("a tab that fails with nothing earlier shows the error, an unknown count and no empty text", async () => {
  api.fetchOpsDecisions.mockRejectedValue(new Error("decisions down"));
  await setup();
  expect((await screen.findByRole("alert")).textContent).toBe("decisions down");
  expect(screen.queryByText(/No open decisions/)).toBeNull();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Openunknown");
});

test("a tab that fails after a good load keeps its decisions, a stale count and a banner", async () => {
  const { view } = await setup();
  await screen.findByText("Keep the item?");
  api.fetchOpsDecisions.mockRejectedValue(new Error("blip"));
  view.rerender(<DecisionsInbox agents={[agent()]} projects={[project()]} now={NOW} version={2} onChanged={vi.fn(async () => undefined)} onOpenReport={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Showing data from Today 12:00; refresh failed: blip"));
  expect(screen.getByText("Keep the item?")).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Open2 stale");
});

test("a tab that loads empty says so with a zero count", async () => {
  api.fetchOpsDecisions.mockResolvedValue([]);
  await setup();
  expect(await screen.findByText("No open decisions. Agents raise them in their reports.")).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "Decision status" })).getByRole("button", { name: /^Open/ }).textContent).toBe("Open0");
});

test("another tab starts loading again instead of showing the previous tab", async () => {
  const user = userEvent.setup();
  await setup();
  await screen.findByText("Keep the item?");
  api.fetchOpsDecisions.mockImplementationOnce(() => new Promise(() => undefined));
  await user.click(screen.getByRole("button", { name: /^Acknowledged/ }));
  expect(screen.getByText("Loading decisions...")).toBeTruthy();
  expect(screen.queryByText("Keep the item?")).toBeNull();
  expect(screen.queryByText(/No acknowledged decisions/)).toBeNull();
});

test("an unknown agent and project fall back to neutral wording", async () => {
  api.fetchOpsDecisions.mockResolvedValue([decision({ agentId: "gone", projects: ["lost"] })]);
  await setup({ agents: [], projects: [] });
  expect(await screen.findByText(/Unknown agent · .*Owner/)).toBeTruthy();
  expect((await screen.findByText("lost")).className).toBe("chip");
});

test("a decision that lists more than three projects shows a count and keeps the full list in the title", async () => {
  const ids = ["a", "b", "c", "d"];
  api.fetchOpsDecisions.mockResolvedValue([decision({ projects: ids })]);
  await setup({ projects: ids.map((id) => project({ id, name: `Project ${id}`, slug: id })) });
  const count = await screen.findByText("4 projects");
  expect(count.getAttribute("title")).toBe("Project a, Project b, Project c, Project d");
  expect(screen.queryByText(/Project a/)).toBeNull();
});

test("a decision that lists exactly three projects names them all", async () => {
  const ids = ["a", "b", "c"];
  api.fetchOpsDecisions.mockResolvedValue([decision({ projects: ids })]);
  await setup({ projects: ids.map((id) => project({ id, name: `Project ${id}`, slug: id })) });
  for (const name of ["Project a", "Project b", "Project c"]) expect((await screen.findByText(name)).className).toBe("chip");
});

test("clicking an option never decides on its own: it opens the Choose this option dialog", async () => {
  const user = userEvent.setup();
  const { onChanged } = await setup();
  const options = within(card("Keep the item?").getByRole("group", { name: "Resolve with an option" }));
  expect(options.getAllByRole("button").map((button) => button.textContent)).toEqual(["Keep", "Remove"]);
  await user.click(options.getByRole("button", { name: "Remove" }));
  expect(api.updateOpsDecision).not.toHaveBeenCalled();
  const dialog = chooseDialog();
  expect(dialog.getByText("Keep the item?")).toBeTruthy();
  expect(dialog.getByText("Nothing runs for this option.")).toBeTruthy();
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" }));
  await user.click(dialog.getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", chosenOption: "Remove", resolution: "Chosen: Remove" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the optional note goes along with the chosen option, trimmed", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Keep" }));
  const dialog = chooseDialog();
  await user.type(dialog.getByLabelText("Resolution note (optional)"), "  Cheaper this way  ");
  await user.click(dialog.getByRole("button", { name: "Decide only" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep. Cheaper this way" }));
});

test("a note over the limit blocks Decide only in the dialog", async () => {
  const user = userEvent.setup();
  await setup();
  await user.click(card("Keep the item?").getByRole("button", { name: "Keep" }));
  const dialog = chooseDialog();
  fireEvent.change(dialog.getByLabelText("Resolution note (optional)"), { target: { value: "x".repeat(2001) } });
  expect((dialog.getByRole("button", { name: "Decide only" }) as HTMLButtonElement).disabled).toBe(true);
  expect(dialog.getByText("The resolution note can have up to 2000 characters. It has 2001.")).toBeTruthy();
});

test("a decision without options has no option buttons", async () => {
  await setup();
  expect(within(card("Raise the limit?").getByRole("button", { name: "Decide" }).closest("li") as HTMLElement).queryByRole("group", { name: "Resolve with an option" })).toBeNull();
});

test("a resolved decision lists its options as text and shows the chosen one", async () => {
  const user = userEvent.setup();
  all.push(decision({ id: "d8", question: "Pick a plan?", status: "resolved", options: ["Basic", "Pro"], chosenOption: "Pro", resolution: "Needs the API" }));
  await setup();
  await openTab(user, /^Decided/, "Decided decisions");
  const item = card("Pick a plan?");
  expect(item.queryByRole("group", { name: "Resolve with an option" })).toBeNull();
  expect(item.getByText("Pro", { selector: "strong" })).toBeTruthy();
  expect(item.getByText("Chosen:")).toBeTruthy();
  all.pop();
});

test("a hub that keeps the choice does not show Chosen twice, and one that does not still shows it in the note", async () => {
  const user = userEvent.setup();
  all.push(
    decision({ id: "d11", question: "Newer hub?", status: "resolved", options: ["Basic", "Pro"], chosenOption: "Pro", resolution: "Chosen: Pro. Needs the API" }),
    decision({ id: "d12", question: "Only the choice?", status: "resolved", options: ["Basic", "Pro"], chosenOption: "Pro", resolution: "Chosen: Pro" }),
    decision({ id: "d13", question: "Older hub?", status: "resolved", options: ["Basic", "Pro"], resolution: "Chosen: Pro. Needs the API" }),
    decision({ id: "d14", question: "Plain note?", status: "resolved", options: ["Basic", "Pro"], chosenOption: "Pro", resolution: "Because it is cheaper" }),
  );
  await setup();
  await openTab(user, /^Decided/, "Decided decisions");
  const newer = card("Newer hub?");
  expect(newer.getAllByText(/Chosen/)).toHaveLength(1);
  expect(newer.getByText("Needs the API")).toBeTruthy();
  const only = card("Only the choice?");
  expect(only.getAllByText(/Chosen/)).toHaveLength(1);
  expect(only.queryByText("No resolution note.")).toBeNull();
  const older = card("Older hub?");
  expect(older.getByText("Chosen: Pro. Needs the API")).toBeTruthy();
  expect(card("Plain note?").getByText("Because it is cheaper")).toBeTruthy();
  all.splice(-4);
});

test("the topic and how many times it was raised show on the card, once above one", async () => {
  all.push(decision({ id: "d9", question: "Renew the plan?", topic: "renewal", raisedCount: 3 }), decision({ id: "d10", question: "Rotate the keys?", topic: null, raisedCount: 1 }));
  await setup();
  const raised = card("Renew the plan?");
  expect(raised.getByText("renewal")).toBeTruthy();
  expect(raised.getByText("raised 3 times")).toBeTruthy();
  const once = card("Rotate the keys?");
  expect(once.queryByText(/raised/)).toBeNull();
  all.splice(-2);
});

test("Duplicate of... lists the other unresolved decisions and merges into the one picked", async () => {
  const user = userEvent.setup();
  const { onChanged } = await setup();
  const item = card("Keep the item?");
  await user.click(item.getByRole("button", { name: "Duplicate of..." }));
  const picker = within(await item.findByRole("group", { name: "Duplicate of" }));
  const select = await picker.findByRole("combobox");
  const labels = within(select).getAllByRole("option").map((option) => option.textContent);
  expect(labels).toEqual(["Pick a decision", "Raise the limit?", "Switch vendor?", "Pause the campaign?", "Wake me later?"]);
  expect((picker.getByRole("button", { name: "Mark as duplicate" }) as HTMLButtonElement).disabled).toBe(true);
  await user.selectOptions(select, "d3");
  await user.click(picker.getByRole("button", { name: "Mark as duplicate" }));
  expect(api.mergeOpsDecision).toHaveBeenCalledWith("d1", "d3");
  expect(api.updateOpsDecision).not.toHaveBeenCalled();
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

test("a decision that looks like another shows the other question, merges into it on Same decision and hides on Different", async () => {
  const user = userEvent.setup();
  all.push(decision({ id: "d20", question: "Keep this item around?", status: "open", similarTo: "d1" }), decision({ id: "d21", question: "Raise the cap?", status: "open", similarTo: "d2" }));
  const { onChanged } = await setup();
  const item = card("Keep this item around?");
  const hint = within(await item.findByRole("group", { name: "Looks similar" }));
  expect(hint.getByText("Looks similar to: Keep the item?")).toBeTruthy();
  await user.click(hint.getByRole("button", { name: "Same decision" }));
  expect(api.mergeOpsDecision).toHaveBeenCalledWith("d20", "d1");
  expect(api.updateOpsDecision).not.toHaveBeenCalled();
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  const other = card("Raise the cap?");
  await user.click(await other.findByRole("button", { name: "Different" }));
  expect(other.queryByRole("group", { name: "Looks similar" })).toBeNull();
  expect(api.mergeOpsDecision).toHaveBeenCalledTimes(1);
  expect(card("Keep this item around?").getByRole("group", { name: "Looks similar" })).toBeTruthy();
  all.splice(-2);
});

test("nothing shows when the similar decision is not in the loaded list or is already resolved", async () => {
  all.push(decision({ id: "d22", question: "Lost link?", status: "open", similarTo: "nope" }), decision({ id: "d23", question: "Done link?", status: "open", similarTo: "d5" }));
  await setup();
  await screen.findByRole("listitem", { name: "Lost link?" });
  expect(card("Lost link?").queryByRole("group", { name: "Looks similar" })).toBeNull();
  expect(card("Done link?").queryByRole("group", { name: "Looks similar" })).toBeNull();
  all.splice(-2);
});

test("the duplicate picker says so when there is nothing to merge into and can be cancelled", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecisions.mockImplementation(async (filter = {}) => (filter.status === "open" ? [all[0] as OpsDecision] : [all[0] as OpsDecision, all[4] as OpsDecision]));
  await setup();
  const item = card("Keep the item?");
  await user.click(item.getByRole("button", { name: "Duplicate of..." }));
  expect(await item.findByText("There is no other open decision to merge into.")).toBeTruthy();
  await user.click(item.getByRole("button", { name: "Cancel" }));
  expect(item.queryByRole("group", { name: "Duplicate of" })).toBeNull();
});

test("a merge that fails shows the error and keeps the card", async () => {
  const user = userEvent.setup();
  api.mergeOpsDecision.mockRejectedValue(new Error("The target is already resolved."));
  await setup();
  const item = card("Keep the item?");
  await user.click(item.getByRole("button", { name: "Duplicate of..." }));
  const picker = within(await item.findByRole("group", { name: "Duplicate of" }));
  await user.selectOptions(await picker.findByRole("combobox"), "d3");
  await user.click(picker.getByRole("button", { name: "Mark as duplicate" }));
  expect(await screen.findByText("The target is already resolved.")).toBeTruthy();
  expect(screen.getByRole("listitem", { name: "Keep the item?" })).toBeTruthy();
});

test("a merged decision reads Duplicate of the question it went into", async () => {
  const user = userEvent.setup();
  all.push(decision({ id: "d11", question: "Keep that item?", status: "resolved", resolution: "Duplicate of d1", duplicateOf: "d1" }), decision({ id: "d12", question: "Lost target?", status: "resolved", resolution: "Duplicate of gone", duplicateOf: "gone" }));
  await setup();
  await openTab(user, /^Decided/, "Decided decisions");
  await waitFor(() => expect(card("Keep that item?").getByText("Duplicate of Keep the item?")).toBeTruthy());
  expect(card("Lost target?").getByText("Duplicate of another decision")).toBeTruthy();
  all.splice(-2);
});

test("a decision tied to no project shows a General chip", async () => {
  api.fetchOpsDecisions.mockResolvedValue([decision({ projects: [] })]);
  await setup();
  expect((await screen.findByText("General")).className).toBe("chip");
});
