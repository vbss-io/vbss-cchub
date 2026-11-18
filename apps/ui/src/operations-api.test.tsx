import { afterEach, expect, test } from "vitest";
import { hubBase } from "./api";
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
    [() => ops.renameOpsProject("p/1", "Q"), "PUT", "/projects/p%2F1", { name: "Q" }],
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
