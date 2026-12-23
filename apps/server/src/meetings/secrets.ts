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
const CELL_LABEL = new RegExp(SECRET_WORDS.replaceAll("[_-]?", "[\\s_-]?"), "i");
const MAX_LABEL = 120;
const HTML_CELL_TAG = /<(\/?)(table|tr|th|td|dt|dd)\b[^<>]*>/gi;
const HTML_ANY_TAG = /<[^<>]*>/g;
const CELL_TOKEN = /<[^<>]*>|[^\s\x60*"'<>|]+/g;
const HARMLESS = /^(?:&\w+;|\d{4}-\d{2}-\d{2}(?:t[\d:.z+-]*)?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?(?:%|ms|s|min|h|d)(?:\/\d+(?:ms|s|min|h|d))*)$/i;
const RULE_CHARS = /^[ \t\r:|-]*$/;

const isLabel = (cell: string): boolean => cell.length <= MAX_LABEL && CELL_LABEL.test(cell);

const maskValues = (cell: string): string =>
  cell.replace(CELL_TOKEN, (token) => (!token.startsWith("<") && token.length >= 6 && /[\d!@#$%^&+/=_-]/.test(token) && !HARMLESS.test(token) ? MASK : token));

function maskHtmlTables(text: string): string {
  let out = "";
  let copied = 0;
  let rows = 0;
  let column = 0;
  let labelled = false;
  let secretColumns = new Set<number>();
  let cell: { header: boolean; from: number } | null = null;
  const close = (to: number): void => {
    if (!cell) return;
    const content = text.slice(cell.from, to);
    if (!cell.header && (labelled || secretColumns.has(column))) {
      out += text.slice(copied, cell.from) + maskValues(content);
      copied = to;
    } else if (isLabel(content.replace(HTML_ANY_TAG, " ").trim())) {
      labelled = true;
      if (cell.header || rows <= 1) secretColumns.add(column);
    }
    column += 1;
    cell = null;
  };
  for (const tag of text.matchAll(HTML_CELL_TAG)) {
    close(tag.index);
    const closing = tag[1] === "/";
    const name = (tag[2] ?? "").toLowerCase();
    if (name === "table") {
      secretColumns = new Set();
      rows = 0;
    }
    if (name === "tr" && !closing) rows += 1;
    if (name === "table" || name === "tr" || (name === "dt" && !closing)) {
      column = 0;
      labelled = false;
    }
    if (!closing && name !== "table" && name !== "tr") cell = { header: name === "th", from: tag.index + tag[0].length };
  }
  close(text.length);
  return out + text.slice(copied);
}

const CLOSED_ROW = /\|[^|]*\|[ \t\r]*$/;

const isRule = (line: string): boolean => line.includes("-") && line.includes("|") && RULE_CHARS.test(line);

function maskMarkdownTables(text: string): string {
  const lines = text.split("\n");
  let secretColumns = new Set<number>();
  let inTable = false;
  return lines
    .map((line, index) => {
      const header = line.includes("|") && isRule(lines[index + 1] ?? "");
      if (header) secretColumns = new Set();
      inTable = header || (line.includes("|") && (inTable || line.trimStart().startsWith("|") || CLOSED_ROW.test(line)));
      if (!inTable) {
        secretColumns = new Set();
        return line;
      }
      if (isRule(line)) return line;
      let labelled = false;
      return line
        .split("|")
        .map((part, column) => {
          if (!header && (labelled || secretColumns.has(column))) return maskValues(part);
          if (isLabel(part.trim())) {
            labelled = true;
            if (header) secretColumns.add(column);
          }
          return part;
        })
        .join("|");
    })
    .join("\n");
}

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

export const maskSecrets = (text: string): string => {
  const headed = text
    .replace(PRIVATE_KEY, MASK)
    .replace(VARIABLE, `$1"${MASK}"`)
    .replace(AUTHORIZATION, `$1${MASK}`)
    .replace(BEARER, `$1${MASK}`);
  return redact(
    maskMarkdownTables(maskHtmlTables(headed))
      .replace(ASSIGNED, `$1${MASK}`)
      .replace(LABELLED, `$1${MASK}`)
      .replace(PAIRED, `$1${MASK}`),
  ).text;
};
