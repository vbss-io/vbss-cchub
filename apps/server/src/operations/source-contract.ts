export const SOURCE_CONTRACT_VERSION = 1;
export const SOURCE_HEALTH_TOOL = "source_health";
export const SOURCE_SNAPSHOT_TOOL = "source_snapshot";

export const CREDENTIAL_STATES = ["valid", "expiring", "expired", "unknown"] as const;
export type CredentialState = (typeof CREDENTIAL_STATES)[number];

export const COMPLETENESS_LEVELS = ["complete", "partial", "unknown"] as const;
export type Completeness = (typeof COMPLETENESS_LEVELS)[number];

export type HealthDetailValue = string | number | boolean | null;

export interface SourceHealth {
  contractVersion: 1;
  ok: boolean;
  checkedAt: string;
  credential: { state: CredentialState; expiresAt: string | null };
  coverage: { from: string | null; to: string | null };
  latestDataAt: string | null;
  details: Record<string, HealthDetailValue>;
  problems: string[];
}

export interface SnapshotPoint {
  from: string;
  to: string;
  value: number | null;
  completeness: Completeness;
}

export interface SnapshotSeries {
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  points: SnapshotPoint[];
}

export interface SourceSnapshot {
  contractVersion: 1;
  revision: string;
  period: { from: string; to: string };
  generatedAt: string;
  series: SnapshotSeries[];
  rawRef: string | null;
  notes: string[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const fail = (path: string, expected: string): never => {
  throw new Error(`source contract: ${path} must be ${expected}`);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function record(value: unknown, path: string): Record<string, unknown> {
  return isRecord(value) ? value : fail(path, "an object");
}

function text(value: unknown, path: string): string {
  return typeof value === "string" && value.length > 0 ? value : fail(path, "a non-empty string");
}

function iso(value: unknown, path: string): string {
  return typeof value === "string" && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value)) ? value : fail(path, "an ISO date");
}

function isoOrNull(value: unknown, path: string): string | null {
  return value === null ? null : iso(value, path);
}

function bool(value: unknown, path: string): boolean {
  return typeof value === "boolean" ? value : fail(path, "a boolean");
}

function enumOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fail(path, `one of ${allowed.join(", ")}`);
}

function strings(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) return fail(path, "an array of strings");
  return value.map((item, index) => (typeof item === "string" ? item : fail(`${path}[${index}]`, "a string")));
}

function version(source: Record<string, unknown>): void {
  if (source.contractVersion !== SOURCE_CONTRACT_VERSION) fail("contractVersion", `${SOURCE_CONTRACT_VERSION}`);
}

function detailValue(value: unknown, path: string): HealthDetailValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  return typeof value === "number" && Number.isFinite(value) ? value : fail(path, "a string, finite number, boolean or null");
}

function point(value: unknown, path: string): SnapshotPoint {
  const source = record(value, path);
  const metric = source.value;
  const amount = metric === null ? null : typeof metric === "number" && Number.isFinite(metric) ? metric : fail(`${path}.value`, "a finite number or null");
  return {
    from: iso(source.from, `${path}.from`),
    to: iso(source.to, `${path}.to`),
    value: amount,
    completeness: enumOf(source.completeness, COMPLETENESS_LEVELS, `${path}.completeness`),
  };
}

function series(value: unknown, path: string): SnapshotSeries {
  const source = record(value, path);
  const rawDimensions = record(source.dimensions, `${path}.dimensions`);
  const dimensions: Record<string, string> = {};
  for (const [key, entry] of Object.entries(rawDimensions)) {
    dimensions[key] = typeof entry === "string" ? entry : fail(`${path}.dimensions.${key}`, "a string");
  }
  if (!Array.isArray(source.points)) return fail(`${path}.points`, "an array");
  return {
    metric: text(source.metric, `${path}.metric`),
    unit: text(source.unit, `${path}.unit`),
    dimensions,
    points: source.points.map((item, index) => point(item, `${path}.points[${index}]`)),
  };
}

export function parseSourceHealth(value: unknown): SourceHealth {
  const source = record(value, "health");
  version(source);
  const credential = record(source.credential, "credential");
  const coverage = record(source.coverage, "coverage");
  const rawDetails = record(source.details, "details");
  const details: Record<string, HealthDetailValue> = {};
  for (const [key, entry] of Object.entries(rawDetails)) details[key] = detailValue(entry, `details.${key}`);
  return {
    contractVersion: 1,
    ok: bool(source.ok, "ok"),
    checkedAt: iso(source.checkedAt, "checkedAt"),
    credential: {
      state: enumOf(credential.state, CREDENTIAL_STATES, "credential.state"),
      expiresAt: isoOrNull(credential.expiresAt, "credential.expiresAt"),
    },
    coverage: { from: isoOrNull(coverage.from, "coverage.from"), to: isoOrNull(coverage.to, "coverage.to") },
    latestDataAt: isoOrNull(source.latestDataAt, "latestDataAt"),
    details,
    problems: strings(source.problems, "problems"),
  };
}

export function parseSourceSnapshot(value: unknown): SourceSnapshot {
  const source = record(value, "snapshot");
  version(source);
  const period = record(source.period, "period");
  if (!Array.isArray(source.series)) return fail("series", "an array");
  return {
    contractVersion: 1,
    revision: text(source.revision, "revision"),
    period: { from: iso(period.from, "period.from"), to: iso(period.to, "period.to") },
    generatedAt: iso(source.generatedAt, "generatedAt"),
    series: source.series.map((item, index) => series(item, `series[${index}]`)),
    rawRef: source.rawRef === null ? null : text(source.rawRef, "rawRef"),
    notes: strings(source.notes, "notes"),
  };
}
