import { SLUG_RE } from "./project-slug.js";
import { bad, isObject } from "./validation.js";

export const LAYOUT_VERSION = 1;
export const LAYOUT_PAGES_MAX = 24;
export const LAYOUT_SECTIONS_MAX = 12;
export const LAYOUT_WIDGETS_MAX = 24;
export const LAYOUT_ROWS_MAX = 40;
export const LAYOUT_BYTES_MAX = 200 * 1024;
export const LAYOUT_MARKDOWN_MAX = 2000;
export const LAYOUT_WHERE_MAX = 10;
const TITLE_MAX = 80;
const LABEL_MAX = 80;
const NOTE_MAX = 300;
const TEXT_MAX = 200;
const SHARE_TOP_MAX = 50;

export const AGGREGATES = ["sum", "avg", "min", "max"] as const;
export type SelectorAggregate = (typeof AGGREGATES)[number];

export const BETTER_DIRECTIONS = ["up", "down", "neutral"] as const;
export type SelectorBetter = (typeof BETTER_DIRECTIONS)[number];

export const SELECTOR_FORMATS = ["number", "currency", "percent", "duration", "bytes"] as const;
export type SelectorFormat = (typeof SELECTOR_FORMATS)[number];

export const LAYOUT_ALLOCATION_LINES_MAX = 8;
export const LAYOUT_ALLOCATION_PROJECTS_MAX = 24;
export const LAYOUT_ALLOCATION_RATES_MAX = 10;
export const LAYOUT_RATE_MAX = 1_000_000_000;

export const WIDGET_TYPES = ["kpi", "table", "share", "trend", "needs", "text", "allocation"] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

export interface Selector {
  sourceId: string;
  metric: string;
  projectId?: string | null;
  where?: Record<string, string>;
  aggregate?: SelectorAggregate;
  format?: SelectorFormat;
  better?: SelectorBetter;
}

export interface TableRow {
  label: string;
  metric: Selector;
  breakdownBy?: string;
}

export type ShareBy = "project" | { dimension: string };

export interface AllocationLine {
  label: string;
  metric: Selector;
  carry?: boolean;
}

export interface AllocationSharedLine extends AllocationLine {
  by: Selector | "equal";
}

export type Widget =
  | { type: "kpi"; label: string; metric: Selector; note?: string }
  | { type: "table"; title?: string; rows: TableRow[] }
  | { type: "share"; title: string; metric: Selector; by: ShareBy; top?: number }
  | { type: "trend"; title: string; metric: Selector }
  | { type: "needs"; title?: string; scope?: "all" | "project" }
  | { type: "text"; title?: string; markdown: string }
  | { type: "allocation"; title: string; direct?: AllocationLine[]; shared?: AllocationSharedLine[]; general?: AllocationLine[]; projects?: string[]; rates?: Record<string, number>; currency?: string };

export interface Section {
  title: string;
  note?: string;
  columns?: 1 | 2 | 3 | 4;
  widgets: Widget[];
}

export interface Page {
  id: string;
  title: string;
  projectId?: string | null;
  sections: Section[];
}

export interface Layout {
  version: 1;
  pages: Page[];
}

export interface LayoutWarning {
  path: string;
  reason: string;
}

export interface ParsedLayout {
  layout: Layout;
  warnings: LayoutWarning[];
}

export interface KnownReferences {
  source: (id: string) => "ok" | "archived" | "missing";
  project: (id: string) => boolean;
  metric: (sourceId: string, metric: string) => boolean;
}

const only = (value: Record<string, unknown>, path: string, allowed: readonly string[]): void => {
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra !== undefined) bad(`${path}.${extra} is not a known field; allowed: ${allowed.join(", ")}`);
};

const text = (value: unknown, path: string, max: number): string => {
  if (typeof value !== "string" || value.trim().length === 0) return bad(`${path} must be a non-empty string`);
  return value.length > max ? bad(`${path} must be at most ${max} characters`) : value;
};

const optionalText = (value: unknown, path: string, max: number): string | undefined => (value === undefined || value === null ? undefined : text(value, path, max));

const list = (value: unknown, path: string, max: number): unknown[] => {
  if (!Array.isArray(value)) return bad(`${path} must be an array`);
  return value.length > max ? bad(`${path} must have at most ${max} items`) : value;
};

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function parseWhere(value: unknown, path: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) return bad(`${path} must be an object of strings`);
  const entries = Object.entries(value);
  if (entries.length > LAYOUT_WHERE_MAX) return bad(`${path} must have at most ${LAYOUT_WHERE_MAX} entries`);
  const where: Record<string, string> = {};
  for (const [key, entry] of entries) {
    if (FORBIDDEN_KEYS.has(key) || key.length === 0 || key.length > TEXT_MAX) bad(`${path} has an invalid key "${key.slice(0, 40)}"`);
    where[key] = typeof entry === "string" && entry.length <= TEXT_MAX ? entry : bad(`${path}.${key} must be a string of at most ${TEXT_MAX} characters`);
  }
  return entries.length === 0 ? undefined : where;
}

export function parseSelector(value: unknown, path: string): Selector {
  if (!isObject(value)) return bad(`${path} must be an object with sourceId and metric`);
  only(value, path, ["sourceId", "metric", "projectId", "where", "aggregate", "format", "better"]);
  const selector: Selector = { sourceId: text(value.sourceId, `${path}.sourceId`, TEXT_MAX), metric: text(value.metric, `${path}.metric`, TEXT_MAX) };
  if (value.projectId !== undefined) selector.projectId = value.projectId === null ? null : text(value.projectId, `${path}.projectId`, TEXT_MAX);
  const where = parseWhere(value.where, `${path}.where`);
  if (where !== undefined) selector.where = where;
  if (value.aggregate !== undefined && value.aggregate !== null) selector.aggregate = AGGREGATES.find((item) => item === value.aggregate) ?? bad(`${path}.aggregate must be one of: ${AGGREGATES.join(", ")}`);
  if (value.format !== undefined && value.format !== null) selector.format = SELECTOR_FORMATS.find((item) => item === value.format) ?? bad(`${path}.format must be one of: ${SELECTOR_FORMATS.join(", ")}`);
  if (value.better !== undefined && value.better !== null) selector.better = BETTER_DIRECTIONS.find((item) => item === value.better) ?? bad(`${path}.better must be one of: ${BETTER_DIRECTIONS.join(", ")}`);
  return selector;
}

function parseRow(value: unknown, path: string): TableRow {
  if (!isObject(value)) return bad(`${path} must be an object with label and metric`);
  only(value, path, ["label", "metric", "breakdownBy"]);
  const row: TableRow = { label: text(value.label, `${path}.label`, LABEL_MAX), metric: parseSelector(value.metric, `${path}.metric`) };
  const breakdown = optionalText(value.breakdownBy, `${path}.breakdownBy`, TEXT_MAX);
  if (breakdown !== undefined) row.breakdownBy = breakdown;
  return row;
}

function parseShareBy(value: unknown, path: string): ShareBy {
  if (value === "project") return "project";
  if (isObject(value)) {
    only(value, path, ["dimension"]);
    return { dimension: text(value.dimension, `${path}.dimension`, TEXT_MAX) };
  }
  return bad(`${path} must be "project" or { "dimension": string }`);
}

function parseCarry(value: unknown, path: string): { carry?: true } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "boolean") return bad(`${path} must be true or false`);
  return value ? { carry: true } : {};
}

const CURRENCY_CODE = /^[A-Za-z]{3}$/;

function parseRates(value: unknown, path: string): Record<string, number> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) return bad(`${path} must be an object of currency code to rate`);
  const entries = Object.entries(value);
  if (entries.length > LAYOUT_ALLOCATION_RATES_MAX) return bad(`${path} must have at most ${LAYOUT_ALLOCATION_RATES_MAX} entries`);
  const rates: Record<string, number> = {};
  for (const [code, rate] of entries) {
    if (!CURRENCY_CODE.test(code)) bad(`${path} has an invalid currency code "${code.slice(0, 20)}" (use three letters, for example USD)`);
    const key = code.toUpperCase();
    if (Object.hasOwn(rates, key)) bad(`${path} lists ${key} twice`);
    rates[key] = typeof rate === "number" && Number.isFinite(rate) && rate > 0 && rate <= LAYOUT_RATE_MAX ? rate : bad(`${path}.${code} must be a number above 0`);
  }
  return entries.length === 0 ? undefined : rates;
}

function parseAllocationLines(value: unknown, path: string): AllocationLine[] | undefined {
  if (value === undefined || value === null) return undefined;
  const lines = list(value, path, LAYOUT_ALLOCATION_LINES_MAX).map((line, index): AllocationLine => {
    const at = `${path}[${index}]`;
    if (!isObject(line)) return bad(`${at} must be an object with label and metric`);
    only(line, at, ["label", "metric", "carry"]);
    return { label: text(line.label, `${at}.label`, LABEL_MAX), metric: parseSelector(line.metric, `${at}.metric`), ...parseCarry(line.carry, `${at}.carry`) };
  });
  return lines.length === 0 ? undefined : lines;
}

function parseAllocationShared(value: unknown, path: string): AllocationSharedLine[] | undefined {
  if (value === undefined || value === null) return undefined;
  const lines = list(value, path, LAYOUT_ALLOCATION_LINES_MAX).map((line, index): AllocationSharedLine => {
    const at = `${path}[${index}]`;
    if (!isObject(line)) return bad(`${at} must be an object with label, metric and by`);
    only(line, at, ["label", "metric", "by", "carry"]);
    const by = line.by === undefined || line.by === null || line.by === "equal" ? "equal" : parseSelector(line.by, `${at}.by`);
    return { label: text(line.label, `${at}.label`, LABEL_MAX), metric: parseSelector(line.metric, `${at}.metric`), by, ...parseCarry(line.carry, `${at}.carry`) };
  });
  return lines.length === 0 ? undefined : lines;
}

function parseAllocation(value: Record<string, unknown>, path: string): Widget {
  only(value, path, ["type", "title", "direct", "shared", "general", "projects", "rates", "currency"]);
  const direct = parseAllocationLines(value.direct, `${path}.direct`);
  const shared = parseAllocationShared(value.shared, `${path}.shared`);
  const general = parseAllocationLines(value.general, `${path}.general`);
  if (direct === undefined && shared === undefined && general === undefined) return bad(`${path} needs at least one line in direct, shared or general`);
  const projects =
    value.projects === undefined || value.projects === null ? undefined : list(value.projects, `${path}.projects`, LAYOUT_ALLOCATION_PROJECTS_MAX).map((item, index) => text(item, `${path}.projects[${index}]`, TEXT_MAX));
  const rates = parseRates(value.rates, `${path}.rates`);
  const currency = value.currency === undefined || value.currency === null ? undefined : typeof value.currency === "string" && CURRENCY_CODE.test(value.currency) ? value.currency.toUpperCase() : bad(`${path}.currency must be a three letter currency code`);
  return {
    type: "allocation",
    title: text(value.title, `${path}.title`, TITLE_MAX),
    ...(direct === undefined ? {} : { direct }),
    ...(shared === undefined ? {} : { shared }),
    ...(general === undefined ? {} : { general }),
    ...(projects === undefined || projects.length === 0 ? {} : { projects }),
    ...(rates === undefined ? {} : { rates }),
    ...(currency === undefined ? {} : { currency }),
  };
}

function parseWidget(value: unknown, path: string): Widget {
  if (!isObject(value)) return bad(`${path} must be an object with a type`);
  const type = WIDGET_TYPES.find((item) => item === value.type) ?? bad(`${path}.type must be one of: ${WIDGET_TYPES.join(", ")}`);
  if (type === "kpi") {
    only(value, path, ["type", "label", "metric", "note"]);
    const note = optionalText(value.note, `${path}.note`, NOTE_MAX);
    return { type, label: text(value.label, `${path}.label`, LABEL_MAX), metric: parseSelector(value.metric, `${path}.metric`), ...(note === undefined ? {} : { note }) };
  }
  if (type === "table") {
    only(value, path, ["type", "title", "rows"]);
    const title = optionalText(value.title, `${path}.title`, TITLE_MAX);
    const rows = list(value.rows, `${path}.rows`, LAYOUT_ROWS_MAX).map((row, index) => parseRow(row, `${path}.rows[${index}]`));
    return { type, ...(title === undefined ? {} : { title }), rows };
  }
  if (type === "share") {
    only(value, path, ["type", "title", "metric", "by", "top"]);
    const widget: Widget = { type, title: text(value.title, `${path}.title`, TITLE_MAX), metric: parseSelector(value.metric, `${path}.metric`), by: parseShareBy(value.by, `${path}.by`) };
    if (value.top !== undefined && value.top !== null) {
      widget.top = typeof value.top === "number" && Number.isInteger(value.top) && value.top >= 1 && value.top <= SHARE_TOP_MAX ? value.top : bad(`${path}.top must be an integer between 1 and ${SHARE_TOP_MAX}`);
    }
    return widget;
  }
  if (type === "trend") {
    only(value, path, ["type", "title", "metric"]);
    return { type, title: text(value.title, `${path}.title`, TITLE_MAX), metric: parseSelector(value.metric, `${path}.metric`) };
  }
  if (type === "needs") {
    only(value, path, ["type", "title", "scope"]);
    const title = optionalText(value.title, `${path}.title`, TITLE_MAX);
    const scope = value.scope === undefined || value.scope === null ? undefined : value.scope === "all" || value.scope === "project" ? value.scope : bad(`${path}.scope must be "all" or "project"`);
    return { type, ...(title === undefined ? {} : { title }), ...(scope === undefined ? {} : { scope }) };
  }
  if (type === "allocation") return parseAllocation(value, path);
  only(value, path, ["type", "title", "markdown"]);
  const title = optionalText(value.title, `${path}.title`, TITLE_MAX);
  return { type, ...(title === undefined ? {} : { title }), markdown: text(value.markdown, `${path}.markdown`, LAYOUT_MARKDOWN_MAX) };
}

function parseSection(value: unknown, path: string): Section {
  if (!isObject(value)) return bad(`${path} must be an object with title and widgets`);
  only(value, path, ["title", "note", "columns", "widgets"]);
  const section: Section = { title: text(value.title, `${path}.title`, TITLE_MAX), widgets: [] };
  const note = optionalText(value.note, `${path}.note`, NOTE_MAX);
  if (note !== undefined) section.note = note;
  if (value.columns !== undefined && value.columns !== null) {
    section.columns = value.columns === 1 || value.columns === 2 || value.columns === 3 || value.columns === 4 ? value.columns : bad(`${path}.columns must be 1, 2, 3 or 4`);
  }
  section.widgets = list(value.widgets, `${path}.widgets`, LAYOUT_WIDGETS_MAX).map((widget, index) => parseWidget(widget, `${path}.widgets[${index}]`));
  return section;
}

function parsePage(value: unknown, path: string): Page {
  if (!isObject(value)) return bad(`${path} must be an object with id, title and sections`);
  only(value, path, ["id", "title", "projectId", "sections"]);
  const id = typeof value.id === "string" && SLUG_RE.test(value.id) ? value.id : bad(`${path}.id must be 1-40 lowercase letters, digits or hyphens, starting with a letter or digit`);
  const page: Page = { id, title: text(value.title, `${path}.title`, TITLE_MAX), sections: [] };
  if (value.projectId !== undefined) page.projectId = value.projectId === null ? null : text(value.projectId, `${path}.projectId`, TEXT_MAX);
  page.sections = list(value.sections, `${path}.sections`, LAYOUT_SECTIONS_MAX).map((section, index) => parseSection(section, `${path}.sections[${index}]`));
  return page;
}

export function selectorsOf(widget: Widget): { selector: Selector; at: string }[] {
  if (widget.type === "kpi" || widget.type === "share" || widget.type === "trend") return [{ selector: widget.metric, at: "metric" }];
  if (widget.type === "table") return widget.rows.map((row, index) => ({ selector: row.metric, at: `rows[${index}].metric` }));
  if (widget.type === "allocation") {
    return [
      ...(widget.direct ?? []).map((line, index) => ({ selector: line.metric, at: `direct[${index}].metric` })),
      ...(widget.shared ?? []).flatMap((line, index) => [{ selector: line.metric, at: `shared[${index}].metric` }, ...(line.by === "equal" ? [] : [{ selector: line.by, at: `shared[${index}].by` }])]),
      ...(widget.general ?? []).map((line, index) => ({ selector: line.metric, at: `general[${index}].metric` })),
    ];
  }
  return [];
}

function warningsOf(layout: Layout, known: KnownReferences): LayoutWarning[] {
  const warnings: LayoutWarning[] = [];
  layout.pages.forEach((page, pageIndex) => {
    const pagePath = `pages[${pageIndex}]`;
    if (typeof page.projectId === "string" && !known.project(page.projectId)) warnings.push({ path: `${pagePath}.projectId`, reason: `project "${page.projectId}" does not exist; its widgets render no data until it does` });
    page.sections.forEach((section, sectionIndex) =>
      section.widgets.forEach((widget, widgetIndex) => {
        for (const { selector, at } of selectorsOf(widget)) {
          const path = `${pagePath}.sections[${sectionIndex}].widgets[${widgetIndex}].${at}`;
          const state = known.source(selector.sourceId);
          if (state === "missing") warnings.push({ path: `${path}.sourceId`, reason: `source "${selector.sourceId}" does not exist; the widget renders "no data collected"` });
          else if (state === "archived") warnings.push({ path: `${path}.sourceId`, reason: `source "${selector.sourceId}" is archived; the widget renders "no data collected"` });
          else if (!known.metric(selector.sourceId, selector.metric)) warnings.push({ path: `${path}.metric`, reason: `source "${selector.sourceId}" has no collected metric "${selector.metric}" yet; the widget renders "no data collected"` });
          if (typeof selector.projectId === "string" && !known.project(selector.projectId)) warnings.push({ path: `${path}.projectId`, reason: `project "${selector.projectId}" does not exist` });
        }
      }),
    );
  });
  return warnings;
}

export function parseLayout(raw: unknown, known?: KnownReferences): ParsedLayout {
  if (!isObject(raw)) return bad("layout must be an object with version and pages");
  only(raw, "layout", ["version", "pages"]);
  if (raw.version !== LAYOUT_VERSION) bad(`layout.version must be ${LAYOUT_VERSION}`);
  const pages = list(raw.pages, "layout.pages", LAYOUT_PAGES_MAX).map((page, index) => parsePage(page, `pages[${index}]`));
  if (pages.length === 0) bad("layout.pages must have at least one page");
  const seen = new Set<string>();
  pages.forEach((page, index) => {
    if (seen.has(page.id)) bad(`pages[${index}].id "${page.id}" is used by another page`);
    seen.add(page.id);
  });
  const layout: Layout = { version: LAYOUT_VERSION, pages };
  if (JSON.stringify(layout).length > LAYOUT_BYTES_MAX) bad(`layout must be at most ${LAYOUT_BYTES_MAX / 1024} KB`);
  return { layout, warnings: known === undefined ? [] : warningsOf(layout, known) };
}
