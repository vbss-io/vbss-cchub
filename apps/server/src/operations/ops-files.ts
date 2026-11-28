import { lstatSync, realpathSync, statSync } from "node:fs";
import { opendir, readFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { BadRequestError, NotFoundError } from "../delegation-launch.js";

export const LIST_ENTRIES_MAX = 400;
export const SEARCH_MATCHES_MAX = 100;
export const LIST_WALK_MAX = 5000;
export const SEARCH_WALK_MAX = 1000;
export const FILE_SIZE_MAX = 1_000_000;
export const LINE_CHARS_MAX = 200;
export const SCAN_FILES_MAX = 20_000;
export const DEPTH_DEFAULT = 2;
export const DEPTH_MAX = 4;
export const QUERY_MAX = 200;
export const GLOB_MAX = 100;
export const YIELD_EVERY = 200;
export const TIME_BUDGET_MS = 5000;
export const GLOB_WILDCARDS_MAX = 8;
const BINARY_PROBE = 8000;
const WINDOWS = process.platform === "win32";
const FOLDING = WINDOWS || process.platform === "darwin";
const LISTING_PROBE = "\u0000";
const GLOB_CHARS = /[*?[\]{}]/;
const UNSUPPORTED_FORM = /[$%]/;
const WINDOWS_FORBIDDEN = /[<>:"|?*]/;

const SECRET_PATH = /(^|[\\/])(\.env(\.[^\\/]*)?|[^\\/]*\.(pem|key|pfx|p12)|id_rsa[^\\/]*|id_ed25519[^\\/]*|\.mcp\.json|\.claude\.json|settings\.local\.json|credentials[^\\/]*|hub\.token|hub\.db)$/i;
const PROC_ENV = /(^|[\\/])proc[\\/]([^\\/]+[\\/])?environ$|(^|[\\/])proc[\\/]self([\\/]|$)/i;
const SECRET_DIR = /[\\/]\.(ssh|aws|azure|gnupg)([\\/]|$)|[\\/]\.git[\\/]config$/i;
const OPS_SECRET_SEGMENT = /^\.(ssh|aws|azure|kube|gnupg|docker)$/i;
const OPS_SECRET_NAME = /^(\.env|\.env\..*|.*\.env|.*\.mcp\.json.*|.*\.(pem|key|pfx|p12)|id_rsa.*|id_ed25519.*|\.?credentials.*|.*kubeconfig.*|settings\.local\.json|\.claude\.json|hub\.db.*|hub\.token)$/i;
const GCLOUD_DIR = /(^|[\\/])\.config[\\/]+gcloud([\\/]|$)/i;

const fold = (path: string): string => (FOLDING ? path.toLowerCase() : path);

export function isSecretPath(path: string): boolean {
  const segments = path.split(/[\\/]+/).filter(Boolean);
  if (SECRET_PATH.test(path) || SECRET_DIR.test(path) || PROC_ENV.test(path) || GCLOUD_DIR.test(path)) return true;
  if (segments.some((segment) => OPS_SECRET_SEGMENT.test(segment))) return true;
  return OPS_SECRET_NAME.test(segments[segments.length - 1] ?? "");
}

export function stripTrailing(path: string): string | null {
  if (!WINDOWS) return path;
  let invalid = false;
  const stripped = path.replace(/[^\\/]+/g, (segment) => {
    if (segment === "." || segment === "..") return segment;
    const kept = segment.replace(/[. ]+$/, "");
    if (kept === "") invalid = true;
    return kept;
  });
  return invalid ? null : stripped;
}

const declared = (path: string): string => stripTrailing(path) ?? path;

const globText = (glob: string): string => declared(glob).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");

export function excludePattern(glob: string): string {
  const pattern = globText(glob);
  if (pattern.startsWith("/")) return pattern.replace(/^\/+/, "");
  return pattern.includes("/") ? pattern : `**/${pattern}`;
}

export function excludeMatcher(glob: string): RegExp {
  const pattern = excludePattern(glob);
  let out = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] as string;
    if (char === "*" && pattern[index + 1] === "*") {
      const slash = pattern[index + 2] === "/";
      out += slash ? "(?:[^/]*/)*" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}(?:/.*)?$`, "i");
}

export interface GuardedRoot {
  path: string;
  file: boolean;
  exclude: readonly string[];
}

export interface FolderSource {
  root: string;
  roots: readonly GuardedRoot[];
  hubDataDir: string;
}

interface Base {
  base: string;
  file: boolean;
  globs: readonly string[];
  matchers: RegExp[];
}

interface Context {
  source: FolderSource;
  realRoot: string;
  bases: Base[];
  realData: string | null;
}

function realOf(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

function within(target: string, root: string): boolean {
  const rel = relative(fold(root), fold(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function contextOf(source: FolderSource): Context {
  const realRoot = realOf(source.root);
  if (realRoot === null) throw new NotFoundError("the source folder is not available");
  const bases = source.roots.map((entry) => ({ base: realOf(entry.path) ?? resolve(entry.path), file: entry.file, globs: entry.exclude, matchers: entry.exclude.map(excludeMatcher) }));
  return { source, realRoot, bases, realData: realOf(source.hubDataDir) };
}

function excludedPath(base: string, rel: string, glob: string): string {
  const matcher = excludeMatcher(glob);
  const segments = rel === "" ? [] : rel.split("/");
  for (let length = 0; length <= segments.length; length += 1) {
    const prefix = segments.slice(0, length).join("/");
    if ((prefix !== "" && matcher.test(prefix)) || matcher.test(prefix === "" ? LISTING_PROBE : `${prefix}/${LISTING_PROBE}`)) return join(base, ...segments.slice(0, length));
  }
  return base;
}

function overridesOf(entry: Base, abs: string, folder: boolean): string[] | null {
  if (entry.file) return null;
  const rel = relative(fold(entry.base), fold(abs)).split(sep).join("/");
  const hits = entry.globs.filter((_, index) => {
    const matcher = entry.matchers[index] as RegExp;
    return (rel !== "" && matcher.test(rel)) || (folder && matcher.test(rel === "" ? LISTING_PROBE : `${rel}/${LISTING_PROBE}`));
  });
  return hits.length === 0 ? null : hits.map((glob) => excludedPath(entry.base, rel, glob));
}

function hidden(context: Context, abs: string, folder: boolean): boolean {
  if (UNSUPPORTED_FORM.test(abs)) return true;
  if (isSecretPath(abs)) return true;
  if (context.realData !== null && within(abs, context.realData)) return true;
  const matches = context.bases.filter((entry) => (entry.file ? fold(abs) === fold(entry.base) : within(abs, entry.base)));
  if (matches.length === 0) return true;
  const verdicts = matches.map((entry) => overridesOf(entry, abs, folder));
  const limits = verdicts.flatMap((verdict) => verdict ?? []);
  if (limits.length === 0) return false;
  return !matches.some((entry, index) => verdicts[index] === null && limits.every((limit) => within(entry.base, limit)));
}

const MISSING = "path not found in this source";

function segmentsOf(path: string | null): string[] {
  if (path === null || path.trim() === "") return [];
  if (path.includes("\u0000") || isAbsolute(path) || /^[A-Za-z]:/.test(path) || /^[\\/]/.test(path)) throw new BadRequestError("path must be relative to the source root");
  const cleaned = stripTrailing(path.replace(/\\/g, "/"));
  if (cleaned === null) throw new BadRequestError(MISSING);
  const segments = cleaned.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) throw new BadRequestError("path must stay inside the source root");
  if (WINDOWS && segments.some((segment) => WINDOWS_FORBIDDEN.test(segment))) throw new BadRequestError(MISSING);
  return segments;
}

interface Target {
  abs: string;
  rel: string;
  folder: boolean;
}

function targetOf(context: Context, path: string | null): Target {
  const segments = segmentsOf(path);
  const abs = join(context.source.root, ...segments);
  const real = realOf(abs);
  if (real === null || !within(real, context.realRoot)) throw new NotFoundError(MISSING);
  const rel = relative(context.realRoot, real).split(sep).filter(Boolean).join("/");
  const folder = statSync(real).isDirectory();
  if (hidden(context, real, folder) || hidden(context, join(context.realRoot, ...segments), folder)) throw new NotFoundError(MISSING);
  return { abs: real, rel, folder };
}

interface Child {
  name: string;
  abs: string;
  rel: string;
  folder: boolean;
  size: number;
}

interface Children {
  children: Child[];
  timedOut: boolean;
}

async function childrenOf(context: Context, dir: string, rel: string, pace: Pace): Promise<Children> {
  let handle;
  try {
    handle = await opendir(dir);
  } catch {
    return { children: [], timedOut: false };
  }
  const children: Child[] = [];
  for await (const entry of handle) {
    if (await pace.spent()) return { children, timedOut: true };
    const abs = join(dir, entry.name);
    let info;
    try {
      info = lstatSync(abs);
    } catch {
      continue;
    }
    if (entry.isSymbolicLink() || info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) continue;
    const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (hidden(context, abs, info.isDirectory())) continue;
    if (info.isDirectory() && fold(realOf(abs) ?? "") !== fold(abs)) continue;
    children.push({ name: entry.name, abs, rel: childRel, folder: info.isDirectory(), size: info.size });
  }
  return { children: children.sort((a, b) => Number(b.folder) - Number(a.folder) || fold(a.name).localeCompare(fold(b.name))), timedOut: false };
}

export interface ListEntry {
  path: string;
  type: "dir" | "file";
  size?: number;
}

export interface ListResult {
  entries: ListEntry[];
  capped: boolean;
  timedOut: boolean;
}

export interface WalkLimits {
  timeBudgetMs?: number;
  yieldEvery?: number;
}

export interface ListLimits extends WalkLimits {
  walkMax?: number;
}

class Pace {
  private visited = 0;
  private readonly deadline: number;
  private readonly every: number;

  constructor(limits: WalkLimits) {
    this.deadline = Date.now() + (limits.timeBudgetMs ?? TIME_BUDGET_MS);
    this.every = limits.yieldEvery ?? YIELD_EVERY;
  }

  async spent(): Promise<boolean> {
    this.visited += 1;
    if (this.visited % this.every === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    return Date.now() > this.deadline;
  }
}

export async function listFolder(source: FolderSource, path: string | null, depth: number, limits: ListLimits = {}): Promise<ListResult> {
  const context = contextOf(source);
  const target = targetOf(context, path);
  if (!target.folder) return { entries: [{ path: target.rel === "" ? basename(target.abs) : target.rel, type: "file", size: lstatSync(target.abs).size }], capped: false, timedOut: false };
  const entries: ListEntry[] = [];
  const pace = new Pace(limits);
  const walkMax = limits.walkMax ?? LIST_WALK_MAX;
  const result: ListResult = { entries, capped: false, timedOut: false };
  const visit = async (dir: string, rel: string, level: number): Promise<void> => {
    const { children, timedOut } = await childrenOf(context, dir, rel, pace);
    if (timedOut) result.timedOut = true;
    for (const child of children) {
      if (result.capped || result.timedOut) return;
      if (entries.length >= walkMax) {
        result.capped = true;
        return;
      }
      if (await pace.spent()) {
        result.timedOut = true;
        return;
      }
      entries.push(child.folder ? { path: child.rel, type: "dir" } : { path: child.rel, type: "file", size: child.size });
      if (child.folder && level < depth) await visit(child.abs, child.rel, level + 1);
    }
  };
  await visit(target.abs, target.rel, 1);
  return result;
}

export interface SearchMatch {
  file: string;
  line: number;
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  capped: boolean;
  scannedFiles: number;
  skippedLarge: number;
  scanLimitReached: boolean;
  timedOut: boolean;
}

export function wildcardMatch(pattern: string, name: string): boolean {
  const wanted = pattern.toLowerCase();
  const text = name.toLowerCase();
  let at = 0;
  let from = 0;
  let star = -1;
  let mark = 0;
  while (from < text.length) {
    if (at < wanted.length && (wanted[at] === "?" || wanted[at] === text[from])) {
      at += 1;
      from += 1;
    } else if (at < wanted.length && wanted[at] === "*") {
      star = at;
      at += 1;
      mark = from;
    } else if (star >= 0) {
      at = star + 1;
      mark += 1;
      from = mark;
    } else return false;
  }
  while (at < wanted.length && wanted[at] === "*") at += 1;
  return at === wanted.length;
}

function nameFilter(fileGlob: string | null): (name: string) => boolean {
  if (fileGlob === null || fileGlob.trim() === "") return () => true;
  const text = fileGlob.trim().toLowerCase();
  if (text.length > GLOB_MAX) throw new BadRequestError(`fileGlob must be at most ${GLOB_MAX} characters`);
  const wildcards = [...text].filter((char) => char === "*" || char === "?").length;
  if (wildcards > GLOB_WILDCARDS_MAX) throw new BadRequestError(`fileGlob may contain at most ${GLOB_WILDCARDS_MAX} wildcards (* or ?)`);
  if (wildcards === 0) return (name) => name.toLowerCase().includes(text);
  return (name) => wildcardMatch(text, name);
}

export interface SearchLimits extends WalkLimits {
  matchesMax?: number;
  scanFilesMax?: number;
}

export async function searchFolder(source: FolderSource, path: string | null, query: string, fileGlob: string | null, limits: SearchLimits = {}): Promise<SearchResult> {
  if (query.trim() === "") throw new BadRequestError("query is required for a search");
  if (query.length > QUERY_MAX) throw new BadRequestError(`query must be at most ${QUERY_MAX} characters`);
  const context = contextOf(source);
  const target = targetOf(context, path);
  const wanted = query.toLowerCase();
  const accepts = nameFilter(fileGlob);
  const result: SearchResult = { matches: [], capped: false, scannedFiles: 0, skippedLarge: 0, scanLimitReached: false, timedOut: false };
  const pace = new Pace(limits);
  const matchesMax = limits.matchesMax ?? SEARCH_WALK_MAX;
  const scanMax = limits.scanFilesMax ?? SCAN_FILES_MAX;
  let visitedFiles = 0;
  const scan = async (abs: string, rel: string, size: number): Promise<void> => {
    if (!accepts(rel.slice(rel.lastIndexOf("/") + 1))) return;
    if (size > FILE_SIZE_MAX) {
      result.skippedLarge += 1;
      return;
    }
    result.scannedFiles += 1;
    let data: Buffer;
    try {
      data = await readFile(abs);
    } catch {
      return;
    }
    if (data.subarray(0, BINARY_PROBE).includes(0)) return;
    const lines = data.toString("utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] as string;
      if (!line.toLowerCase().includes(wanted)) continue;
      if (result.matches.length >= matchesMax) {
        result.capped = true;
        return;
      }
      result.matches.push({ file: rel, line: index + 1, text: line.length > LINE_CHARS_MAX ? `${line.slice(0, LINE_CHARS_MAX)}...` : line });
    }
  };
  const stopped = (): boolean => result.capped || result.scanLimitReached || result.timedOut;
  const visit = async (dir: string, rel: string): Promise<void> => {
    const { children, timedOut } = await childrenOf(context, dir, rel, pace);
    if (timedOut) result.timedOut = true;
    for (const child of children) {
      if (stopped()) return;
      if (await pace.spent()) {
        result.timedOut = true;
        return;
      }
      if (child.folder) {
        await visit(child.abs, child.rel);
        continue;
      }
      visitedFiles += 1;
      if (visitedFiles > scanMax) {
        result.scanLimitReached = true;
        return;
      }
      await scan(child.abs, child.rel, child.size);
    }
  };
  if (target.folder) await visit(target.abs, target.rel);
  else await scan(target.abs, target.rel === "" ? basename(target.abs) : target.rel, lstatSync(target.abs).size);
  return result;
}
