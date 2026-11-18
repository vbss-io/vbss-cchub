import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fixtures } from "./helpers.js";
import { SOURCE_CONTRACT_VERSION, parseSourceHealth, parseSourceSnapshot } from "../src/operations/source-contract.js";
import { isSecretEnvName } from "../src/secrets.js";

const load = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(fixtures, "operations", name), "utf8")) as Record<string, unknown>;
const mutate = (base: Record<string, unknown>, change: (copy: Record<string, unknown>) => void): unknown => {
  const copy = structuredClone(base);
  change(copy);
  return copy;
};

describe("source contract v1", () => {
  it("is version 1", () => {
    assert.equal(SOURCE_CONTRACT_VERSION, 1);
  });

  it("parses a valid health document and keeps every field", () => {
    const health = parseSourceHealth(load("health-valid.json"));
    assert.equal(health.ok, true);
    assert.equal(health.credential.state, "expiring");
    assert.equal(health.credential.expiresAt, "2026-04-01T00:00:00Z");
    assert.deepEqual(health.coverage, { from: "2025-01-01", to: "2026-03-01" });
    assert.deepEqual(health.details, { region: "north", rows: 1200, live: true, note: null });
    assert.deepEqual(health.problems, []);
  });

  it("accepts null dates in a health document", () => {
    const health = parseSourceHealth(
      mutate(load("health-valid.json"), (doc) => {
        doc.credential = { state: "unknown", expiresAt: null };
        doc.coverage = { from: null, to: null };
        doc.latestDataAt = null;
      }),
    );
    assert.equal(health.latestDataAt, null);
    assert.equal(health.credential.expiresAt, null);
  });

  it("rejects invalid health documents with a descriptive error", () => {
    const cases: [string, (doc: Record<string, unknown>) => void, RegExp][] = [
      ["wrong version", (doc) => void (doc.contractVersion = 2), /contractVersion/],
      ["ok not boolean", (doc) => void (doc.ok = "yes"), /ok must be a boolean/],
      ["bad checkedAt", (doc) => void (doc.checkedAt = "yesterday"), /checkedAt must be an ISO date/],
      ["non string checkedAt", (doc) => void (doc.checkedAt = 5), /checkedAt/],
      ["bad credential state", (doc) => void (doc.credential = { state: "fine", expiresAt: null }), /credential\.state/],
      ["credential missing", (doc) => void delete doc.credential, /credential must be an object/],
      ["coverage bad", (doc) => void (doc.coverage = { from: "x", to: null }), /coverage\.from/],
      ["latestDataAt bad", (doc) => void (doc.latestDataAt = 7), /latestDataAt/],
      ["detail object", (doc) => void (doc.details = { a: {} }), /details\.a/],
      ["detail infinite", (doc) => void (doc.details = { a: Infinity }), /details\.a/],
      ["details array", (doc) => void (doc.details = []), /details must be an object/],
      ["problems not array", (doc) => void (doc.problems = "none"), /problems/],
      ["problem not string", (doc) => void (doc.problems = [1]), /problems\[0\]/],
    ];
    for (const [label, change, pattern] of cases) {
      assert.throws(() => parseSourceHealth(mutate(load("health-valid.json"), change)), pattern, label);
    }
    assert.throws(() => parseSourceHealth(null), /health must be an object/);
    assert.throws(() => parseSourceHealth("text"), /health must be an object/);
  });

  it("parses a valid snapshot document", () => {
    const snapshot = parseSourceSnapshot(load("snapshot-valid.json"));
    assert.equal(snapshot.revision, "r-42");
    assert.deepEqual(snapshot.period, { from: "2026-02-01", to: "2026-02-28" });
    assert.equal(snapshot.series.length, 1);
    assert.equal(snapshot.series[0]?.points[1]?.value, null);
    assert.equal(snapshot.series[0]?.points[0]?.completeness, "complete");
    assert.equal(snapshot.rawRef, null);
    assert.deepEqual(snapshot.notes, ["demo data"]);
  });

  it("keeps a rawRef when present", () => {
    const snapshot = parseSourceSnapshot(mutate(load("snapshot-valid.json"), (doc) => void (doc.rawRef = "raw/2026-02.json")));
    assert.equal(snapshot.rawRef, "raw/2026-02.json");
  });

  it("rejects invalid snapshot documents with a descriptive error", () => {
    const firstSeries = (doc: Record<string, unknown>): Record<string, unknown> => (doc.series as Record<string, unknown>[])[0] as Record<string, unknown>;
    const firstPoint = (doc: Record<string, unknown>): Record<string, unknown> => (firstSeries(doc).points as Record<string, unknown>[])[0] as Record<string, unknown>;
    const cases: [string, (doc: Record<string, unknown>) => void, RegExp][] = [
      ["wrong version", (doc) => void (doc.contractVersion = 0), /contractVersion/],
      ["empty revision", (doc) => void (doc.revision = ""), /revision/],
      ["period missing", (doc) => void delete doc.period, /period must be an object/],
      ["period bad", (doc) => void (doc.period = { from: "a", to: "2026-01-01" }), /period\.from/],
      ["generatedAt bad", (doc) => void (doc.generatedAt = null), /generatedAt/],
      ["series not array", (doc) => void (doc.series = {}), /series must be an array/],
      ["series item not object", (doc) => void (doc.series = [1]), /series\[0\] must be an object/],
      ["metric empty", (doc) => void (firstSeries(doc).metric = ""), /series\[0\]\.metric/],
      ["unit missing", (doc) => void delete firstSeries(doc).unit, /series\[0\]\.unit/],
      ["dimension not string", (doc) => void (firstSeries(doc).dimensions = { channel: 3 }), /dimensions\.channel/],
      ["points not array", (doc) => void (firstSeries(doc).points = null), /points must be an array/],
      ["point value NaN", (doc) => void (firstPoint(doc).value = Number.NaN), /points\[0\]\.value/],
      ["point value string", (doc) => void (firstPoint(doc).value = "3"), /points\[0\]\.value/],
      ["point completeness", (doc) => void (firstPoint(doc).completeness = "full"), /completeness/],
      ["point from bad", (doc) => void (firstPoint(doc).from = "x"), /points\[0\]\.from/],
      ["rawRef empty", (doc) => void (doc.rawRef = ""), /rawRef/],
      ["notes bad", (doc) => void (doc.notes = [2]), /notes\[0\]/],
    ];
    for (const [label, change, pattern] of cases) {
      assert.throws(() => parseSourceSnapshot(mutate(load("snapshot-valid.json"), change)), pattern, label);
    }
    assert.throws(() => parseSourceSnapshot([]), /snapshot must be an object/);
  });
});

describe("isSecretEnvName", () => {
  it("flags credential-looking names and spares plain settings", () => {
    for (const name of ["API_TOKEN", "db_password", "CLIENT_SECRET", "SERVICE_KEY", "AUTH_HEADER"]) assert.equal(isSecretEnvName(name), true, name);
    for (const name of ["REGION", "TOKEN_FILE", "KEY_PATH", "AUTH_URL", "PORT"]) assert.equal(isSecretEnvName(name), false, name);
  });
});
