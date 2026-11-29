type Json = Record<string, unknown>;

export const OPS_OUTPUT_CAP = 45_000;

const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const SHRINK_LEVELS = [
  { text: 2_000, list: 200 },
  { text: 500, list: 60 },
  { text: 150, list: 20 },
  { text: 60, list: 5 },
];

type Level = (typeof SHRINK_LEVELS)[number];

function shrinkValue(value: unknown, level: Level): unknown {
  if (typeof value === "string") return value.length > level.text ? `${value.slice(0, level.text)}...[truncated ${value.length - level.text} characters]` : value;
  if (Array.isArray(value)) {
    const kept = value.slice(0, level.list).map((item) => shrinkValue(item, level));
    return value.length > level.list ? [...kept, `...[${value.length - level.list} more items truncated]`] : kept;
  }
  if (isJson(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shrinkValue(item, level)]));
  return value;
}

const SHORTENED = "Long fields and lists were shortened (marked ...[truncated]) to fit one tool answer; ask for a narrower item or page to see the rest.";

const compact = (value: unknown): string => JSON.stringify(value);

export function fitJson(value: unknown, cap: number = OPS_OUTPUT_CAP): unknown {
  if (compact(value).length <= cap) return value;
  for (const level of SHRINK_LEVELS) {
    const shrunk = shrinkValue(value, level);
    const marked = isJson(shrunk) ? { ...shrunk, truncated: [...(Array.isArray(shrunk.truncated) ? shrunk.truncated : []), { what: "long fields", fetch: SHORTENED }] } : { items: shrunk, truncated: [{ what: "long fields", fetch: SHORTENED }] };
    if (compact(marked).length <= cap) return marked;
  }
  return { truncated: [{ what: "the whole answer", fetch: "it was too large to return even when shortened; ask for one item or a narrower filter" }] };
}

export function emitOps(value: unknown, cap: number = OPS_OUTPUT_CAP): string {
  if (typeof value === "string") return value;
  return compact(fitJson(value, cap));
}

const PART_KEYS = ["facts", "gaps", "hypotheses", "recommendations", "decisions", "sourcesUsed"] as const;

interface Part {
  key: (typeof PART_KEYS)[number];
  item: unknown;
}

const PART_TEXT_CUT = 2_000;
const PARTS_SHARE = 0.5;

const cutPart = (item: unknown): unknown => shrinkValue(item, { text: PART_TEXT_CUT, list: 50 });

export interface ReportPaging {
  cursor: number;
  partsCursor: number;
}

export function pageReport(report: unknown, paging: ReportPaging, cap: number = OPS_OUTPUT_CAP): unknown {
  if (!isJson(report) || typeof report.body !== "string") return report;
  const { body, structured, ...rest } = report;
  const record = isJson(structured) ? structured : null;
  const parts: Part[] = record === null ? [] : PART_KEYS.flatMap((key) => (Array.isArray(record[key]) ? (record[key] as unknown[]).map((item) => ({ key, item: cutPart(item) })) : []));
  const firstCall = paging.cursor === 0 && paging.partsCursor === 0;
  const bodyOnly = paging.cursor > 0 && paging.partsCursor === 0;
  const partsOnly = paging.partsCursor > 0;
  if (paging.cursor > body.length) throw new Error("cursor must be the nextCursor value of a previous call");
  if (paging.partsCursor > parts.length) throw new Error("partsCursor must be the partsNextCursor value of a previous call");
  const head: Json = partsOnly || bodyOnly ? { id: rest.id, title: rest.title, agentId: rest.agentId } : { ...rest };
  const summary = record !== null && typeof record.summary === "string" && !bodyOnly ? { summary: record.summary.length > PART_TEXT_CUT ? `${record.summary.slice(0, PART_TEXT_CUT)}...[truncated]` : record.summary } : {};
  const build = (shownParts: number, bodyLength: number): Json => {
    const taken = bodyOnly ? [] : parts.slice(paging.partsCursor, paging.partsCursor + shownParts);
    const grouped: Json = {};
    for (const part of taken) grouped[part.key] = [...((grouped[part.key] as unknown[] | undefined) ?? []), part.item];
    const partsEnd = paging.partsCursor + taken.length;
    const bodyEnd = partsOnly ? 0 : Math.min(paging.cursor + bodyLength, body.length);
    const notes: string[] = [];
    if (!bodyOnly && partsEnd < parts.length) notes.push(`${parts.length - partsEnd} of ${parts.length} structured items (facts, gaps, hypotheses, recommendations, decisions, sources) are not in this answer: call ops_get again with partsCursor "${partsEnd}".`);
    if (!partsOnly && bodyEnd < body.length) notes.push(`The body is longer than one answer: ${bodyEnd} of ${body.length} characters shown: call ops_get again with cursor "${bodyEnd}" for the next part.`);
    if (partsOnly) notes.push(`The body is not repeated here; ${body.length} characters, read it with cursor.`);
    return {
      ...head,
      ...summary,
      ...(record !== null && !bodyOnly ? { structured: grouped } : {}),
      ...(!bodyOnly ? { partsTotal: parts.length, partsNextCursor: partsEnd < parts.length ? String(partsEnd) : null } : {}),
      bodyChars: body.length,
      body: partsOnly ? "" : body.slice(paging.cursor, bodyEnd),
      nextCursor: !partsOnly && bodyEnd < body.length ? String(bodyEnd) : null,
      ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    };
  };
  const fits = (answer: Json): boolean => compact(answer).length <= cap;
  let shownParts = parts.length - paging.partsCursor;
  let bodyLength = body.length;
  const partsBudget = Math.floor(cap * (firstCall && body.length > 0 ? PARTS_SHARE : 1));
  while (shownParts > 0 && compact(build(shownParts, 0)).length > partsBudget) shownParts -= 1;
  if (shownParts === 0 && parts.length - paging.partsCursor > 0 && !bodyOnly) {
    const alone = build(1, 0);
    if (!fits(alone)) throw new Error("a single structured item of this report is too large to return; read the report in the Hub app");
    shownParts = 1;
  }
  const base = compact(build(shownParts, 0)).length;
  bodyLength = Math.max(Math.min(body.length - paging.cursor, cap - base - 500), 0);
  let answer = build(shownParts, bodyLength);
  while (!fits(answer) && bodyLength > 0) {
    bodyLength = Math.max(Math.floor(bodyLength * 0.9) - 50, 0);
    answer = build(shownParts, bodyLength);
  }
  while (!fits(answer) && shownParts > 1) {
    shownParts -= 1;
    answer = build(shownParts, bodyLength);
  }
  return answer;
}

export function fitItems<T>(items: readonly T[], budget: number): { kept: T[]; next: number | null } {
  const kept: T[] = [];
  let used = 0;
  for (const item of items) {
    const size = compact(item).length + 1;
    if (kept.length > 0 && used + size > budget) break;
    kept.push(item);
    used += size;
  }
  return { kept, next: kept.length < items.length ? kept.length : null };
}
