import { describe, expect, test } from "vitest";
import {
  agentName,
  AGENT_TEMPLATES,
  bucketTotal,
  buildAgentPayload,
  buildSourcePayload,
  cleanList,
  CREDENTIAL_LABEL,
  emptyAgentForm,
  emptySourceForm,
  formatCost,
  formatDuration,
  formatPeriod,
  formatTokens,
  formFromAgent,
  formFromSource,
  formFromTemplate,
  healthValue,
  limitField,
  needsAttention,
  parseLimitField,
  parsePackText,
  projectName,
  SOURCE_STATE_LABEL,
  sourceName,
  STOP_REASON_LABEL,
  stopReasonLabel,
  toggleItem,
} from "./operations-model";
import { agent, agentConfig, source } from "./test-support/operations-fixtures";

describe("labels", () => {
  test("source states use friendly wording", () => {
    expect(SOURCE_STATE_LABEL).toEqual({
      "not-configured": "Not set up",
      "waiting-file": "Waiting for files",
      ready: "Ready",
      degraded: "Needs attention",
      "credential-expired": "Sign-in expired",
      paused: "Paused",
    });
  });

  test("sign-in states use friendly wording", () => {
    expect(CREDENTIAL_LABEL).toEqual({ valid: "Signed in", expiring: "Sign-in expiring", expired: "Sign-in expired", unknown: "Sign-in status unknown" });
  });

  test("stop reasons are plain words", () => {
    expect(STOP_REASON_LABEL["token-limit"]).toBe("Token limit reached");
    expect(STOP_REASON_LABEL["turn-limit"]).toBe("Turn limit reached");
    expect(STOP_REASON_LABEL["time-limit"]).toBe("Time limit reached");
    expect(STOP_REASON_LABEL["run-limit"]).toBe("Daily limit reached");
    expect(stopReasonLabel(null)).toBe("-");
    expect(stopReasonLabel("error")).toBe("Error");
  });
});

describe("formatters", () => {
  test("cost shows unknown for null and never zero", () => {
    expect(formatCost(null)).toBe("unknown");
    expect(formatCost(0.42)).toBe("$0.42");
  });

  test("tokens", () => {
    expect(formatTokens(null, null)).toBe("unknown");
    expect(formatTokens(12_000, 3_400)).toBe("12k in / 3.4k out");
    expect(formatTokens(500, null)).toBe("500 in / - out");
  });

  test("duration", () => {
    expect(formatDuration(null)).toBe("-");
    expect(formatDuration(12_000)).toBe("12s");
    expect(formatDuration(125_000)).toBe("2m 05s");
    expect(formatDuration(3_900_000)).toBe("1h 05m");
    expect(formatDuration(-5)).toBe("0s");
  });

  test("period and health values", () => {
    expect(formatPeriod(null, null)).toBe("No period");
    expect(formatPeriod("2026-11-01", null)).toBe("2026-11-01 to now");
    expect(formatPeriod(null, "2026-11-02")).toBe("start to 2026-11-02");
    expect(healthValue(null)).toBe("-");
    expect(healthValue(false)).toBe("false");
    expect(healthValue(3)).toBe("3");
  });
});

describe("lookups and lists", () => {
  test("names fall back to the id or a neutral label", () => {
    expect(projectName([{ id: "p1", name: "Platform", createdAt: 0, updatedAt: 0 }], "p1")).toBe("Platform");
    expect(projectName([], "p9")).toBe("p9");
    expect(sourceName([source()], "s1")).toBe("Billing server");
    expect(sourceName([], "s9")).toBe("s9");
    expect(agentName([agent()], "a1")).toBe("Cost watcher");
    expect(agentName([], "a9")).toBe("Unknown agent");
  });

  test("attention, toggling and cleaning", () => {
    expect(needsAttention(source({ state: "ready" }))).toBe(false);
    expect(needsAttention(source({ state: "degraded" }))).toBe(true);
    expect(toggleItem(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleItem(["a", "b"], "a")).toEqual(["b"]);
    expect(cleanList([" a ", "", "  ", "b"])).toEqual(["a", "b"]);
  });

  test("limit fields", () => {
    expect(limitField(null)).toBe("");
    expect(limitField(5)).toBe("5");
    expect(parseLimitField("", "Runs")).toBeNull();
    expect(parseLimitField("7", "Runs")).toBe(7);
    expect(parseLimitField("x", "Runs")).toBe("Runs must be a whole number above zero, or empty for no limit.");
    expect(parseLimitField("0", "Runs")).toMatch(/above zero/);
  });

  test("bucket totals", () => {
    expect(bucketTotal({ create: ["a"], update: ["b", "c"], unchanged: [] })).toBe(3);
  });
});

describe("agent form", () => {
  test("three neutral templates prefill objective, outcomes and output format", () => {
    expect(AGENT_TEMPLATES.map((template) => template.label)).toEqual(["Cost monitor", "Product health", "Content insights"]);
    for (const template of AGENT_TEMPLATES) {
      const form = formFromTemplate(template);
      expect(form.objective.length).toBeGreaterThan(10);
      expect(form.expectedOutcomes.length).toBeGreaterThanOrEqual(3);
      expect(form.outputFormat).toBe("markdown");
      expect(form.maxTurns).toBe("30");
    }
    expect(formFromTemplate(null)).toEqual(emptyAgentForm());
  });

  test("builds the server payload from a valid form", () => {
    const form = { ...emptyAgentForm(), name: " Watcher ", objective: " Track ", expectedOutcomes: ["x", " "], projects: ["p1"], sources: ["s1"], model: " m ", audience: " team ", stopConditions: ["stop"], instructions: " go ", maxTokensPerRun: "5000", maxRunsPerDay: "3" };
    expect(buildAgentPayload(form)).toEqual({
      name: "Watcher",
      config: {
        objective: "Track",
        expectedOutcomes: ["x"],
        projects: ["p1"],
        sources: ["s1"],
        model: "m",
        limits: { maxTurns: 30, maxDurationMin: 10, maxTokensPerRun: 5000, maxRunsPerDay: 3 },
        audience: "team",
        outputFormat: "markdown",
        stopConditions: ["stop"],
        schedule: null,
        instructions: "go",
      },
    });
  });

  test("builds each kind of schedule and defaults a blank output format", () => {
    const base = { ...emptyAgentForm(), name: "A", objective: "B", scheduled: true, outputFormat: " " };
    expect(buildAgentPayload({ ...base, time: "08:30" })).toMatchObject({ config: { schedule: { kind: "daily", time: "08:30" }, outputFormat: "markdown" } });
    expect(buildAgentPayload({ ...base, scheduleKind: "weekdays", days: [1, 3], time: "10:00" })).toMatchObject({ config: { schedule: { kind: "weekdays", days: [1, 3], time: "10:00" } } });
    expect(buildAgentPayload({ ...base, scheduleKind: "interval", everyHours: "12" })).toMatchObject({ config: { schedule: { kind: "interval", everyHours: 12 } } });
  });

  test("reports the first problem", () => {
    const ok = { ...emptyAgentForm(), name: "A", objective: "B" };
    expect(buildAgentPayload({ ...ok, name: " " })).toBe("Give the agent a name.");
    expect(buildAgentPayload({ ...ok, name: "x".repeat(121) })).toMatch(/up to 120/);
    expect(buildAgentPayload({ ...ok, objective: " " })).toBe("Describe the objective.");
    expect(buildAgentPayload({ ...ok, maxTurns: "0" })).toMatch(/Max turns must be a whole number from 1 to 200/);
    expect(buildAgentPayload({ ...ok, maxTurns: "x" })).toMatch(/Max turns/);
    expect(buildAgentPayload({ ...ok, maxDurationMin: "999" })).toMatch(/Max minutes must be a whole number from 1 to 240/);
    expect(buildAgentPayload({ ...ok, maxTokensPerRun: "-1" })).toMatch(/Tokens per run/);
    expect(buildAgentPayload({ ...ok, maxRunsPerDay: "abc" })).toMatch(/Runs per day/);
    expect(buildAgentPayload({ ...ok, scheduled: true, scheduleKind: "weekdays", days: [] })).toBe("Pick at least one day.");
    expect(buildAgentPayload({ ...ok, scheduled: true, scheduleKind: "interval", everyHours: "0" })).toMatch(/Hours must be/);
  });

  test("round-trips an existing agent", () => {
    const withSchedule = agent({ config: agentConfig({ model: "m", audience: "team", schedule: { kind: "weekdays", days: [2, 4], time: "07:15" }, limits: { maxTurns: 10, maxDurationMin: 5, maxTokensPerRun: 900, maxRunsPerDay: 2 } }) });
    const form = formFromAgent(withSchedule);
    expect(form).toMatchObject({ name: "Cost watcher", model: "m", audience: "team", scheduled: true, scheduleKind: "weekdays", days: [2, 4], time: "07:15", maxTokensPerRun: "900", maxRunsPerDay: "2" });
    expect(buildAgentPayload(form)).toEqual({ name: "Cost watcher", config: withSchedule.config });
    const interval = formFromAgent(agent({ config: agentConfig({ schedule: { kind: "interval", everyHours: 4 } }) }));
    expect(interval).toMatchObject({ scheduled: true, scheduleKind: "interval", everyHours: "4" });
    expect(formFromAgent(agent())).toMatchObject({ scheduled: false, model: "", audience: "", maxTokensPerRun: "", maxRunsPerDay: "" });
  });
});

describe("source form", () => {
  test("builds an mcp payload and drops blank env rows", () => {
    const form = { ...emptySourceForm("mcp"), name: " Billing ", serverName: "billing", command: " npx ", args: ["-y", " "], env: [{ key: " REGION ", value: "east" }, { key: "", value: "" }], envFile: " /secrets/billing.env ", projects: ["p1"], mode: "collect" as const };
    expect(buildSourcePayload(form)).toEqual({
      name: "Billing",
      projects: ["p1"],
      mode: "collect",
      config: { kind: "mcp", serverName: "billing", command: "npx", args: ["-y"], env: { REGION: "east" }, envFile: "/secrets/billing.env" },
    });
    expect(buildSourcePayload({ ...form, envFile: "" })).toMatchObject({ config: { envFile: null } });
  });

  test("mcp problems", () => {
    const ok = { ...emptySourceForm("mcp"), name: "A", serverName: "srv", command: "run" };
    expect(buildSourcePayload({ ...ok, name: "" })).toBe("Give the source a name.");
    expect(buildSourcePayload({ ...ok, name: "x".repeat(121) })).toMatch(/up to 120/);
    expect(buildSourcePayload({ ...ok, serverName: "Bad Name" })).toMatch(/lowercase letters/);
    expect(buildSourcePayload({ ...ok, command: " " })).toMatch(/command/);
    expect(buildSourcePayload({ ...ok, env: [{ key: " ", value: "x" }] })).toBe("Every environment variable needs a name.");
    expect(buildSourcePayload({ ...ok, env: [{ key: "A", value: "1" }, { key: "A", value: "2" }] })).toBe("The environment variable A is listed twice.");
  });

  test("path and workspace payloads carry excludePaths", () => {
    expect(buildSourcePayload({ ...emptySourceForm("path"), name: "Docs", path: " /data ", excludePaths: ["/data/tmp", ""] })).toEqual({
      name: "Docs",
      projects: [],
      mode: "investigation",
      config: { kind: "path", path: "/data", excludePaths: ["/data/tmp"] },
    });
    expect(buildSourcePayload({ ...emptySourceForm("path"), name: "Docs", path: " " })).toBe("Enter the folder path.");
    expect(buildSourcePayload({ ...emptySourceForm("workspace"), name: "Ws", workspace: "main", mcpServers: ["a", " "], excludePaths: ["x"] })).toMatchObject({
      config: { kind: "workspace", workspace: "main", mcpServers: ["a"], excludePaths: ["x"] },
    });
    expect(buildSourcePayload({ ...emptySourceForm("workspace"), name: "Ws" })).toBe("Pick a workspace.");
  });

  test("round-trips existing sources of every kind", () => {
    const mcp = source();
    expect(formFromSource(mcp)).toMatchObject({ kind: "mcp", serverName: "billing", env: [{ key: "REGION", value: "east" }], envFile: "" });
    const path = source({ kind: "path", config: { kind: "path", path: "/data", excludePaths: ["/data/tmp"] } });
    expect(formFromSource(path)).toMatchObject({ kind: "path", path: "/data", excludePaths: ["/data/tmp"] });
    const workspace = source({ kind: "workspace", config: { kind: "workspace", workspace: "main", mcpServers: ["a"], excludePaths: [] } });
    expect(formFromSource(workspace)).toMatchObject({ kind: "workspace", workspace: "main", mcpServers: ["a"] });
    const legacy = source({ kind: "path", config: { kind: "path", path: "/data" } as never });
    expect(formFromSource(legacy).excludePaths).toEqual([]);
    const withFile = source({ config: { kind: "mcp", serverName: "x", command: "c", args: [], env: {}, envFile: "/f.env" } });
    expect(formFromSource(withFile).envFile).toBe("/f.env");
  });
});

describe("parsePackText", () => {
  test("accepts an object and strips export warnings", () => {
    expect(parsePackText('{"format":"p","warnings":[1]}')).toEqual({ ok: true, pack: { format: "p" } });
  });

  test("rejects invalid json and non objects", () => {
    expect(parsePackText("{nope")).toEqual({ ok: false, error: "That is not valid JSON." });
    expect(parsePackText("[1]")).toEqual({ ok: false, error: "A pack is a JSON object." });
    expect(parsePackText("null")).toEqual({ ok: false, error: "A pack is a JSON object." });
  });
});
