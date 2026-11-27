import type { Tone } from "./operations-model";
import type { OpsSource, OpsSourceCheck } from "./operations-types";

export type SourceProblemKind = "setup" | "error";

export interface SourceProblemSummary {
  kind: SourceProblemKind;
  message: string;
}

export interface SourceProblem extends SourceProblemSummary {
  raw: string[];
}

const SETUP_VARS_SHOWN = 3;

const VAR_SHAPE = /^[A-Z][A-Z0-9_]{2,63}$/;

const VAR_TOKEN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

const VAR_BEFORE_LABEL = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\s+environment variables?\b/g;

const VAR_LIST_AFTER_LABEL = /(?:[Ee]nvironment [Vv]ariables?(?:\(s\))?|[Mm]issing)\s*:\s*([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?:[,\s]+[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)*)/g;

const VAR_REQUIRED = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\s+is required\b/g;

const VAR_MISSING = /\bMissing\s+([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;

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

const INVALID_SETTING = /\binvalid\b/i;

const flatten = (text: string): string => text.replace(/\s+/g, " ").trim();

function isSetupText(flat: string): boolean {
  if (ENV_PATTERNS.some((pattern) => pattern.test(flat))) return true;
  if (MISSING_TOKEN.test(flat) && STARTUP_FAILURE.test(flat)) return true;
  return /ENOENT/.test(flat) && CREDENTIAL_FILE.test(flat);
}

function variablesIn(flat: string): string[] {
  const found: string[] = [];
  for (const match of flat.matchAll(VAR_BEFORE_LABEL)) found.push(match[1] ?? "");
  for (const match of flat.matchAll(VAR_REQUIRED)) found.push(match[1] ?? "");
  for (const match of flat.matchAll(VAR_MISSING)) found.push(match[1] ?? "");
  for (const match of flat.matchAll(VAR_LIST_AFTER_LABEL)) found.push(...((match[1] ?? "").match(VAR_TOKEN) ?? []));
  return [...new Set(found)].filter((name) => VAR_SHAPE.test(name));
}

function setupMessage(flat: string): string {
  const vars = variablesIn(flat);
  if (vars.length > 0) {
    const more = vars.length - SETUP_VARS_SHOWN;
    return `Needs setup: ${vars.slice(0, SETUP_VARS_SHOWN).join(", ")}${more > 0 ? ` +${more}` : ""}`;
  }
  if (CREDENTIAL_FILE.test(flat)) return "Needs setup: credentials file";
  if (INVALID_SETTING.test(flat)) return "Needs setup: invalid setting";
  return "Needs setup";
}

const NETWORK_CODE = /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT)\b/;

const HTTP_STATUS = /(?:\bstatus(?:\s+code)?\s*[:=]?\s*|\bHTTP(?:\/[\d.]+)?\s+|\()(\d{3})\b/i;

const EXIT_CODE = /exited \(code (\d{1,3})\)/;

function httpMessage(flat: string): string | null {
  const status = Number(HTTP_STATUS.exec(flat)?.[1] ?? 0);
  if (status === 401) return "Unauthorized (401)";
  if (status === 403) return "Permission denied (403)";
  if (status === 404) return "Not found (404)";
  if (status === 429 || /rate limit/i.test(flat)) return "Rate limited";
  if (status >= 500 && status <= 599) return `Service error (${status})`;
  return null;
}

function errorMessage(flat: string): string {
  if ((/\bspawn\b/i.test(flat) && /\bENOENT\b/.test(flat)) || /command not found/i.test(flat)) return "Could not start the server: program not found";
  if (/\bENOENT\b/.test(flat)) return "File not found";
  if (/\b(?:EACCES|EPERM)\b/.test(flat)) return "Permission denied";
  const network = NETWORK_CODE.exec(flat);
  if (network !== null) return `Network error (${network[1] ?? ""})`;
  const http = httpMessage(flat);
  if (http !== null) return http;
  if (/timed out|timeout/i.test(flat)) return "Timed out";
  if (/ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)/.test(flat)) return "Missing dependency";
  const exit = EXIT_CODE.exec(flat);
  if (exit !== null) return `Server exited (code ${exit[1] ?? ""})`;
  if (/did not initialize/i.test(flat)) return "Server did not start";
  return "Unexpected error";
}

export function summarizeSourceProblem(text: string): SourceProblemSummary {
  const flat = flatten(text);
  if (isSetupText(flat)) return { kind: "setup", message: setupMessage(flat) };
  return { kind: "error", message: errorMessage(flat) };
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
  if (judged.length === 0) return { kind: "error", message: "Unexpected error", raw };
  const summaries = judged.map(summarizeSourceProblem);
  const kind: SourceProblemKind = summaries.every((item) => item.kind === "setup") ? "setup" : "error";
  const lead = summaries.find((item) => item.kind === kind) ?? summaries[0];
  return { kind, message: lead?.message ?? "Unexpected error", raw };
}

export function sourceProblem(source: OpsSource): SourceProblem | null {
  const check = source.lastCheck;
  return check === null || check.ok ? null : checkProblem(check);
}

const COLLECTION_FAILED_PREFIX = "Last collection failed:";

export const failureReason = (error: string | null): string | null => {
  const flat = error === null ? "" : flatten(error);
  return flat.length === 0 ? null : summarizeSourceProblem(flat).message;
};

export const overviewFailureReason = (reason: string | null): string | null =>
  reason !== null && reason.startsWith(COLLECTION_FAILED_PREFIX) ? failureReason(reason.slice(COLLECTION_FAILED_PREFIX.length)) : null;

export const NOT_VERIFIED_LABEL = "Started, connection not checked";

export interface CheckVerdict {
  label: string;
  tone: Tone;
}

export function checkVerdict(check: OpsSourceCheck): CheckVerdict {
  if (!check.ok) return { label: "Failed", tone: "hold" };
  if (check.connectionChecked === false) return { label: NOT_VERIFIED_LABEL, tone: "muted" };
  return { label: "Passed", tone: "go" };
}
