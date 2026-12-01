import { describe, expect, test } from "vitest";
import {
  DEGRADED_UNCLASSIFIED_LABEL,
  isUnclassified,
  sourceViewOf,
  agentName,
  AGENT_TEMPLATES,
  bucketTotal,
  buildAgentPayload,
  AGENT_ACCESS_LABEL,
  AGENT_ACCESS_MODES,
  buildSourcePayload,
  isSnapshotsOnly,
  cleanList,
  countOf,
  CREDENTIAL_LABEL,
  emptyAgentForm,
  dataOf,
  emptySourceForm,
  errorOf,
  failedOf,
  isLoaded,
  isStale,
  LOADING,
  loadedOf,
  loadNote,
  settle,
  formatCost,
  formatDuration,
  formatPeriod,
  formatTokens,
  formFromAgent,
  formFromPreset,
  formFromSource,
  formFromTemplate,
  healthValue,
  limitField,
  filterSources,
  SOURCE_BUCKET,
  sourcesHealth,
  summarizeSources,
  parseLimitField,
  parsePackText,
  projectIdOf,
  projectName,
  RUN_STATUS_LABEL,
  SOURCE_STATE_LABEL,
  sourceName,
  STOP_REASON_LABEL,
  staleInfo,
  staleList,
  stopReasonLabel,
  toggleItem,
  TRIGGER_LABEL,
  validateSlug,
} from "./operations-model";
import { agent, agentConfig, check, collectSource, source } from "./test-support/operations-fixtures";
import type { OpsSource } from "./operations-types";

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

  test("toggling and cleaning", () => {
    expect(toggleItem(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleItem(["a", "b"], "a")).toEqual(["b"]);
    expect(cleanList([" a ", "", "  ", "b"])).toEqual(["a", "b"]);
  });

  test("project references resolve by exact id, id ignoring case, then slug", () => {
    const list = [
      { id: "P1", name: "Platform", slug: "plat", createdAt: 0, updatedAt: 0 },
      { id: "p2", name: "Growth", slug: "p1", createdAt: 0, updatedAt: 0 },
    ];
    expect(projectIdOf(list, "p2")).toBe("p2");
    expect(projectIdOf(list, "p1")).toBe("P1");
    expect(projectIdOf(list, " PLAT ")).toBe("P1");
    expect(projectIdOf(list, "ghost")).toBe("ghost");
    expect(projectName(list, "plat")).toBe("Platform");
    expect(projectName(list, "ghost")).toBe("ghost");
  });

  test("slugs follow the server pattern", () => {
    expect(validateSlug("acme-1")).toBeNull();
    expect(validateSlug("  acme ")).toBeNull();
    for (const bad of ["", "-a", "Acme", "a b", "a_b", "a".repeat(41)]) expect(validateSlug(bad)).toMatch(/lowercase letters, digits or hyphens/);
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
  test("four neutral templates prefill objective, outcomes and output format", () => {
    expect(AGENT_TEMPLATES.map((template) => template.label)).toEqual(["Cost monitor", "Product health", "Content insights", "Briefing"]);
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

  test("area and memory are left out of the payload when they are blank and off", () => {
    const form = { ...emptyAgentForm(), name: "A", objective: "B" };
    const built = buildAgentPayload(form);
    expect(typeof built === "string" ? [] : Object.keys(built.config)).not.toEqual(expect.arrayContaining(["area"]));
    expect(typeof built === "string" ? [] : Object.keys(built.config)).not.toEqual(expect.arrayContaining(["memory"]));
  });

  test("area is trimmed and sent, memory sends its mode and bounds", () => {
    const form = { ...emptyAgentForm(), name: "A", objective: "B", area: " Finance ", memoryMode: "notes" as const, memoryMaxNotes: "10", memoryTtlDays: "90" };
    expect(buildAgentPayload(form)).toMatchObject({ config: { area: "Finance", memory: { mode: "notes", maxNotes: 10, ttlDays: 90 } } });
  });

  test("clearing the area of an agent that had one sends null, and turning memory off keeps its numbers", () => {
    const config = { ...agentConfig(), area: "Finance", memory: { mode: "notes" as const, maxNotes: 12, ttlDays: 45 } };
    const form = { ...formFromAgent(agent({ config })), area: "", memoryMode: "off" as const };
    expect(buildAgentPayload(form)).toMatchObject({ config: { area: null, memory: { mode: "off", maxNotes: 12, ttlDays: 45 } } });
  });

  test("an agent from an older hub has no area and memory off, and an agent with memory fills the form", () => {
    const plain = formFromAgent(agent());
    expect([plain.area, plain.memoryMode, plain.memoryMaxNotes, plain.memoryTtlDays]).toEqual(["", "off", "20", "30"]);
    const withMemory = formFromAgent(agent({ config: { ...agentConfig(), area: "Security", memory: { mode: "notes", maxNotes: 5, ttlDays: 7 } } }));
    expect([withMemory.area, withMemory.memoryMode, withMemory.memoryMaxNotes, withMemory.memoryTtlDays]).toEqual(["Security", "notes", "5", "7"]);
  });

  test("area and memory limits are checked", () => {
    const ok = { ...emptyAgentForm(), name: "A", objective: "B" };
    expect(buildAgentPayload({ ...ok, area: "x".repeat(41) })).toBe("The area can have up to 40 characters.");
    expect(buildAgentPayload({ ...ok, memoryMode: "notes", memoryMaxNotes: "0" })).toBe("Max notes must be a whole number from 1 to 50.");
    expect(buildAgentPayload({ ...ok, memoryMode: "notes", memoryMaxNotes: "51" })).toMatch(/from 1 to 50/);
    expect(buildAgentPayload({ ...ok, memoryMode: "notes", memoryTtlDays: "366" })).toBe("Keep for (days) must be a whole number from 1 to 365.");
    expect(buildAgentPayload({ ...ok, memoryMode: "off", memoryMaxNotes: "x" })).not.toBeTypeOf("string");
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
      config: { kind: "mcp", serverName: "billing", command: "npx", args: ["-y"], env: { REGION: "east" }, envFile: "/secrets/billing.env", collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } },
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

  test("agent access defaults to tools and only snapshots in collect mode is sent", () => {
    const ok = { ...emptySourceForm("mcp"), name: "Pay", serverName: "pay", command: "run" };
    expect(ok.agentAccess).toBe("tools");
    const collectTools = buildSourcePayload({ ...ok, mode: "collect" }) as { config: Record<string, unknown> };
    expect("agentAccess" in collectTools.config).toBe(false);
    expect(buildSourcePayload({ ...ok, mode: "collect", agentAccess: "snapshots" })).toMatchObject({ mode: "collect", config: { agentAccess: "snapshots" } });
    const investigation = buildSourcePayload({ ...ok, mode: "investigation", agentAccess: "snapshots" }) as { config: Record<string, unknown> };
    expect("agentAccess" in investigation.config).toBe(false);
  });

  test("agent access round-trips and unknown mcp fields survive a save", () => {
    const loaded = source({ mode: "collect", config: { kind: "mcp", serverName: "pay", command: "c", args: [], env: {}, envFile: null, collect: { everyHours: 6, lookbackDays: 30, changeThresholdPct: 5 }, agentAccess: "snapshots", futureField: 1 } as never });
    expect(isSnapshotsOnly(loaded)).toBe(true);
    const form = formFromSource(loaded);
    expect(form.agentAccess).toBe("snapshots");
    expect(buildSourcePayload(form)).toMatchObject({ config: { agentAccess: "snapshots", futureField: 1 } });
    const widened = buildSourcePayload({ ...form, agentAccess: "tools" }) as { config: Record<string, unknown> };
    expect("agentAccess" in widened.config).toBe(false);
    expect(widened.config.futureField).toBe(1);
    expect(isSnapshotsOnly(source())).toBe(false);
    expect(isSnapshotsOnly(source({ kind: "path", config: { kind: "path", path: "/data", excludePaths: [] } }))).toBe(false);
    expect(formFromSource(source({ config: { kind: "mcp", serverName: "x", command: "c", args: [], env: {}, envFile: null, agentAccess: "tools" } })).agentAccess).toBe("tools");
    expect(AGENT_ACCESS_MODES.map((mode) => AGENT_ACCESS_LABEL[mode])).toEqual(["Tools and snapshots", "Snapshots only (recommended for personal or payment data)"]);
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

describe("F2 forms", () => {
  test("a collect mcp source carries its collect settings", () => {
    const form = { ...emptySourceForm("mcp"), name: "M", serverName: "metrics", command: "run", mode: "collect" as const, collectEveryHours: "12", collectLookbackDays: "60", collectThresholdPct: "2.5" };
    expect(buildSourcePayload(form)).toMatchObject({ mode: "collect", config: { collect: { everyHours: 12, lookbackDays: 60, changeThresholdPct: 2.5 } } });
  });

  test("the default collect settings match the server defaults", () => {
    const form = { ...emptySourceForm("mcp"), name: "M", serverName: "metrics", command: "run", mode: "collect" as const };
    expect(buildSourcePayload(form)).toMatchObject({ config: { collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } } });
  });

  test("investigation sources send no collect settings even with a bad value left in the form", () => {
    const form = { ...emptySourceForm("mcp"), name: "M", serverName: "metrics", command: "run", collectEveryHours: "bad" };
    const built = buildSourcePayload(form);
    expect(built).toMatchObject({ mode: "investigation" });
    expect(Object.keys((built as { config: object }).config)).not.toContain("collect");
  });

  test("collect settings are range checked", () => {
    const ok = { ...emptySourceForm("mcp"), name: "M", serverName: "metrics", command: "run", mode: "collect" as const };
    expect(buildSourcePayload({ ...ok, collectEveryHours: "0" })).toBe("Collect every (hours) must be a number from 1 to 168.");
    expect(buildSourcePayload({ ...ok, collectEveryHours: "169" })).toMatch(/1 to 168/);
    expect(buildSourcePayload({ ...ok, collectLookbackDays: "401" })).toBe("Look back (days) must be a whole number from 1 to 400.");
    expect(buildSourcePayload({ ...ok, collectLookbackDays: "x" })).toMatch(/Look back/);
    expect(buildSourcePayload({ ...ok, collectThresholdPct: "1001" })).toBe("Change threshold (%) must be a number from 0 to 1000.");
    expect(buildSourcePayload({ ...ok, collectThresholdPct: "-1" })).toMatch(/Change threshold/);
    expect(buildSourcePayload({ ...ok, collectThresholdPct: "0" })).toMatchObject({ config: { collect: { changeThresholdPct: 0 } } });
  });

  test("an existing collect source fills the collect fields and round-trips", () => {
    const form = formFromSource(collectSource());
    expect(form).toMatchObject({ mode: "collect", collectEveryHours: "12", collectLookbackDays: "60", collectThresholdPct: "5" });
    expect(buildSourcePayload(form)).toMatchObject({ config: { collect: { everyHours: 12, lookbackDays: 60, changeThresholdPct: 5 } } });
    expect(formFromSource(source())).toMatchObject({ collectEveryHours: "24", collectLookbackDays: "35", collectThresholdPct: "10" });
  });

  test("agent triggers are sent only when a source is chosen", () => {
    const base = { ...emptyAgentForm(), name: "A", objective: "B" };
    const plain = buildAgentPayload(base) as { config: object };
    expect(Object.keys(plain.config)).not.toContain("triggers");
    expect(buildAgentPayload({ ...base, triggerSources: ["s2"], debounceHours: "12" })).toMatchObject({ config: { triggers: { onSourceChange: ["s2"], debounceHours: 12 } } });
    expect(buildAgentPayload({ ...base, triggerSources: ["s2"], debounceHours: "0" })).toMatchObject({ config: { triggers: { debounceHours: 0 } } });
  });

  test("the debounce is range checked only while triggers are on", () => {
    const base = { ...emptyAgentForm(), name: "A", objective: "B", debounceHours: "bad" };
    expect(typeof buildAgentPayload(base)).toBe("object");
    expect(buildAgentPayload({ ...base, triggerSources: ["s2"] })).toBe("Wait between runs must be a number from 0 to 720.");
    expect(buildAgentPayload({ ...base, triggerSources: ["s2"], debounceHours: "721" })).toMatch(/0 to 720/);
  });

  test("an agent with triggers round-trips", () => {
    const withTriggers = agent({ config: agentConfig({ triggers: { onSourceChange: ["s2"], debounceHours: 3 } }) });
    const form = formFromAgent(withTriggers);
    expect(form).toMatchObject({ triggerSources: ["s2"], debounceHours: "3" });
    expect(buildAgentPayload(form)).toEqual({ name: "Cost watcher", config: withTriggers.config });
    expect(formFromAgent(agent())).toMatchObject({ triggerSources: [], debounceHours: "6" });
  });

  test("run triggers have friendly labels", () => {
    expect(TRIGGER_LABEL).toEqual({ manual: "Manual", schedule: "Schedule", "catch-up": "Catch-up", "source-change": "Source change", "follow-up": "Follow-up", ask: "Question", request: "Request", answers: "Answers", chain: "Chain", breach: "Limit crossed", dashboard: "Dashboard" });
  });

  test("a waiting run reads as queued", () => {
    expect(RUN_STATUS_LABEL.waiting).toBe("Queued");
  });

  test("the Briefing template is neutral, asks for hub actions and leaves the consulted agents to the user", () => {
    const template = AGENT_TEMPLATES.find((item) => item.key === "briefing");
    const form = formFromTemplate(template ?? null);
    expect(form).toMatchObject({ name: "Briefing", permissionLevel: "hub-actions", consults: [] });
    expect(form.objective).toMatch(/overview and the latest reports of the agents you consult/);
    for (const topic of ["what changed", "usage and paying users", "problems", "gaps", "opportunities", "up to 3 decisions"]) expect(form.objective.toLowerCase()).toContain(topic);
    expect(form.expectedOutcomes).toHaveLength(5);
    const payload = buildAgentPayload(form) as { config: { permissions: unknown } };
    expect(payload.config.permissions).toEqual({ level: "hub-actions", consults: [] });
  });

  test("permissions are sent only when they differ from the default or the agent already had them", () => {
    const base = { ...emptyAgentForm(), name: "A", objective: "B" };
    const plain = buildAgentPayload(base) as { config: object };
    expect(Object.keys(plain.config)).not.toContain("permissions");
    expect(buildAgentPayload({ ...base, permissionLevel: "hub-actions" })).toMatchObject({ config: { permissions: { level: "hub-actions", consults: [] } } });
    expect(buildAgentPayload({ ...base, consults: ["a2"] })).toMatchObject({ config: { permissions: { level: "read", consults: ["a2"] } } });
  });

  test("an agent with permissions round-trips and a reset to the default keeps the explicit default", () => {
    const loaded = agent({ config: agentConfig({ permissions: { level: "hub-actions", consults: ["a2", "a3"] } }) });
    const form = formFromAgent(loaded);
    expect(form).toMatchObject({ permissionLevel: "hub-actions", consults: ["a2", "a3"] });
    expect(buildAgentPayload(form)).toEqual({ name: "Cost watcher", config: loaded.config });
    expect(buildAgentPayload({ ...form, permissionLevel: "read", consults: [] })).toMatchObject({ config: { permissions: { level: "read", consults: [] } } });
    expect(formFromAgent(agent())).toMatchObject({ permissionLevel: "read", consults: [] });
  });

  test("stale info exists only for a failed section that still has data", () => {
    expect(staleInfo(failedOf("down", [1]), 5)).toEqual({ since: 5, error: "down" });
    expect(staleInfo(failedOf("down"), 5)).toBeNull();
    expect(staleInfo(LOADING, 5)).toBeNull();
    expect(staleInfo(loadedOf(1), 5)).toBeNull();
    expect(staleList(staleInfo(loadedOf(1), 1), { since: null, error: "x" })).toEqual([{ since: null, error: "x" }]);
  });
});

describe("saving keeps config the form does not render", () => {
  test("editing an agent that has triggers keeps them, and clearing them removes them", () => {
    const loaded = agent({ config: agentConfig({ triggers: { onSourceChange: ["s2"], debounceHours: 9 } }) });
    const form = { ...formFromAgent(loaded), name: "Renamed" };
    expect(buildAgentPayload(form)).toMatchObject({ name: "Renamed", config: { triggers: { onSourceChange: ["s2"], debounceHours: 9 } } });
    const cleared = buildAgentPayload({ ...form, triggerSources: [] }) as { config: object };
    expect(Object.keys(cleared.config)).not.toContain("triggers");
  });

  test("an unknown agent config field survives a save and edits still apply", () => {
    const loaded = agent({ config: { ...agentConfig(), futureField: { a: 1 } } as never });
    const payload = buildAgentPayload({ ...formFromAgent(loaded), objective: "New objective" }) as { config: Record<string, unknown> };
    expect(payload.config.futureField).toEqual({ a: 1 });
    expect(payload.config.objective).toBe("New objective");
  });

  test("the loaded config is copied, not shared with the form", () => {
    const loaded = agent({ config: { ...agentConfig(), futureField: { a: 1 } } as never });
    const form = formFromAgent(loaded);
    (form.base as unknown as { futureField: { a: number } }).futureField.a = 2;
    expect((loaded.config as unknown as { futureField: { a: number } }).futureField.a).toBe(1);
  });

  test("editing a collect source keeps its collect settings and changes apply", () => {
    const form = { ...formFromSource(collectSource()), collectEveryHours: "6" };
    expect(buildSourcePayload(form)).toMatchObject({ mode: "collect", config: { collect: { everyHours: 6, lookbackDays: 60, changeThresholdPct: 5 } } });
  });

  test("switching a collect source to investigation keeps its loaded collect settings untouched", () => {
    const built = buildSourcePayload({ ...formFromSource(collectSource()), mode: "investigation", collectEveryHours: "bad" }) as { mode: string; config: { collect?: unknown } };
    expect(built.mode).toBe("investigation");
    expect(built.config.collect).toEqual({ everyHours: 12, lookbackDays: 60, changeThresholdPct: 5 });
  });

  test("a brand-new investigation source never gets collect settings", () => {
    const built = buildSourcePayload({ ...emptySourceForm("mcp"), name: "M", serverName: "metrics", command: "run" }) as { config: object };
    expect(Object.keys(built.config)).not.toContain("collect");
  });

  test("collect interval and debounce accept decimals inside the server ranges", () => {
    const collect = { ...emptySourceForm("mcp"), name: "M", serverName: "metrics", command: "run", mode: "collect" as const };
    expect(buildSourcePayload({ ...collect, collectEveryHours: "1.5" })).toMatchObject({ config: { collect: { everyHours: 1.5 } } });
    expect(buildSourcePayload({ ...collect, collectEveryHours: "168" })).toMatchObject({ config: { collect: { everyHours: 168 } } });
    expect(buildSourcePayload({ ...collect, collectEveryHours: "0.5" })).toBe("Collect every (hours) must be a number from 1 to 168.");
    expect(buildSourcePayload({ ...collect, collectEveryHours: "168.5" })).toBe("Collect every (hours) must be a number from 1 to 168.");
    expect(buildSourcePayload({ ...collect, collectEveryHours: "1,5" })).toMatch(/must be a number/);
    expect(buildSourcePayload({ ...collect, collectLookbackDays: "1.5" })).toBe("Look back (days) must be a whole number from 1 to 400.");
    const agentBase = { ...emptyAgentForm(), name: "A", objective: "B", triggerSources: ["s2"] };
    expect(buildAgentPayload({ ...agentBase, debounceHours: "0.5" })).toMatchObject({ config: { triggers: { debounceHours: 0.5 } } });
    expect(buildAgentPayload({ ...agentBase, debounceHours: "720" })).toMatchObject({ config: { triggers: { debounceHours: 720 } } });
    expect(buildAgentPayload({ ...agentBase, debounceHours: "720.5" })).toBe("Wait between runs must be a number from 0 to 720.");
  });

  test("an unknown field on any source config kind survives a save", () => {
    const mcp = source({ config: { kind: "mcp", serverName: "billing", command: "npx", args: [], env: {}, envFile: null, futureField: 1 } as never });
    expect(buildSourcePayload(formFromSource(mcp))).toMatchObject({ config: { futureField: 1, serverName: "billing" } });
    const path = source({ kind: "path", config: { kind: "path", path: "/data", excludePaths: [], futureField: 2 } as never });
    expect(buildSourcePayload(formFromSource(path))).toMatchObject({ config: { futureField: 2, path: "/data" } });
    const workspace = source({ kind: "workspace", config: { kind: "workspace", workspace: "main", mcpServers: [], excludePaths: [], futureField: 3 } as never });
    expect(buildSourcePayload(formFromSource(workspace))).toMatchObject({ config: { futureField: 3, workspace: "main" } });
  });

  test("a new source starts from nothing", () => {
    const built = buildSourcePayload({ ...emptySourceForm("path"), name: "Docs", path: "/data" });
    expect(built).toEqual({ name: "Docs", projects: [], mode: "investigation", config: { kind: "path", path: "/data", excludePaths: [] } });
  });
});

describe("loadable helpers", () => {
  test("data comes from a loaded value or from the last of a failed one, never from loading", () => {
    expect(dataOf(LOADING)).toBeNull();
    expect(dataOf(loadedOf([1]))).toEqual([1]);
    expect(dataOf(failedOf("x", [2]))).toEqual([2]);
    expect(dataOf(failedOf("x"))).toBeNull();
  });

  test("loaded, stale and error are told apart", () => {
    expect(isLoaded(loadedOf(1))).toBe(true);
    expect(isLoaded(LOADING)).toBe(false);
    expect(isLoaded(failedOf("x", 1))).toBe(false);
    expect(isStale(failedOf("x", 1))).toBe(true);
    expect(isStale(failedOf("x"))).toBe(false);
    expect(isStale(loadedOf(1))).toBe(false);
    expect(errorOf(failedOf("boom"))).toBe("boom");
    expect(errorOf(loadedOf(1))).toBeNull();
    expect(errorOf(LOADING)).toBeNull();
  });

  test("settling keeps the previous data when the new answer is a failure", () => {
    expect(settle(LOADING, { ok: true, value: 5 })).toEqual(loadedOf(5));
    expect(settle(loadedOf(5), { ok: false, error: "x" })).toEqual(failedOf("x", 5));
    expect(settle(failedOf("old", 5), { ok: false, error: "new" })).toEqual(failedOf("new", 5));
    expect(settle(LOADING, { ok: false, error: "x" })).toEqual(failedOf("x", null));
  });

  test("a count is the length of what is known, and unknown otherwise", () => {
    expect(countOf(loadedOf([1, 2]))).toBe(2);
    expect(countOf(loadedOf([]))).toBe(0);
    expect(countOf(failedOf("x", [1]))).toBe(1);
    expect(countOf(failedOf("x"))).toBeNull();
    expect(countOf(LOADING)).toBeNull();
  });

  test("a load note exists only while loading or after a failure with nothing earlier", () => {
    expect(loadNote(LOADING, "sources")).toBe("Loading the sources...");
    expect(loadNote(failedOf("down"), "sources")).toBe("down");
    expect(loadNote(failedOf("down", []), "sources")).toBeNull();
    expect(loadNote(loadedOf([]), "sources")).toBeNull();
  });
});

describe("source summary", () => {
  test("every source state maps to exactly one bucket: errors need attention, the rest that is not ready waits", () => {
    expect(SOURCE_BUCKET).toEqual({
      ready: "ready",
      degraded: "attention",
      "credential-expired": "attention",
      "not-configured": "waiting",
      "waiting-file": "waiting",
      paused: "waiting",
    });
  });

  test("counts each bucket, skips archived sources and reports the newest collection", () => {
    const summary = summarizeSources([
      source({ id: "a", state: "ready", lastCollectedAt: 100 }),
      source({ id: "b", state: "ready", lastCollectedAt: 300 }),
      source({ id: "c", state: "degraded", lastCollectedAt: 200 }),
      source({ id: "d", state: "credential-expired" }),
      source({ id: "e", state: "not-configured" }),
      source({ id: "f", state: "waiting-file" }),
      source({ id: "g", state: "paused" }),
      source({ id: "h", state: "degraded", archivedAt: 5, lastCollectedAt: 999 }),
    ]);
    expect(summary).toEqual({ ready: 2, attention: 2, waiting: 3, lastCollectedAt: 300 });
  });

  test("no sources and never collected sources leave the last collection unknown", () => {
    expect(summarizeSources([])).toEqual({ ready: 0, attention: 0, waiting: 0, lastCollectedAt: null });
    expect(summarizeSources([source({ lastCollectedAt: null })]).lastCollectedAt).toBeNull();
  });

  test("filters by bucket and keeps everything without a filter", () => {
    const list = [source({ id: "a", state: "ready" }), source({ id: "b", state: "degraded" }), source({ id: "c", state: "not-configured" })];
    expect(filterSources(list, null).map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(filterSources(list, "attention").map((item) => item.id)).toEqual(["b"]);
    expect(filterSources(list, "waiting").map((item) => item.id)).toEqual(["c"]);
  });
});

describe("source view without the sources list", () => {
  test("a degraded source that cannot be classified keeps its own name instead of inventing Needs attention", () => {
    expect(DEGRADED_UNCLASSIFIED_LABEL).toBe("Degraded");
    expect(sourceViewOf("s9", "degraded", [])).toEqual({ label: "Degraded", tone: "hold", setup: false });
    expect(isUnclassified("s9", "degraded", [])).toBe(true);
    expect(isUnclassified("s9", "degraded", [source({ id: "s9", state: "ready" })])).toBe(true);
  });

  test("a known degraded source is classified from its check", () => {
    const real = source({ id: "s9", state: "degraded", lastCheck: check({ ok: false, summary: "Boom.", problems: ["Boom."] }) });
    expect(isUnclassified("s9", "degraded", [real])).toBe(false);
    expect(sourceViewOf("s9", "degraded", [real]).label).toBe("Needs attention");
  });

  test("the other states use their usual label even when the list is missing", () => {
    expect(sourceViewOf("s9", "credential-expired", []).label).toBe("Sign-in expired");
    expect(sourceViewOf("s9", "paused", []).label).toBe("Paused");
    expect(sourceViewOf("s9", "not-configured", []).label).toBe("Not set up");
    expect(isUnclassified("s9", "paused", [])).toBe(false);
  });
});

describe("source presets", () => {
  const mcpPreset = {
    id: "web-analytics",
    name: "Web analytics",
    description: "Page views.",
    kind: "mcp" as const,
    mode: "collect" as const,
    mcp: { serverName: "web-analytics", command: "npx", args: ["-y", "analytics-mcp"], collect: { everyHours: 6, lookbackDays: 90 }, agentAccess: "snapshots" as const },
    env: [],
    steps: [],
  };

  test("an MCP preset fills the name, mode, server, command, arguments and collection", () => {
    const form = formFromPreset(mcpPreset);
    expect(form).toMatchObject({ kind: "mcp", name: "Web analytics", mode: "collect", serverName: "web-analytics", command: "npx", args: ["-y", "analytics-mcp"], collectEveryHours: "6", collectLookbackDays: "90", agentAccess: "snapshots", base: null });
    expect(form.collectThresholdPct).toBe("10");
    expect(form.env).toEqual([]);
    expect(form.envFile).toBe("");
  });

  test("snapshots-only access is only kept for collect mode, and the arguments are copied", () => {
    const args = ["-y"];
    const form = formFromPreset({ ...mcpPreset, mode: "investigation", mcp: { ...mcpPreset.mcp, args } });
    expect(form.agentAccess).toBe("tools");
    args.push("later");
    expect(form.args).toEqual(["-y"]);
  });

  test("an MCP preset without collection details keeps the default collection numbers", () => {
    const form = formFromPreset({ ...mcpPreset, mcp: { serverName: "x", command: "y", args: [] } });
    expect([form.collectEveryHours, form.collectLookbackDays]).toEqual(["24", "35"]);
  });

  test("a folder or workspace preset only sets the kind, name and mode", () => {
    const folder = formFromPreset({ id: "folder", name: "Folder of files", description: "d", kind: "path", mode: "investigation", env: [], steps: [] });
    expect(folder).toMatchObject({ kind: "path", name: "Folder of files", mode: "investigation", path: "", serverName: "" });
    const mcpWithoutDetails = formFromPreset({ id: "custom-mcp", name: "Custom MCP server", description: "d", kind: "mcp", mode: "investigation", env: [], steps: [] });
    expect(mcpWithoutDetails).toMatchObject({ kind: "mcp", serverName: "", command: "" });
  });
});

describe("sourcesHealth", () => {
  const s = (id: string, state: OpsSource["state"], archivedAt: number | null = null) => source({ id, state, archivedAt });

  test("counts ready ones, and everything that is not ready and not paused as needing attention", () => {
    expect(sourcesHealth([s("a", "ready"), s("b", "not-configured"), s("c", "waiting-file"), s("d", "degraded"), s("e", "credential-expired"), s("f", "paused"), s("g", "ready", 1)])).toEqual({ ready: 1, total: 6, needing: 4, attention: 2, paused: 1 });
  });

  test("an empty list has nothing", () => {
    expect(sourcesHealth([])).toEqual({ ready: 0, total: 0, needing: 0, attention: 0, paused: 0 });
  });
});
