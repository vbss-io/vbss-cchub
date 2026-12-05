import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadedOf } from "../../operations-model";
import type { OpsReportGit } from "../../operations-types";
import { agent, agentConfig, agentDetail, NOW, operationsState, pauseControls, project, source, stats, withoutNextRuns } from "../../test-support/operations-fixtures";
import { AgentsTab } from "./AgentsTab";

const api = vi.hoisted(() => ({
  createOpsAgent: vi.fn<(name: string, config: unknown) => Promise<unknown>>(),
  updateOpsAgent: vi.fn<(id: string, name: string, config: unknown) => Promise<unknown>>(),
  fetchOpsAgent: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsAgentMemory: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsDeferredQuestions: vi.fn<(filter: unknown) => Promise<unknown>>(),
  fetchOpsRuns: vi.fn<(id: string) => Promise<unknown>>(),
  fetchOpsStats: vi.fn<(id: string, days: number) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.createOpsAgent.mockReset().mockResolvedValue(agentDetail({ id: "new1" }));
  api.updateOpsAgent.mockReset().mockResolvedValue(agentDetail());
  api.fetchOpsAgent.mockReset().mockResolvedValue(agentDetail());
  api.fetchOpsAgentMemory.mockReset().mockResolvedValue({ notes: [] });
  api.fetchOpsDeferredQuestions.mockReset().mockResolvedValue(null);
  api.fetchOpsRuns.mockReset().mockResolvedValue([]);
  api.fetchOpsStats.mockReset().mockResolvedValue(stats());
});

afterEach(() => {
  vi.useRealTimers();
});

const LABEL = "Also commit the day's daily note with this agent's report";

const setup = (agents = [agent()], reportGit?: OpsReportGit, selectedId: string | null = null) => {
  const settings = loadedOf({ paused: false, limits: { maxRunsPerDay: null, maxTokensPerDay: null }, ...(reportGit === undefined ? {} : { reportGit }) });
  const state = withoutNextRuns(operationsState({ agents, sources: [source()], projects: [project()], settings }));
  return render(<AgentsTab state={state} now={NOW} pause={pauseControls()} selectedId={selectedId} onSelect={vi.fn()} onOpenChain={vi.fn()} />);
};

const openBlank = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "New agent" }));
  await user.click(screen.getByRole("button", { name: /Blank/ }));
  return within(screen.getByRole("region", { name: "New agent" }));
};

const fill = async (user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>) => {
  await user.type(form.getByLabelText("Name"), "Chief");
  await user.type(form.getByLabelText(/^Objective/), "Keep watch");
};

test("the option starts off and an agent that leaves it off sends no commitDailyNote", async () => {
  const user = userEvent.setup();
  setup();
  const form = await openBlank(user);
  expect((form.getByRole("checkbox", { name: LABEL }) as HTMLInputElement).checked).toBe(false);
  await fill(user, form);
  await user.click(form.getByRole("button", { name: "Create agent" }));
  expect(Object.keys(api.createOpsAgent.mock.calls[0]?.[1] as object)).not.toContain("commitDailyNote");
});

test("ticking the option saves it as config.commitDailyNote", async () => {
  const user = userEvent.setup();
  setup();
  const form = await openBlank(user);
  await fill(user, form);
  await user.click(form.getByRole("checkbox", { name: LABEL }));
  await user.click(form.getByRole("button", { name: "Create agent" }));
  expect(api.createOpsAgent.mock.calls[0]?.[1]).toMatchObject({ commitDailyNote: true });
});

test("the hint is calm when reports are not committed and explains the effect when they are", async () => {
  const user = userEvent.setup();
  const first = setup([agent()], { commit: false, push: false });
  let form = await openBlank(user);
  expect(form.getByText("Takes effect once reports are committed to git. Turn that on in the Settings tab.")).toBeTruthy();
  first.unmount();
  setup([agent()], { commit: true, push: false });
  form = await openBlank(user);
  expect(form.getByText(/the daily note of the report's date goes into the same commit/)).toBeTruthy();
});

test("editing an agent that has the option shows it ticked and unticking sends false", async () => {
  const user = userEvent.setup();
  setup([agent({ config: agentConfig({ commitDailyNote: true }) })], { commit: true, push: false }, "a1");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const form = within(screen.getByRole("region", { name: "Edit agent" }));
  const box = form.getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
  expect(box.checked).toBe(true);
  await user.click(box);
  await user.click(form.getByRole("button", { name: "Save agent" }));
  expect(api.updateOpsAgent.mock.calls[0]?.[2]).toMatchObject({ commitDailyNote: false });
});
