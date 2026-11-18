import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsReportPayload } from "../../operations-types";
import { agent, NOW, operationsState, report, source } from "../../test-support/operations-fixtures";
import { ReportsTab } from "./ReportsTab";

const api = vi.hoisted(() => ({ markOpsReportRead: vi.fn<(id: string) => Promise<unknown>>() }));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.markOpsReportRead.mockReset().mockResolvedValue(report({ readAt: NOW }));
});

afterEach(() => {
  vi.useRealTimers();
});

const structured: OpsReportPayload = {
  title: "Weekly cost review",
  period: { from: "2026-11-10", to: "2026-11-17" },
  summary: "Costs rose slightly.",
  facts: [
    { text: "Spend was 120 units", source: "Billing server", period: "2026-11-10 to 2026-11-17" },
    { text: "Two items doubled", source: "Billing server", period: null },
  ],
  gaps: ["No data for the last day"],
  hypotheses: [
    { text: "A new item caused the rise", confidence: "high" },
    { text: "Seasonal effect", confidence: "medium" },
    { text: "Billing error", confidence: "low" },
  ],
  recommendations: ["Review the two items"],
  decisions: [
    { question: "Keep the item?", options: ["Keep", "Remove"], owner: "Alex", due: "2026-12-01" },
    { question: "Raise the limit?", options: [], owner: null, due: null },
  ],
  sourcesUsed: [
    { sourceId: "s1", freshness: "2026-11-17" },
    { sourceId: "s9", freshness: null },
  ],
};

const setup = (state: OperationsState = operationsState(), selectedId: string | null = null) => {
  const onSelect = vi.fn();
  const view = render(<ReportsTab state={state} selectedId={selectedId} onSelect={onSelect} />);
  return { state, onSelect, ...view };
};

test("lists reports with unread ones in bold, the agent and the period", async () => {
  const user = userEvent.setup();
  const { onSelect } = setup(operationsState({ reports: [report(), report({ id: "rep2", title: "Older", readAt: NOW - 1000, periodFrom: null, periodTo: null })] }));
  const list = within(screen.getByRole("list", { name: "Report list" }));
  expect(list.getByRole("button", { name: "Weekly cost review" }).className).toContain("ops__unread");
  expect(list.getByRole("button", { name: "Older" }).className).not.toContain("ops__unread");
  expect(list.getAllByText("Cost watcher")).toHaveLength(2);
  expect(list.getByText("2026-11-10 to 2026-11-17")).toBeTruthy();
  expect(list.getByText("No period")).toBeTruthy();
  await user.click(list.getByRole("button", { name: "Weekly cost review" }));
  expect(onSelect).toHaveBeenCalledWith("rep1");
});

test("an empty list explains when reports appear", () => {
  setup(operationsState({ reports: [] }));
  expect(screen.getByText(/No reports yet/)).toBeTruthy();
});

test("opening a report renders its markdown and marks it read automatically", async () => {
  const { state } = setup(operationsState(), "rep1");
  expect(screen.getByRole("heading", { name: "Findings" })).toBeTruthy();
  expect(screen.getByText("up").tagName).toBe("STRONG");
  await waitFor(() => expect(api.markOpsReportRead).toHaveBeenCalledWith("rep1"));
  await waitFor(() => expect(state.reload).toHaveBeenCalled());
  expect(screen.getByText(/Cost watcher · 1h ago · 2026-11-10 to 2026-11-17/)).toBeTruthy();
});

test("an already read report is not marked again and has no Mark read button", () => {
  setup(operationsState({ reports: [report({ readAt: NOW - 5000 })] }), "rep1");
  expect(api.markOpsReportRead).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Mark read" })).toBeNull();
});

test("the markdown renderer does not let scripts or script links through", () => {
  setup(operationsState({ reports: [report({ readAt: NOW, body: "Hello <script>window.hacked = 1</script>\n\n[click](javascript:window.hacked=1)" })] }), "rep1");
  expect(document.querySelector("script")).toBeNull();
  expect(document.querySelector('a[href^="javascript"]')).toBeNull();
});

test("a report of an archived agent still shows the agent name", () => {
  setup(operationsState({ agents: [agent({ state: "archived" })], reports: [report()] }));
  expect(screen.getByText("Cost watcher")).toBeTruthy();
  expect(screen.queryByText("Unknown agent")).toBeNull();
});

test("the markdown renderer shows an img onerror payload as literal text", () => {
  const payload = '<img src=x onerror="window.hacked=1">';
  setup(operationsState({ reports: [report({ readAt: NOW, body: payload })] }), "rep1");
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText(payload)).toBeTruthy();
});

test("a failed auto mark offers Mark read and shows the error", async () => {
  const user = userEvent.setup();
  api.markOpsReportRead.mockRejectedValueOnce(new Error("report not found"));
  setup(operationsState(), "rep1");
  expect((await screen.findByRole("alert")).textContent).toBe("report not found");
  await user.click(screen.getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(api.markOpsReportRead).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  api.markOpsReportRead.mockRejectedValueOnce("x");
  await user.click(screen.getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not mark the report as read."));
});

test("renders every structured section", () => {
  setup(operationsState({ sources: [source()], reports: [report({ readAt: NOW, structured, audience: "finance team" })] }), "rep1");
  expect(screen.getByText(/For finance team/)).toBeTruthy();
  const region = (name: string) => within(screen.getByRole("region", { name }));
  expect(region("Summary").getByText("Costs rose slightly.")).toBeTruthy();
  const facts = region("Facts");
  expect(facts.getByText("Spend was 120 units")).toBeTruthy();
  expect(facts.getAllByText("Billing server")).toHaveLength(2);
  expect(facts.getByText("2026-11-10 to 2026-11-17")).toBeTruthy();
  expect(region("Gaps").getByText("No data for the last day")).toBeTruthy();
  const hypotheses = region("Hypotheses");
  expect(hypotheses.getByText("high confidence").className).toContain("tag--go");
  expect(hypotheses.getByText("medium confidence").className).toContain("tag--pend");
  expect(hypotheses.getByText("low confidence").className).toContain("tag--hold");
  expect(region("Recommendations").getByText("Review the two items")).toBeTruthy();
  const decisions = region("Decisions");
  expect(decisions.getByText("Keep the item?")).toBeTruthy();
  expect(decisions.getByText("Keep")).toBeTruthy();
  expect(decisions.getByText("Remove")).toBeTruthy();
  expect(decisions.getByText("Owner: Alex · Due: 2026-12-01")).toBeTruthy();
  expect(decisions.getByText("Owner: not set · Due: not set")).toBeTruthy();
  const used = region("Sources used");
  expect(used.getByText("Billing server")).toBeTruthy();
  expect(used.getByText(/data as of 2026-11-17/)).toBeTruthy();
  expect(used.getByText("s9")).toBeTruthy();
});

test("empty structured sections say so and an empty body is skipped", () => {
  const empty: OpsReportPayload = { ...structured, summary: "", facts: [], gaps: [], hypotheses: [], recommendations: [], decisions: [], sourcesUsed: [] };
  setup(operationsState({ reports: [report({ readAt: NOW, body: " ", structured: empty })] }), "rep1");
  expect(screen.getByText("No facts reported.")).toBeTruthy();
  expect(screen.getByText("No gaps reported.")).toBeTruthy();
  expect(screen.getByText("No hypotheses reported.")).toBeTruthy();
  expect(screen.getByText("No recommendations reported.")).toBeTruthy();
  expect(screen.getByText("No decisions requested.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Summary" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Sources used" })).toBeNull();
  expect(document.querySelector(".ops__body")).toBeNull();
});

test("Back returns to the list and an unknown report falls back to it", async () => {
  const user = userEvent.setup();
  const first = setup(operationsState(), "rep1");
  await user.click(screen.getByRole("button", { name: "Back to reports" }));
  expect(first.onSelect).toHaveBeenCalledWith(null);
  first.unmount();
  setup(operationsState(), "gone");
  expect(screen.getByRole("list", { name: "Report list" })).toBeTruthy();
});
