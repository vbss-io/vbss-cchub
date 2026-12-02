import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { Selector } from "../src/operations/dashboard-layout.js";
import type { Completeness, SnapshotPoint } from "../src/operations/source-contract.js";
import type { ProjectRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-allocation-", { HUB_DELEGATION: "1" });
const series = await import("../src/operations/dashboard-series.js");
const allocation = await import("../src/operations/dashboard-allocation.js");
const layoutLib = await import("../src/operations/dashboard-layout.js");
const defaults = await import("../src/operations/dashboard-default.js");
const catalogLib = await import("../src/operations/dashboard-catalog.js");
const { db } = await import("../src/db.js");

after(() => {
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const NOW = Date.parse("2026-12-05T10:00:00Z");

const projects: ProjectRecord[] = [
  { id: "alpha", name: "Alpha", slug: "alpha", keyMetrics: [], createdAt: 0, updatedAt: 0 },
  { id: "beta", name: "Beta", slug: "beta", keyMetrics: [], createdAt: 0, updatedAt: 0 },
  { id: "gamma", name: "Gamma", slug: "gamma", keyMetrics: [], createdAt: 0, updatedAt: 0 },
];

const pt = (from: string, to: string, value: number | null, completeness: Completeness = "complete"): SnapshotPoint => ({ from, to, value, completeness: value === null ? "unknown" : completeness });
const OCT = (value: number | null): SnapshotPoint => pt("2026-10-01", "2026-10-31", value);
const NOV = (value: number | null, completeness: Completeness = "complete"): SnapshotPoint => pt("2026-11-01", "2026-11-30", value, completeness);
const DEC_OPEN = (value: number): SnapshotPoint => pt("2026-12-01", "2026-12-05", value, "partial");

interface Spec {
  source?: string;
  metric: string;
  unit?: string;
  project?: string;
  dimensions?: Record<string, string>;
  linked?: string[];
  points: SnapshotPoint[];
}

function build(specs: Spec[], known: ProjectRecord[] = projects): ReturnType<typeof series.indexOf> {
  const entries = specs.map((spec) => {
    const dimensions = { ...(spec.dimensions ?? {}), ...(spec.project === undefined ? {} : { project: spec.project }) };
    return {
      sourceId: spec.source ?? "src",
      sourceName: `Name of ${spec.source ?? "src"}`,
      series: { metric: spec.metric, unit: spec.unit ?? "USD", dimensions, points: spec.points },
      points: [...spec.points],
      projects: spec.project === undefined ? (spec.linked ?? ["alpha", "beta", "gamma"]) : [spec.project],
      explicit: spec.project !== undefined,
    };
  });
  return series.indexOf(entries, known, NOW, NOW);
}

const sel = (metric: string, extra: Partial<Selector> = {}): Selector => ({ sourceId: "src", metric, ...extra });
const line = (label: string, metric: string, extra: Partial<Selector> = {}) => ({ label, metric: sel(metric, extra) });

const rowOf = (result: ReturnType<typeof allocation.readAllocation>, id: string | null) => result.rows.find((row) => row.projectId === id);

const base: Spec[] = [
  { metric: "ai", project: "alpha", points: [OCT(50), NOV(60)] },
  { metric: "ai", project: "beta", points: [OCT(30), NOV(40)] },
  { metric: "vm", points: [OCT(80), NOV(100)] },
  { metric: "tool", points: [OCT(20), NOV(25)] },
  { metric: "visits", project: "alpha", unit: "count", points: [NOV(300)] },
  { metric: "visits", project: "beta", unit: "count", points: [NOV(100)] },
];

describe("allocation: direct, shared and general", () => {
  it("adds direct per project, splits shared equally and keeps general apart", () => {
    const result = allocation.readAllocation(build(base), { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: "equal" }], general: [line("Tool", "tool")] });
    assert.equal(result.state, "ok");
    assert.equal(result.unit, "USD");
    assert.equal(result.period?.label, "Nov 2026");
    assert.deepEqual(result.rows.map((row) => [row.projectId, row.direct, row.shared, row.total]), [["alpha", 60, 50, 110], ["beta", 40, 50, 90]]);
    assert.ok(Math.abs((result.rows[0]?.pctOfSplit ?? 0) - 55) < 1e-9);
    assert.ok(Math.abs((result.rows[1]?.pctOfSplit ?? 0) - 45) < 1e-9);
    assert.deepEqual(result.totals, { direct: 100, shared: 100, split: 200, general: 25, grand: 225 });
    assert.deepEqual(result.lines.map((item) => [item.kind, item.status, item.total, item.rule]), [
      ["direct", "ok", 100, "added up from the series that carry a project"],
      ["shared", "ok", 100, "split equally across 2 projects"],
      ["general", "ok", 25, "not split"],
    ]);
    assert.equal(result.lines[0]?.projects, 2);
  });

  it("splits a shared line by the share of a driver metric per project in the same period", () => {
    const result = allocation.readAllocation(build(base), { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: sel("visits") }] });
    assert.deepEqual(result.rows.map((row) => [row.projectId, row.shared]), [["alpha", 75], ["beta", 25]]);
    assert.equal(result.lines[1]?.rule, "split by visits");
    assert.equal(result.lines[1]?.driver, "visits");
    assert.equal(result.lines[1]?.fallback, false);
    assert.equal(rowOf(result, "alpha")?.total, 135);
    assert.equal(rowOf(result, "beta")?.total, 65);
  });

  it("gives a project with no driver value zero and keeps it in the table when it has direct cost", () => {
    const specs: Spec[] = [...base, { metric: "ai", project: "gamma", points: [NOV(10)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: sel("visits") }] });
    assert.equal(rowOf(result, "gamma")?.shared, 0);
    assert.equal(rowOf(result, "gamma")?.direct, 10);
    assert.equal((rowOf(result, "alpha")?.shared ?? 0) + (rowOf(result, "beta")?.shared ?? 0), 100);
  });

  it("falls back to an equal split and says so when the driver has no value", () => {
    const result = allocation.readAllocation(build(base), { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: sel("ghost") }] });
    assert.equal(result.lines[1]?.fallback, true);
    assert.equal(result.lines[1]?.rule, "split equally across 2 projects (ghost has no value for this period)");
    assert.equal(rowOf(result, "alpha")?.shared, 50);
    assert.deepEqual(result.notes, []);
  });

  it("falls back when the driver total is zero or the driver is missing in the period", () => {
    const zero = build([...base.filter((item) => item.metric !== "visits"), { metric: "visits", project: "alpha", unit: "count", points: [NOV(0)] }, { metric: "visits", project: "beta", unit: "count", points: [NOV(0)] }]);
    assert.equal(allocation.readAllocation(zero, { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: sel("visits") }] }).lines[1]?.fallback, true);
    const earlier = build([...base.filter((item) => item.metric !== "visits"), { metric: "visits", project: "alpha", unit: "count", points: [OCT(1)] }]);
    assert.equal(allocation.readAllocation(earlier, { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: sel("visits") }] }).lines[1]?.fallback, true);
  });

  it("splits shared costs across every known project when there is no direct line", () => {
    const result = allocation.readAllocation(build(base), { shared: [{ ...line("VM", "vm"), by: "equal" }] });
    assert.deepEqual(result.rows.map((row) => row.projectId).sort(), ["alpha", "beta", "gamma"]);
    assert.ok(result.rows.every((row) => Math.abs(row.shared - 100 / 3) < 1e-9));
    assert.equal(result.totals.split, 100);
  });

  it("limits the table and the split to the listed projects", () => {
    const result = allocation.readAllocation(build(base), { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: "equal" }], projects: ["beta"] });
    assert.deepEqual(result.rows.map((row) => [row.projectId, row.direct, row.shared]), [["beta", 40, 100]]);
    assert.equal(result.rows[0]?.pctOfSplit, 100);
  });

  it("puts direct cost of an unknown project under Not tied to a project, without shared cost", () => {
    const specs: Spec[] = [...base, { metric: "ai", project: "ghost-co", points: [NOV(7)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: "equal" }] });
    const unassigned = rowOf(result, null);
    assert.equal(unassigned?.name, "Not tied to a project");
    assert.equal(unassigned?.direct, 7);
    assert.equal(unassigned?.shared, 0);
    assert.match(result.notes.join("\n"), /project that does not exist/);
    assert.equal(result.totals.split, 207);
  });

  it("sorts by total descending and breaks ties by name", () => {
    const specs: Spec[] = [{ metric: "ai", project: "alpha", points: [NOV(5)] }, { metric: "ai", project: "beta", points: [NOV(9)] }, { metric: "ai", project: "gamma", points: [NOV(5)] }];
    assert.deepEqual(allocation.readAllocation(build(specs), { direct: [line("AI", "ai")] }).rows.map((row) => row.projectId), ["beta", "alpha", "gamma"]);
  });

  it("has no percentage when the split is zero", () => {
    const result = allocation.readAllocation(build([{ metric: "ai", project: "alpha", points: [NOV(0)] }]), { direct: [line("AI", "ai")] });
    assert.equal(result.rows[0]?.pctOfSplit, null);
  });

  it("caps the table at 30 rows and counts the rest", () => {
    const many = Array.from({ length: 35 }, (_, at): Spec => ({ metric: "ai", project: `p${String(at).padStart(2, "0")}`, points: [NOV(at + 1)] }));
    const known = many.map((spec): ProjectRecord => ({ id: spec.project as string, name: spec.project as string, slug: spec.project as string, keyMetrics: [], createdAt: 0, updatedAt: 0 }));
    const result = allocation.readAllocation(build(many, known), { direct: [line("AI", "ai")] });
    assert.equal(result.rows.length, 30);
    assert.equal(result.more, 5);
    assert.equal(result.totals.split, (35 * 36) / 2);
  });
});

describe("allocation: one period and one currency", () => {
  it("uses the latest complete period, not the open one", () => {
    const specs: Spec[] = [{ metric: "ai", project: "alpha", points: [OCT(10), NOV(20), DEC_OPEN(3)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai")] });
    assert.equal(result.rows[0]?.direct, 20);
    assert.equal(result.period?.label, "Nov 2026");
  });

  it("marks a line that only has another period, shows its period and leaves it out of the totals", () => {
    const specs: Spec[] = [...base, { metric: "old", project: "alpha", points: [OCT(999)] }, { metric: "vm2", points: [OCT(5)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai"), line("Old", "old")], shared: [{ ...line("VM", "vm"), by: "equal" }, { ...line("VM2", "vm2"), by: "equal" }] });
    const statuses = Object.fromEntries(result.lines.map((item) => [item.label, [item.status, item.period?.label ?? null]]));
    assert.deepEqual(statuses.Old, ["otherPeriod", "Oct 2026"]);
    assert.deepEqual(statuses.VM2, ["otherPeriod", "Oct 2026"]);
    assert.deepEqual(statuses.AI, ["ok", "Nov 2026"]);
    assert.equal(result.totals.direct, 100);
    assert.equal(result.totals.shared, 100);
    assert.deepEqual(result.notes, []);
  });

  it("picks the period most lines share, then the latest", () => {
    const specs: Spec[] = [
      { metric: "a", project: "alpha", points: [OCT(1)] },
      { metric: "b", project: "alpha", points: [OCT(2)] },
      { metric: "c", project: "alpha", points: [NOV(4)] },
    ];
    const oct = allocation.readAllocation(build(specs), { direct: [line("A", "a"), line("B", "b"), line("C", "c")] });
    assert.equal(oct.period?.label, "Oct 2026");
    assert.equal(oct.totals.direct, 3);
    const tie = allocation.readAllocation(build(specs), { direct: [line("A", "a"), line("C", "c")] });
    assert.equal(tie.period?.label, "Nov 2026");
    assert.equal(tie.totals.direct, 4);
  });

  it("lists a line in another currency apart and never converts it", () => {
    const specs: Spec[] = [...base, { metric: "eur", project: "alpha", unit: "EUR", points: [NOV(500)] }, { metric: "gbp", project: "beta", unit: "GBP", points: [NOV(700)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai"), line("Euro", "eur"), line("Pound", "gbp")] });
    assert.equal(result.unit, "USD");
    assert.deepEqual(result.lines.map((item) => [item.label, item.status, item.unit]), [["AI", "ok", "USD"], ["Euro", "otherCurrency", "EUR"], ["Pound", "otherCurrency", "GBP"]]);
    assert.equal(result.totals.direct, 100);
    assert.deepEqual(result.notes, []);
  });

  it("takes the unit most lines share", () => {
    const specs: Spec[] = [{ metric: "a", project: "alpha", unit: "EUR", points: [NOV(1)] }, { metric: "b", project: "alpha", unit: "EUR", points: [NOV(2)] }, { metric: "c", project: "alpha", unit: "USD", points: [NOV(4)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("A", "a"), line("B", "b"), line("C", "c")] });
    assert.equal(result.unit, "EUR");
    assert.equal(result.format, "currency");
    assert.equal(result.totals.direct, 3);
  });
});

describe("allocation: missing is never zero", () => {
  it("says no-series when no line matches and no-data when the series have no value", () => {
    assert.equal(allocation.readAllocation(build(base), { direct: [line("Ghost", "ghost")] }).state, "no-series");
    const unknown = allocation.readAllocation(build([{ metric: "ai", project: "alpha", points: [NOV(null)] }]), { direct: [line("AI", "ai")] });
    assert.equal(unknown.state, "no-data");
    assert.equal(unknown.rows.length, 0);
    assert.equal(unknown.lines[0]?.total, null);
  });

  it("keeps working when only some lines have data and lists the empty ones", () => {
    const result = allocation.readAllocation(build(base), { direct: [line("AI", "ai"), line("Ghost", "ghost")] });
    assert.equal(result.state, "ok");
    assert.deepEqual(result.lines.map((item) => item.status), ["ok", "no-series"]);
  });

  it("reports a shared line with no series without a project", () => {
    const result = allocation.readAllocation(build([{ metric: "ai", project: "alpha", points: [NOV(5)] }]), { direct: [line("AI", "ai")], shared: [{ ...line("AI shared", "ai"), by: "equal" }] });
    assert.equal(result.lines[1]?.status, "no-series");
    assert.equal(result.totals.shared, 0);
  });

  it("ignores the projects a source is linked to: only an explicit project makes a cost direct", () => {
    const specs: Spec[] = [{ metric: "host", project: "alpha", points: [NOV(40)] }, { metric: "host", linked: ["alpha"], points: [NOV(9)] }, { metric: "host", linked: ["alpha"], dimensions: { kind: "dns" }, points: [NOV(3)] }];
    const direct = allocation.readAllocation(build(specs), { direct: [line("Host", "host")] });
    assert.deepEqual(direct.rows.map((row) => [row.projectId, row.direct]), [["alpha", 40]]);
    assert.equal(direct.lines[0]?.note, "2 series without a project were left out (put them in a shared line to split them)");
    const shared = allocation.readAllocation(build(specs), { shared: [{ ...line("Host", "host"), by: "equal" }] });
    assert.equal(shared.totals.shared, 9);
    assert.equal(shared.lines[0]?.note, "1 series with a project was left out (they belong in a direct line)");
  });

  it("splits the untagged costs of a source linked to one project instead of booking them to it", () => {
    const specs: Spec[] = [
      { metric: "cost", linked: ["alpha"], dimensions: { service: "compute" }, points: [NOV(10)] },
      { metric: "cost", linked: ["alpha"], dimensions: { service: "storage" }, points: [NOV(20)] },
      { metric: "cost", linked: ["alpha"], dimensions: { service: "dns" }, points: [NOV(30)] },
      { metric: "cost", project: "beta", dimensions: { service: "ai" }, points: [NOV(5)] },
    ];
    const result = allocation.readAllocation(build(specs), { direct: [line("Tagged", "cost", { where: { service: "ai" } })], shared: [{ ...line("Untagged", "cost"), by: "equal" }], projects: ["alpha", "beta"] });
    assert.deepEqual(result.rows.map((row) => [row.projectId, row.direct, row.shared]), [["beta", 5, 30], ["alpha", 0, 30]]);
    assert.equal(result.totals.split, 65);
    const all = allocation.readAllocation(build(specs), { direct: [line("Tagged", "cost")], shared: [{ ...line("Untagged", "cost"), by: "equal" }] });
    assert.deepEqual(all.rows.map((row) => [row.projectId, row.direct, row.shared]), [["beta", 5, 60]]);
  });

  it("lets the same selector sit in a direct and in a shared line without counting anything twice", () => {
    const specs: Spec[] = [{ metric: "cost", project: "alpha", points: [NOV(60)] }, { metric: "cost", project: "beta", points: [NOV(40)] }, { metric: "cost", points: [NOV(10)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("Direct", "cost")], shared: [{ ...line("Shared", "cost"), by: "equal" }] });
    assert.deepEqual(result.rows.map((row) => [row.projectId, row.direct, row.shared, row.total]), [["alpha", 60, 5, 65], ["beta", 40, 5, 45]]);
    assert.deepEqual(result.totals, { direct: 100, shared: 10, split: 110, general: 0, grand: 110 });
    assert.deepEqual(result.lines.map((item) => [item.total, item.note]), [[100, "1 series without a project was left out (put them in a shared line to split them)"], [10, "2 series with a project were left out (they belong in a direct line)"]]);
  });

  it("reports a line whose matches all lack a project as nothing to show, with the note", () => {
    const result = allocation.readAllocation(build([{ metric: "cost", points: [NOV(10)] }, { metric: "ai", project: "alpha", points: [NOV(1)] }]), { direct: [line("Cost", "cost"), line("AI", "ai")] });
    assert.deepEqual(result.lines.map((item) => item.status), ["no-series", "ok"]);
    assert.equal(result.lines[0]?.note, "1 series without a project was left out (put them in a shared line to split them)");
    assert.equal(result.lines[1]?.note, null);
  });

  it("resolves a driver per project the normal way, by an explicit project or by the source link", () => {
    const specs: Spec[] = [{ metric: "vm", points: [NOV(100)] }, { metric: "visits", unit: "count", linked: ["alpha"], points: [NOV(300)] }, { metric: "visits", unit: "count", project: "beta", points: [NOV(100)] }];
    const result = allocation.readAllocation(build(specs), { shared: [{ ...line("VM", "vm"), by: sel("visits") }] });
    assert.deepEqual(result.rows.map((row) => [row.projectId, row.shared]), [["alpha", 75], ["beta", 25]]);
    assert.equal(result.lines[0]?.rule, "split by visits");
  });

  it("converts a line in another currency at a fixed rate and says so", () => {
    const specs: Spec[] = [...base, { metric: "usd_tool", unit: "USD2", points: [NOV(1)] }, { metric: "eur_bill", project: "alpha", unit: "EUR", points: [NOV(20)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai"), line("Bill", "eur_bill")], rates: { eur: 2.5 } });
    assert.equal(result.unit, "USD");
    assert.equal(result.converted, true);
    assert.equal(result.totals.direct, 150);
    assert.deepEqual(rowOf(result, "alpha")?.direct, 110);
    const bill = result.lines[1];
    assert.deepEqual([bill?.status, bill?.total, bill?.unit, bill?.converted], ["ok", 50, "USD", { fromUnit: "EUR", fromTotal: 20, rate: 2.5 }]);
    assert.equal(result.lines[0]?.converted, null);
    assert.deepEqual(result.notes, []);
  });

  it("keeps a line apart when its currency has no rate, and ignores a rate for the target currency", () => {
    const specs: Spec[] = [...base, { metric: "eur_bill", project: "alpha", unit: "EUR", points: [NOV(20)] }, { metric: "gbp_bill", project: "alpha", unit: "GBP", points: [NOV(10)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai"), line("Bill", "eur_bill"), line("Pounds", "gbp_bill")], rates: { EUR: 2, USD: 9 } });
    assert.deepEqual(result.lines.map((item) => item.status), ["ok", "ok", "otherCurrency"]);
    assert.equal(result.converted, true);
    assert.equal(result.totals.direct, 140);
    assert.equal(result.lines[0]?.converted, null);
    assert.equal(allocation.readAllocation(build(specs), { direct: [line("AI", "ai"), line("Bill", "eur_bill")] }).converted, false);
  });

  it("uses the currency of the widget as the target and converts every other line", () => {
    const specs: Spec[] = [{ metric: "a", project: "alpha", unit: "USD", points: [NOV(10)] }, { metric: "b", project: "alpha", unit: "USD", points: [NOV(20)] }, { metric: "c", project: "beta", unit: "BRL", points: [NOV(7)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("A", "a"), line("B", "b"), line("C", "c")], currency: "brl", rates: { USD: 5 } });
    assert.equal(result.unit, "BRL");
    assert.equal(result.totals.direct, 157);
    assert.deepEqual(result.lines.map((item) => item.converted?.rate ?? null), [5, 5, null]);
    const without = allocation.readAllocation(build(specs), { direct: [line("A", "a"), line("B", "b"), line("C", "c")], currency: "BRL" });
    assert.deepEqual(without.lines.map((item) => item.status), ["otherCurrency", "otherCurrency", "ok"]);
    assert.equal(without.totals.direct, 7);
  });

  it("converts a shared and a general line and splits the converted amount", () => {
    const specs: Spec[] = [{ metric: "ai", project: "alpha", points: [NOV(10)] }, { metric: "ai", project: "beta", points: [NOV(10)] }, { metric: "vm", unit: "EUR", points: [NOV(10)] }, { metric: "tool", unit: "EUR", points: [NOV(4)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai")], shared: [{ ...line("VM", "vm"), by: "equal" }], general: [line("Tool", "tool")], rates: { EUR: 3 }, currency: "USD" });
    assert.deepEqual(result.rows.map((row) => row.shared), [15, 15]);
    assert.equal(result.totals.general, 12);
    assert.deepEqual(result.lines.slice(1).map((item) => [item.total, item.converted?.fromTotal]), [[30, 10], [12, 4]]);
  });

  it("says that a line has no number for the period but keeps it out, with its last value, for carry and plain lines alike", () => {
    const specs: Spec[] = [...base, { metric: "old", project: "alpha", points: [OCT(40)] }];
    const result = allocation.readAllocation(build(specs), { direct: [line("AI", "ai"), line("AI again", "ai"), { ...line("Old", "old"), carry: true }] });
    assert.equal(result.totals.direct, 200);
    const carried = result.lines[2];
    assert.deepEqual([carried?.status, carried?.carry, carried?.last?.total, carried?.last?.period?.label, carried?.total], ["otherPeriod", true, 40, "Oct 2026", null]);
    const plain = allocation.readAllocation(build(specs), { direct: [line("AI", "ai"), line("AI again", "ai"), line("Old", "old")] }).lines[2];
    assert.deepEqual([plain?.status, plain?.carry, plain?.last?.total], ["otherPeriod", false, 40]);
    assert.deepEqual(result.notes, []);
  });

  it("prefers series without a project for a general line and falls back to all of them", () => {
    const withTotal = allocation.readAllocation(build([{ metric: "t", points: [NOV(30)] }, { metric: "t", project: "alpha", points: [NOV(10)] }]), { general: [line("T", "t")] });
    assert.equal(withTotal.totals.general, 30);
    const onlyProjects = allocation.readAllocation(build([{ metric: "t", project: "alpha", points: [NOV(10)] }, { metric: "t", project: "beta", points: [NOV(5)] }]), { general: [line("T", "t")] });
    assert.equal(onlyProjects.totals.general, 15);
    assert.equal(onlyProjects.rows.length, 0);
    assert.equal(onlyProjects.state, "ok");
  });

  it("refuses to mix units inside one line", () => {
    const result = allocation.readAllocation(build([{ metric: "m", project: "alpha", unit: "USD", points: [NOV(1)] }, { metric: "m", project: "beta", unit: "EUR", points: [NOV(1)] }]), { direct: [line("M", "m")] });
    assert.equal(result.state, "no-data");
  });
});

describe("allocation widget layout", () => {
  const widget = (extra: Record<string, unknown>) => ({ version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", widgets: [{ type: "allocation", title: "Cost by project", ...extra }] }] }] });
  const lineJson = { label: "L", metric: { sourceId: "s", metric: "m" } };

  const refused: [string, unknown, RegExp][] = [
    ["no lines", widget({}), /widgets\[0\] needs at least one line in direct, shared or general/],
    ["a bad line", widget({ direct: [{ label: "L" }] }), /direct\[0\]\.metric must be an object/],
    ["an unknown field", widget({ direct: [lineJson], extra: 1 }), /widgets\[0\]\.extra is not a known field/],
    ["too many lines", widget({ direct: Array.from({ length: 9 }, () => lineJson) }), /direct must have at most 8 items/],
    ["a bad driver", widget({ shared: [{ ...lineJson, by: "region" }] }), /shared\[0\]\.by must be an object with sourceId and metric/],
    ["a shared line that is not an object", widget({ shared: ["x"] }), /shared\[0\] must be an object with label, metric and by/],
    ["a title that is missing", { version: 1, pages: [{ id: "p", title: "P", sections: [{ title: "S", widgets: [{ type: "allocation", direct: [lineJson] }] }] }] }, /title must be a non-empty string/],
    ["a bad projects list", widget({ direct: [lineJson], projects: "alpha" }), /projects must be an array/],
    ["rates that are not an object", widget({ direct: [lineJson], rates: [5] }), /rates must be an object of currency code to rate/],
    ["a rate of zero", widget({ direct: [lineJson], rates: { USD: 0 } }), /rates\.USD must be a number above 0/],
    ["a rate that is a string", widget({ direct: [lineJson], rates: { USD: "5" } }), /rates\.USD must be a number above 0/],
    ["a bad currency code in rates", widget({ direct: [lineJson], rates: { DOLLAR: 5 } }), /rates has an invalid currency code "DOLLAR"/],
    ["the same currency twice", widget({ direct: [lineJson], rates: { usd: 5, USD: 6 } }), /rates lists USD twice/],
    ["more than 10 rates", widget({ direct: [lineJson], rates: Object.fromEntries(Array.from({ length: 11 }, (_, at) => [`A${String.fromCharCode(65 + at)}B`, 1])) }), /rates must have at most 10 entries/],
    ["a bad target currency", widget({ direct: [lineJson], currency: "reais" }), /currency must be a three letter currency code/],
    ["a carry that is not a boolean", widget({ direct: [{ ...lineJson, carry: "yes" }] }), /direct\[0\]\.carry must be true or false/],
    ["a shared carry that is not a boolean", widget({ shared: [{ ...lineJson, carry: 1 }] }), /shared\[0\]\.carry must be true or false/],
  ];
  for (const [name, raw, expected] of refused) it(`refuses ${name}`, () => assert.throws(() => layoutLib.parseLayout(raw), expected));

  it("accepts the three groups, a driver and a projects limit, defaulting by to equal", () => {
    const parsed = layoutLib.parseLayout(widget({ direct: [lineJson], shared: [{ ...lineJson, by: { sourceId: "s", metric: "visits" } }, lineJson], general: [lineJson], projects: ["alpha", "beta"] }));
    const found = parsed.layout.pages[0]?.sections[0]?.widgets[0];
    assert.deepEqual(found, { type: "allocation", title: "Cost by project", direct: [lineJson], shared: [{ ...lineJson, by: { sourceId: "s", metric: "visits" } }, { ...lineJson, by: "equal" }], general: [lineJson], projects: ["alpha", "beta"] });
  });

  it("keeps the rates, the target currency and a carry flag, upper-casing the codes and dropping carry false", () => {
    const parsed = layoutLib.parseLayout(widget({ direct: [{ ...lineJson, carry: true }, { ...lineJson, carry: false }], shared: [{ ...lineJson, carry: true }], currency: "brl", rates: { usd: 5.4, EUR: 6 } }));
    const found = parsed.layout.pages[0]?.sections[0]?.widgets[0];
    assert.deepEqual(found, { type: "allocation", title: "Cost by project", direct: [{ ...lineJson, carry: true }, lineJson], shared: [{ ...lineJson, by: "equal", carry: true }], currency: "BRL", rates: { USD: 5.4, EUR: 6 } });
    assert.equal(layoutLib.parseLayout(widget({ direct: [lineJson], rates: {} })).layout.pages[0]?.sections[0]?.widgets[0] !== undefined, true);
  });

  it("drops empty groups and warns about unknown sources, metrics and drivers", () => {
    const known = { source: (id: string) => (id === "s" ? ("ok" as const) : ("missing" as const)), project: () => true, metric: (_source: string, metric: string) => metric === "m" };
    const parsed = layoutLib.parseLayout(widget({ direct: [], shared: [{ ...lineJson, by: { sourceId: "ghost", metric: "x" } }], general: [lineJson] }), known);
    const found = parsed.layout.pages[0]?.sections[0]?.widgets[0];
    assert.equal(found?.type === "allocation" && "direct" in found, false);
    assert.deepEqual(parsed.warnings.map((warning) => warning.path), ["pages[0].sections[0].widgets[0].shared[0].by.sourceId"]);
  });
});

describe("default layout cost by project", () => {
  const catalogOf = (specs: Spec[]) => catalogLib.buildCatalog(build(specs), {}, Number.MAX_SAFE_INTEGER);

  it("adds one Cost by project widget when currency metrics exist both with and without a project", () => {
    const index = build(base);
    const layout = defaults.defaultLayout({ projects, catalog: catalogOf(base), costs: allocation.costHints(index) });
    const widgets = layout.pages[0]?.sections.flatMap((section) => section.widgets).filter((item) => item.type === "allocation") ?? [];
    assert.equal(widgets.length, 1);
    assert.deepEqual(widgets[0], {
      type: "allocation",
      title: "Cost by project",
      direct: [{ label: "AI", metric: { sourceId: "src", metric: "ai" } }],
      shared: [
        { label: "Tool", metric: { sourceId: "src", metric: "tool" }, by: "equal" },
        { label: "VM", metric: { sourceId: "src", metric: "vm" }, by: "equal" },
      ],
    });
    assert.equal(layoutLib.parseLayout(layout).layout.pages.length, 4);
  });

  it("adds none when every currency metric has a project, none has one, or there is no currency", () => {
    for (const specs of [base.filter((item) => item.metric === "ai"), base.filter((item) => item.metric === "vm" || item.metric === "tool"), base.filter((item) => item.metric === "visits")]) {
      const layout = defaults.defaultLayout({ projects, catalog: catalogOf(specs), costs: allocation.costHints(build(specs)) });
      assert.equal(layout.pages[0]?.sections.some((section) => section.widgets.some((item) => item.type === "allocation")), false);
    }
    assert.equal(defaults.defaultLayout({ projects, catalog: catalogOf(base) }).pages[0]?.sections.some((section) => section.title === "Cost by project"), false);
  });

  it("caps the hints at 8 metrics per side", () => {
    const specs: Spec[] = Array.from({ length: 12 }, (_, at): Spec => ({ metric: `d${String(at).padStart(2, "0")}`, project: "alpha", points: [NOV(1)] }));
    assert.equal(allocation.costHints(build([...specs, { metric: "s", points: [NOV(1)] }])).direct.length, 8);
  });
});
