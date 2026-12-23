import { maskSecrets } from "./secrets.js";
import type { CardConfidence, MeetingSummary } from "./types.js";

const MAX_BRIEF = 6000;
const MAX_QUESTION = 300;
const MAX_ANSWER = 1500;
const MAX_SOURCES = 5;
const MAX_SOURCE = 200;
const MAX_TERMS = 60;
const MAX_TERM = 60;
const MAX_PREP_CARDS = 8;
const MAX_QUICK_CARDS = 3;
const MAX_ITEMS = 20;
const MAX_ITEM = 400;
const MAX_OVERVIEW = 3000;
const MAX_OPEN = 64;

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

export type ReviewVerdict = { question: number; sameAs: number } | { question: number; sameAs: null; result: AnswerResult };

export type SummaryDraft = Omit<MeetingSummary, "updatedAt">;

const clean = (value: unknown, max: number): string => (typeof value === "string" ? maskSecrets(value.trim()).slice(0, max) : "");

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
  const answer = clean(item.answer, MAX_ANSWER);
  if (question === "" || answer === "") return null;
  return { question, answer, confidence: item.confidence === "known" ? "known" : "check", sources: cleanList(item.sources, MAX_SOURCES, MAX_SOURCE) };
}

const cardsOf = (values: readonly unknown[], max: number): CardDraft[] =>
  values
    .map(cardOf)
    .filter((card): card is CardDraft => card !== null)
    .slice(0, max);

export const parseQuickCards = (text: string): CardDraft[] => cardsOf(jsonObjects(text), MAX_QUICK_CARDS);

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
    const answer = clean(value.answer, MAX_ANSWER);
    if (answer !== "") return { answer, confidence: value.confidence === "known" ? "known" : "check", sources: cleanList(value.sources, MAX_SOURCES, MAX_SOURCE) };
  }
  return null;
}

const PATH_LIKE = /^(?:[a-z]:)?[^:*?"<>|\n]*(?:[\\/]|\.[a-z0-9]{1,8}$)/i;

export const knownSources = (sources: readonly string[], brief: string, listed: ReadonlySet<string>): string[] =>
  sources.filter((source) => PATH_LIKE.test(source) && (listed.has(source) || brief.includes(source)));

export function parseReview(text: string): ReviewVerdict[] {
  return jsonObjects(text).flatMap((value): ReviewVerdict[] => {
    const question = Number(value.q);
    if (!Number.isInteger(question)) return [];
    const sameAs = Number(value.sameAs);
    if (Number.isInteger(sameAs)) return [{ question, sameAs }];
    const result = parseAnswer(JSON.stringify(value));
    return result ? [{ question, sameAs: null, result }] : [];
  });
}

export function parseSummary(text: string): SummaryDraft | null {
  const value = jsonObjects(text).find((item) => typeof item.overview === "string");
  if (!value) return null;
  return {
    overview: clean(value.overview, MAX_OVERVIEW),
    decisions: cleanList(value.decisions, MAX_ITEMS, MAX_ITEM),
    actions: cleanList(value.actions, MAX_ITEMS, MAX_ITEM),
    openQuestions: cleanList(value.openQuestions, MAX_ITEMS, MAX_ITEM),
  };
}
