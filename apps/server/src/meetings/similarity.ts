import type { MeetingSegment } from "./types.js";

const STOPWORDS = new Set(
  "a an and are as at be been by can could did do does for from had has have how i if in is it its of on or our should so that the their them then there these they this to was we were what when where which who why will with would you your o os as um uma uns umas de do da dos das em no na nos nas por para com sem que qual quais quando onde como porque e ou se ja vai vamos voce voces a gente nosso nossa essa esse isso esta este tem ter foi ser sao pra pro".split(
    " ",
  ),
);

const QUESTION_JACCARD = 0.75;
const QUESTION_DICE = 0.9;
const ECHO_DICE = 0.75;
const ECHO_CONTAINMENT = 0.75;
const ECHO_MIN_TOKENS = 3;

export const normalizeText = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const bigrams = (text: string): Map<string, number> => {
  const out = new Map<string, number>();
  for (let index = 0; index < text.length - 1; index += 1) {
    const pair = text.slice(index, index + 2);
    out.set(pair, (out.get(pair) ?? 0) + 1);
  }
  return out;
};

export function dice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const left = bigrams(a);
  let shared = 0;
  for (const [pair, count] of bigrams(b)) shared += Math.min(count, left.get(pair) ?? 0);
  return (2 * shared) / (a.length - 1 + (b.length - 1));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export const contentTokens = (normalized: string): Set<string> => new Set(normalized.split(" ").filter((token) => token !== "" && !STOPWORDS.has(token)));

export function sameQuestion(a: string, b: string): boolean {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (left === "" || right === "") return false;
  return left === right || jaccard(contentTokens(left), contentTokens(right)) >= QUESTION_JACCARD || dice(left, right) >= QUESTION_DICE;
}

export function isEcho(mine: MeetingSegment, others: MeetingSegment, slackMs: number): boolean {
  if (mine.startMs >= others.endMs + slackMs || others.startMs >= mine.endMs + slackMs) return false;
  const left = normalizeText(mine.text);
  const right = normalizeText(others.text);
  if (left === "") return false;
  if (left === right || dice(left, right) >= ECHO_DICE) return true;
  const tokens = left.split(" ");
  if (tokens.length < ECHO_MIN_TOKENS) return false;
  const heard = new Set(right.split(" "));
  return tokens.filter((token) => heard.has(token)).length / tokens.length >= ECHO_CONTAINMENT;
}
