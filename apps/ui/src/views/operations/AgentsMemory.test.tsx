import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HubRequestError } from "../../hub-request";
import type { OperationsState } from "../../operations-hooks";
import type { OpsAgentNote } from "../../operations-types";
import { agent, agentConfig, agentDetail, NOW, operationsState, pauseControls, project, run, source, stats, withoutNextRuns } from "../../test-support/operations-fixtures";
import { AgentsTab } from "./AgentsTab";

const api = vi.hoisted(() => ({
  fetchOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDeferredQuestions: vi.fn<(filter: unknown) => Promise<unknown>>(),
  dismissOpsDeferredQuestion: vi.fn<(id: string) => Promise<unknown>>(),
  deleteOpsAgentNote: vi.fn<(id: string, noteId: string) => Promise<unknown>>(),
  clearOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  createOpsAgent: vi.fn<(name: string, config: unknown) => Promise<unknown>>(),
  updateOpsAgent: vi.fn<(id: string, name: string, config: unknown) => Promise<unknown>>(),
  fetchOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsRuns: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsStats: vi.fn<(id: string, days: number) => Promise<unknown>>(),
  runOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  setOpsAgentState: vi.fn<(id: string, state: string) => Promise<unknown>>(),
  askOpsAgent: vi.fn<(id: string, question: string, projectId?: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

const note = (overrides: Partial<OpsAgentNote> = {}): OpsAgentNote => ({
  id: "n1",
  agentId: "a1",
  kind: "learning",
  text: "The export lags a day behind",
  createdAt: NOW - 3 * 86_400_000,
  confirmedAt: NOW - 86_400_000,
  expiresAt: NOW + 5 * 86_400_000,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchOpsAgentMemory.mockResolvedValue({ notes: [] });
  api.fetchOpsDeferredQuestions.mockResolvedValue(null);
  api.deleteOpsAgentNote.mockResolvedValue({ ok: true });
  api.clearOpsAgentMemory.mockResolvedValue({ ok: true });
  api.createOpsAgent.mockResolvedValue(agentDetail({ id: "new1" }));
  api.updateOpsAgent.mockResolvedValue(agentDetail());
  api.fetchOpsAgent.mockResolvedValue(agentDetail());
  api.fetchOpsRuns.mockResolvedValue([]);
  api.fetchOpsStats.mockResolvedValue(stats());
  api.runOpsAgent.mockResolvedValue({ run: run() });
  api.setOpsAgentState.mockResolvedValue(agentDetail());
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState, selectedId: string | null = null) => {
  const onSelect = vi.fn();
  const view = render(<AgentsTab state={withoutNextRuns(state)} now={NOW} pause={pauseControls()} selectedId={selectedId} onSelect={onSelect} onOpenChain={vi.fn()} />);
  return { state, onSelect, ...view };
};

const stateWith = (agents = [agent()]) => operationsState({ agents, sources: [source()], projects: [project()] });

const openBlank = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  return within(screen.getByRole("region", { name: "New agent" }));
};

const memoryBox = (form: ReturnType<typeof within>) => within(form.getByText("Memory").closest("fieldset") as HTMLElement);

test("the form has an Area field and a Memory section that starts off with one sentence of explanation", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openBlank(user);
  expect((form.getByLabelText(/^Area/) as HTMLInputElement).value).toBe("");
  const box = memoryBox(form);
  expect(box.getByText(/the agent can save short notes about what it learned/)).toBeTruthy();
  expect((box.getByRole("radio", { name: "Off" }) as HTMLInputElement).checked).toBe(true);
  expect(box.queryByLabelText(/^Max notes/)).toBeNull();
});

test("a default agent sends neither area nor memory", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openBlank(user);
  await user.type(form.getByLabelText("Name"), "Plain");
  await user.type(form.getByLabelText(/^Objective/), "Keep watch");
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  const keys = Object.keys(api.createOpsAgent.mock.calls[0]?.[1] as object);
  expect(keys).not.toContain("area");
  expect(keys).not.toContain("memory");
});

test("choosing Notes shows the two bounds and sends the area and the memory", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openBlank(user);
  await user.type(form.getByLabelText("Name"), "Keeper");
  await user.type(form.getByLabelText(/^Objective/), "Remember things");
  await user.type(form.getByLabelText(/^Area/), "Finance");
  const box = memoryBox(form);
  await user.click(box.getByRole("radio", { name: "Notes" }));
  const maxNotes = box.getByLabelText(/^Max notes/) as HTMLInputElement;
  const ttl = box.getByLabelText(/^Keep for \(days\)/) as HTMLInputElement;
  expect([maxNotes.value, ttl.value]).toEqual(["20", "30"]);
  await user.clear(maxNotes);
  await user.type(maxNotes, "8");
  await user.clear(ttl);
  await user.type(ttl, "60");
  await user.click(form.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(api.createOpsAgent).toHaveBeenCalledTimes(1));
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ area: "Finance", memory: { mode: "notes", maxNotes: 8, ttlDays: 60 } });
});

test("a bound out of range blocks the save and says why", async () => {
  const user = userEvent.setup();
  setup(stateWith());
  const form = await openBlank(user);
  await user.type(form.getByLabelText("Name"), "Keeper");
  await user.type(form.getByLabelText(/^Objective/), "Remember things");
  const box = memoryBox(form);
  await user.click(box.getByRole("radio", { name: "Notes" }));
  const maxNotes = box.getByLabelText(/^Max notes/);
  await user.clear(maxNotes);
  await user.type(maxNotes, "99");
  expect(form.getByText("Max notes must be a whole number from 1 to 50.")).toBeTruthy();
  expect((form.getByRole("button", { name: "Create agent" }) as HTMLButtonElement).disabled).toBe(true);
});

test("editing an agent that has an area and notes memory fills the form", async () => {
  const user = userEvent.setup();
  const config = agentConfig({ area: "Security", memory: { mode: "notes", maxNotes: 5, ttlDays: 7 } });
  setup(stateWith([agent({ config })]), "a1");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit agent" }));
  expect((form.getByLabelText(/^Area/) as HTMLInputElement).value).toBe("Security");
  const box = memoryBox(form);
  expect((box.getByRole("radio", { name: "Notes" }) as HTMLInputElement).checked).toBe(true);
  expect((box.getByLabelText(/^Max notes/) as HTMLInputElement).value).toBe("5");
  expect((box.getByLabelText(/^Keep for \(days\)/) as HTMLInputElement).value).toBe("7");
});

test("the detail shows the area, and no area line for an older hub", async () => {
  const view = setup(stateWith([agent({ config: agentConfig({ area: "Finance" }) })]), "a1");
  expect(await screen.findByText("Finance")).toBeTruthy();
  view.unmount();
  setup(stateWith([agent()]), "a1");
  await screen.findByText("Track spending");
  expect(screen.queryByText(/^Area:/)).toBeNull();
});

test("the Memory panel lists each note with kind, text, created, confirmed and expiry", async () => {
  api.fetchOpsAgentMemory.mockResolvedValue({ notes: [note(), note({ id: "n2", kind: "caveat", text: "Refunds are not in the totals", expiresAt: NOW + 86_400_000 }), note({ id: "n3", kind: "baseline", text: "Typical day is 40 visits" })] });
  setup(stateWith([agent({ config: agentConfig({ memory: { mode: "notes", maxNotes: 20, ttlDays: 30 } }) })]), "a1");
  const list = await screen.findByRole("list", { name: "Memory notes" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  const first = within(rows[0] as HTMLElement);
  expect(first.getByText("Learning")).toBeTruthy();
  expect(first.getByText("The export lags a day behind")).toBeTruthy();
  expect(first.getByText(/Created 3d ago · Last confirmed 1d ago · Expires /)).toBeTruthy();
  expect(within(rows[1] as HTMLElement).getByText("Caveat")).toBeTruthy();
  expect(within(rows[1] as HTMLElement).getByText(/Expires Tomorrow/)).toBeTruthy();
  expect(within(rows[2] as HTMLElement).getByText("Baseline")).toBeTruthy();
});

test("Delete removes one note and reloads the list", async () => {
  const user = userEvent.setup();
  api.fetchOpsAgentMemory.mockResolvedValueOnce({ notes: [note(), note({ id: "n2", text: "Second one" })] }).mockResolvedValue({ notes: [note({ id: "n2", text: "Second one" })] });
  setup(stateWith(), "a1");
  const list = await screen.findByRole("list", { name: "Memory notes" });
  await user.click(within(list).getByRole("button", { name: "Delete note: The export lags a day behind" }));
  expect(api.deleteOpsAgentNote).toHaveBeenCalledWith("a1", "n1");
  await waitFor(() => expect(within(screen.getByRole("list", { name: "Memory notes" })).getAllByRole("listitem")).toHaveLength(1));
  expect(screen.queryByText("The export lags a day behind")).toBeNull();
});

test("Clear memory asks for confirmation, then clears every note", async () => {
  const user = userEvent.setup();
  api.fetchOpsAgentMemory.mockResolvedValueOnce({ notes: [note()] }).mockResolvedValue({ notes: [] });
  setup(stateWith(), "a1");
  await screen.findByRole("list", { name: "Memory notes" });
  await user.click(screen.getByRole("button", { name: "Clear memory" }));
  const dialog = within(screen.getByRole("dialog", { name: "Clear all memory?" }));
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(api.clearOpsAgentMemory).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Clear memory" }));
  await user.click(within(screen.getByRole("dialog", { name: "Clear all memory?" })).getByRole("button", { name: "Clear memory" }));
  expect(api.clearOpsAgentMemory).toHaveBeenCalledWith("a1");
  await waitFor(() => expect(screen.queryByRole("list", { name: "Memory notes" })).toBeNull());
  expect(screen.getByText(/Memory is off for this agent/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Clear memory" })).toBeNull();
});

test("with memory on and no notes the panel says so, with memory off it says memory is off", async () => {
  const view = setup(stateWith([agent({ config: agentConfig({ memory: { mode: "notes", maxNotes: 20, ttlDays: 30 } }) })]), "a1");
  expect(await screen.findByText(/No notes yet/)).toBeTruthy();
  view.unmount();
  setup(stateWith(), "a1");
  expect(await screen.findByText(/Memory is off for this agent/)).toBeTruthy();
});

test("an older hub without the memory route shows no Memory panel and the rest of the detail still works", async () => {
  api.fetchOpsAgentMemory.mockResolvedValue(null);
  setup(stateWith(), "a1");
  await screen.findByText("Track spending");
  await waitFor(() => expect(api.fetchOpsAgentMemory).toHaveBeenCalled());
  expect(screen.queryByRole("region", { name: "Memory" })).toBeNull();
  expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
});

test("a failed delete shows the error and keeps the notes", async () => {
  const user = userEvent.setup();
  api.deleteOpsAgentNote.mockRejectedValue(new HubRequestError("The note is gone.", 404, null));
  api.fetchOpsAgentMemory.mockResolvedValue({ notes: [note()] });
  setup(stateWith(), "a1");
  await user.click(await screen.findByRole("button", { name: /Delete note/ }));
  expect(await screen.findByText("The note is gone.")).toBeTruthy();
  expect(screen.getByText("The export lags a day behind")).toBeTruthy();
});

test("a memory load that fails shows the error inside the panel", async () => {
  api.fetchOpsAgentMemory.mockRejectedValue(new Error("memory down"));
  setup(stateWith(), "a1");
  const panel = await screen.findByRole("region", { name: "Memory" });
  expect(await within(panel).findByText("memory down")).toBeTruthy();
});
