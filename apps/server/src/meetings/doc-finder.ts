import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { maskSecrets } from "./secrets.js";
import type { TreeScan } from "./lane-guard.js";
import { contentTokens, normalizeText } from "./similarity.js";

export interface FinderLimits {
  statFiles: number;
  readFiles: number;
  readBytes: number;
  excerptChars: number;
  totalChars: number;
  extraPaths: number;
}

export const FINDER_LIMITS: FinderLimits = { statFiles: 6000, readFiles: 300, readBytes: 32_768, excerptChars: 4000, totalChars: 24_000, extraPaths: 60 };

const STRONG = 3;
const WEAK = 1;
const MAX_WEAK_TERMS = 30;
const MIN_TERM = 3;
const MIN_PART = 2;
const NAME_FACTOR = 2;
const REPEAT_CAP = 4;
const REPEAT_WORTH = 0.25;
const LEAD_CHARS = 500;
const MIN_EXCERPT = 200;
const PARALLEL_FILES = 64;

export interface DocQuery {
  title: string;
  focus: string;
  history: readonly { title: string; lines: readonly string[] }[];
}

export interface DocExcerpt {
  path: string;
  text: string;
}

export interface DocMaterial {
  excerpts: DocExcerpt[];
  paths: string[];
}

export const NO_DOCS: DocMaterial = { excerpts: [], paths: [] };

interface Candidate {
  path: string;
  name: Set<string>;
  folders: Set<string>;
  pathScore: number;
  score: number;
  changedAt: number;
  text: string;
}

const tokensOf = (text: string): string[] => [...contentTokens(normalizeText(text))].filter((token) => token.length >= MIN_TERM);

const joinedPairs = (phrase: string): string[] => {
  const words = normalizeText(phrase).split(" ");
  return words.slice(1).flatMap((word, index) => {
    const previous = words[index] ?? "";
    return previous.length >= MIN_PART && word.length >= MIN_PART ? [`${previous}${word}`] : [];
  });
};

function rarityOf(candidates: readonly Candidate[], terms: Map<string, number>): Map<string, number> {
  const weights = new Map<string, number>();
  for (const [term, weight] of terms) {
    const seen = candidates.filter((candidate) => candidate.name.has(term) || candidate.folders.has(term)).length;
    weights.set(term, (weight * Math.log(1 + candidates.length / (1 + seen))) / Math.log(2 + candidates.length));
  }
  return weights;
}

export function searchTerms(query: DocQuery): Map<string, number> {
  const terms = new Map<string, number>();
  for (const phrase of [query.title, query.focus]) {
    for (const term of [...tokensOf(phrase), ...joinedPairs(phrase)]) terms.set(term, STRONG);
  }
  const counts = new Map<string, number>();
  for (const session of query.history) {
    for (const line of [session.title, ...session.lines]) for (const term of tokensOf(line.replace(/^(user|assistant):/, ""))) counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  const frequent = [...counts].sort((a, b) => b[1] - a[1]).filter(([term]) => !terms.has(term));
  for (const [term] of frequent.slice(0, MAX_WEAK_TERMS)) terms.set(term, WEAK);
  return terms;
}

function pathScore(candidate: Candidate, terms: Map<string, number>): number {
  let score = 0;
  for (const [term, weight] of terms) {
    if (candidate.name.has(term)) score += weight * NAME_FACTOR;
    else if (candidate.folders.has(term)) score += weight;
  }
  return score;
}

function textScore(text: string, terms: Map<string, number>): number {
  const counts = new Map<string, number>();
  for (const token of normalizeText(text).split(" ")) if (terms.has(token)) counts.set(token, (counts.get(token) ?? 0) + 1);
  let score = 0;
  for (const [term, count] of counts) score += (terms.get(term) ?? 0) * (1 + Math.min(count - 1, REPEAT_CAP) * REPEAT_WORTH);
  return score;
}

async function inBatches<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  for (let start = 0; start < items.length; start += PARALLEL_FILES) await Promise.all(items.slice(start, start + PARALLEL_FILES).map(work));
}

async function head(path: string, bytes: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await file.read(buffer, 0, bytes, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

function excerptOf(text: string, terms: Map<string, number>, max: number): string {
  const clean = maskSecrets(text).trim();
  if (clean.length <= max) return clean;
  const lower = clean.toLowerCase();
  const found = [...terms].filter(([, weight]) => weight === STRONG).map(([term]) => lower.indexOf(term)).filter((index) => index >= 0);
  const first = found.length > 0 ? Math.min(...found) : 0;
  const from = first + LEAD_CHARS < max ? 0 : first - LEAD_CHARS;
  return clean.slice(from, from + max);
}

function candidatesOf(scan: TreeScan, hidden: (path: string) => boolean): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const root of scan.roots) {
    for (const relative of root.docs) {
      const path = join(root.path, relative);
      if (found.has(path) || hidden(path)) continue;
      const parts = relative.split("/");
      const name = new Set(tokensOf((parts.pop() ?? "").replace(/\.[^.]+$/, "")));
      found.set(path, { path, name, folders: new Set(tokensOf(parts.join(" "))), pathScore: 0, score: 0, changedAt: 0, text: "" });
    }
  }
  return [...found.values()];
}

export async function findDocs(scan: TreeScan, query: DocQuery, hidden: (path: string) => boolean, limits: FinderLimits = FINDER_LIMITS): Promise<DocMaterial> {
  const terms = searchTerms(query);
  const all = candidatesOf(scan, hidden);
  const weights = rarityOf(all, terms);
  for (const candidate of all) candidate.pathScore = pathScore(candidate, weights);
  const dated = all.sort((a, b) => b.pathScore - a.pathScore).slice(0, limits.statFiles);
  await inBatches(dated, async (candidate) => {
    candidate.changedAt = await stat(candidate.path).then((info) => info.mtimeMs, () => 0);
  });
  const read = dated.sort((a, b) => b.pathScore - a.pathScore || b.changedAt - a.changedAt).slice(0, limits.readFiles);
  await inBatches(read, async (candidate) => {
    candidate.text = await head(candidate.path, limits.readBytes).catch(() => "");
    candidate.score = candidate.pathScore + textScore(candidate.text, weights);
  });
  const ranked = read.sort((a, b) => b.score - a.score || b.changedAt - a.changedAt);
  const excerpts: DocExcerpt[] = [];
  let left = limits.totalChars;
  let taken = 0;
  for (const candidate of ranked) {
    if (left < MIN_EXCERPT) break;
    taken += 1;
    const text = excerptOf(candidate.text, terms, Math.min(left, limits.excerptChars));
    if (text === "") continue;
    excerpts.push({ path: candidate.path, text });
    left -= text.length;
  }
  return { excerpts, paths: ranked.slice(taken, taken + limits.extraPaths).map((candidate) => candidate.path) };
}
