import { createHash } from "node:crypto";
import { opendirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isCurrencyCode } from "./metric-format.js";
import { slugify } from "./project-slug.js";
import type { SnapshotPoint, SnapshotSeries, SourceSnapshot } from "./source-contract.js";

export const TABLE_FILE_SUFFIX = ".metrics.csv";
export const TABLE_FILE_BYTES_MAX = 5 * 1024 * 1024;
export const TABLE_FILE_ROWS_MAX = 20_000;
export const TABLE_SERIES_MAX = 500;
export const TABLE_FILES_MAX = 20;
export const TABLE_DIMENSIONS_MAX = 6;
export const TABLE_DIMENSION_VALUE_MAX = 64;
export const TABLE_METRIC_MAX = 100;
export const TABLE_ROW_EXAMPLES_MAX = 10;
const PROJECT_VALUE_MAX = 120;
const UNIT_MAX = 20;
const DEFAULT_UNIT = "count";
const FOLDER_SCAN_MAX = 5000;
const REASON_CUT = 80;

export const IDENTIFYING_COLUMN = /(e-?mail|phone|mobile|cpf|cnpj|ssn|passport|password|passwd|token|secret|address|first_?name|last_?name|full_?name|user_?name|customer_?name|user_?id|customer_?id|ip_?addr)/i;

export const TABLE_TEMPLATE_NAME = `example${TABLE_FILE_SUFFIX}`;

export const TABLE_TEMPLATE = ["metric,value,from,unit,project,category", "hosting,120.50,2026-01,USD,alpha,infrastructure", "domains,45,2026-01,USD,,renewals", "visits,3200,2026-01-01,count,alpha,"].join("\n") + "\n";

export interface TableProject {
  id: string;
  slug: string;
  name: string;
}

export interface TableFileReport {
  name: string;
  bytes: number;
  rows: number;
  rowsSkipped: number;
  series: number;
  skipped: string | null;
  notes: string[];
}

export interface TableRead {
  files: TableFileReport[];
  series: SnapshotSeries[];
  notes: string[];
}

export const isTableFileName = (name: string): boolean => name.toLowerCase().endsWith(TABLE_FILE_SUFFIX) && name.length > TABLE_FILE_SUFFIX.length;

export function parseCsv(content: string): { delimiter: string; records: { line: number; cells: string[] }[] } {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const firstLine = firstLineOf(text);
  const delimiter = countOutsideQuotes(firstLine, ";") > countOutsideQuotes(firstLine, ",") ? ";" : ",";
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let startLine = 1;
  const endCell = (): void => {
    cells.push(cell);
    cell = "";
  };
  const endRecord = (): void => {
    endCell();
    if (cells.some((entry) => entry.trim() !== "")) records.push({ line: startLine, cells });
    cells = [];
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    if (quoted) {
      if (char === '"') {
        if (text[at + 1] === '"') {
          cell += '"';
          at += 1;
        } else quoted = false;
      } else {
        if (char === "\n") line += 1;
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === delimiter) {
      endCell();
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      endRecord();
      line += 1;
      startLine = line;
    } else {
      cell += char;
    }
  }
  if (cell !== "" || cells.length > 0) endRecord();
  return { delimiter, records };
}

function firstLineOf(text: string): string {
  const end = text.search(/[\r\n]/);
  return end < 0 ? text : text.slice(0, end);
}

function countOutsideQuotes(line: string, delimiter: string): number {
  let inside = false;
  let count = 0;
  for (const char of line) {
    if (char === '"') inside = !inside;
    else if (char === delimiter && !inside) count += 1;
  }
  return count;
}

const DOT_THOUSANDS = [/^[+-]?\d{1,3}(\.\d{3})+,\d+$/, /^[+-]?\d{1,3}(\.\d{3}){2,}$/];
const COMMA_THOUSANDS = [/^[+-]?\d{1,3}(,\d{3})+\.\d+$/, /^[+-]?\d{1,3}(,\d{3}){2,}$/];
const DECIMAL_COMMA = /^[+-]?\d+,\d+$/;
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

export function parseTableNumber(raw: string): number | null {
  const text = raw.trim().replace(/\s+/g, "");
  let normalized: string | null = null;
  if (DOT_THOUSANDS.some((rule) => rule.test(text))) normalized = text.split(".").join("").replace(",", ".");
  else if (COMMA_THOUSANDS.some((rule) => rule.test(text))) normalized = text.split(",").join("");
  else if (DECIMAL_COMMA.test(text)) normalized = text.replace(",", ".");
  else if (PLAIN_NUMBER.test(text)) normalized = text;
  if (normalized === null) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

const isoDate = (year: number, month: number, day: number): string => `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

const daysIn = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

function validDay(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);
}

export function parsePeriod(from: string, to: string): { from: string; to: string } | string {
  const start = from.trim();
  const end = to.trim();
  let range: { from: string; to: string };
  const year = /^(\d{4})$/.exec(start);
  const month = /^(\d{4})-(\d{2})$/.exec(start);
  if (year !== null) range = { from: isoDate(Number(year[1]), 1, 1), to: isoDate(Number(year[1]), 12, 31) };
  else if (month !== null && Number(month[2]) >= 1 && Number(month[2]) <= 12) range = { from: isoDate(Number(month[1]), Number(month[2]), 1), to: isoDate(Number(month[1]), Number(month[2]), daysIn(Number(month[1]), Number(month[2]))) };
  else if (validDay(start)) range = { from: start, to: start };
  else return "from must be YYYY-MM-DD, YYYY-MM or YYYY";
  if (end === "") return range;
  if (!validDay(end)) return "to must be YYYY-MM-DD";
  if (end < range.from) return "to is before from";
  return { from: range.from, to: end };
}

const cutText = (value: string, max: number): string => (value.length > max ? value.slice(0, max) : value);

function unitOf(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return DEFAULT_UNIT;
  const upper = trimmed.toUpperCase();
  return isCurrencyCode(upper) ? upper : cutText(trimmed, UNIT_MAX);
}

function projectOf(raw: string, projects: readonly TableProject[]): string {
  const text = raw.trim();
  const lower = text.toLowerCase();
  const found =
    projects.find((project) => project.id === text) ??
    projects.find((project) => project.slug === lower) ??
    projects.find((project) => project.name.toLowerCase() === lower) ??
    projects.find((project) => project.slug === slugify(text));
  return found === undefined ? slugify(cutText(text, PROJECT_VALUE_MAX)) : found.slug;
}

interface Column {
  at: number;
  name: string;
}

interface Header {
  metric: number;
  value: number;
  from: number;
  to: number | null;
  unit: number | null;
  project: number | null;
  completeness: number | null;
  dimensions: Column[];
  dropped: string[];
}

function headerOf(cells: readonly string[]): Header | string {
  const names = cells.map((cell) => cell.trim());
  const lower = names.map((name) => name.toLowerCase());
  const seen = new Set<string>();
  for (const name of lower) {
    if (name !== "" && seen.has(name)) return `the header repeats the column "${name}"`;
    seen.add(name);
  }
  const index = (name: string): number | null => (lower.includes(name) ? lower.indexOf(name) : null);
  const metric = index("metric");
  const value = index("value");
  const from = index("from");
  const missing = [metric === null ? "metric" : null, value === null ? "value" : null, from === null ? "from" : null].filter((name): name is string => name !== null);
  if (missing.length > 0) return `the header needs the columns metric, value and from (missing: ${missing.join(", ")})`;
  const known = new Set(["metric", "value", "from", "to", "unit", "project", "completeness"]);
  const dimensions: Column[] = [];
  const dropped: string[] = [];
  names.forEach((name, at) => {
    if (name === "" || known.has(lower[at] as string)) return;
    if (IDENTIFYING_COLUMN.test(name)) dropped.push(name);
    else dimensions.push({ at, name: cutText(name, TABLE_METRIC_MAX) });
  });
  if (dimensions.length > TABLE_DIMENSIONS_MAX) return `it has ${dimensions.length} dimension columns and at most ${TABLE_DIMENSIONS_MAX} are allowed`;
  return { metric: metric as number, value: value as number, from: from as number, to: index("to"), unit: index("unit"), project: index("project"), completeness: index("completeness"), dimensions, dropped };
}

interface Accumulated {
  metric: string;
  unit: string;
  dimensions: Record<string, string>;
  points: Map<string, { from: string; to: string; value: number; completeness: SnapshotPoint["completeness"] }>;
}

const keyOfSeries = (metric: string, unit: string, dimensions: Record<string, string>): string => JSON.stringify([metric, unit, Object.entries(dimensions).sort(([a], [b]) => (a < b ? -1 : 1))]);

function mergePoint(entry: Accumulated, from: string, to: string, value: number, completeness: SnapshotPoint["completeness"]): void {
  const key = `${from}|${to}`;
  const known = entry.points.get(key);
  if (known === undefined) entry.points.set(key, { from, to, value, completeness });
  else entry.points.set(key, { from, to, value: known.value + value, completeness: known.completeness === "partial" || completeness === "partial" ? "partial" : "complete" });
}

export interface ParsedFile {
  rows: number;
  rowsSkipped: number;
  notes: string[];
  skipped: string | null;
  series: Map<string, Accumulated>;
}

export function parseTableFile(name: string, content: string, today: string, projects: readonly TableProject[]): ParsedFile {
  const empty = (skipped: string): ParsedFile => ({ rows: 0, rowsSkipped: 0, notes: [`${name}: skipped, ${skipped}`], skipped, series: new Map() });
  const { records } = parseCsv(content);
  const head = records[0];
  if (head === undefined) return empty("the file is empty");
  const header = headerOf(head.cells);
  if (typeof header === "string") return empty(header);
  const dataRows = records.slice(1);
  if (dataRows.length > TABLE_FILE_ROWS_MAX) return empty(`it has ${dataRows.length} rows and at most ${TABLE_FILE_ROWS_MAX} are allowed`);
  const series = new Map<string, Accumulated>();
  const bad: { line: number; reason: string }[] = [];
  for (const record of dataRows) {
    const cell = (at: number | null): string => (at === null ? "" : (record.cells[at] ?? ""));
    const metric = cell(header.metric).trim();
    if (metric === "" || metric.length > TABLE_METRIC_MAX) {
      bad.push({ line: record.line, reason: metric === "" ? "metric is empty" : `metric is longer than ${TABLE_METRIC_MAX} characters` });
      continue;
    }
    const value = parseTableNumber(cell(header.value));
    if (value === null) {
      bad.push({ line: record.line, reason: "value is not a number" });
      continue;
    }
    const period = parsePeriod(cell(header.from), cell(header.to));
    if (typeof period === "string") {
      bad.push({ line: record.line, reason: period });
      continue;
    }
    const rawCompleteness = cell(header.completeness).trim().toLowerCase();
    if (rawCompleteness !== "" && rawCompleteness !== "complete" && rawCompleteness !== "partial") {
      bad.push({ line: record.line, reason: "completeness must be complete or partial" });
      continue;
    }
    const completeness: SnapshotPoint["completeness"] = rawCompleteness === "" ? (period.to < today ? "complete" : "partial") : rawCompleteness;
    const dimensions: Record<string, string> = {};
    for (const column of header.dimensions) {
      const raw = cutText((record.cells[column.at] ?? "").trim(), TABLE_DIMENSION_VALUE_MAX);
      if (raw !== "") dimensions[column.name] = raw;
    }
    const project = cell(header.project).trim();
    if (project !== "") dimensions.project = projectOf(project, projects);
    const unit = unitOf(cell(header.unit));
    const key = keyOfSeries(metric, unit, dimensions);
    const entry = series.get(key) ?? { metric, unit, dimensions, points: new Map() };
    series.set(key, entry);
    mergePoint(entry, period.from, period.to, value, completeness);
  }
  const notes: string[] = [];
  if (header.dropped.length > 0) notes.push(`${name}: ${header.dropped.length === 1 ? "column" : "columns"} ${header.dropped.map((column) => `"${column}"`).join(", ")} ignored (identifying field names are never stored)`);
  if (bad.length > 0) {
    const examples = bad.slice(0, TABLE_ROW_EXAMPLES_MAX).map((row) => `line ${row.line}: ${cutText(row.reason, REASON_CUT)}`);
    notes.push(`${name}: ${bad.length} row${bad.length === 1 ? "" : "s"} skipped (${examples.join("; ")}${bad.length > TABLE_ROW_EXAMPLES_MAX ? "; ..." : ""})`);
  }
  return { rows: dataRows.length - bad.length, rowsSkipped: bad.length, notes, skipped: null, series };
}


function listTableFiles(folder: string): { names: string[]; scanCapped: boolean } {
  const handle = opendirSync(folder);
  const names: string[] = [];
  let scanned = 0;
  let scanCapped = false;
  try {
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (scanned >= FOLDER_SCAN_MAX) {
        scanCapped = true;
        break;
      }
      scanned += 1;
      if (entry.isFile() && isTableFileName(entry.name)) names.push(entry.name);
    }
  } finally {
    handle.closeSync();
  }
  return { names: names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), scanCapped };
}

const bySeriesPoints = (entry: Accumulated): SnapshotPoint[] =>
  [...entry.points.values()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0)).map((point) => ({ from: point.from, to: point.to, value: point.value, completeness: point.completeness }));

export function readTableFolder(folder: string, today: string, projects: readonly TableProject[]): TableRead {
  const { names, scanCapped } = listTableFiles(folder);
  const files: TableFileReport[] = [];
  const merged = new Map<string, Accumulated>();
  const notes: string[] = [];
  const skip = (name: string, bytes: number, reason: string): void => {
    files.push({ name, bytes, rows: 0, rowsSkipped: 0, series: 0, skipped: reason, notes: [`${name}: skipped, ${reason}`] });
    notes.push(`${name}: skipped, ${reason}`);
  };
  if (scanCapped) notes.push(`the folder has more than ${FOLDER_SCAN_MAX} entries and only the first ${FOLDER_SCAN_MAX} were scanned`);
  names.forEach((name, position) => {
    let bytes = 0;
    try {
      bytes = statSync(join(folder, name)).size;
    } catch {
      return skip(name, 0, "the file cannot be read");
    }
    if (position >= TABLE_FILES_MAX) return skip(name, bytes, `only ${TABLE_FILES_MAX} table files are read per source`);
    if (bytes > TABLE_FILE_BYTES_MAX) return skip(name, bytes, `the file is ${(bytes / (1024 * 1024)).toFixed(1)} MB and at most ${TABLE_FILE_BYTES_MAX / (1024 * 1024)} MB is allowed`);
    let content: string;
    try {
      content = readFileSync(join(folder, name), "utf8");
    } catch {
      return skip(name, bytes, "the file cannot be read");
    }
    const parsed = parseTableFile(name, content, today, projects);
    if (parsed.skipped !== null) {
      files.push({ name, bytes, rows: 0, rowsSkipped: 0, series: 0, skipped: parsed.skipped, notes: parsed.notes });
      notes.push(...parsed.notes);
      return;
    }
    const added = [...parsed.series.keys()].filter((key) => !merged.has(key)).length;
    if (merged.size + added > TABLE_SERIES_MAX) return skip(name, bytes, `it would take the source over ${TABLE_SERIES_MAX} series`);
    for (const [key, entry] of parsed.series) {
      const known = merged.get(key);
      if (known === undefined) merged.set(key, entry);
      else for (const point of entry.points.values()) mergePoint(known, point.from, point.to, point.value, point.completeness);
    }
    files.push({ name, bytes, rows: parsed.rows, rowsSkipped: parsed.rowsSkipped, series: parsed.series.size, skipped: null, notes: parsed.notes });
    notes.push(`${name}: ${parsed.rows} row${parsed.rows === 1 ? "" : "s"}, ${parsed.series.size} series`, ...parsed.notes);
  });
  const series: SnapshotSeries[] = [...merged.values()].map((entry) => ({ metric: entry.metric, unit: entry.unit, dimensions: entry.dimensions, points: bySeriesPoints(entry) }));
  return { files, series, notes };
}

export function snapshotFromTables(read: TableRead, now: number, window: { from: string; to: string }): SourceSnapshot {
  const points = read.series.flatMap((entry) => entry.points);
  const from = points.reduce((best, point) => (point.from < best ? point.from : best), points[0]?.from ?? window.from);
  const to = points.reduce((best, point) => (point.to > best ? point.to : best), points[0]?.to ?? window.to);
  const revision = createHash("sha256").update(JSON.stringify(read.series)).digest("hex").slice(0, 16);
  return { contractVersion: 1, revision, period: { from, to }, generatedAt: new Date(now).toISOString(), series: read.series, rawRef: null, notes: read.notes };
}
