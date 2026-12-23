import { redact } from "../trail.js";

const MASK = "[REDACTED]";
const SECRET_WORDS = String.raw`(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|account[_-]?key|private[_-]?key|senha|credential)`;
const NAME = String.raw`[\w.-]{0,60}${SECRET_WORDS}[\w.-]{0,60}["'\x60*]{0,3}`;
const ASSIGNED = new RegExp(String.raw`(${NAME}[ \t]*=[ \t]*)["'\x60]?[^\s"'\x60,;]{6,}`, "gi");
const LABELLED = new RegExp(String.raw`(${NAME}(?:</\w{1,10}>)?[ \t]*:["'\x60*]{0,3}[ \t]*)["'\x60]?(?=[^\s"'\x60,;]*[\d!@#$%^&+/=_-])[^\s"'\x60,;]{6,}`, "gi");
const PAIRED = /(\bname:[ \t]*["']?[\w.-]{0,60}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|senha|credential)[\w.-]{0,60}["']?[ \t]*\r?\n(?:[ \t]*#[^\n]*\n){0,3}[ \t]*value:[ \t]*)["']?[^\s"']{4,}/gi;
const VARIABLE = new RegExp(String.raw`(variable\s+"[\w-]{0,60}${SECRET_WORDS}[\w-]{0,60}"\s*\{(?:(?!\bvariable\s+")[\s\S]){0,800}?\bdefault\s*=\s*)"(?:\\.|[^"\\\n])+"`, "gi");
const AUTHORIZATION = /(\bauthorization["']?[ \t]*[:=][ \t]*["']?(?:bearer|basic|token)[ \t]+)[\w.~+/=-]{6,}/gi;
const BEARER = /(\bbearer[ \t]+)(?=[\w.~+/=-]*\d)[\w.~+/=-]{16,}/gi;
const CELL_TEXT = String.raw`(?:(?!</?(?:t[dhr]|dt|dd|table)\b)[\s\S])`;
const CELLS = new RegExp(
  String.raw`(<(t[dh]|dt)\b[^>]*>${CELL_TEXT}{0,120}?${SECRET_WORDS.replaceAll("[_-]?", "[\\s_-]?")}${CELL_TEXT}{0,60}?</\2\s*>\s*<(?:t[dh]|dd)\b[^>]*>(?:\s*<(?!/)[^>]*>){0,4}\s*)(?=[^\s<]*[\d!@#$%^&+/=_-])[^\s<]{6,}`,
  "gi",
);
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

export const maskSecrets = (text: string): string =>
  redact(
    text
      .replace(PRIVATE_KEY, MASK)
      .replace(VARIABLE, `$1"${MASK}"`)
      .replace(AUTHORIZATION, `$1${MASK}`)
      .replace(BEARER, `$1${MASK}`)
      .replace(CELLS, `$1${MASK}`)
      .replace(ASSIGNED, `$1${MASK}`)
      .replace(LABELLED, `$1${MASK}`)
      .replace(PAIRED, `$1${MASK}`),
  ).text;
