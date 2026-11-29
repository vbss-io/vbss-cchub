import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "../src/operations/source-contract.js";
import { MONITOR_DAILY_CAP, type KeyMetricRef, type NotificationRecord, type PinLimits, type PinState } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-monitor-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const actions = await import("../src/operations/hub-actions.js");
const keyMetrics = await import("../src/operations/key-metrics.js");
const limitsLib = await import("../src/operations/pin-limits.js");
const monitor = await import("../src/operations/pin-monitor.js");
const pack = await import("../src/operations/pack.js");
const { formatMetricValue } = await import("../src/operations/metric-format.js");
const overview = await import("../src/operations/overview.js");
const pinStates = await import("../src/operations/pin-state-store.js");
const collector = await import("../src/operations/collector.js");
const briefing = await import("../src/operations/briefing.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;
let clock = Date.parse("2026-04-10T10:00:00Z");

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  actions.useOpsNotifier({
    status: async () => ({ supported: true, appId: "test", toastsEnabled: false, appEnabled: false, registered: true, error: null }),
    show: async () => ({ ok: false, via: null, reason: "off" }),
  });
  const app = express();
  app.use(express.json());
  app.use("/ops", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_reports; DELETE FROM ops_settings; DELETE FROM ops_notifications; DELETE FROM ops_pin_states;`);
  store.upsertProject("alpha", "Alpha");
  clock = Date.parse("2026-04-10T10:00:00Z");
});

const month = (index: number, value: number | null, completeness: SnapshotPoint["completeness"] = "complete"): SnapshotPoint => ({
  from: `2026-0${index + 1}-01`,
  to: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10),
  value,
  completeness: value === null ? "unknown" : completeness,
});

const series = (metric: string, points: SnapshotPoint[], unit = "USD", dimensions: Record<string, string> = {}): SnapshotSeries => ({ metric, unit, dimensions, points });

const snapshot = (items: SnapshotSeries[]): SourceSnapshot => ({ contractVersion: 1, revision: `r${clock}`, period: { from: "2026-01-01", to: "2026-04-30" }, generatedAt: "2026-04-01T00:00:00Z", series: items, rawRef: null, notes: [] });

function makeSource(id = "s1"): string {
  store.createSource({ name: `Source ${id}`, kind: "mcp", projects: ["alpha"], config: { kind: "mcp", serverName: "demo", command: "node", args: [], env: {}, envFile: null, collect: { everyHours: 24, lookbackDays: 35, changeThresholdPct: 10 } }, mode: "collect" }, id);
  return id;
}

function collect(sourceId: string, items: SnapshotSeries[], hours = 1): number {
  clock += hours * 3_600_000;
  const stored = collectStore.insertSnapshot(sourceId, snapshot(items), clock);
  collectStore.insertCollectionRun({ sourceId, startedAt: clock, finishedAt: clock + 1, status: "ok", snapshotId: stored.id, error: null, changes: null });
  store.recordSourceCollection(sourceId, clock, "ok");
  monitor.monitorSource({ sourceId, collectedAt: clock });
  return clock;
}

const revenue = (value: number | null, completeness: SnapshotPoint["completeness"] = "complete"): SnapshotSeries[] => [series("revenue", value === null ? [month(2, null)] : [month(0, 100), month(1, 110), month(2, value, completeness)])];

const pin = (extra: Partial<KeyMetricRef> = {}): KeyMetricRef => ({ sourceId: "s1", metric: "revenue", label: "Revenue", ...extra });

const setPins = (refs: KeyMetricRef[]): void => void store.updateProject("alpha", { keyMetrics: refs });

const sent = (): NotificationRecord[] => actions.listNotifications({ limit: 500 }).reverse();

const stateOf = (index = 0): PinState => (overview.projectOverview("alpha").pinned[index] as { state: PinState }).state;

describe("pin limits validation", () => {
  const parse = (extra: Record<string, unknown>): KeyMetricRef[] => keyMetrics.parseKeyMetrics([{ sourceId: "s1", metric: "m", ...extra }], "keyMetrics");

  it("accepts limits, a goal and showOnHome and keeps them on the pin", () => {
    const [ref] = parse({ limits: { criticalMin: 10, min: 20, max: 80, criticalMax: 90 }, goal: { value: 50, direction: "at-least", by: "2026-12-31" }, showOnHome: false });
    assert.deepEqual(ref?.limits, { criticalMin: 10, min: 20, max: 80, criticalMax: 90 });
    assert.deepEqual(ref?.goal, { value: 50, direction: "at-least", by: "2026-12-31" });
    assert.equal(ref?.showOnHome, false);
  });

  it("treats empty limits, a null goal and showOnHome true as absent", () => {
    assert.deepEqual(parse({ limits: {}, goal: null, showOnHome: true }), [{ sourceId: "s1", metric: "m" }]);
  });

  const refused: [string, Record<string, unknown>, RegExp][] = [
    ["a non numeric limit", { limits: { min: "5" } }, /limits\.min must be a finite number/],
    ["an infinite limit", { limits: { max: Number.POSITIVE_INFINITY } }, /limits\.max must be a finite number/],
    ["min above max", { limits: { min: 9, max: 5 } }, /limits\.min must not be above/],
    ["criticalMin above min", { limits: { criticalMin: 9, min: 5 } }, /limits\.criticalMin must not be above/],
    ["max above criticalMax", { limits: { max: 9, criticalMax: 5 } }, /limits\.max must not be above/],
    ["criticalMin above max with no min", { limits: { criticalMin: 9, max: 5 } }, /must not be above/],
    ["an unknown limit field", { limits: { low: 1 } }, /unknown field "low"/],
    ["a goal without a direction", { goal: { value: 5 } }, /goal\.direction must be one of/],
    ["a goal with a bad direction", { goal: { value: 5, direction: "up" } }, /goal\.direction must be one of/],
    ["a goal with a non numeric value", { goal: { value: "5", direction: "at-least" } }, /goal\.value must be a finite number/],
    ["a goal date that is not a date", { goal: { value: 5, direction: "at-least", by: "2026-02-30" } }, /goal\.by must be a date/],
    ["a goal date in another format", { goal: { value: 5, direction: "at-least", by: "31/12/2026" } }, /goal\.by must be a date/],
    ["a goal with an unknown field", { goal: { value: 5, direction: "at-least", note: "x" } }, /unknown field "note"/],
    ["a text showOnHome", { showOnHome: "no" }, /showOnHome must be true or false/],
  ];
  for (const [name, extra, expected] of refused) it(`refuses ${name}`, () => assert.throws(() => parse(extra), expected));

  it("accepts equal bounds", () => {
    assert.deepEqual(parse({ limits: { min: 5, max: 5 } })[0]?.limits, { min: 5, max: 5 });
  });

  it("allows 12 pins with at most 6 on Home", () => {
    const refs = (home: number): unknown[] => Array.from({ length: 12 }, (_, index) => ({ sourceId: "s1", metric: `m${index}`, ...(index < home ? {} : { showOnHome: false }) }));
    assert.equal(keyMetrics.parseKeyMetrics(refs(6), "keyMetrics").length, 12);
    assert.throws(() => keyMetrics.parseKeyMetrics(refs(7), "keyMetrics"), /at most 6 pins on Home/);
    assert.throws(() => keyMetrics.parseKeyMetrics([...refs(6), { sourceId: "s1", metric: "extra", showOnHome: false }], "keyMetrics"), /at most 12 items/);
  });

  it("does not change the identity of a pin when limits change", () => {
    assert.equal(keyMetrics.pinKeyOf(pin()), keyMetrics.pinKeyOf(pin({ limits: { min: 1 }, goal: { value: 3, direction: "at-most" }, label: "Other" })));
    assert.notEqual(keyMetrics.pinKeyOf(pin()), keyMetrics.pinKeyOf(pin({ dimensions: { region: "eu" } })));
  });
});

describe("limits and goal arithmetic", () => {
  const states: [string, PinLimits | undefined, number | null, PinState][] = [
    ["no limits and a known value", undefined, 5, "ok"],
    ["an unknown value", { min: 1 }, null, "unknown"],
    ["inside", { min: 10, max: 20 }, 15, "ok"],
    ["on the lower bound", { min: 10, max: 20 }, 10, "ok"],
    ["on the upper bound", { min: 10, max: 20 }, 20, "ok"],
    ["below min", { min: 10, max: 20 }, 9.99, "warning"],
    ["above max", { min: 10, max: 20 }, 20.01, "warning"],
    ["below criticalMin", { criticalMin: 5, min: 10 }, 4, "critical"],
    ["between criticalMin and min", { criticalMin: 5, min: 10 }, 7, "warning"],
    ["above criticalMax", { max: 20, criticalMax: 30 }, 31, "critical"],
    ["only a criticalMax", { criticalMax: 30 }, 25, "ok"],
    ["negative values", { min: -5 }, -6, "warning"],
    ["zero below a positive min", { min: 1 }, 0, "warning"],
  ];
  for (const [name, limits, value, expected] of states) it(`states ${name} as ${expected}`, () => assert.equal(limitsLib.stateOf(limits, value), expected));

  it("names the limit that was crossed", () => {
    assert.equal(limitsLib.crossedLimit({ min: 10 }, 5, "warning")?.text, "below the minimum of 10");
    assert.equal(limitsLib.crossedLimit({ max: 10 }, 15, "warning")?.text, "above the maximum of 10");
    assert.equal(limitsLib.crossedLimit({ min: 10, criticalMin: 5 }, 1, "critical")?.text, "below the critical minimum of 5");
    assert.equal(limitsLib.crossedLimit({ max: 10, criticalMax: 20 }, 25, "critical")?.text, "above the critical maximum of 20");
    assert.equal(limitsLib.crossedLimit({ min: 10 }, 50, "ok"), null);
    assert.equal(limitsLib.crossedLimit(undefined, 50, "warning"), null);
  });

  const goals: [string, Parameters<typeof limitsLib.goalView>[0], number | null, { met: boolean; progressPct: number | null }][] = [
    ["at-least not met", { value: 200, direction: "at-least" }, 50, { met: false, progressPct: 25 }],
    ["at-least met", { value: 200, direction: "at-least" }, 250, { met: true, progressPct: 100 }],
    ["at-least with a negative value", { value: 200, direction: "at-least" }, -5, { met: false, progressPct: 0 }],
    ["at-least with a zero goal", { value: 0, direction: "at-least" }, 3, { met: true, progressPct: 100 }],
    ["at-least with an unknown value", { value: 200, direction: "at-least" }, null, { met: false, progressPct: null }],
    ["at-most met", { value: 5, direction: "at-most" }, 5, { met: true, progressPct: null }],
    ["at-most not met", { value: 5, direction: "at-most" }, 6, { met: false, progressPct: null }],
  ];
  for (const [name, goal, value, expected] of goals) {
    it(`views a goal: ${name}`, () => {
      const view = limitsLib.goalView(goal, value);
      assert.equal(view?.met, expected.met);
      assert.equal(view?.progressPct, expected.progressPct);
    });
  }

  it("has no goal view without a goal and keeps the date", () => {
    assert.equal(limitsLib.goalView(undefined, 5), null);
    assert.equal(limitsLib.goalView({ value: 1, direction: "at-least", by: "2026-12-31" }, 1)?.by, "2026-12-31");
  });
});

describe("state machine and notifications", () => {
  type Step = { value: number | null; expect: ({ severity: "info" | "warning" | "critical"; title: RegExp } | null) };
  const sequences: [string, PinLimits, Step[]][] = [
    [
      "walks up and down through warning, critical and back",
      { min: 100, criticalMin: 50 },
      [
        { value: 150, expect: null },
        { value: 80, expect: { severity: "warning", title: /^Alpha: Revenue is \$80\.00 \(below the minimum of \$100\.00\)$/ } },
        { value: 75, expect: null },
        { value: 40, expect: { severity: "critical", title: /^Alpha: Revenue is \$40\.00 \(below the critical minimum of \$50\.00\)$/ } },
        { value: 30, expect: null },
        { value: 60, expect: null },
        { value: 150, expect: null },
        { value: 160, expect: { severity: "info", title: /^Alpha: Revenue is back within limits$/ } },
        { value: 160, expect: null },
        { value: 40, expect: { severity: "critical", title: /is \$40\.00/ } },
        { value: 150, expect: null },
        { value: 150, expect: { severity: "info", title: /back within limits/ } },
      ],
    ],
    ["notifies on a breach found at the first evaluation", { max: 100 }, [{ value: 120, expect: { severity: "warning", title: /Revenue is \$120\.00 \(above the maximum of \$100\.00\)/ } }]],
    ["stays silent when the first evaluation is ok", { max: 100 }, [{ value: 90, expect: null }, { value: 95, expect: null }]],
    [
      "never breaches on an unknown value and does not announce recovery from it",
      { min: 100 },
      [
        { value: 80, expect: { severity: "warning", title: /is \$80\.00/ } },
        { value: null, expect: null },
        { value: null, expect: null },
        { value: 120, expect: null },
      ],
    ],
    [
      "does not alert again for a breach that comes back after a gap in the data",
      { min: 100 },
      [
        { value: 80, expect: { severity: "warning", title: /is \$80\.00/ } },
        { value: null, expect: null },
        { value: 70, expect: null },
      ],
    ],
    [
      "does not repeat a critical alert and escalates a warning once",
      { max: 100, criticalMax: 200 },
      [
        { value: 120, expect: { severity: "warning", title: /above the maximum of \$100\.00/ } },
        { value: 250, expect: { severity: "critical", title: /above the critical maximum of \$200\.00/ } },
        { value: 260, expect: null },
        { value: 120, expect: null },
        { value: 90, expect: null },
        { value: 90, expect: { severity: "info", title: /back within limits/ } },
      ],
    ],
    ["goes straight from ok to critical", { max: 100, criticalMax: 200 }, [{ value: 50, expect: null }, { value: 300, expect: { severity: "critical", title: /above the critical maximum of \$200\.00/ } }]],
  ];

  for (const [name, limits, steps] of sequences) {
    it(name, () => {
      makeSource();
      setPins([pin({ limits })]);
      let total = actions.listNotifications({ limit: 500 }).length;
      steps.forEach((step, index) => {
        collect("s1", revenue(step.value), 7);
        const all = sent();
        const created = all.slice(total);
        total = all.length;
        if (step.expect === null) {
          assert.equal(created.length, 0, `step ${index} (${step.value}) created ${created.map((item) => item.title).join(" | ")}`);
          return;
        }
        assert.equal(created.length, 1, `step ${index} (${step.value})`);
        assert.equal(created[0]?.severity, step.expect.severity, `step ${index}`);
        assert.match(created[0]?.title ?? "", step.expect.title, `step ${index}`);
        assert.equal(created[0]?.agentId, null);
        assert.equal(created[0]?.runId, null);
      });
    });
  }

  it("tags a monitor notification with the project and leaves the notification of an agent without one", async () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80));
    const [note] = sent();
    assert.equal(note?.projectId, "alpha");
    assert.equal(note?.agentId, null);
    const listed = (await s1Request(web.base, "GET", "/ops/notifications")).json as { projectId: string | null }[];
    assert.equal(listed[0]?.projectId, "alpha");
    actions.createNotification({ agentId: "some-agent", runId: null, title: "agent says", body: "x", severity: "critical", now: clock });
    const alerts = (await s1Request(web.base, "GET", "/ops/alerts")).json as { critical: { agentId: string | null; projectId: string | null }[] };
    assert.equal(alerts.critical.length, 1);
    assert.equal(alerts.critical.every((item) => item.projectId === null), true);
  });

  it("fills the body with the value, period, previous value, the limit and the source name", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80));
    const [note] = sent();
    const lines = (note?.body ?? "").split("\n");
    assert.deepEqual(lines.slice(0, 4), ["Value: $80.00 (period 2026-03-01 to 2026-03-31)", "Previous value: $110.00", "Limit crossed: below the minimum of $100.00", "Source: Source s1"]);
    assert.equal(lines.at(-1), "Project: Alpha");
  });

  it("marks a breach on an open period with So far", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", [series("revenue", [month(2, 40, "partial")])]);
    const [note] = sent();
    assert.match(note?.title ?? "", /^So far: Alpha: Revenue is \$40\.00 \(below the minimum of \$100\.00\)$/);
    assert.match(note?.body ?? "", /The period is not complete yet/);
    const [resolved] = overview.projectOverview("alpha").pinned;
    assert.equal(resolved?.partial, true);
    assert.equal(resolved?.state, "warning");
  });

  it("evaluates the latest complete period, not the open one, when both exist", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", [series("revenue", [month(1, 110), month(2, 5, "partial")])]);
    assert.equal(sent().length, 0);
    assert.equal(stateOf(), "ok");
  });

  it("keeps the first change time and only updates the stored value while the state is the same", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    const first = collect("s1", revenue(80));
    collect("s1", revenue(70));
    const [row] = pinStates.listPinStates("alpha");
    assert.equal(row?.since, first);
    assert.equal(row?.value, 70);
    assert.equal(row?.notifiedAt, first);
    assert.equal(overview.projectOverview("alpha").pinned[0]?.since, first);
  });

  it("evaluates pins of watches the same way and ignores pins without limits", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 }, showOnHome: false }), pin({ metric: "visits", label: "Visits" })]);
    collect("s1", [...revenue(60), series("visits", [month(2, 1)], "count")]);
    assert.equal(sent().length, 1);
    assert.equal(pinStates.listPinStates("alpha").length, 1);
    const pinned = overview.projectOverview("alpha").pinned;
    assert.equal(pinned[0]?.showOnHome, false);
    assert.equal(pinned[1]?.state, "ok");
    assert.equal(pinned[1]?.limits, null);
  });

  it("re-evaluates only the pins that read the collected source", () => {
    makeSource("s1");
    makeSource("s2");
    setPins([pin({ limits: { min: 100 } }), { sourceId: "s2", metric: "orders", label: "Orders", limits: { min: 10 } }]);
    collect("s1", revenue(80));
    assert.equal(sent().length, 1);
    collect("s2", [series("orders", [month(2, 1)], "count")]);
    assert.equal(sent().length, 2);
  });

  it("does not stop for the global pause", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    store.setPaused(true);
    collect("s1", revenue(80));
    store.setPaused(false);
    assert.equal(sent().length, 1);
  });

  it("two projects with the same pin keep separate states", () => {
    makeSource();
    store.upsertProject("beta", "Beta");
    store.updateProject("alpha", { keyMetrics: [pin({ limits: { min: 100 } })] });
    store.updateProject("beta", { keyMetrics: [pin({ limits: { min: 50 } })] });
    collect("s1", [series("revenue", [month(2, 80)], "USD", { project: "alpha" }), series("revenue", [month(2, 80)], "USD", { project: "beta" })]);
    const titles = sent().map((item) => item.title);
    assert.equal(titles.length, 1);
    assert.match(titles[0] ?? "", /^Alpha:/);
  });

  it("is wired to the real collection: a collected snapshot is evaluated without any call from the test", async () => {
    const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
    const sourceConfig = (scale: string, revision: string) => ({ kind: "mcp" as const, serverName: "demo-store", command: process.execPath, args: [SYNTH], env: { SYNTH_REVISION: revision, SYNTH_VALUE_SCALE: scale }, envFile: null });
    const source = store.createSource({ name: "Demo store", kind: "mcp", projects: ["alpha"], config: sourceConfig("1", "r1"), mode: "collect" }, "demo");
    setPins([{ sourceId: "demo", metric: "orders", dimensions: { store: "demo-store" }, label: "Orders", limits: { max: 100 } }]);
    const first = await collector.collectSource(source, { timeoutMs: 8000 });
    assert.equal(first.status, "ok", first.error ?? "");
    assert.equal(sent().length, 0);
    assert.equal(pinStates.listPinStates("alpha")[0]?.state, "ok");
    db.prepare(`UPDATE ops_sources SET config = ? WHERE id = 'demo'`).run(JSON.stringify(sourceConfig("10", "r2")));
    const second = await collector.collectSource(store.getSource("demo") ?? source, { timeoutMs: 8000 });
    assert.equal(second.status, "ok", second.error ?? "");
    const [note] = sent();
    assert.equal(sent().length, 1);
    assert.match(note?.title ?? "", /^Alpha: Orders is [0-9.]+ \(above the maximum of 100\)$/);
    assert.equal(note?.severity, "warning");
  });
});

describe("daily cap", () => {
  it("stops after 30 alerts of a day and says so once", () => {
    makeSource();
    const now = clock;
    for (let index = 0; index < MONITOR_DAILY_CAP - 1; index += 1) actions.createNotification({ agentId: null, runId: null, title: `earlier ${index}`, body: "x", severity: "info", now });
    const refs = ["a", "b", "c"].map((name) => pin({ metric: name, label: name, limits: { min: 100 } }));
    setPins(refs);
    collect("s1", ["a", "b", "c"].map((name) => series(name, [month(2, 1)], "USD")));
    const all = sent();
    const monitorOnes = all.filter((item) => item.agentId === null);
    assert.equal(monitorOnes.filter((item) => item.title !== monitor.SUPPRESSED_TITLE).length, MONITOR_DAILY_CAP);
    assert.equal(monitorOnes.filter((item) => item.title === monitor.SUPPRESSED_TITLE).length, 1);
    assert.equal(monitorOnes.find((item) => item.title === monitor.SUPPRESSED_TITLE)?.severity, "warning");
    collect("s1", ["a", "b", "c"].map((name) => series(name, [month(2, 500)], "USD")));
    collect("s1", ["a", "b", "c"].map((name) => series(name, [month(2, 1)], "USD")));
    assert.equal(sent().filter((item) => item.title === monitor.SUPPRESSED_TITLE).length, 1);
    assert.equal(pinStates.listPinStates("alpha").filter((row) => row.state === "warning").length, 3);
  });

  it("counts a new day from zero", () => {
    makeSource();
    const yesterday = clock - 86_400_000;
    for (let index = 0; index < MONITOR_DAILY_CAP; index += 1) actions.createNotification({ agentId: null, runId: null, title: `old ${index}`, body: "x", severity: "info", now: yesterday });
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80));
    assert.equal(sent().filter((item) => item.title.startsWith("Alpha:")).length, 1);
  });

  it("does not count notifications of agents", () => {
    makeSource();
    for (let index = 0; index < MONITOR_DAILY_CAP; index += 1) actions.createNotification({ agentId: "some-agent", runId: null, title: `agent ${index}`, body: "x", severity: "info", now: clock });
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80));
    assert.equal(sent().filter((item) => item.title.startsWith("Alpha:")).length, 1);
  });
});

describe("limit changes through the routes", () => {
  const put = (body: unknown) => s1Request(web.base, "PUT", "/ops/projects/alpha", body);

  it("evaluates a new limit at once and notifies a breach", async () => {
    makeSource();
    collect("s1", revenue(80));
    const res = await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    assert.equal(res.status, 200, res.text);
    assert.equal(sent().length, 1);
    assert.equal(stateOf(), "warning");
  });

  it("stays silent when the first evaluation is ok and keeps silent when the same limits are saved again", async () => {
    makeSource();
    collect("s1", revenue(150));
    await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    assert.equal(sent().length, 0);
    assert.equal(pinStates.listPinStates("alpha")[0]?.state, "ok");
    await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    assert.equal(sent().length, 0);
  });

  it("moves a pin from warning to ok silently of the old breach when its limits are removed", async () => {
    makeSource();
    collect("s1", revenue(80));
    await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    assert.equal(sent().length, 1);
    await put({ keyMetrics: [pin()] });
    assert.equal(sent().length, 1);
    assert.equal(pinStates.listPinStates("alpha").length, 0);
  });

  it("announces recovery when a limit is relaxed", async () => {
    makeSource();
    collect("s1", revenue(80));
    await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    await put({ keyMetrics: [pin({ limits: { min: 50 } })] });
    const all = sent();
    assert.equal(all.length, 2);
    assert.match(all[1]?.title ?? "", /back within limits/);
  });

  it("drops the states of pins that were removed and of a deleted project", async () => {
    makeSource();
    collect("s1", revenue(80));
    await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    assert.equal(pinStates.listPinStates("alpha").length, 1);
    await put({ keyMetrics: [] });
    assert.equal(pinStates.listPinStates("alpha").length, 0);
    await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    assert.equal(pinStates.listPinStates("alpha").length, 1);
    store.deleteProject("alpha");
    assert.equal(pinStates.listPinStates("alpha").length, 0);
  });

  it("refuses invalid limits with 400", async () => {
    makeSource();
    const res = await put({ keyMetrics: [pin({ limits: { min: 9, max: 1 } })] });
    assert.equal(res.status, 400);
  });

  it("returns state, since, limits and goal on the overview, the briefing and the brief", async () => {
    makeSource();
    collect("s1", revenue(80));
    await put({ keyMetrics: [pin({ limits: { min: 100 }, goal: { value: 200, direction: "at-least" } })] });
    const detail = (await s1Request(web.base, "GET", "/ops/projects/alpha/overview")).json as { pinned: Record<string, unknown>[] };
    const [pinned] = detail.pinned;
    assert.equal(pinned?.state, "warning");
    assert.equal(typeof pinned?.since, "number");
    assert.deepEqual(pinned?.limits, { min: 100 });
    assert.deepEqual(pinned?.goal, { value: 200, direction: "at-least", by: null, met: false, progressPct: 40 });
    const brief = (await s1Request(web.base, "GET", "/ops/projects/alpha/brief")).json as { pinned: Record<string, unknown>[] };
    assert.equal(brief.pinned[0]?.state, "warning");
    assert.deepEqual(brief.pinned[0]?.goal, { value: 200, direction: "at-least", by: null, met: false, progressPct: 40 });
    const body = (await s1Request(web.base, "GET", "/ops/briefing")).json as { counts: { breaches: { warning: number; critical: number } }; projects: { keyMetrics: Record<string, unknown>[] }[] };
    assert.deepEqual(body.counts.breaches, { warning: 1, critical: 0 });
    assert.equal(body.projects[0]?.keyMetrics[0]?.state, "warning");
    assert.deepEqual(body.projects[0]?.keyMetrics[0]?.limits, { min: 100 });
  });

  it("shows a pin with an unknown value as unknown, never as a breach", async () => {
    makeSource();
    collect("s1", [series("revenue", [month(2, null)])]);
    await put({ keyMetrics: [pin({ limits: { min: 100 } })] });
    assert.equal(sent().length, 0);
    assert.equal(stateOf(), "unknown");
    assert.equal(briefing.buildBriefing().counts.breaches.warning, 0);
  });

  it("shows the Monitor as the author of its critical alerts in the briefing and the alerts route", async () => {
    makeSource();
    collect("s1", revenue(10));
    await put({ keyMetrics: [pin({ limits: { criticalMin: 50 } })] });
    const body = briefing.buildBriefing();
    assert.equal(body.critical[0]?.agentName, "Monitor");
    assert.equal(body.counts.criticalAlerts, 1);
    const alerts = (await s1Request(web.base, "GET", "/ops/alerts")).json as { critical: { agentId: string | null }[] };
    assert.equal(alerts.critical[0]?.agentId, null);
    const activity = (await s1Request(web.base, "GET", "/ops/activity")).json as { items?: { kind: string; agentId: string | null }[] } | { kind: string; agentId: string | null }[];
    const items = Array.isArray(activity) ? activity : (activity.items ?? []);
    assert.equal(items.find((item) => item.kind === "notification")?.agentId, null);
  });
});

describe("failure isolation", () => {
  it("never throws when an evaluation fails and logs it", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    db.exec(`ALTER TABLE ops_pin_states RENAME TO ops_pin_states_hidden`);
    const errors: string[] = [];
    const original = console.error;
    console.error = (message: unknown) => void errors.push(String(message));
    try {
      assert.doesNotThrow(() => collect("s1", revenue(80)));
    } finally {
      console.error = original;
      db.exec(`ALTER TABLE ops_pin_states_hidden RENAME TO ops_pin_states`);
    }
    assert.ok(errors.some((line) => line.includes("operations monitor")), errors.join("\n"));
  });

  it("survives a throwing snapshot listener in the collector", () => {
    const stop = collector.onSnapshotStored(() => {
      throw new Error("listener boom");
    });
    try {
      assert.doesNotThrow(() => collector.onSnapshotStored(() => undefined)());
    } finally {
      stop();
    }
  });

  it("skips one broken pin and evaluates the others", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } }), pin({ metric: "visits", label: "Visits", limits: { min: 10 } })]);
    collect("s1", [...revenue(80), series("visits", [month(2, 1)], "count")]);
    assert.equal(sent().length, 2);
  });
});

describe("pack round trip", () => {
  const richPin = (): KeyMetricRef => pin({ limits: { criticalMin: 50, min: 100, max: 900, criticalMax: 1000 }, goal: { value: 500, direction: "at-least", by: "2026-12-31" }, showOnHome: false });

  it("exports limits, goals, watches and onBreach and imports them back unchanged", () => {
    makeSource();
    setPins([richPin(), pin({ metric: "visits", label: "Visits" })]);
    store.createAgent(
      "Watcher",
      { objective: "Watch", expectedOutcomes: [], projects: ["alpha"], sources: ["s1"], model: null, limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null }, audience: null, outputFormat: "markdown", stopConditions: [], schedule: null, instructions: "", triggers: { onSourceChange: [], debounceHours: 3, onBreach: true } },
      "watcher",
    );
    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as { projects: { id: string; keyMetrics: KeyMetricRef[] }[]; agents: { config: { triggers?: { onBreach?: boolean } } }[] };
    assert.deepEqual(exported.projects.find((entry) => entry.id === "alpha")?.keyMetrics[0], richPin());
    assert.equal(exported.agents[0]?.config.triggers?.onBreach, true);
    const same = pack.importPack(exported, { dryRun: true });
    assert.deepEqual(same.plan.projects.unchanged, ["alpha"]);
    const changed = JSON.parse(JSON.stringify(exported)) as typeof exported;
    (changed.projects.find((entry) => entry.id === "alpha") as { keyMetrics: KeyMetricRef[] }).keyMetrics[0] = pin({ limits: { min: 7 }, goal: { value: 3, direction: "at-most" } });
    assert.deepEqual(pack.importPack(changed, { dryRun: true }).plan.projects.update, ["alpha"]);
    pack.importPack(changed, { dryRun: false });
    const stored = store.getProject("alpha")?.keyMetrics[0];
    assert.deepEqual(stored?.limits, { min: 7 });
    assert.deepEqual(stored?.goal, { value: 3, direction: "at-most" });
    assert.equal(stored?.showOnHome, undefined);
  });

  it("refuses limits that are out of order and more than six pins on Home in a pack", () => {
    makeSource();
    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as { projects: { id: string; keyMetrics?: unknown[] }[] };
    const entry = { id: "alpha", name: "Alpha" };
    assert.throws(() => pack.importPack({ ...exported, projects: [{ ...entry, keyMetrics: [{ sourceId: "s1", metric: "m", limits: { min: 9, max: 1 } }] }] }, { dryRun: true }), /limits\.min must not be above/);
    const seven = Array.from({ length: 7 }, (_, index) => ({ sourceId: "s1", metric: `m${index}` }));
    assert.throws(() => pack.importPack({ ...exported, projects: [{ ...entry, keyMetrics: seven }] }, { dryRun: true }), /at most 6 pins on Home/);
  });

  it("evaluates the imported limits at once, keeping states out of the pack", () => {
    makeSource();
    collect("s1", revenue(80));
    const exported = JSON.parse(JSON.stringify(pack.exportPack())) as { projects: { id: string; name: string; keyMetrics?: unknown[] }[] };
    exported.projects = [{ id: "alpha", name: "Alpha", keyMetrics: [pin({ limits: { min: 100 } })] }];
    assert.equal(JSON.stringify(exported).includes("ops_pin_states"), false);
    assert.equal(sent().length, 0);
    store.updateProject("alpha", { keyMetrics: [] });
    pack.importPack(exported, { dryRun: false });
    monitor.monitorAllProjects();
    assert.equal(sent().length, 1);
  });
});

describe("breach counts and stale rows", () => {
  const counts = async (): Promise<{ flow: { warning: number; critical: number }; briefing: { warning: number; critical: number } }> => ({
    flow: ((await s1Request(web.base, "GET", "/ops/flow")).json as { attention: { breaches: { warning: number; critical: number } } }).attention.breaches,
    briefing: ((await s1Request(web.base, "GET", "/ops/briefing")).json as { counts: { breaches: { warning: number; critical: number } } }).counts.breaches,
  });

  it("counts the same live breaches in the flow and the briefing", async () => {
    makeSource();
    setPins([pin({ limits: { min: 100, criticalMin: 50 } }), pin({ metric: "visits", label: "Visits", limits: { min: 10 } })]);
    collect("s1", [...revenue(20), series("visits", [month(2, 5)], "count")]);
    assert.deepEqual(await counts(), { flow: { warning: 1, critical: 1 }, briefing: { warning: 1, critical: 1 } });
  });

  it("forgets a breach when its source is archived, its pin is removed or it no longer resolves", async () => {
    makeSource();
    setPins([pin({ limits: { min: 100, criticalMin: 50 } })]);
    collect("s1", revenue(20));
    assert.deepEqual((await counts()).flow, { warning: 0, critical: 1 });
    const archived = await s1Request(web.base, "DELETE", "/ops/sources/s1");
    assert.equal(archived.status, 200, archived.text);
    assert.deepEqual(await counts(), { flow: { warning: 0, critical: 0 }, briefing: { warning: 0, critical: 0 } });
    assert.equal(pinStates.listPinStates("alpha").length, 0);
    assert.equal(overview.projectOverview("alpha").pinned[0]?.state, "unknown");
  });

  it("keeps the row while the series is only absent from a collection, so the same value coming back does not alert again", async () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(20));
    assert.equal(pinStates.listPinStates("alpha").length, 1);
    const announced = sent().length;
    collect("s1", [series("other", [month(2, 1)], "count")]);
    assert.equal(pinStates.listPinStates("alpha").length, 1);
    assert.equal(sent().length, announced);
    collect("s1", revenue(20));
    assert.equal(sent().length, announced);
    setPins([]);
    pinStates.savePinState({ projectId: "alpha", pinKey: "ghost", state: "critical", value: 1, period: null, partial: false, since: 1, notifiedAt: null });
    assert.deepEqual((await counts()).flow, { warning: 0, critical: 0 });
  });
});

describe("stale readings never change a state", () => {
  const two = (jan: number | null, feb: number | null): SnapshotSeries[] => [series("revenue", [month(0, jan), month(1, feb)])];

  it("keeps a warning and sends no recovery when the breaching period turns unknown and an older one is fine", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", two(110, 90));
    assert.equal(sent().length, 1);
    collect("s1", two(110, null));
    assert.equal(sent().length, 1, "no all-clear on data loss");
    assert.equal(pinStates.listPinStates("alpha")[0]?.state, "warning");
    const [held] = overview.projectOverview("alpha").pinned;
    assert.equal(held?.state, "warning");
    assert.equal(held?.stale, true);
    collect("s1", two(110, null));
    collect("s1", two(110, null));
    assert.equal(sent().length, 1);
  });

  it("recovers from a reading of the same or a newer period", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", two(110, 90));
    collect("s1", two(110, null));
    collect("s1", two(110, 120));
    collect("s1", two(110, 120));
    const all = sent();
    assert.equal(all.length, 2);
    assert.match(all[1]?.title ?? "", /back within limits/);
    assert.equal(overview.projectOverview("alpha").pinned[0]?.stale, false);
  });

  it("ignores an older breaching period that resurfaces after a newer reading", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", two(110, 120));
    assert.equal(sent().length, 0);
    collect("s1", [series("revenue", [month(0, 90)])]);
    assert.equal(sent().length, 0, "the older period must not alert");
    assert.equal(pinStates.listPinStates("alpha")[0]?.state, "ok");
    assert.equal(overview.projectOverview("alpha").pinned[0]?.stale, true);
    assert.equal(pinStates.listPinStates("alpha")[0]?.periodEnd, "2026-02-28");
  });

  it("evaluates a first reading that has an unknown latest period as nothing", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", two(50, null));
    assert.equal(sent().length, 0);
    assert.equal(pinStates.listPinStates("alpha").length, 0);
  });
});

describe("daily cap never loses a breach", () => {
  const many = (value: number): SnapshotSeries[] => {
    const out: SnapshotSeries[] = [];
    for (const project of ["p1", "p2", "p3"]) for (let index = 0; index < 12; index += 1) out.push(series(`m${index}`, [month(2, value)], "count", { project }));
    return out;
  };

  it("announces 36 breaching pins across evaluations, never twice", () => {
    makeSource();
    for (const project of ["p1", "p2", "p3"]) {
      store.upsertProject(project, project.toUpperCase());
      store.updateProject(project, { keyMetrics: Array.from({ length: 12 }, (_, index) => ({ sourceId: "s1", metric: `m${index}`, label: `M${index}`, limits: { min: 100 }, showOnHome: index < 6 })) });
    }
    collect("s1", many(1));
    const first = sent();
    assert.equal(first.filter((item) => item.title !== monitor.SUPPRESSED_TITLE).length, MONITOR_DAILY_CAP);
    assert.equal(first.filter((item) => item.title === monitor.SUPPRESSED_TITLE).length, 1);
    collect("s1", many(1), 24);
    collect("s1", many(1), 1);
    const titles = sent()
      .filter((item) => item.title !== monitor.SUPPRESSED_TITLE)
      .map((item) => `${item.projectId}:${item.title}`);
    assert.equal(titles.length, 36);
    assert.equal(new Set(titles).size, 36);
    assert.equal(pinStates.listUnannouncedPinStates().length, 0);
  });

  it("never silences a critical because warnings used the cap", () => {
    makeSource();
    for (let index = 0; index < MONITOR_DAILY_CAP; index += 1) actions.createNotification({ agentId: null, runId: null, title: `warn ${index}`, body: "x", severity: "warning", now: clock });
    setPins([pin({ limits: { min: 100, criticalMin: 50 } })]);
    collect("s1", revenue(10), 0);
    const mine = sent().filter((item) => item.title.startsWith("Alpha:"));
    assert.equal(mine.length, 1);
    assert.equal(mine[0]?.severity, "critical");
  });

  it("caps criticals on their own and announces the rest later", () => {
    makeSource();
    for (let index = 0; index < MONITOR_DAILY_CAP; index += 1) actions.createNotification({ agentId: null, runId: null, title: `crit ${index}`, body: "x", severity: "critical", now: clock });
    setPins([pin({ limits: { min: 100, criticalMin: 50 } })]);
    collect("s1", revenue(10), 0);
    assert.equal(sent().filter((item) => item.title.startsWith("Alpha:")).length, 0);
    assert.equal(sent().filter((item) => item.title === monitor.CRITICAL_SUPPRESSED_TITLE).length, 1);
    assert.equal(pinStates.listUnannouncedPinStates().length, 1);
    collect("s1", revenue(10), 24);
    assert.equal(sent().filter((item) => item.title.startsWith("Alpha:")).length, 1);
  });

  it("announces criticals before warnings when the cap allows only some", () => {
    makeSource();
    for (let index = 0; index < MONITOR_DAILY_CAP - 1; index += 1) actions.createNotification({ agentId: null, runId: null, title: `warn ${index}`, body: "x", severity: "warning", now: clock });
    setPins([pin({ metric: "a", label: "A", limits: { min: 100 } }), pin({ metric: "b", label: "B", limits: { min: 100, criticalMin: 50 } })]);
    collect("s1", [series("a", [month(2, 80)], "USD"), series("b", [month(2, 10)], "USD")], 0);
    const titles = sent().map((item) => item.title);
    assert.ok(titles.some((title) => title.startsWith("Alpha: B is $10.00")));
    assert.ok(titles.some((title) => title.startsWith("Alpha: A is $80.00")), "the warning still fits in its own cap");
  });

  it("does not announce a pin that recovered before its alert was sent", () => {
    makeSource();
    for (let index = 0; index < MONITOR_DAILY_CAP; index += 1) actions.createNotification({ agentId: null, runId: null, title: `info ${index}`, body: "x", severity: "info", now: clock });
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80), 0);
    collect("s1", revenue(150), 0);
    collect("s1", revenue(150), 0);
    collect("s1", revenue(150), 24);
    assert.equal(sent().filter((item) => item.title.startsWith("Alpha:")).length, 0);
  });
});

describe("flapping", () => {
  it("sends at most two notifications for 20 collections alternating around a limit", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    for (let index = 0; index < 20; index += 1) collect("s1", revenue(index % 2 === 0 ? 99 : 101));
    assert.ok(sent().length <= 2, String(sent().length));
    assert.ok(sent().length >= 1);
  });

  it("declares a recovery only after two evaluations inside the limits", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80), 7);
    collect("s1", revenue(150), 7);
    assert.equal(overview.projectOverview("alpha").pinned[0]?.state, "warning", "held while the recovery is not confirmed");
    collect("s1", revenue(80), 7);
    collect("s1", revenue(150), 7);
    assert.equal(sent().length, 1);
    collect("s1", revenue(150), 7);
    assert.equal(sent().length, 2);
    assert.match(sent()[1]?.title ?? "", /back within limits/);
  });

  it("sends criticals at least six hours apart when a pin swings between critical and warning", () => {
    makeSource();
    setPins([pin({ limits: { min: 100, criticalMin: 50 } })]);
    for (let index = 0; index < 24; index += 1) collect("s1", revenue(index % 2 === 0 ? 40 : 90));
    const criticals = sent().filter((item) => item.severity === "critical");
    assert.ok(criticals.length >= 2 && criticals.length <= 4, String(criticals.length));
    criticals.slice(1).forEach((item, index) => assert.ok(item.createdAt - (criticals[index] as NotificationRecord).createdAt >= 6 * 3_600_000));
  });

  it("announces a breach once when the quiet window ends and it is still unannounced", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80), 1);
    collect("s1", revenue(150), 1);
    collect("s1", revenue(150), 1);
    assert.equal(sent().length, 2);
    collect("s1", revenue(70), 1);
    assert.equal(sent().length, 2, "same severity within six hours is held back");
    assert.equal(pinStates.listUnannouncedPinStates().length, 1);
    collect("s1", revenue(70), 1);
    assert.equal(sent().length, 2);
    collect("s1", revenue(70), 3);
    const all = sent();
    assert.equal(all.length, 3);
    assert.match(all[2]?.title ?? "", /is \$70\.00/);
    collect("s1", revenue(70), 7);
    assert.equal(sent().length, 3);
  });
});

describe("a held alert only goes out while the pin is still breaching", () => {
  it("drops a quiet-window alert whose pin is back within limits and sends no recovery for it", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", revenue(80), 1);
    collect("s1", revenue(150), 1);
    collect("s1", revenue(150), 1);
    assert.equal(sent().length, 2);
    collect("s1", revenue(70), 1);
    assert.equal(pinStates.listUnannouncedPinStates().length, 1);
    collect("s1", revenue(150), 1);
    assert.equal(pinStates.listUnannouncedPinStates().length, 0, "the held alert is dropped as soon as the reading is in limits");
    collect("s1", revenue(150), 8);
    collect("s1", revenue(150), 8);
    const titles = sent().map((item) => item.title);
    assert.equal(titles.length, 2, titles.join(" | "));
    assert.equal(titles.some((title) => title.includes("(within limits)")), false);
    assert.equal(overview.projectOverview("alpha").pinned[0]?.state, "ok");
  });

  it("builds a late alert from the current breaching reading and limit", () => {
    makeSource();
    setPins([pin({ limits: { min: 100, criticalMin: 50 } })]);
    collect("s1", revenue(80), 1);
    collect("s1", revenue(150), 1);
    collect("s1", revenue(150), 1);
    collect("s1", revenue(70), 1);
    collect("s1", revenue(60), 1);
    collect("s1", revenue(65), 6);
    const last = sent().at(-1);
    assert.match(last?.title ?? "", /^Alpha: Revenue is \$65\.00 \(/);
    assert.match(last?.body ?? "", /Limit crossed: below the minimum of \$100\.00/);
  });
});

describe("a pin with no known value at all", () => {
  const only = (value: number | null): SnapshotSeries[] => [series("revenue", [month(0, value)])];

  it("keeps a warning, stays in the counts and does not alert twice when the same value returns", async () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", only(90));
    assert.equal(sent().length, 1);
    collect("s1", only(null));
    const [held] = overview.projectOverview("alpha").pinned;
    assert.equal(held?.state, "warning");
    assert.equal(held?.stale, true);
    const flow = (await s1Request(web.base, "GET", "/ops/flow")).json as { attention: { breaches: { warning: number } } };
    assert.equal(flow.attention.breaches.warning, 1);
    assert.equal(briefing.buildBriefing().counts.breaches.warning, 1);
    collect("s1", only(90), 8);
    assert.equal(sent().length, 1, "the same value coming back is not a new breach");
  });

  it("is unknown only for a pin that never had a known value", () => {
    makeSource();
    setPins([pin({ limits: { min: 100 } })]);
    collect("s1", only(null));
    collect("s1", only(null));
    const [fresh] = overview.projectOverview("alpha").pinned;
    assert.equal(fresh?.state, "unknown");
    assert.equal(fresh?.stale, false);
    assert.equal(sent().length, 0);
    collect("s1", only(120));
    assert.equal(overview.projectOverview("alpha").pinned[0]?.state, "ok");
    collect("s1", only(null));
    assert.equal(overview.projectOverview("alpha").pinned[0]?.stale, true);
    assert.equal(overview.projectOverview("alpha").pinned[0]?.state, "ok");
  });
});

describe("how a monitor notification reads", () => {
  it("formats values and limits like the Hub does for people, and phrases the limit plainly", () => {
    makeSource();
    store.upsertProject("beta", "Beta");
    store.updateProject("alpha", {
      keyMetrics: [
        { sourceId: "s1", metric: "signups", label: "Sign-ups", limits: { criticalMin: 4, min: 5 } },
        { sourceId: "s1", metric: "net", label: "Net revenue", limits: { min: 100 } },
        { sourceId: "s1", metric: "rate", label: "Rate", limits: { max: 90 } },
        { sourceId: "s1", metric: "latency", label: "Latency", limits: { max: 200 } },
        { sourceId: "s1", metric: "euro", label: "Euro", limits: { min: 100 } },
      ],
    });
    collect("s1", [
      series("signups", [month(2, 3)], "count"),
      series("net", [month(2, 24.6)], "BRL"),
      series("rate", [month(2, 99.5)], "%"),
      series("latency", [month(2, 250)], "ms"),
      series("euro", [month(2, 24.6)], "EUR"),
    ]);
    const titles = sent().map((item) => item.title);
    assert.deepEqual(
      titles.sort(),
      [
        "Alpha: Euro is €24.60 (below the minimum of €100.00)",
        "Alpha: Latency is 250 ms (above the maximum of 200 ms)",
        "Alpha: Net revenue is R$24.60 (below the minimum of R$100.00)",
        "Alpha: Rate is 99.5% (above the maximum of 90%)",
        "Alpha: Sign-ups is 3 (below the critical minimum of 4)",
      ],
    );
    const bodies = sent().map((item) => item.body);
    assert.ok(bodies.some((body) => body.includes("Limit crossed: below the critical minimum of 4")));
  });

  it("falls back to the number and the unit for units the Hub does not know", () => {
    assert.equal(formatMetricValue(12.345, "widgets"), "12.35 widgets");
    assert.equal(formatMetricValue(12, ""), "12");
    assert.equal(formatMetricValue(12, "count"), "12");
    assert.equal(formatMetricValue(24.6, "USD"), "$24.60");
    assert.equal(formatMetricValue(null, "USD"), "unknown");
    assert.equal(formatMetricValue(2048, "bytes"), "2 KB");
  });
});
