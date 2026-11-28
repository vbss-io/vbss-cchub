import { afterEach, expect, test, vi } from "vitest";
import { hubBase } from "./api";
import { OPS_ALERTS_EVENT } from "./operations-nav";
import * as ops from "./operations-api";
import type { OpsAgentConfig, OpsSourceInput } from "./operations-types";
import { json, stubFetch, type FetchStub } from "./test-support/u5-fetch";

let stub: FetchStub;
const root = `${hubBase}/delegation/operations`;

afterEach(() => {
  stub.restore();
});

test("every call uses the right method, URL and body", async () => {
  stub = stubFetch(() => json({ ok: true }));
  const config = { objective: "x" } as unknown as OpsAgentConfig;
  const input = { name: "S" } as unknown as OpsSourceInput;
  const cases: [() => Promise<unknown>, string, string, unknown][] = [
    [() => ops.fetchOpsOverview(), "GET", "/overview", undefined],
    [() => ops.fetchOpsSettings(), "GET", "/settings", undefined],
    [() => ops.saveOpsLimits({ maxRunsPerDay: 3, maxTokensPerDay: null }), "PUT", "/settings", { limits: { maxRunsPerDay: 3, maxTokensPerDay: null } }],
    [() => ops.pauseOperations(true), "POST", "/pause-all", { cancelActive: true }],
    [() => ops.resumeOperations(), "POST", "/resume", undefined],
    [() => ops.fetchOpsProjects(), "GET", "/projects", undefined],
    [() => ops.createOpsProject("P"), "POST", "/projects", { name: "P" }],
    [() => ops.updateOpsProject("p/1", { name: "Q", slug: "q" }), "PUT", "/projects/p%2F1", { name: "Q", slug: "q" }],
    [() => ops.deleteOpsProject("p1"), "DELETE", "/projects/p1", undefined],
    [() => ops.fetchOpsSources(), "GET", "/sources", undefined],
    [() => ops.createOpsSource(input), "POST", "/sources", input],
    [() => ops.updateOpsSource("s1", input), "PUT", "/sources/s1", input],
    [() => ops.archiveOpsSource("s1"), "DELETE", "/sources/s1", undefined],
    [() => ops.testOpsSource("s1"), "POST", "/sources/s1/test", undefined],
    [() => ops.fetchOpsAgents(), "GET", "/agents", undefined],
    [() => ops.fetchOpsAgents(true), "GET", "/agents?archived=1", undefined],
    [() => ops.fetchOpsAgent("a1"), "GET", "/agents/a1", undefined],
    [() => ops.createOpsAgent("A", config), "POST", "/agents", { name: "A", config }],
    [() => ops.updateOpsAgent("a1", "A", config), "PUT", "/agents/a1", { name: "A", config }],
    [() => ops.setOpsAgentState("a1", "paused"), "POST", "/agents/a1/state", { state: "paused" }],
    [() => ops.runOpsAgent("a1"), "POST", "/agents/a1/run", undefined],
    [() => ops.fetchOpsRuns("a1"), "GET", "/agents/a1/runs?limit=50", undefined],
    [() => ops.fetchOpsRuns("a1", 5), "GET", "/agents/a1/runs?limit=5", undefined],
    [() => ops.fetchOpsStats("a1", 7), "GET", "/agents/a1/stats?days=7", undefined],
    [() => ops.fetchOpsReports(), "GET", "/reports?limit=100", undefined],
    [() => ops.markOpsReportRead("rep1"), "POST", "/reports/rep1/read", undefined],
    [() => ops.exportOpsPack(), "GET", "/pack/export", undefined],
    [() => ops.importOpsPack({ format: "p" }, true), "POST", "/pack/import", { pack: { format: "p" }, dryRun: true }],
  ];
  for (const [call, method, path, body] of cases) {
    await expect(call()).resolves.toEqual({ ok: true });
    const sent = stub.last();
    expect(sent.url).toBe(`${root}${path}`);
    expect(sent.method).toBe(method);
    expect(sent.body).toEqual(body);
  }
});

test("a server error surfaces its message", async () => {
  stub = stubFetch(() => json({ error: "config.sources references unknown source" }, 400));
  await expect(ops.createOpsAgent("A", {} as OpsAgentConfig)).rejects.toThrow("config.sources references unknown source");
});

test("the F2 calls use the contract methods, URLs and bodies", async () => {
  stub = stubFetch(() => json({ ok: true }));
  const cases: [() => Promise<unknown>, string, string, unknown][] = [
    [() => ops.fetchOpsProjectsOverview(), "GET", "/projects/overview", undefined],
    [() => ops.fetchOpsProjectDetail("p/1"), "GET", "/projects/p%2F1/overview", undefined],
    [() => ops.fetchOpsProjectGaps(), "GET", "/projects/gaps", undefined],
    [() => ops.collectOpsSource("s1"), "POST", "/sources/s1/collect", undefined],
    [() => ops.fetchOpsCollections("s1"), "GET", "/sources/s1/collections?limit=20", undefined],
    [() => ops.fetchOpsCollections("s1", 5), "GET", "/sources/s1/collections?limit=5", undefined],
    [() => ops.fetchOpsSnapshot("snap/1"), "GET", "/snapshots/snap%2F1", undefined],
    [() => ops.uploadOpsSourceFile("s1", { fileName: "a.csv", contentBase64: "QQ==" }), "POST", "/sources/s1/upload", { fileName: "a.csv", contentBase64: "QQ==" }],
    [() => ops.uploadOpsSourceFile("s1", { fileName: "a.csv", contentBase64: "QQ==", replace: true }), "POST", "/sources/s1/upload", { fileName: "a.csv", contentBase64: "QQ==", replace: true }],
    [() => ops.fetchOpsDecisions(), "GET", "/decisions", undefined],
    [() => ops.fetchOpsDecisions({ status: "open" }), "GET", "/decisions?status=open", undefined],
    [() => ops.fetchOpsDecisions({ status: "snoozed", projectId: "p 1" }), "GET", "/decisions?status=snoozed&projectId=p+1", undefined],
    [() => ops.fetchOpsDecisions({ projectId: "p1" }), "GET", "/decisions?projectId=p1", undefined],
    [() => ops.updateOpsDecision("d/1", { status: "snoozed", snoozedUntil: 5 }), "PATCH", "/decisions/d%2F1", { status: "snoozed", snoozedUntil: 5 }],
    [() => ops.followUpOpsReport("rep1", "Why?"), "POST", "/reports/rep1/follow-up", { question: "Why?" }],
    [() => ops.askOpsAgent("a1", "How?"), "POST", "/agents/a1/ask", { question: "How?" }],
    [() => ops.askOpsAgent("a1", "How?", "p1"), "POST", "/agents/a1/ask", { question: "How?", projectId: "p1" }],
  ];
  for (const [call, method, path, body] of cases) {
    await expect(call()).resolves.toEqual({ ok: true });
    const sent = stub.last();
    expect(sent.url).toBe(`${root}${path}`);
    expect(sent.method).toBe(method);
    expect(sent.body).toEqual(body);
  }
});

test("the F3 calls use the contract methods, URLs and bodies", async () => {
  stub = stubFetch(() => json({ ok: true }));
  const cases: [() => Promise<unknown>, string, string, unknown][] = [
    [() => ops.fetchOpsActivity(), "GET", "/activity", undefined],
    [() => ops.fetchOpsActivity({ agentId: "a/1", projectId: "p1", limit: 30 }), "GET", "/activity?agentId=a%2F1&projectId=p1&limit=30", undefined],
    [() => ops.fetchOpsActivity({ projectId: "p1" }), "GET", "/activity?projectId=p1", undefined],
    [() => ops.fetchOpsInvestigations(), "GET", "/investigations", undefined],
    [() => ops.fetchOpsInvestigations({ status: "open", agentId: "a1", limit: 10 }), "GET", "/investigations?status=open&agentId=a1&limit=10", undefined],
    [() => ops.fetchOpsInvestigation("i/1"), "GET", "/investigations/i%2F1", undefined],
    [() => ops.fetchOpsProposals(), "GET", "/proposals", undefined],
    [() => ops.fetchOpsProposals({ status: "pending", limit: 50 }), "GET", "/proposals?status=pending&limit=50", undefined],
    [() => ops.approveOpsProposal("pr/1"), "POST", "/proposals/pr%2F1/approve", undefined],
    [() => ops.rejectOpsProposal("pr1"), "POST", "/proposals/pr1/reject", undefined],
    [() => ops.fetchOpsNotifications(), "GET", "/notifications", undefined],
    [() => ops.fetchOpsNotifications({ unread: true, limit: 20 }), "GET", "/notifications?unread=1&limit=20", undefined],
    [() => ops.fetchOpsNotifications({ unread: false }), "GET", "/notifications", undefined],
    [() => ops.markOpsNotificationRead("n/1"), "POST", "/notifications/n%2F1/read", undefined],
  ];
  for (const [call, method, path, body] of cases) {
    await expect(call()).resolves.toEqual({ ok: true });
    const sent = stub.last();
    expect(sent.url).toBe(`${root}${path}`);
    expect(sent.method).toBe(method);
    expect(sent.body).toEqual(body);
  }
});

test("a proposal that was already decided surfaces the server message", async () => {
  stub = stubFetch(() => json({ error: "proposal is not pending", code: "conflict" }, 409));
  await expect(ops.approveOpsProposal("pr1")).rejects.toThrow("proposal is not pending");
});

test("a blocked collection surfaces the server message", async () => {
  stub = stubFetch(() => json({ error: "operations are paused", code: "blocked" }, 409));
  await expect(ops.collectOpsSource("s1")).rejects.toThrow("operations are paused");
});

test("the OPS2 calls use the contract methods, URLs and bodies", async () => {
  stub = stubFetch(() => json({ ok: true }));
  const limits = { maxRunsPerDay: 3, maxTokensPerDay: null };
  const cases: [() => Promise<unknown>, string, string, unknown][] = [
    [() => ops.saveOpsPresetDirs(limits, ["/presets"]), "PUT", "/settings", { limits, presetDirs: ["/presets"] }],
    [() => ops.mergeOpsDecision("d/1", "d2"), "POST", "/decisions/d%2F1/merge", { into: "d2" }],
    [() => ops.createOpsEnvTemplate("web/analytics", "/home/me/a.env"), "POST", "/presets/web%2Fanalytics/env-template", { path: "/home/me/a.env" }],
    [() => ops.deleteOpsAgentNote("a1", "n/1"), "DELETE", "/agents/a1/memory/n%2F1", undefined],
    [() => ops.clearOpsAgentMemory("a1"), "DELETE", "/agents/a1/memory", undefined],
  ];
  for (const [call, method, path, body] of cases) {
    await expect(call()).resolves.toEqual({ ok: true });
    const sent = stub.last();
    expect(sent.url).toBe(`${root}${path}`);
    expect(sent.method).toBe(method);
    expect(sent.body).toEqual(body);
  }
});

test("the OPS2 reads ask the contract URLs and pass the answer through", async () => {
  stub = stubFetch(() => json({ critical: [{ id: "n1" }], presets: [{ id: "p" }], problems: [], notes: [{ id: "x" }], agents: [] }));
  await expect(ops.fetchOpsAlerts()).resolves.toMatchObject({ critical: [{ id: "n1" }] });
  expect(stub.last().url).toBe(`${root}/alerts`);
  await expect(ops.fetchOpsPresets()).resolves.toMatchObject({ presets: [{ id: "p" }] });
  expect(stub.last().url).toBe(`${root}/presets`);
  await expect(ops.fetchOpsAgentMemory("a/1")).resolves.toMatchObject({ notes: [{ id: "x" }] });
  expect(stub.last().url).toBe(`${root}/agents/a%2F1/memory`);
  await expect(ops.fetchOpsFlowSummary()).resolves.toMatchObject({ agents: [] });
  expect(stub.last().url).toBe(`${root}/flow`);
});

test("an older hub answering 404 reads as nothing available, never as a failure", async () => {
  stub = stubFetch(() => json({ error: "not found" }, 404));
  await expect(ops.fetchOpsAlerts()).resolves.toEqual({ critical: [] });
  await expect(ops.fetchOpsPresets()).resolves.toEqual({ presets: [], problems: [] });
  await expect(ops.fetchOpsAgentMemory("a1")).resolves.toBeNull();
  await expect(ops.fetchOpsFlowSummary()).resolves.toBeNull();
  await expect(ops.fetchOpsChains()).resolves.toEqual([]);
  await expect(ops.fetchOpsChainRuns("c1")).resolves.toEqual([]);
});

test("any other failure of those reads still surfaces", async () => {
  stub = stubFetch(() => json({ error: "boom" }, 500));
  await expect(ops.fetchOpsAlerts()).rejects.toThrow("boom");
  await expect(ops.fetchOpsPresets()).rejects.toThrow("boom");
  await expect(ops.fetchOpsChains()).rejects.toThrow("boom");
});

test("chains and their runs accept a plain list or a wrapped one", async () => {
  stub = stubFetch(() => json([{ id: "c1" }]));
  await expect(ops.fetchOpsChains()).resolves.toEqual([{ id: "c1" }]);
  expect(stub.last().url).toBe(`${root}/chains`);
  await expect(ops.fetchOpsChainRuns("c/1", 1)).resolves.toEqual([{ id: "c1" }]);
  expect(stub.last().url).toBe(`${root}/chains/c%2F1/runs?limit=1`);
  stub.restore();
  stub = stubFetch(() => json({ chains: [{ id: "c2" }], runs: [{ id: "r2" }] }));
  await expect(ops.fetchOpsChains()).resolves.toEqual([{ id: "c2" }]);
  await expect(ops.fetchOpsChainRuns("c1")).resolves.toEqual([{ id: "r2" }]);
  expect(stub.last().url).toBe(`${root}/chains/c1/runs?limit=20`);
  stub.restore();
  stub = stubFetch(() => json({}));
  await expect(ops.fetchOpsChains()).resolves.toEqual([]);
});

test("marking a notification read or changing a decision tells the app that the alerts may have changed, and a failure does not", async () => {
  stub = stubFetch(() => json({ ok: true }));
  const heard = vi.fn();
  window.addEventListener(OPS_ALERTS_EVENT, heard);
  try {
    await ops.markOpsNotificationRead("n1");
    await ops.updateOpsDecision("d1", { status: "acknowledged" });
    await ops.mergeOpsDecision("d1", "d2");
    expect(heard).toHaveBeenCalledTimes(3);
    stub.restore();
    stub = stubFetch(() => json({ error: "no" }, 500));
    await expect(ops.markOpsNotificationRead("n1")).rejects.toThrow();
    await expect(ops.updateOpsDecision("d1", { status: "open" })).rejects.toThrow();
    expect(heard).toHaveBeenCalledTimes(3);
  } finally {
    window.removeEventListener(OPS_ALERTS_EVENT, heard);
  }
});

test("a hub that ignores chosenOption gets the choice written into the resolution note, and one that keeps it gets a single request", async () => {
  stub = stubFetch(() => json({ id: "d1", status: "resolved", resolution: "Because" }));
  await ops.updateOpsDecision("d1", { status: "resolved", chosenOption: "Keep", resolution: "Because" });
  expect(stub.calls).toHaveLength(2);
  expect(stub.calls[0]).toMatchObject({ method: "PATCH", url: `${root}/decisions/d1`, body: { status: "resolved", chosenOption: "Keep", resolution: "Because" } });
  expect(stub.last().body).toEqual({ status: "resolved", resolution: "Chosen: Keep. Because" });
  stub.restore();
  stub = stubFetch(() => json({ id: "d1", status: "resolved", chosenOption: "Keep" }));
  await ops.updateOpsDecision("d1", { status: "resolved", chosenOption: "Keep" });
  expect(stub.calls).toHaveLength(1);
  stub.restore();
  stub = stubFetch(() => json({ id: "d1", status: "resolved" }));
  await ops.updateOpsDecision("d1", { status: "resolved", chosenOption: "Remove" });
  expect(stub.last().body).toEqual({ status: "resolved", resolution: "Chosen: Remove" });
  stub.restore();
  stub = stubFetch(() => json({ id: "d1", status: "resolved" }));
  await ops.updateOpsDecision("d1", { status: "resolved", resolution: "Just a note" });
  await ops.updateOpsDecision("d1", { status: "acknowledged" });
  expect(stub.calls).toHaveLength(2);
});

test("merging on a hub without the route says the version cannot merge, and other failures keep their message", async () => {
  stub = stubFetch(() => json({ error: "Not found" }, 404));
  await expect(ops.mergeOpsDecision("d1", "d2")).rejects.toThrow("This Hub version cannot merge decisions.");
  stub.restore();
  stub = stubFetch(() => json({ error: "Cannot merge into a resolved decision" }, 409));
  await expect(ops.mergeOpsDecision("d1", "d2")).rejects.toThrow("Cannot merge into a resolved decision");
});
