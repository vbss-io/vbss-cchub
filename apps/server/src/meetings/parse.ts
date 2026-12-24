import { META_MARK } from "./prompts.js";
import { maskSecrets } from "./secrets.js";
import type { CardConfidence, MeetingPerson, MeetingSummary } from "./types.js";

const MAX_BRIEF = 6000;
const MAX_QUESTION = 300;
const MAX_ANSWER = 1500;
const MAX_TITLE = 140;
const MAX_SOURCES = 5;
const MAX_SOURCE = 200;
const MAX_TERMS = 60;
const MAX_TERM = 60;
const MAX_PREP_CARDS = 8;
const MAX_PEOPLE = 20;
const MAX_NAME = 80;
const MAX_EVIDENCE = 200;
const MAX_ITEMS = 20;
const MAX_ITEM = 400;
const MAX_OVERVIEW = 3000;
const MAX_OPEN = 64;

export const STRUCTURED = /^\s*(?:\{|```|\[\s*\{|API Error\b)/i;

type Json = Record<string, unknown>;

export interface CardDraft {
  question: string;
  answer: string;
  confidence: CardConfidence;
  sources: string[];
}

export interface PrepResult {
  brief: string;
  glossary: string[];
  cards: CardDraft[];
}

export interface AnswerResult {
  answer: string;
  confidence: CardConfidence;
  sources: string[];
}

export interface LiveResult extends AnswerResult {
  project: boolean;
  topic: string;
  skip: boolean;
}

export interface Correction {
  number: number;
  answer: string;
}

export interface CheckResult {
  verdict: "confirmed" | "updated" | "unsettled";
  answer: string;
  sources: string[];
  prepared: Correction[];
}

export type SummaryDraft = Omit<MeetingSummary, "updatedAt">;

const clean = (value: unknown, max: number): string => (typeof value === "string" ? maskSecrets(value.trim()).slice(0, max) : "");

const cleanAnswer = (value: unknown): string => {
  const answer = clean(value, MAX_ANSWER);
  return STRUCTURED.test(answer) ? "" : answer;
};

const cleanList = (value: unknown, items: number, max: number): string[] =>
  Array.isArray(value)
    ? value
        .map((item) => clean(item, max))
        .filter((item) => item !== "")
        .slice(0, items)
    : [];

function closingBrace(text: string, open: number): number {
  let depth = 0;
  let quoted = false;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === "\\") index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function jsonObjects(text: string): Json[] {
  const found: Json[] = [];
  let unmatched = 0;
  for (let open = text.indexOf("{"); open >= 0 && unmatched < MAX_OPEN; ) {
    const close = closingBrace(text, open);
    let next = open + 1;
    if (close >= 0) {
      try {
        const value: unknown = JSON.parse(text.slice(open, close + 1));
        if (value && typeof value === "object") {
          found.push(value as Json);
          next = close + 1;
        }
      } catch {
        unmatched += 1;
      }
    } else unmatched += 1;
    open = text.indexOf("{", next);
  }
  return found;
}

function cardOf(value: unknown): CardDraft | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Json;
  const question = clean(item.question, MAX_QUESTION);
  const answer = cleanAnswer(item.answer);
  if (question === "" || answer === "") return null;
  return { question, answer, confidence: item.confidence === "known" ? "known" : "check", sources: cleanList(item.sources, MAX_SOURCES, MAX_SOURCE) };
}

const cardsOf = (values: readonly unknown[], max: number): CardDraft[] =>
  values
    .map(cardOf)
    .filter((card): card is CardDraft => card !== null)
    .slice(0, max);

export function parseGate(text: string): string | null {
  for (const value of jsonObjects(text)) {
    const question = clean(value.question, MAX_QUESTION);
    if (question !== "") return question;
  }
  return null;
}

const MARKER = new RegExp(
  String.raw`${META_MARK}[ \t]*meta(?:data)?\b|~[ \t]*meta(?=[\s~*:]*(?:\{|$))|\bmeta\s*\{\s*"(?:confidence|project|sources|topic|skip)"`,
  "i",
);
const TAIL_OBJECT = /\{\s*"(?:confidence|project|sources|topic|skip)"\s*:/g;
const OBJECT_END = /^[\s\x60~*_.)\]>-]*$/;
const MAX_TAIL_OBJECTS = 8;
const GLUED = /(?<=^|\s)[\\~<([*_\x60-]+$/;
const TAG_WORD = /(?:(?<=^|\s)[\\~<([*_\x60-]+|(?<=^|\n|[.!?][ \t]))meta\w*[\\~*:_\])>\x60]*$/i;
const BULLET_LINE = /(?<=^|\n)[ \t]*[-*>]+[ \t]*$/;
const LOOSE_TILDES = /(?<=^|\s)[\\~]{2,}$/;
const OPEN_FENCE = /\x60{3}\w*$/;
const HELD = /(?<=^|\s)(?:[\\<([*_\x60-]*~[\\~]*[ \t]*(?:m|me|met|meta\w*)?|[\\<([*_\x60-]*meta\w*|\\+)[\\~*:_\])>\x60]*\s*$/i;
const HELD_BULLET = /(?<=^|\n)[ \t]*[-*>]+\s*$/;

function closedFences(body: string): string {
  const fences = body.match(/\x60{3}/g)?.length ?? 0;
  return fences % 2 === 1 ? body.replace(OPEN_FENCE, "").trimEnd() : body;
}

function trailingMeta(text: string): number {
  for (const match of [...text.matchAll(TAIL_OBJECT)].slice(-MAX_TAIL_OBJECTS)) {
    const close = closingBrace(text, match.index);
    if (close < 0) return match.index;
    if (OBJECT_END.test(text.slice(close + 1)) && jsonObjects(text.slice(match.index, close + 1)).some((value) => "confidence" in value || "skip" in value)) return match.index;
  }
  return -1;
}

function unwrapped(prefix: string, bare: boolean): string {
  const unmarked = bare ? prefix.trimEnd().replace(TAG_WORD, "") : prefix.replace(GLUED, "");
  return closedFences(unmarked.replace(BULLET_LINE, "").trimEnd().replace(LOOSE_TILDES, "").trimEnd());
}

function afterObject(meta: string): string {
  const open = meta.indexOf("{");
  const close = open < 0 ? -1 : closingBrace(meta, open);
  return close < 0 ? "" : meta.slice(close + 1).replace(/^[\s\x60~*]+/, "");
}

function bodyAndMeta(text: string): { body: string; meta: string } {
  const marked = text.search(MARKER);
  const at = marked >= 0 ? marked : trailingMeta(text);
  if (at < 0) return { body: text, meta: "" };
  const meta = text.slice(at);
  return { body: unwrapped(text.slice(0, at), marked < 0) || afterObject(meta), meta };
}

function unfinishedTail(text: string): string {
  const open = text.lastIndexOf("{");
  const json = open >= 0 && /^\{\s*(?:"(?:c|p|s|t|$)|$)/.test(text.slice(open)) && !text.slice(open).includes("}");
  return closedFences((json ? text.slice(0, open) : text).replace(HELD, "").replace(HELD_BULLET, "").trimEnd());
}

export function splitAnswer(text: string): LiveResult {
  const { body, meta } = bodyAndMeta(text);
  const value = jsonObjects(meta)[0] ?? {};
  return {
    answer: clean(body, MAX_ANSWER),
    confidence: value.confidence === "known" ? "known" : "check",
    project: value.project !== false,
    sources: cleanList(value.sources, MAX_SOURCES, MAX_SOURCE),
    topic: clean(value.topic, MAX_TITLE).replace(/\s+/g, " "),
    skip: value.skip === true && (body.trim() === "" || value.project !== true),
  };
}

export function streamedAnswer(partial: string): string {
  const complete = partial.slice(0, Math.max(partial.lastIndexOf(" "), partial.lastIndexOf("\n")) + 1);
  const shown = clean(unfinishedTail(bodyAndMeta(complete).body), MAX_ANSWER);
  return STRUCTURED.test(shown) ? "" : shown;
}

function correctionsOf(value: unknown): Correction[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const entry = (item && typeof item === "object" ? item : {}) as Json;
      return { number: Number(entry.number), answer: cleanAnswer(entry.answer) };
    })
    .filter((entry) => Number.isInteger(entry.number) && entry.answer !== "")
    .slice(0, MAX_PREP_CARDS);
}

export function parseCheck(text: string): CheckResult | null {
  for (const value of jsonObjects(text)) {
    const { verdict } = value;
    if (verdict !== "confirmed" && verdict !== "updated" && verdict !== "unsettled") continue;
    return { verdict, answer: cleanAnswer(value.answer), sources: cleanList(value.sources, MAX_SOURCES, MAX_SOURCE), prepared: correctionsOf(value.prepared) };
  }
  return null;
}

export function parsePrep(text: string): PrepResult | null {
  const value = jsonObjects(text).find((item) => typeof item.brief === "string");
  if (!value) return null;
  return {
    brief: clean(value.brief, MAX_BRIEF),
    glossary: cleanList(value.glossary, MAX_TERMS, MAX_TERM),
    cards: cardsOf(Array.isArray(value.cards) ? value.cards : [], MAX_PREP_CARDS),
  };
}

export function parseAnswer(text: string): AnswerResult | null {
  for (const value of jsonObjects(text)) {
    const answer = cleanAnswer(value.answer);
    if (answer !== "") return { answer, confidence: value.confidence === "known" ? "known" : "check", sources: cleanList(value.sources, MAX_SOURCES, MAX_SOURCE) };
  }
  return null;
}

const PATH_LIKE = /^(?:[a-z]:)?[^:*?"<>|\n]*(?:[\\/]|\.[a-z0-9]{1,8}$)/i;

const slashed = (path: string): string => path.replace(/\\/g, "/").toLowerCase();

export const pathsOnly = (sources: readonly string[]): string[] => sources.filter((source) => PATH_LIKE.test(source));

export function knownSources(sources: readonly string[], brief: string, listed: ReadonlySet<string>): string[] {
  const known = [...listed].map(slashed);
  return sources.filter((source) => {
    if (!PATH_LIKE.test(source)) return false;
    const wanted = slashed(source);
    return brief.includes(source) || known.some((path) => path === wanted || (/\.[a-z0-9]{1,8}$/.test(wanted) && path.endsWith(`/${wanted}`)));
  });
}

function peopleOf(value: unknown): MeetingPerson[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const person = (item && typeof item === "object" ? item : {}) as Json;
      return { name: clean(person.name, MAX_NAME), role: clean(person.role, MAX_NAME), evidence: clean(person.evidence, MAX_EVIDENCE) };
    })
    .filter((person) => person.name !== "")
    .slice(0, MAX_PEOPLE);
}

export function mergePeople(previous: readonly MeetingPerson[], next: readonly MeetingPerson[]): MeetingPerson[] {
  const byName = new Map(previous.map((person) => [person.name.toLowerCase(), person]));
  for (const person of next) {
    const known = byName.get(person.name.toLowerCase());
    byName.set(person.name.toLowerCase(), { name: person.name, role: person.role || (known?.role ?? ""), evidence: person.evidence || (known?.evidence ?? "") });
  }
  return [...byName.values()].slice(0, MAX_PEOPLE);
}

export function parseSummary(text: string): SummaryDraft | null {
  const value = jsonObjects(text).find((item) => typeof item.overview === "string");
  if (!value) return null;
  return {
    overview: clean(value.overview, MAX_OVERVIEW),
    decisions: cleanList(value.decisions, MAX_ITEMS, MAX_ITEM),
    actions: cleanList(value.actions, MAX_ITEMS, MAX_ITEM),
    openQuestions: cleanList(value.openQuestions, MAX_ITEMS, MAX_ITEM),
    people: peopleOf(value.people),
  };
}
