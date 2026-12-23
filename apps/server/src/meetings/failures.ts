import { maskSecrets } from "./secrets.js";

export type LaneKind = "gate" | "answer" | "check" | "deeper" | "prep" | "summary" | "closing";

export type FailureReason = "busy" | "usage" | "signedOut" | "timeout" | "unreadable" | "unknown";

export const UNREADABLE = "unreadable model answer";

const MAX_RAW = 300;
const MAX_DETAIL = 200;

const WHAT: Record<FailureReason, string> = {
  busy: "Claude is busy or overloaded.",
  usage: "The Claude usage limit was reached.",
  signedOut: "Claude is signed out; run claude login.",
  timeout: "Claude took too long to answer.",
  unreadable: "Claude sent an answer that could not be read.",
  unknown: "Claude could not answer.",
};

const NEXT: Record<LaneKind, string> = {
  gate: "The next lines are tried again.",
  answer: "The next question tries again.",
  check: "The answer stays unchecked.",
  deeper: "The earlier answer stays.",
  prep: "The meeting goes on without prepared cards.",
  summary: "The next summary tries again.",
  closing: "The transcript is kept.",
};

const STATUS = /API Error:?\s*(\d{3})/i;
const USAGE = /usage limit|limit (?:reached|exceeded)|quota|credit balance|billing|out of (?:extra )?usage|hit your (?:\w+ )?limit|limit (?:will )?resets?/i;
const SIGNED_OUT = /not logged in|claude login|\/login\b|authentication|unauthori[sz]ed|invalid (?:x-)?api[ -]?key|oauth|permission_error/i;
const TIMEOUT = /did not answer|timed? ?out|ETIMEDOUT/i;
const BUSY = /overloaded|rate.?limit|capacity|too many requests|internal server error|bad gateway|service unavailable|ECONNRESET|ECONNREFUSED|ENOTFOUND|connection error|fetch failed|socket|network/i;

export function failureReason(raw: string | null): FailureReason {
  const text = raw ?? "";
  if (text === UNREADABLE) return "unreadable";
  const status = Number(STATUS.exec(text)?.[1] ?? 0);
  if (USAGE.test(text)) return "usage";
  if (status === 401 || status === 403 || SIGNED_OUT.test(text)) return "signedOut";
  if (TIMEOUT.test(text)) return "timeout";
  if (status === 429 || status >= 500 || BUSY.test(text)) return "busy";
  return "unknown";
}

export const failureMessage = (kind: LaneKind, raw: string | null): string => `${WHAT[failureReason(raw)]} ${NEXT[kind]}`;

export function reportFailure(kind: LaneKind, raw: string | null): string {
  const excerpt = maskSecrets(raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_RAW);
  console.error(`[meetings] ${new Date().toISOString()} lane=${kind} reason=${failureReason(raw)} raw=${excerpt}`);
  return failureMessage(kind, raw);
}

export function plainDetail(text: string): string {
  const detail = maskSecrets(text).trim();
  return detail.length > MAX_DETAIL || /[{}\n]|^\s*at |API Error|Traceback/i.test(detail) ? "" : detail;
}
