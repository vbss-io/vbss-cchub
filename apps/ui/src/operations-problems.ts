import type { OpsSource, OpsSourceCheck } from "./operations-types";

export type SourceProblemKind = "setup" | "error";

export interface SourceProblemSummary {
  kind: SourceProblemKind;
  message: string;
}

export interface SourceProblem extends SourceProblemSummary {
  raw: string[];
}

export const PROBLEM_MESSAGE_MAX = 200;

const VAR_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

const FRAME_TOKEN = String.raw`(?:(?:async|new)\s+)?[\w.$<>]+(?:\s+\[as [^\]]+\])?\s+\(|(?:file:///|node:)\S*:\d+(?::\d+)?|[A-Za-z]:[\\/]\S*:\d+:\d+|/[\w.@-]+/\S*:\d+:\d+|<anonymous>|[\w.$<>/\\-]+:\d+:\d+`;

const STACK_FRAME = new RegExp(String.raw`\s+at\s+(?:${FRAME_TOKEN})`);

const REQUIRE_STACK = /\s*Require stack:/;

const PATH_MARK = "[path]";

const USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;

const FILE_URL = /file:\/\/\/?[^\s'"\x60)\]]+/gi;

const QUOTED_PATH = /(['"\x60])(?:[A-Za-z]:[\\/]|\\\\|\/[^\s'"\x60/]+\/)[^'"\x60]*\1/g;

const DIR_SEGMENT = String.raw`[^\s\\/'"\x60<>|?*:]+(?: [^\s\\/'"\x60<>|?*:]+)?[\\/]`;

const LAST_SEGMENT = String.raw`[^\s\\/'"\x60<>|?*:),;]*[^\s\\/'"\x60<>|?*:),;.]`;

const DRIVE_PATH = new RegExp(String.raw`\b[A-Za-z]:[\\/](?:${DIR_SEGMENT})*${LAST_SEGMENT}(?::\d+){0,2}`, "g");

const UNC_PATH = /\\\\[\w.$-]+\\[^\s'"\x60<>|?*),;]+/g;

const POSIX_PATH = /(?<=^|[\s(\[=,])\/[\w.@%+~-]+(?:\/[\w.@%+~-]+)+\/?/g;

const IMPORTED_FROM = /\s+imported from \[path\]$/;

const CODE_TOKEN = /\s*(?:throw new \w*Error\(|internalBinding\(|new \w*Error\(|\w+\.\w+\(["'`$])/;

const NODE_VERSION = /\s*Node\.js v[\d.]+/;

const CARET_ERROR = /\^\s*\w*Error(?:\s*\[[^\]]*\])?:\s*/;

const STARTUP_FAILURE = /did not initialize|server exited|exited \(code|before (?:the )?handshake|failed to start/i;

const ENV_PATTERNS: readonly RegExp[] = [
  /environment variables? (?:is|are) required/i,
  /environment variable(?:s|\(s\))?\s*(?:is |are )?(?:missing|not set)/i,
  /\bmissing\b[^.]{0,80}\benvironment variable/i,
  /cannot read the service account file/i,
  /invalid numeric property id/i,
];

const MISSING_TOKEN = /\bmissing\b[^.]{0,80}\btoken\b/i;

const CREDENTIAL_FILE = /(?:credentials?|service account|\.env|env)\s+file|\.env\b|credentials?\.json/i;

const FILE_KIND = /(service account|credentials?|env)\s+file/i;

const flatten = (text: string): string => text.replace(/\s+/g, " ").trim();

const withoutPaths = (text: string): string => text.replace(/file:\/\/\/\S+/g, "").replace(/\s+/g, " ").trim();

function beforeStack(flat: string): string {
  const at = flat.search(STACK_FRAME);
  return at === -1 ? flat : flat.slice(0, at);
}

function isSetupText(flat: string): boolean {
  if (ENV_PATTERNS.some((pattern) => pattern.test(flat))) return true;
  if (MISSING_TOKEN.test(flat) && STARTUP_FAILURE.test(flat)) return true;
  return /ENOENT/.test(flat) && CREDENTIAL_FILE.test(flat);
}

function setupMessage(text: string): string {
  const vars = [...new Set(withoutPaths(beforeStack(flatten(text))).match(VAR_NAME) ?? [])];
  if (vars.length > 0) return `Needs setup: ${vars.join(", ")}`;
  const kind = FILE_KIND.exec(text);
  return kind === null ? "Needs setup" : `Needs setup: ${(kind[1] ?? "").toLowerCase()} file`;
}

function collapseRepeat(text: string): string {
  const half = Math.floor((text.length - 1) / 2);
  return half > 0 && text.charAt(half) === " " && text.slice(0, half) === text.slice(half + 1) ? text.slice(0, half) : text;
}

const firstSentence = (text: string): string => text.split(/(?<=[.!?])\s+(?=[A-Z])/)[0] ?? text;

const clip = (text: string): string => (text.length <= PROBLEM_MESSAGE_MAX ? text : `${text.slice(0, PROBLEM_MESSAGE_MAX - 3).trimEnd()}...`);

const dropDanglingQuote = (text: string): string => (text.endsWith('"') && (text.match(/"/g) ?? []).length % 2 === 1 ? text.slice(0, -1).replace(/[;:,\s]+$/, "") : text);

function cutAtNoise(text: string): string {
  const cuts = [text.search(STACK_FRAME), text.search(REQUIRE_STACK), text.search(CODE_TOKEN), text.search(NODE_VERSION)].filter((at) => at >= 0);
  return cuts.length === 0 ? text : text.slice(0, Math.min(...cuts));
}

export function redactPaths(text: string): string {
  return text
    .replace(USERINFO, "$1")
    .replace(FILE_URL, PATH_MARK)
    .replace(QUOTED_PATH, `$1${PATH_MARK}$1`)
    .replace(DRIVE_PATH, PATH_MARK)
    .replace(UNC_PATH, PATH_MARK)
    .replace(POSIX_PATH, PATH_MARK);
}

function errorMessage(text: string): string {
  const flat = flatten(text);
  const caret = CARET_ERROR.exec(flat);
  const body = caret === null ? flat : flat.slice(caret.index + caret[0].length);
  const cleaned = redactPaths(cutAtNoise(body)).replace(IMPORTED_FROM, "").replace(/^Error:\s*/, "").trim();
  const sentence = dropDanglingQuote(firstSentence(collapseRepeat(cleaned)).replace(/[;:,\s]+$/, ""));
  return sentence.length === 0 ? "No details reported." : clip(sentence);
}

export function summarizeSourceProblem(text: string): SourceProblemSummary {
  const flat = flatten(text);
  if (isSetupText(flat)) return { kind: "setup", message: setupMessage(text) };
  return { kind: "error", message: errorMessage(text) };
}

export function dedupeTexts(texts: readonly string[]): string[] {
  const unique = [...new Set(texts.map(flatten).filter((text) => text.length > 0))];
  return unique.filter((text) => !unique.some((other) => other !== text && other.includes(text)));
}

export function checkProblem(check: OpsSourceCheck): SourceProblem | null {
  const problems = [...new Set([...check.problems, ...(check.health?.problems ?? [])].map(flatten).filter((text) => text.length > 0))];
  const summary = flatten(check.summary);
  if (problems.length === 0 && check.ok) return null;
  const raw = dedupeTexts([check.summary, ...problems]);
  const judged = problems.length > 0 ? problems : [summary].filter((text) => text.length > 0);
  if (judged.length === 0) return { kind: "error", message: "No details reported.", raw };
  const summaries = judged.map(summarizeSourceProblem);
  const kind: SourceProblemKind = summaries.every((item) => item.kind === "setup") ? "setup" : "error";
  const lead = summaries.find((item) => item.kind === kind) ?? summaries[0];
  return { kind, message: lead?.message ?? "No details reported.", raw };
}

export function sourceProblem(source: OpsSource): SourceProblem | null {
  const check = source.lastCheck;
  return check === null || check.ok ? null : checkProblem(check);
}
