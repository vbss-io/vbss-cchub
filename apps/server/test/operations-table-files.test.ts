import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { SourceRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-tables-", { HUB_DELEGATION: "1" });

const NOW = Date.parse("2026-11-18T12:00:00Z");
const TODAY = "2026-11-18";

const delegation = await import("../src/delegation-store.js");
const tables = await import("../src/operations/table-files.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const collector = await import("../src/operations/collector.js");
const sourceCheck = await import("../src/operations/source-check.js");
const validation = await import("../src/operations/validation.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

let web: S1Listening;

before(async () => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/ops", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_projects; DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs;`);
  store.setTimezone("UTC");
});

const projects = [
  { id: "p-alpha", slug: "alpha", name: "Alpha App" },
  { id: "p-beta", slug: "beta", name: "Beta" },
];

const parse = (content: string, name = "costs.metrics.csv") => tables.parseTableFile(name, content, TODAY, projects);

const seriesOf = (parsed: ReturnType<typeof parse>) => [...parsed.series.values()].map((entry) => ({ metric: entry.metric, unit: entry.unit, dimensions: entry.dimensions, points: [...entry.points.values()] }));

describe("csv reading", () => {
  const cases: [string, string, string[][]][] = [
    ["a comma file", "a,b,c\n1,2,3\n", [["a", "b", "c"], ["1", "2", "3"]]],
    ["a semicolon file", "a;b;c\n1;2;3\n", [["a", "b", "c"], ["1", "2", "3"]]],
    ["a BOM and CRLF", "﻿a,b\r\n1,2\r\n", [["a", "b"], ["1", "2"]]],
    ["quotes with an escaped quote and a delimiter inside", 'a,b\n"x, ""y""",2\n', [["a", "b"], ['x, "y"', "2"]]],
    ["a newline inside quotes", 'a,b\n"line1\nline2",2\n', [["a", "b"], ["line1\nline2", "2"]]],
    ["blank lines and blank rows", "a,b\n\n,\n1,2\n", [["a", "b"], ["1", "2"]]],
    ["no final newline", "a,b\n1,2", [["a", "b"], ["1", "2"]]],
    ["a quoted delimiter in the header that does not change the delimiter", '"a;1",b\n1,2\n', [["a;1", "b"], ["1", "2"]]],
    ["an empty cell", "a,b,c\n1,,3\n", [["a", "b", "c"], ["1", "", "3"]]],
  ];
  for (const [name, content, expected] of cases) it(`reads ${name}`, () => assert.deepEqual(tables.parseCsv(content).records.map((record) => record.cells), expected));

  it("numbers the physical line where each record starts", () => {
    const { records } = tables.parseCsv('a,b\n"x\ny",1\n2,3\n');
    assert.deepEqual(records.map((record) => record.line), [1, 2, 4]);
  });

  it("detects the delimiter from the header", () => {
    assert.equal(tables.parseCsv("a;b;c\n").delimiter, ";");
    assert.equal(tables.parseCsv("a,b;c\n").delimiter, ",");
  });
});

describe("numbers and periods", () => {
  const numbers: [string, number | null][] = [
    ["1234.56", 1234.56],
    ["1.234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["1234,56", 1234.56],
    ["1.234.567", 1234567],
    ["1,234,567", 1234567],
    ["-12.5", -12.5],
    ["+7", 7],
    [" 42 ", 42],
    ["0", 0],
    ["", null],
    ["abc", null],
    ["12abc", null],
    ["1.2.3,4", null],
    ["--1", null],
    ["Infinity", null],
  ];
  for (const [raw, expected] of numbers) it(`reads "${raw}" as ${String(expected)}`, () => assert.equal(tables.parseTableNumber(raw), expected));

  const periods: [string, string, { from: string; to: string } | RegExp][] = [
    ["2026-03-05", "", { from: "2026-03-05", to: "2026-03-05" }],
    ["2026-02", "", { from: "2026-02-01", to: "2026-02-28" }],
    ["2024-02", "", { from: "2024-02-01", to: "2024-02-29" }],
    ["2026", "", { from: "2026-01-01", to: "2026-12-31" }],
    ["2026-03-05", "2026-03-20", { from: "2026-03-05", to: "2026-03-20" }],
    ["2026-03", "2026-03-10", { from: "2026-03-01", to: "2026-03-10" }],
    ["2026-13", "", /from must be/],
    ["2026-02-30", "", /from must be/],
    ["March", "", /from must be/],
    ["2026-03-05", "2026-03-01", /to is before from/],
    ["2026-03-05", "2026-03", /to must be YYYY-MM-DD/],
    ["", "", /from must be/],
  ];
  for (const [from, to, expected] of periods) {
    it(`reads the period "${from}" to "${to}"`, () => {
      const result = tables.parsePeriod(from, to);
      if (expected instanceof RegExp) assert.match(String(result), expected);
      else assert.deepEqual(result, expected);
    });
  }
});

describe("reading one table file", () => {
  it("turns rows into series with units, projects, dimensions and completeness", () => {
    const parsed = parse(
      [
        "Metric,Value,From,To,Unit,Project,Completeness,Category",
        "hosting,120.5,2026-10,,usd,Alpha App,,infra",
        "hosting,80,2026-10,,usd,alpha,,infra",
        "hosting,10,2026-11,,usd,beta,,infra",
        "visits,1.234,2026-11-17,,,,,",
        "visits,50,2026-11-18,,count,,partial,",
      ].join("\n"),
    );
    assert.equal(parsed.rows, 5);
    assert.equal(parsed.rowsSkipped, 0);
    const result = seriesOf(parsed);
    assert.deepEqual(result[0], { metric: "hosting", unit: "USD", dimensions: { Category: "infra", project: "alpha" }, points: [{ from: "2026-10-01", to: "2026-10-31", value: 200.5, completeness: "complete" }] });
    assert.deepEqual(result[1]?.points, [{ from: "2026-11-01", to: "2026-11-30", value: 10, completeness: "partial" }]);
    assert.deepEqual(result[2], { metric: "visits", unit: "count", dimensions: {}, points: [{ from: "2026-11-17", to: "2026-11-17", value: 1.234, completeness: "complete" }, { from: "2026-11-18", to: "2026-11-18", value: 50, completeness: "partial" }] });
  });

  it("defaults completeness by the collection day and honors an explicit one", () => {
    const parsed = parse(["metric,value,from,to,completeness", "a,1,2026-11-17,,", "b,1,2026-11-18,,", "c,1,2026-11,,complete", "d,1,2026-11-17,,PARTIAL"].join("\n"));
    const byMetric = Object.fromEntries(seriesOf(parsed).map((entry) => [entry.metric, entry.points[0]?.completeness]));
    assert.deepEqual(byMetric, { a: "complete", b: "partial", c: "complete", d: "partial" });
  });

  it("maps a project by id, slug or name and keeps an unknown one as its slug", () => {
    const parsed = parse(["metric,value,from,project", "a,1,2026-10,p-alpha", "b,1,2026-10,ALPHA APP", "c,1,2026-10,Beta", "d,1,2026-10,Gamma Co", "e,1,2026-10,"].join("\n"));
    const byMetric = Object.fromEntries(seriesOf(parsed).map((entry) => [entry.metric, entry.dimensions.project ?? null]));
    assert.deepEqual(byMetric, { a: "alpha", b: "alpha", c: "beta", d: "gamma-co", e: null });
  });

  it("sums rows with the same metric, dimensions, project, unit and period", () => {
    const parsed = parse(["metric,value,from,region", "x,1,2026-10,north", "x,2,2026-10,north", "x,4,2026-10,south", "x,8,2026-10,"].join("\n"));
    const sums = seriesOf(parsed).map((entry) => [entry.dimensions.region ?? "-", entry.points[0]?.value]).sort();
    assert.deepEqual(sums, [["-", 8], ["north", 3], ["south", 4]]);
  });

  it("keeps a series per unit for the same metric", () => {
    const parsed = parse(["metric,value,from,unit", "x,1,2026-10,USD", "x,2,2026-10,EUR"].join("\n"));
    assert.deepEqual(seriesOf(parsed).map((entry) => entry.unit).sort(), ["EUR", "USD"]);
  });

  it("skips bad rows with the line and the reason and counts them", () => {
    const parsed = parse(["metric,value,from,to,completeness", "ok,1,2026-10,,", "a,xyz,2026-10,,", ",1,2026-10,,", "b,1,2026-14,,", "c,1,2026-10-05,2026-10-01,", "d,1,2026-10,,maybe", `${"m".repeat(101)},1,2026-10,,`].join("\n"));
    assert.equal(parsed.rows, 1);
    assert.equal(parsed.rowsSkipped, 6);
    const note = parsed.notes.join("\n");
    assert.match(note, /costs\.metrics\.csv: 6 rows skipped \(/);
    assert.match(note, /line 3: value is not a number/);
    assert.match(note, /line 4: metric is empty/);
    assert.match(note, /line 5: from must be/);
    assert.match(note, /line 6: to is before from/);
    assert.match(note, /line 7: completeness must be complete or partial/);
    assert.match(note, /line 8: metric is longer than 100 characters/);
  });

  it("lists at most 10 line examples", () => {
    const rows = Array.from({ length: 14 }, () => "a,nope,2026-10");
    const note = parse(["metric,value,from", ...rows].join("\n")).notes.join("\n");
    assert.match(note, /14 rows skipped/);
    assert.equal((note.match(/line \d+:/g) ?? []).length, 10);
    assert.match(note, /; \.\.\.\)/);
  });

  it("says a single skipped row in the singular", () => {
    assert.match(parse("metric,value,from\na,x,2026-10\n").notes.join(""), /1 row skipped \(line 2: value is not a number\)/);
  });

  it("drops identifying columns with a note and keeps the others as dimensions", () => {
    const parsed = parse(["metric,value,from,Customer_Email,phone,plan", "x,1,2026-10,a@b.c,555,pro"].join("\n"));
    assert.deepEqual(seriesOf(parsed)[0]?.dimensions, { plan: "pro" });
    assert.match(parsed.notes.join("\n"), /columns "Customer_Email", "phone" ignored \(identifying field names are never stored\)/);
    assert.match(parse("metric,value,from,email\nx,1,2026-10,a@b.c\n").notes.join(""), /column "email" ignored/);
  });

  it("cuts dimension values at 64 characters and omits empty ones", () => {
    const parsed = parse(["metric,value,from,tag,other", `x,1,2026-10,${"t".repeat(80)},`].join("\n"));
    assert.deepEqual(seriesOf(parsed)[0]?.dimensions, { tag: "t".repeat(64) });
  });

  const skippedFiles: [string, string, RegExp][] = [
    ["an empty file", "", /the file is empty/],
    ["a missing column", "metric,value\na,1\n", /missing: from/],
    ["every required column missing", "x,y\n1,2\n", /missing: metric, value, from/],
    ["a repeated column", "metric,value,from,Value\na,1,2026-10,2\n", /repeats the column "value"/],
    ["seven dimension columns", "metric,value,from,a,b,c,d,e,f,g\n", /7 dimension columns and at most 6/],
  ];
  for (const [name, content, reason] of skippedFiles) {
    it(`skips the whole file for ${name}`, () => {
      const parsed = parse(content);
      assert.match(parsed.skipped ?? "", reason);
      assert.equal(parsed.series.size, 0);
      assert.match(parsed.notes.join(""), /costs\.metrics\.csv: skipped, /);
    });
  }

  it("skips a file over 20,000 rows", () => {
    const rows = Array.from({ length: 20_001 }, () => "a,1,2026-10");
    assert.match(parse(["metric,value,from", ...rows].join("\n")).skipped ?? "", /20001 rows and at most 20000/);
    const ok = Array.from({ length: 20_000 }, (_, index) => `a,1,2026-10-${String((index % 28) + 1).padStart(2, "0")}`);
    assert.equal(parse(["metric,value,from", ...ok].join("\n")).skipped, null);
  });

  it("reads a semicolon file with decimal commas", () => {
    const parsed = parse(["metric;value;from;unit", "domains;1.234,56;2026-10;brl"].join("\n"));
    assert.deepEqual(seriesOf(parsed)[0], { metric: "domains", unit: "BRL", dimensions: {}, points: [{ from: "2026-10-01", to: "2026-10-31", value: 1234.56, completeness: "complete" }] });
  });
});

describe("reading a folder", () => {
  const folder = (name: string): string => {
    const dir = join(box.tmp, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  it("reads only *.metrics.csv files, not recursive, in name order, and merges the same series", () => {
    const dir = folder("merge");
    writeFileSync(join(dir, "b.metrics.csv"), "metric,value,from\nx,2,2026-10\n");
    writeFileSync(join(dir, "a.METRICS.CSV"), "metric,value,from\nx,1,2026-10\ny,5,2026-10\n");
    writeFileSync(join(dir, "notes.csv"), "metric,value,from\nz,9,2026-10\n");
    writeFileSync(join(dir, ".metrics.csv"), "metric,value,from\nz,9,2026-10\n");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "c.metrics.csv"), "metric,value,from\nz,9,2026-10\n");
    const read = tables.readTableFolder(dir, TODAY, projects);
    assert.deepEqual(read.files.map((file) => file.name), ["a.METRICS.CSV", "b.metrics.csv"]);
    assert.deepEqual(read.series.map((entry) => [entry.metric, entry.points[0]?.value]), [["x", 3], ["y", 5]]);
    assert.deepEqual(read.notes, ["a.METRICS.CSV: 2 rows, 2 series", "b.metrics.csv: 1 row, 1 series"]);
  });

  it("skips files beyond 20 and files over 5 MB with a precise note", () => {
    const dir = folder("limits");
    for (let index = 0; index < 22; index += 1) writeFileSync(join(dir, `f${String(index).padStart(2, "0")}.metrics.csv`), `metric,value,from\nm${index},1,2026-10\n`);
    writeFileSync(join(dir, "big.metrics.csv"), `metric,value,from\n${"a,1,2026-10\n".repeat(500_000)}`);
    const read = tables.readTableFolder(dir, TODAY, projects);
    assert.equal(read.files.filter((file) => file.skipped === null).length, 19);
    assert.match(read.files.find((file) => file.name === "big.metrics.csv")?.skipped ?? "", /MB and at most 5 MB/);
    assert.match(read.notes.join("\n"), /f20\.metrics\.csv: skipped, only 20 table files are read per source/);
    assert.match(read.notes.join("\n"), /f21\.metrics\.csv: skipped, only 20 table files/);
  });

  it("skips a file that would take the source over 500 series, never partially", () => {
    const dir = folder("series");
    const rows = (prefix: string, count: number): string => `metric,value,from\n${Array.from({ length: count }, (_, index) => `${prefix}${index},1,2026-10`).join("\n")}\n`;
    writeFileSync(join(dir, "a.metrics.csv"), rows("a", 400));
    writeFileSync(join(dir, "b.metrics.csv"), rows("b", 101));
    writeFileSync(join(dir, "c.metrics.csv"), rows("a", 100));
    const read = tables.readTableFolder(dir, TODAY, projects);
    assert.equal(read.series.length, 400);
    assert.match(read.notes.join("\n"), /b\.metrics\.csv: skipped, it would take the source over 500 series/);
    assert.equal(read.files.find((file) => file.name === "c.metrics.csv")?.skipped, null);
  });

  it("builds a normal snapshot with a stable revision that changes with the data", () => {
    const dir = folder("snapshot");
    writeFileSync(join(dir, "a.metrics.csv"), "metric,value,from\nx,1,2026-09\nx,2,2026-10\n");
    const first = tables.snapshotFromTables(tables.readTableFolder(dir, TODAY, projects), NOW, { from: "2026-10-14", to: TODAY });
    const same = tables.snapshotFromTables(tables.readTableFolder(dir, TODAY, projects), NOW + 1000, { from: "2026-10-14", to: TODAY });
    assert.equal(first.revision, same.revision);
    assert.deepEqual(first.period, { from: "2026-09-01", to: "2026-10-31" });
    assert.equal(first.contractVersion, 1);
    writeFileSync(join(dir, "a.metrics.csv"), "metric,value,from\nx,1,2026-09\nx,3,2026-10\n");
    assert.notEqual(tables.snapshotFromTables(tables.readTableFolder(dir, TODAY, projects), NOW, { from: "a", to: "b" }).revision, first.revision);
  });

  it("falls back to the collection window when there are no points", () => {
    const dir = folder("nopoints");
    writeFileSync(join(dir, "a.metrics.csv"), "metric,value,from\nx,nope,2026-10\n");
    const snapshot = tables.snapshotFromTables(tables.readTableFolder(dir, TODAY, projects), NOW, { from: "2026-10-14", to: TODAY });
    assert.deepEqual(snapshot.period, { from: "2026-10-14", to: TODAY });
    assert.deepEqual(snapshot.series, []);
  });
});

describe("collecting a folder source", () => {
  const makeFolder = (name: string, files: Record<string, string>): string => {
    const dir = join(box.tmp, name);
    mkdirSync(dir, { recursive: true });
    for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content);
    return dir;
  };

  const makeSource = (path: string, mode: "collect" | "investigation" = "collect", projectIds: string[] = []): SourceRecord =>
    store.createSource({ name: "Numbers", kind: "path", projects: projectIds, config: { kind: "path", path, excludePaths: [] }, mode });

  it("accepts collect settings on a folder source and refuses them on a workspace source", () => {
    const config = validation.parseSourceConfig({ kind: "path", path: "/data", collect: { everyHours: 6 } });
    assert.deepEqual(config.kind === "path" ? config.collect : null, { everyHours: 6, lookbackDays: 35, changeThresholdPct: 10 });
    assert.throws(() => validation.parseSourceConfig({ kind: "workspace", workspace: "pilot", collect: {} }), /config\.collect is only supported for mcp and path sources/);
    assert.deepEqual(collector.collectSettingsOf(config), { everyHours: 6, lookbackDays: 35, changeThresholdPct: 10 });
  });

  it("stores a normal snapshot, reports unchanged next time and stores a new one when the data changes", async () => {
    const dir = makeFolder("collect-ok", { "costs.metrics.csv": "metric,value,from,unit,project\nhosting,100,2026-10,USD,alpha\nhosting,120,2026-11,USD,alpha\n", "readme.txt": "ignored" });
    store.upsertProject("alpha", "Alpha");
    const source = makeSource(dir, "collect", ["alpha"]);
    assert.equal(collector.isCollectSource(source), true);
    const first = await collector.collectSource(source, { now: NOW });
    assert.equal(first.status, "ok");
    const snapshot = collectStore.latestSnapshot(source.id);
    assert.deepEqual(snapshot?.notes, ["costs.metrics.csv: 2 rows, 1 series"]);
    assert.deepEqual(snapshot?.series[0]?.points.map((point) => [point.from, point.to, point.value, point.completeness]), [["2026-10-01", "2026-10-31", 100, "complete"], ["2026-11-01", "2026-11-30", 120, "partial"]]);
    const again = await collector.collectSource(store.getSource(source.id) as SourceRecord, { now: NOW + 3600_000 });
    assert.equal(again.status, "unchanged");
    writeFileSync(join(dir, "costs.metrics.csv"), "metric,value,from,unit,project\nhosting,100,2026-10,USD,alpha\nhosting,150,2026-11,USD,alpha\n");
    const changed = await collector.collectSource(store.getSource(source.id) as SourceRecord, { now: NOW + 7200_000 });
    assert.equal(changed.status, "ok");
    assert.equal(changed.changes?.changedValues, 1);
  });

  it("fails clearly when the folder has no table file or cannot be read, and keeps a folder without tables as investigation only", async () => {
    const empty = makeFolder("collect-none", { "notes.csv": "metric,value,from\n" });
    const none = await collector.collectSource(makeSource(empty), { now: NOW });
    assert.equal(none.status, "failed");
    assert.equal(none.error, collector.NO_TABLE_FILES_ERROR);
    const missing = await collector.collectSource(makeSource(join(box.tmp, "ghost")), { now: NOW });
    assert.equal(missing.error, "the source folder cannot be read");
    const investigation = makeSource(empty, "investigation");
    assert.equal(collector.isCollectSource(investigation), false);
    assert.equal(await collector.enqueueCollection(investigation.id), null);
  });

  it("does not collect a workspace source", async () => {
    const workspace = store.createSource({ name: "Wk", kind: "workspace", projects: [], config: { kind: "workspace", workspace: "pilot", mcpServers: [], excludePaths: [] }, mode: "collect" });
    const run = await collector.collectSource(workspace, { now: NOW });
    assert.match(run.error ?? "", /only mcp and folder sources/);
    assert.equal(collector.isCollectSource(workspace), false);
  });

  it("fails instead of replacing known numbers with a file where every row is bad", async () => {
    const dir = makeFolder("collect-regress", { "a.metrics.csv": "metric,value,from\nx,1,2026-10\n" });
    const source = makeSource(dir);
    assert.equal((await collector.collectSource(source, { now: NOW })).status, "ok");
    writeFileSync(join(dir, "a.metrics.csv"), "metric,value,from\nx,oops,2026-10\n");
    const run = await collector.collectSource(store.getSource(source.id) as SourceRecord, { now: NOW + 1000 });
    assert.equal(run.status, "failed");
    assert.equal(run.error, collector.NO_DATA_ERROR);
  });

  it("checks collect mode on a folder: needs a table file, a folder, and says how many it found", async () => {
    const none = makeFolder("check-none", { "a.txt": "x" });
    const withTables = makeFolder("check-ok", { "a.metrics.csv": "metric,value,from\nx,1,2026-10\n", "b.metrics.csv": "metric,value,from\nx,1,2026-10\n" });
    assert.equal((await sourceCheck.evaluateSource(makeSource(none))).state, "degraded");
    const degraded = await sourceCheck.evaluateSource(makeSource(none));
    assert.match(degraded.check.problems.join(""), /needs at least one \*\.metrics\.csv file/);
    const ready = await sourceCheck.evaluateSource(makeSource(withTables));
    assert.equal(ready.state, "ready");
    assert.match(ready.check.summary, /2 table files/);
    const file = join(withTables, "a.metrics.csv");
    assert.equal((await sourceCheck.evaluateSource(makeSource(file))).state, "degraded");
    assert.equal((await sourceCheck.evaluateSource(makeSource(none, "investigation"))).state, "ready");
  });

  it("lists the detected files and the template over the API, and refuses other source kinds", async () => {
    const dir = makeFolder("api", { "a.metrics.csv": "metric,value,from\nx,1,2026-10\ny,bad,2026-10\n" });
    const source = makeSource(dir);
    const listed = await s1Request(web.base, "GET", `/ops/sources/${source.id}/table-files`);
    assert.equal(listed.status, 200);
    const body = listed.json as { files: { name: string; rows: number; rowsSkipped: number; series: number }[]; notes: string[]; collecting: boolean };
    assert.deepEqual(body.files.map((file) => [file.name, file.rows, file.rowsSkipped, file.series]), [["a.metrics.csv", 1, 1, 1]]);
    assert.equal(body.collecting, true);
    const template = await s1Request(web.base, "GET", "/ops/table-template");
    const parsed = template.json as { fileName: string; content: string };
    assert.equal(parsed.fileName, "example.metrics.csv");
    assert.equal(tables.parseTableFile(parsed.fileName, parsed.content, TODAY, []).rowsSkipped, 0);
    const ghost = makeSource(join(box.tmp, "nowhere"));
    assert.equal((await s1Request(web.base, "GET", `/ops/sources/${ghost.id}/table-files`)).status, 409);
    const workspace = store.createSource({ name: "Wk2", kind: "workspace", projects: [], config: { kind: "workspace", workspace: "pilot", mcpServers: [], excludePaths: [] }, mode: "investigation" });
    assert.equal((await s1Request(web.base, "GET", `/ops/sources/${workspace.id}/table-files`)).status, 400);
  });

  it("collects after an upload of a table file into a collect-mode folder source", async () => {
    const dir = makeFolder("upload", {});
    const source = makeSource(dir);
    const content = Buffer.from("metric,value,from\nx,1,2026-10\n").toString("base64");
    const sent = await s1Request(web.base, "POST", `/ops/sources/${source.id}/upload`, { fileName: "up.metrics.csv", contentBase64: content });
    assert.equal(sent.status, 201);
    const deadline = Date.now() + 5000;
    while (collectStore.latestSnapshot(source.id) === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(collectStore.latestSnapshot(source.id)?.series.length, 1);
  });
});
