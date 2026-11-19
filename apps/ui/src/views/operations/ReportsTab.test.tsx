import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import type { OpsReportPayload } from "../../operations-types";
import { failedOf, LOADING } from "../../operations-model";
import { agent, decision, NOW, operationsState, project, report, source } from "../../test-support/operations-fixtures";
import { ReportsTab } from "./ReportsTab";

const api = vi.hoisted(() => ({
  markOpsReportRead: vi.fn<(id: string) => Promise<unknown>>(),
  followUpOpsReport: vi.fn<(id: string, question: string) => Promise<unknown>>(),
  updateOpsDecision: vi.fn<(id: string, patch: unknown) => Promise<unknown>>(),
  fetchOpsDecisions: vi.fn<(filter?: { status?: string; projectId?: string }) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.markOpsReportRead.mockReset().mockResolvedValue(report({ readAt: NOW }));
  api.followUpOpsReport.mockReset().mockResolvedValue({ run: {} });
  api.updateOpsDecision.mockReset().mockResolvedValue({});
  api.fetchOpsDecisions.mockReset().mockResolvedValue([]);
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
  const view = render(<ReportsTab state={state} now={NOW} selectedId={selectedId} onSelect={onSelect} />);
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

const reportList = () => screen.queryByRole("list", { name: "Report list" });

test("reports loaded and empty explains when reports appear", () => {
  setup(operationsState({ reports: [] }));
  expect(screen.getByText(/No reports yet/)).toBeTruthy();
  expect(reportList()).toBeNull();
});

test("reports loading shows a loading line and no empty text", () => {
  setup(operationsState({ reports: LOADING }));
  expect(screen.getByText("Loading the reports...")).toBeTruthy();
  expect(screen.queryByText(/No reports yet/)).toBeNull();
});

test("reports failed with nothing earlier shows the error and no empty text", () => {
  setup(operationsState({ reports: failedOf("reports down") }));
  expect(screen.getByText("reports down")).toBeTruthy();
  expect(screen.queryByText(/No reports yet/)).toBeNull();
  expect(screen.queryByText("Loading the reports...")).toBeNull();
  expect(reportList()).toBeNull();
});

test("reports failed with earlier data keeps the list under a stale banner", () => {
  setup(operationsState({ reports: failedOf("reports down", [report()]) }));
  expect(screen.getByText("Showing data from Today 11:00; refresh failed: reports down")).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "Report list" })).getByRole("button", { name: "Weekly cost review" })).toBeTruthy();
});

test("reports failed after an empty load keeps the empty text under a stale banner", () => {
  setup(operationsState({ reports: failedOf("reports down", []) }));
  expect(screen.getByText(/refresh failed: reports down/)).toBeTruthy();
  expect(screen.getByText(/No reports yet/)).toBeTruthy();
});

test("an open report whose list went stale shows a banner above it", () => {
  setup(operationsState({ reports: failedOf("reports down", [report({ readAt: NOW })]) }), "rep1");
  expect(screen.getByText("Showing data from Today 11:00; refresh failed: reports down")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Weekly cost review" })).toBeTruthy();
});

test("the decisions inbox on the list shows a loading line then an unknown count until it answers", () => {
  api.fetchOpsDecisions.mockReturnValue(new Promise(() => undefined));
  setup(operationsState());
  const inbox = within(screen.getByRole("region", { name: "Decisions" }));
  expect(inbox.getByText("Loading decisions...")).toBeTruthy();
  expect(inbox.getByRole("button", { name: /^Open/ }).textContent).toBe("Openunknown");
});

test("the decisions inbox on the list shows its own error and no empty text when it fails", async () => {
  api.fetchOpsDecisions.mockRejectedValue(new Error("decisions down"));
  setup(operationsState());
  const inbox = within(screen.getByRole("region", { name: "Decisions" }));
  expect(await inbox.findByText("decisions down")).toBeTruthy();
  expect(inbox.queryByText(/No open decisions/)).toBeNull();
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

test("the list starts with the decisions inbox and asks the hub only for the open decisions", async () => {
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
  setup(operationsState({ projects: [project()] }));
  const inbox = within(screen.getByRole("region", { name: "Decisions" }));
  expect(await inbox.findByText("Keep the item?")).toBeTruthy();
  expect(api.fetchOpsDecisions).toHaveBeenCalledWith({ status: "open" });
  expect(inbox.getByRole("button", { name: /^Open\d/ }).textContent).toBe("Open1");
});

test("switching the inbox to Resolved asks the hub for the resolved decisions", async () => {
  const user = userEvent.setup();
  setup(operationsState({ projects: [project()] }));
  await user.click(screen.getByRole("button", { name: /^Resolved/ }));
  await waitFor(() => expect(api.fetchOpsDecisions).toHaveBeenLastCalledWith({ status: "resolved" }));
});

test("acting on a decision from the inbox sends the PATCH and reloads", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
  const { state } = setup(operationsState());
  await user.click(await screen.findByRole("button", { name: "Acknowledge" }));
  await waitFor(() => expect(api.updateOpsDecision).toHaveBeenCalledWith("d1", { status: "acknowledged" }));
  expect(state.reload).toHaveBeenCalled();
});

test("Open report on a decision selects that report", async () => {
  const user = userEvent.setup();
  api.fetchOpsDecisions.mockResolvedValue([decision()]);
  const { onSelect } = setup(operationsState());
  await user.click(await screen.findByRole("button", { name: "Open report" }));
  expect(onSelect).toHaveBeenCalledWith("rep1");
});

test("the inbox shows a decisions load error", async () => {
  api.fetchOpsDecisions.mockRejectedValue(new Error("Could not load the decisions."));
  setup(operationsState());
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load the decisions.");
});

test("Ask a follow-up sends the question, confirms and reloads", async () => {
  const user = userEvent.setup();
  const { state } = setup(operationsState({ reports: [report({ readAt: NOW })] }), "rep1");
  const send = screen.getByRole("button", { name: "Ask a follow-up" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  await user.type(screen.getByLabelText("Ask a follow-up about this report"), "  Why did costs rise?  ");
  await user.click(send);
  await waitFor(() => expect(api.followUpOpsReport).toHaveBeenCalledWith("rep1", "Why did costs rise?"));
  expect(await screen.findByText("Follow-up sent. The answer arrives as a new report linked to this one.")).toBeTruthy();
  expect((screen.getByLabelText("Ask a follow-up about this report") as HTMLTextAreaElement).value).toBe("");
  expect(state.reload).toHaveBeenCalled();
});

test("a refused follow-up shows the server message and keeps the question", async () => {
  const user = userEvent.setup();
  api.followUpOpsReport.mockRejectedValueOnce(new Error("daily limit reached")).mockRejectedValueOnce("nope");
  setup(operationsState({ reports: [report({ readAt: NOW })] }), "rep1");
  await user.type(screen.getByLabelText("Ask a follow-up about this report"), "More?");
  await user.click(screen.getByRole("button", { name: "Ask a follow-up" }));
  expect((await screen.findByRole("alert")).textContent).toBe("daily limit reached");
  expect((screen.getByLabelText("Ask a follow-up about this report") as HTMLTextAreaElement).value).toBe("More?");
  await user.click(screen.getByRole("button", { name: "Ask a follow-up" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not ask the follow-up."));
});

test("a report that follows up another links back to it", async () => {
  const user = userEvent.setup();
  const parent = report({ id: "rep0", title: "Original review", readAt: NOW });
  const child = report({ id: "rep2", title: "Deeper look", parentReportId: "rep0", readAt: NOW });
  const { onSelect } = setup(operationsState({ reports: [child, parent] }), "rep2");
  await user.click(screen.getByRole("button", { name: "Original review" }));
  expect(onSelect).toHaveBeenCalledWith("rep0");
});

test("a follow-up whose original is gone, or a report with no parent, shows no link", () => {
  const orphan = report({ id: "rep2", parentReportId: "missing", readAt: NOW });
  const first = setup(operationsState({ reports: [orphan] }), "rep2");
  expect(screen.queryByText(/Follow-up to/)).toBeNull();
  first.unmount();
  setup(operationsState({ reports: [report({ readAt: NOW })] }), "rep1");
  expect(screen.queryByText(/Follow-up to/)).toBeNull();
});
