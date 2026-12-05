import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceRecord } from "../delegation";
import { emptyRoutineForm, formFromRoutine } from "../routine-model";
import { routineRecord } from "../test-support/u5-fixtures";
import { RoutineForm } from "./RoutineForm";

const api = vi.hoisted(() => ({ previewSchedule: vi.fn<(schedule: unknown) => Promise<{ next: number[] }>>() }));

vi.mock("../routines-api", () => ({ previewSchedule: api.previewSchedule }));

const workspaces = [{ name: "acme", file: "acme.code-workspace", contextPath: null, repos: [], error: null }] as WorkspaceRecord[];

beforeEach(() => {
  api.previewSchedule.mockReset().mockResolvedValue({ next: [] });
});

const others = [
  routineRecord({ id: "self", name: "This one" }),
  routineRecord({ id: "daily", name: "Daily note", schedule: { kind: "daily", time: "07:00" } }),
  routineRecord({ id: "days", name: "Weekday check", schedule: { kind: "weekdays", days: [1, 2], time: "08:00" } }),
  routineRecord({ id: "loop", name: "Every few hours", schedule: { kind: "interval", everyHours: 4 } }),
];

const setup = (props: Partial<Parameters<typeof RoutineForm>[0]> = {}) => {
  const onSubmit = vi.fn();
  const view = render(<RoutineForm initial={null} workspaces={workspaces} editing={false} busy={false} routines={others} selfId="self" onSubmit={onSubmit} onCancel={vi.fn()} {...props} />);
  return { onSubmit, ...view };
};

const action = (): HTMLSelectElement => screen.getByText("Action", { selector: "span" }).closest("label")?.querySelector("select") as HTMLSelectElement;
const waitFor = (): HTMLElement => screen.getByRole("group", { name: "Wait for" });
const named = { initial: { ...emptyRoutineForm("acme"), name: "Morning note" } };

test("the action list offers the prompt run and the daily note", () => {
  setup();
  expect(within(action()).getAllByRole("option").map((option) => option.textContent)).toEqual(["Run a prompt", "Generate the daily note"]);
  expect(action().value).toBe("default");
});

test("choosing the daily note hides the prompt, the folder and the agent and needs no prompt", async () => {
  const { onSubmit } = setup(named);
  expect(screen.getByText("What it should do")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create routine" }).hasAttribute("disabled")).toBe(true);
  await userEvent.selectOptions(action(), "daily");
  expect(screen.queryByText("What it should do")).toBeNull();
  expect(screen.queryByText("Runs in")).toBeNull();
  expect(screen.queryByText("Agent", { selector: "span" })).toBeNull();
  expect(screen.getByText(/needs no prompt and no folder/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Create routine" }));
  expect(onSubmit).toHaveBeenCalledWith({
    name: "Morning note",
    prompt: "",
    action: "daily",
    schedule: { kind: "daily", time: "09:00" },
    enabled: true,
    onlyIfActivity: false,
    waitFor: [],
    waitLimitMinutes: 180,
  });
});

test("switching back to the prompt run brings the prompt back", async () => {
  setup(named);
  await userEvent.selectOptions(action(), "daily");
  await userEvent.selectOptions(action(), "default");
  expect(screen.getByText("What it should do")).toBeTruthy();
});

test("the wait for list leaves out the routine itself and interval routines", () => {
  setup();
  const names = within(waitFor())
    .getAllByRole("checkbox")
    .map((box) => box.closest("label")?.textContent);
  expect(names).toEqual(["Daily note Every day at 07:00", "Weekday check Mon, Tue at 08:00"]);
});

test("a new routine, which has no id yet, can wait for any non interval routine", () => {
  setup({ selfId: null });
  expect(within(waitFor()).getAllByRole("checkbox").map((box) => box.closest("label")?.textContent)).toEqual(["This one Every day at 09:00", "Daily note Every day at 07:00", "Weekday check Mon, Tue at 08:00"]);
});

test("with nothing to wait for the list says so", () => {
  setup({ routines: [routineRecord({ id: "self" })] });
  expect(within(waitFor()).getByText(/No other routine/)).toBeTruthy();
});

test("the wait limit appears once a routine is picked, defaults to 180 and is validated", async () => {
  const { onSubmit } = setup({ initial: { ...named.initial, prompt: "Check" } });
  expect(screen.queryByLabelText(/^Wait up to/)).toBeNull();
  await userEvent.click(within(waitFor()).getByRole("checkbox", { name: /Daily note/ }));
  const limit = screen.getByLabelText(/^Wait up to/) as HTMLInputElement;
  expect(limit.value).toBe("180");
  await userEvent.clear(limit);
  await userEvent.type(limit, "3");
  expect(screen.getByText("Wait up to a whole number of minutes from 5 to 1440.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create routine" }).hasAttribute("disabled")).toBe(true);
  await userEvent.clear(limit);
  await userEvent.type(limit, "45");
  await userEvent.click(screen.getByRole("button", { name: "Create routine" }));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ waitFor: ["daily"], waitLimitMinutes: 45 }));
});

test("the activity checkbox carries a one line hint and is saved", async () => {
  const { onSubmit } = setup({ initial: { ...named.initial, prompt: "Check" } });
  expect(screen.getByText(/skipped, when you have not used Claude Code or Codex yet today/)).toBeTruthy();
  await userEvent.click(screen.getByRole("checkbox", { name: "Only if there was activity today" }));
  await userEvent.click(screen.getByRole("button", { name: "Create routine" }));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ onlyIfActivity: true, action: "default" }));
});

test("a saved dependency on a routine that is no longer offered is dropped from the payload", async () => {
  const { onSubmit } = setup({ initial: { ...formFromRoutine(routineRecord({ id: "self", waitFor: ["daily", "gone"] })) }, editing: true });
  expect((within(waitFor()).getByRole("checkbox", { name: /Daily note/ }) as HTMLInputElement).checked).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Save routine" }));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ waitFor: ["daily"] }));
});

test("an agent owned routine shows only the activity and dependency controls", () => {
  setup({ initial: formFromRoutine(routineRecord({ id: "self", name: "Chief of staff", prompt: "", agentId: "a1" })), editing: true, managedBy: "agent" });
  expect(screen.getByText(/is managed by Operations \(an agent\)/)).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Only if there was activity today" })).toBeTruthy();
  expect(waitFor()).toBeTruthy();
  for (const label of ["Name", "Action", "What it should do", "Runs in", "Schedule", "Time"]) expect(screen.queryByText(label, { selector: "span" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Turned on" })).toBeNull();
});

test("an agent owned routine saves only the dependency and activity keys", async () => {
  const { onSubmit } = setup({ initial: formFromRoutine(routineRecord({ id: "self", name: "Chief of staff", agentId: "a1" })), editing: true, managedBy: "agent" });
  await userEvent.click(screen.getByRole("checkbox", { name: "Only if there was activity today" }));
  await userEvent.click(within(waitFor()).getByRole("checkbox", { name: /Daily note/ }));
  await userEvent.click(screen.getByRole("button", { name: "Save routine" }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith({ onlyIfActivity: true, waitFor: ["daily"], waitLimitMinutes: 180 });
});

test("a chain owned routine is described as managed by a chain", () => {
  setup({ initial: formFromRoutine(routineRecord({ id: "self", name: "Weekly chain", chainId: "c1" })), editing: true, managedBy: "chain" });
  expect(screen.getByText(/is managed by Operations \(a chain\)/)).toBeTruthy();
});
