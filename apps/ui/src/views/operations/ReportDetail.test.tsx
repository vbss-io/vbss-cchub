import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { OpsReport, OpsReportPayload } from "../../operations-types";
import { agent, NOW, operationsState, report, source } from "../../test-support/operations-fixtures";
import { ReportDetail } from "./ReportDetail";

const api = vi.hoisted(() => ({
  markOpsReportRead: vi.fn<(id: string) => Promise<unknown>>(),
  followUpOpsReport: vi.fn<(id: string, question: string) => Promise<unknown>>(),
}));

vi.mock("../../operations-api", () => api);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  api.markOpsReportRead.mockReset().mockResolvedValue(report({ readAt: NOW }));
  api.followUpOpsReport.mockReset().mockResolvedValue({ run: {} });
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

const setup = (state: OperationsState = operationsState(), reportId = "rep1") => {
  const onBack = vi.fn();
  const onOpen = vi.fn();
  const found = (dataOf(state.reports) ?? []).find((item) => item.id === reportId) as OpsReport;
  const view = render(<ReportDetail report={found} state={state} onBack={onBack} onOpen={onOpen} />);
  return { state, onBack, onOpen, ...view };
};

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
  expect(screen.getByText(/^Cost watcher ·/)).toBeTruthy();
  expect(screen.queryByText(/Unknown agent/)).toBeNull();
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
  const { onOpen } = setup(operationsState({ reports: [child, parent] }), "rep2");
  await user.click(screen.getByRole("button", { name: "Original review" }));
  expect(onOpen).toHaveBeenCalledWith("rep0");
});

test("a follow-up whose original is gone, or a report with no parent, shows no link", () => {
  const orphan = report({ id: "rep2", parentReportId: "missing", readAt: NOW });
  const first = setup(operationsState({ reports: [orphan] }), "rep2");
  expect(screen.queryByText(/Follow-up to/)).toBeNull();
  first.unmount();
  setup(operationsState({ reports: [report({ readAt: NOW })] }), "rep1");
  expect(screen.queryByText(/Follow-up to/)).toBeNull();
});

test("Back calls the back handler", async () => {
  const user = userEvent.setup();
  const { onBack } = setup(operationsState({ reports: [report({ readAt: NOW })] }));
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

const gitOf = (git: OpsReport["git"]) => setup(operationsState({ reports: [report({ readAt: NOW, git })] }));

test("a report with no git outcome shows no git line", () => {
  gitOf(null);
  expect(screen.queryByText(/^Git:/)).toBeNull();
});

test("a pushed report shows the short sha", () => {
  gitOf({ status: "pushed", commit: "abcdef0123456789", error: null, at: NOW });
  expect(screen.getByText("Git: pushed abcdef0")).toBeTruthy();
});

test("a committed but not pushed report says so and keeps a recorded problem behind the line", () => {
  gitOf({ status: "committed", commit: "1234567890", error: "push was rejected", at: NOW });
  const line = screen.getByText("Git: committed 1234567, not pushed");
  expect(line.closest("details")?.getAttribute("title")).toBe("push was rejected");
  expect(screen.getByText("push was rejected")).toBeTruthy();
});

test("a report with nothing to commit says there were no changes", () => {
  gitOf({ status: "no-changes", commit: null, error: null, at: NOW });
  expect(screen.getByText("Git: no changes to commit")).toBeTruthy();
});

test("a failed git step shows the error on hover and when expanded", () => {
  gitOf({ status: "failed", commit: null, error: "not a git repository", at: NOW });
  const line = screen.getByText("Git: could not commit this report");
  expect(line.closest("details")?.getAttribute("title")).toBe("not a git repository");
  expect(screen.getByText("not a git repository")).toBeTruthy();
});
