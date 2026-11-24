import type { OpsSource } from "./operations-types";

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

const STACK_FRAME = /\s+at\s+(?:async\s+)?(?:[\w.$<>]+\s+\(|(?:file|node):)/;

const CARET_ERROR = /\^\s*\w*Error:\s*/;

const SETUP_PATTERNS: readonly RegExp[] = [
  /environment variables? (?:is|are) required/i,
  /environment variable(?:s|\(s\))?\s*(?:is |are )?(?:missing|not set)/i,
  /\bmissing\b[^.]{0,80}\benvironment variable/i,
  /\bmissing\b[^.]{0,80}\btoken\b/i,
  /cannot read the service account file/i,
  /invalid numeric property id/i,
];

const CREDENTIAL_FILE = /(?:credentials?|service account|\.env|env)\s+file|\.env\b|credentials?\.json/i;

const FILE_KIND = /(service account|credentials?|env)\s+file/i;

const flatten = (text: string): string => text.replace(/\s+/g, " ").trim();

const withoutPaths = (text: string): string => text.replace(/file:\/\/\/\S+/g, "").replace(/\s+/g, " ").trim();

function beforeStack(flat: string): string {
  const at = flat.search(STACK_FRAME);
  return at === -1 ? flat : flat.slice(0, at);
}

function isSetupText(flat: string): boolean {
  if (SETUP_PATTERNS.some((pattern) => pattern.test(flat))) return true;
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

function errorMessage(text: string): string {
  const stackless = beforeStack(flatten(text));
  const caret = CARET_ERROR.exec(stackless);
  const body = caret === null ? stackless : stackless.slice(caret.index + caret[0].length);
  const cleaned = withoutPaths(body.replace(/Node\.js v[\d.]+/g, "")).replace(/^Error:\s*/, "");
  const sentence = firstSentence(collapseRepeat(cleaned)).replace(/[;"\s]+$/, "");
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

export function sourceProblem(source: OpsSource): SourceProblem | null {
  const check = source.lastCheck;
  if (check === null || check.ok) return null;
  const problems = [...new Set([...check.problems, ...(check.health?.problems ?? [])].map(flatten).filter((text) => text.length > 0))];
  const raw = dedupeTexts([check.summary, ...problems]);
  const judged = problems.length > 0 ? problems : [flatten(check.summary)].filter((text) => text.length > 0);
  if (judged.length === 0) return { kind: "error", message: "No details reported.", raw };
  const summaries = judged.map(summarizeSourceProblem);
  const kind: SourceProblemKind = summaries.every((summary) => summary.kind === "setup") ? "setup" : "error";
  const lead = summaries.find((summary) => summary.kind === kind) ?? summaries[0];
  return { kind, message: lead?.message ?? "No details reported.", raw };
}
