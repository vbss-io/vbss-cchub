import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsCompleteness, OpsSourceState } from "../../operations-types";
import { check, metric, NOW, operationsState, project, source } from "../../test-support/operations-fixtures";
import { GapsTab } from "./GapsTab";

const api = vi.hoisted(() => ({
  fetchOpsProjectGaps: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.fetchOpsProjectGaps.mockReset().mockResolvedValue({ unmatched: [], missingSources: [] });
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = (state: OperationsState = operationsState({ projects: [project()] })) => render(<GapsTab state={state} />);

const point = (from: string, to: string, value: number | null, completeness: OpsCompleteness = "complete") => ({ from, to, value, completeness });

const gap = (overrides: Partial<{ id: string; name: string; state: OpsSourceState; reason: string; projectIds: string[] }> = {}) => ({
  id: "x1",
  name: "Payments API",
  state: "not-configured" as OpsSourceState,
  reason: "Source not configured: API key missing",
  projectIds: ["p1"],
  ...overrides,
});

test("with nothing missing or unmatched it says every number has data", async () => {
  setup();
  expect(await screen.findByText("Every number has data.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Data gaps" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Missing data" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Unmatched" })).toBeNull();
});

test("Missing data lists the sources that are not ready with state, short reason and projects", async () => {
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [],
    missingSources: [gap(), gap({ id: "x2", name: "Search console", state: "credential-expired", reason: "Source credential expired: token revoked", projectIds: ["p1", "ghost"] }), gap({ id: "x3", name: "Loose source", projectIds: [] })],
  });
  setup();
  const block = within(await screen.findByRole("region", { name: "Missing data" }));
  expect(block.getByText("3 sources are not delivering numbers.", { exact: false })).toBeTruthy();
  const payments = within(block.getByText("Payments API").closest("li") as HTMLElement);
  expect(payments.getByText("Not set up")).toBeTruthy();
  expect(payments.getByText("Source not configured: API key missing")).toBeTruthy();
  expect(payments.getByText("For Platform")).toBeTruthy();
  const search = within(block.getByText("Search console").closest("li") as HTMLElement);
  expect(search.getByText("Sign-in expired")).toBeTruthy();
  expect(search.getByText("For Platform, ghost")).toBeTruthy();
  expect(block.getByText("Not marked for any project")).toBeTruthy();
  expect(screen.queryByText("Every number has data.")).toBeNull();
});

test("Missing data speaks in the singular", async () => {
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [gap()] });
  setup();
  expect((await screen.findByRole("region", { name: "Missing data" })).textContent).toContain("1 source is not delivering numbers.");
});

test("Unmatched lists series whose project matches nothing, with source and value", async () => {
  const orphan = metric({ metric: "subscriptions", unit: "USD", dimensions: { project: "account", plan: "pro" }, latestComplete: point("2026-10-01", "2026-10-31", 42), previousComplete: null, current: null });
  const empty = metric({
    metric: "minutes",
    unit: "count",
    dimensions: { project: "ghost" },
    latestComplete: null,
    previousComplete: null,
    current: null,
    missing: { code: "no_points", detail: "The source returned no points for this series" },
  });
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [
      { sourceId: "s2", sourceName: "Cloud account", sourceState: "ready" as const, project: "account", markedFor: [], metric: orphan },
      { sourceId: "s3", sourceName: "CI minutes", sourceState: "ready" as const, project: "ghost", markedFor: [], metric: empty },
    ],
    missingSources: [],
  });
  setup();
  const block = within(await screen.findByRole("region", { name: "Unmatched" }));
  expect(block.getByText(/no Hub project id or slug matches/)).toBeTruthy();
  const first = within(block.getByText("Subscriptions").closest("li") as HTMLElement);
  expect(first.getByText("Project: account")).toBeTruthy();
  expect(first.getByText("Plan: pro")).toBeTruthy();
  expect(first.getByText("$42.00")).toBeTruthy();
  expect(first.getByText("Source Cloud account")).toBeTruthy();
  const second = within(block.getByText("Minutes").closest("li") as HTMLElement);
  expect(second.getByText("Project: ghost")).toBeTruthy();
  expect(second.getByText("unknown")).toBeTruthy();
  expect(second.getByText("The source returned no points for this series")).toBeTruthy();
});

test("the data gaps show a loading line, then a failure", async () => {
  api.fetchOpsProjectGaps.mockReturnValueOnce(new Promise(() => undefined));
  const view = setup();
  expect(screen.getByText("Loading data gaps...")).toBeTruthy();
  expect(screen.queryByText("Every number has data.")).toBeNull();
  view.unmount();
  api.fetchOpsProjectGaps.mockRejectedValueOnce(new Error("gaps down"));
  setup();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("gaps down"));
  expect(screen.queryByText("Every number has data.")).toBeNull();
});

test("Unmatched explains a series with no project dimension from a source whose projects are gone or missing", async () => {
  const total = metric({ metric: "total", unit: "count", dimensions: {}, latestComplete: point("2026-10-01", "2026-10-31", 9), previousComplete: null, current: null });
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [
      { sourceId: "s2", sourceName: "Edge traffic", sourceState: "ready" as const, project: null, markedFor: ["gone-project"], metric: total },
      { sourceId: "s3", sourceName: "Loose source", sourceState: "ready" as const, project: null, markedFor: [], metric: { ...total, metric: "hits" } },
    ],
    missingSources: [],
  });
  setup();
  const block = within(await screen.findByRole("region", { name: "Unmatched" }));
  expect(block.getAllByText("No project dimension")).toHaveLength(2);
  expect(block.getByText("Marked for gone-project, which no longer exist")).toBeTruthy();
  expect(block.getByText("Not marked for any project")).toBeTruthy();
  expect(block.queryByText(/^Project:/)).toBeNull();
});

test("Unmatched rows of a source that is not ready show its state and a stale label, ready ones show neither", async () => {
  const orphan = (name: string) => metric({ metric: name, unit: "count", dimensions: { project: "ghost" }, latestComplete: point("2026-10-01", "2026-10-31", 2), previousComplete: null, current: null });
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [
      { sourceId: "s2", sourceName: "Down source", sourceState: "credential-expired", project: "ghost", markedFor: [], metric: orphan("alpha_total") },
      { sourceId: "s3", sourceName: "Fine source", sourceState: "ready", project: "ghost", markedFor: [], metric: orphan("beta_total") },
    ],
    missingSources: [],
  });
  setup();
  const block = within(await screen.findByRole("region", { name: "Unmatched" }));
  const down = within(block.getByText("Alpha total").closest("li") as HTMLElement);
  expect(down.getByText("Sign-in expired")).toBeTruthy();
  expect(down.getByText("Stale")).toBeTruthy();
  const fine = within(block.getByText("Beta total").closest("li") as HTMLElement);
  expect(fine.queryByText("Stale")).toBeNull();
  expect(fine.queryByText("Ready")).toBeNull();
});

test("project names come from the Hub projects, and an id with no project shows as is", async () => {
  api.fetchOpsProjectGaps.mockResolvedValue({ unmatched: [], missingSources: [gap({ projectIds: ["p1", "p404"] })] });
  setup(operationsState({ projects: [project({ name: "Platform" })] }));
  expect(await screen.findByText("For Platform, p404")).toBeTruthy();
});

test("a number with no value keeps its reason behind Details and shows no completeness chip by default", async () => {
  const unknown = metric({ metric: "gamma_total", dimensions: { project: "ghost" }, latestComplete: null, previousComplete: null, current: null, missing: { code: "no_points", detail: "The source returned no points for this series" } });
  const known = metric({ metric: "delta_total", unit: "count", dimensions: { project: "ghost" }, latestComplete: point("2026-10-01", "2026-10-31", 2), previousComplete: null, current: null });
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [
      { sourceId: "s2", sourceName: "Fine source", sourceState: "ready", project: "ghost", markedFor: [], metric: unknown },
      { sourceId: "s2", sourceName: "Fine source", sourceState: "ready", project: "ghost", markedFor: [], metric: known },
    ],
    missingSources: [],
  });
  setup();
  const block = within(await screen.findByRole("region", { name: "Unmatched" }));
  const gamma = block.getByText("Gamma total").closest("li") as HTMLElement;
  const reason = within(gamma).getByText("The source returned no points for this series");
  expect(reason.closest("details")?.open).toBe(false);
  const delta = block.getByText("Delta total").closest("li") as HTMLElement;
  const chip = within(delta).getByText("Complete");
  expect(chip.closest("details")?.open).toBe(false);
  expect(within(delta).getByText("Oct 2026")).toBeTruthy();
});

test("a source that is only waiting for setup reads Needs setup with no Stale in the gaps lists", async () => {
  const text = "The MCP server did not initialize: FOO_TOKEN environment variable is required";
  const waiting = source({ id: "s2", name: "Down source", state: "degraded", lastCheck: check({ ok: false, summary: text, problems: [text] }) });
  const orphan = metric({ metric: "alpha_total", unit: "count", dimensions: { project: "ghost" }, latestComplete: point("2026-10-01", "2026-10-31", 2), previousComplete: null, current: null });
  api.fetchOpsProjectGaps.mockResolvedValue({
    unmatched: [{ sourceId: "s2", sourceName: "Down source", sourceState: "degraded", project: "ghost", markedFor: [], metric: orphan }],
    missingSources: [gap({ id: "s2", name: "Down source", state: "degraded", reason: "Last check failed" })],
  });
  setup(operationsState({ projects: [project()], sources: [waiting] }));
  const block = within(await screen.findByRole("region", { name: "Unmatched" }));
  expect(block.getByText("Needs setup")).toBeTruthy();
  expect(block.queryByText("Stale")).toBeNull();
  const missing = within(screen.getByRole("region", { name: "Missing data" }));
  expect(missing.getByText("Needs setup")).toBeTruthy();
});
