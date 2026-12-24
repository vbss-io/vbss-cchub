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

export const FINDER_LIMITS: FinderLimits = { statFiles: 6000, readFiles: 400, readBytes: 32_768, excerptChars: 4000, totalChars: 45_000, extraPaths: 60 };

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
const MARKUP_BYTES = 256_000;
const MAX_HITS_PER_TERM = 200;
const HIT_WORTH = 0.05;
const NAMED_SCORE = 12;
const STALE_FACTOR = 0.35;
const MARKUP = /\.html?$/i;
const YAML = /\.ya?ml$/i;
const NAMES_ONLY = /\.drawio$/i;
const STALE_FOLDER = /^(?:archive|archived|arquivo|arquivados?|old|antigos?|backup|deprecated|obsolete)$/i;
const BUILD_FOLDER = /(?:^|\/)(?:coverage|dist|build|out|vendor|playwright-report|test-results)\//i;
const LOCK_FILE = /(?:^|[-.])lock\.(?:ya?ml|json)$|\.min\./i;
const KUBE_SECRET = /^[ \t]*kind:[ \t]*["']?(?:Secret|SealedSecret)\b/m;
const MENTIONED = /[\w.-]+\.(?:md|mdx|markdown|txt|rst|adoc|html?|ya?ml|tf|drawio)\b/gi;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export interface DocQuery {
  title: string;
  focus: string;
  history: readonly { title: string; lines: readonly string[] }[];
}

export interface DocExcerpt {
  path: string;
  text: string;
  changedAt?: number;
}

export interface DocMaterial {
  excerpts: DocExcerpt[];
  paths: string[];
}

export const NO_DOCS: DocMaterial = { excerpts: [], paths: [] };

interface Candidate {
  path: string;
  file: string;
  stale: boolean;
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

export const markupText = (markup: string): string =>
  maskSecrets(markup)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<\/?(?:p|div|h[1-6]|li|tr|br|section|article|table|ul|ol|text|title)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*(?:>|$)/g, " ")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => ENTITIES[name] ?? " ")
    .replace(/&#(\d{1,6});/g, (_, code: string) => String.fromCodePoint(Math.min(Number(code), 0x10ffff)))
    .replace(/[ \t\r]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();

const plain = (text: string): string => text.toLowerCase().replace(/[\u00c0-\u017f]/g, (char) => char.normalize("NFD")[0] ?? char);

function bestStart(text: string, terms: Map<string, number>, span: number): number {
  const lower = plain(text);
  const hits: { at: number; term: string; weight: number }[] = [];
  for (const [term, weight] of terms) {
    let found = 0;
    for (let at = lower.indexOf(term); at >= 0 && found < MAX_HITS_PER_TERM; at = lower.indexOf(term, at + term.length)) {
      hits.push({ at, term, weight });
      found += 1;
    }
  }
  hits.sort((a, b) => a.at - b.at);
  const inside = new Map<string, number>();
  let score = 0;
  let best = 0;
  let start = 0;
  let last = 0;
  for (let first = 0; first < hits.length; first += 1) {
    const from = hits[first];
    if (!from) break;
    for (let hit = hits[last]; hit && hit.at < from.at + span; hit = hits[last]) {
      const seen = inside.get(hit.term) ?? 0;
      score += seen === 0 ? hit.weight : hit.weight * HIT_WORTH;
      inside.set(hit.term, seen + 1);
      last += 1;
    }
    if (score > best) {
      best = score;
      start = from.at;
    }
    const left = (inside.get(from.term) ?? 1) - 1;
    score -= left === 0 ? from.weight : from.weight * HIT_WORTH;
    inside.set(from.term, left);
  }
  return start;
}

function excerptOf(text: string, terms: Map<string, number>, max: number): string {
  const clean = maskSecrets(text).trim();
  if (clean.length <= max) return clean;
  const lead = Math.min(LEAD_CHARS, Math.floor(max / 4));
  const found = bestStart(clean, terms, max - lead);
  const from = Math.max(0, Math.min(found - lead, clean.length - max));
  return clean.slice(from, from + max);
}

async function contentOf(path: string, bytes: number): Promise<string> {
  if (NAMES_ONLY.test(path)) return "";
  if (MARKUP.test(path)) return markupText(await head(path, Math.max(bytes, MARKUP_BYTES)));
  const text = await head(path, bytes);
  return YAML.test(path) && KUBE_SECRET.test(text) ? "" : text;
}

function candidatesOf(scan: TreeScan, hidden: (path: string) => boolean): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const root of scan.roots) {
    for (const relative of root.docs) {
      const path = join(root.path, relative);
      if (found.has(path) || hidden(path) || BUILD_FOLDER.test(relative) || LOCK_FILE.test(relative)) continue;
      const parts = relative.split("/");
      const file = parts.pop() ?? "";
      const name = new Set(tokensOf(file.replace(/\.[^.]+$/, "")));
      const stale = parts.some((part) => STALE_FOLDER.test(part));
      found.set(path, { path, file: file.toLowerCase(), stale, name, folders: new Set(tokensOf(parts.join(" "))), pathScore: 0, score: 0, changedAt: 0, text: "" });
    }
  }
  return [...found.values()];
}

export async function findDocs(scan: TreeScan, query: DocQuery, hidden: (path: string) => boolean, limits: FinderLimits = FINDER_LIMITS): Promise<DocMaterial> {
  const terms = searchTerms(query);
  const all = candidatesOf(scan, hidden);
  const weights = rarityOf(all, terms);
  const spoken = [query.title, query.focus, ...query.history.flatMap((session) => session.lines)].join("\n");
  const named = new Set([...spoken.matchAll(MENTIONED)].map((match) => match[0].toLowerCase()));
  const worth = (candidate: Candidate, score: number): number => (candidate.stale ? score * STALE_FACTOR : score);
  for (const candidate of all) candidate.pathScore = worth(candidate, pathScore(candidate, weights) + (named.has(candidate.file) ? NAMED_SCORE : 0));
  const dated = all.sort((a, b) => b.pathScore - a.pathScore).slice(0, limits.statFiles);
  await inBatches(dated, async (candidate) => {
    candidate.changedAt = await stat(candidate.path).then((info) => info.mtimeMs, () => 0);
  });
  const read = dated.sort((a, b) => b.pathScore - a.pathScore || b.changedAt - a.changedAt).slice(0, limits.readFiles);
  await inBatches(read, async (candidate) => {
    candidate.text = await contentOf(candidate.path, limits.readBytes).catch(() => "");
    candidate.score = candidate.pathScore + worth(candidate, textScore(candidate.text, weights));
  });
  const ranked = read.sort((a, b) => b.score - a.score || b.changedAt - a.changedAt);
  const excerpts: DocExcerpt[] = [];
  let left = limits.totalChars;
  for (const candidate of ranked) {
    if (left < MIN_EXCERPT) break;
    const text = excerptOf(candidate.text, terms, Math.min(left, limits.excerptChars));
    if (text === "") continue;
    excerpts.push({ path: candidate.path, text, changedAt: candidate.changedAt });
    left -= text.length;
  }
  const shown = new Set(excerpts.map((excerpt) => excerpt.path));
  return { excerpts, paths: ranked.filter((candidate) => !shown.has(candidate.path)).slice(0, limits.extraPaths).map((candidate) => candidate.path) };
}
