export const SUMMARY_MAX = 600;

const MARKER = /^(?:resposta direta|direct answer|answer)\s*(?::\s*(.*))?$/i;
const HEADING = /^#{1,6}\s/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;

const stripEmphasis = (text: string): string =>
  text
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])\*(\S(?:.*?\S)?)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[>\s]+/, "");

const sentenceCase = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

const clean = (text: string): string => sentenceCase(stripEmphasis(text).replace(/\s+/g, " ").trim());

const cap = (text: string): string => (text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 3).trimEnd()}...` : text);

function paragraphFrom(lines: readonly string[], start: number): string {
  const found: string[] = [];
  for (let index = start; index < lines.length; index += 1) {
    const line = (lines[index] as string).trim();
    if (line === "") {
      if (found.length > 0) break;
      continue;
    }
    if (HEADING.test(line) || RULE.test(line)) {
      if (found.length > 0) break;
      continue;
    }
    found.push(line);
  }
  return found.join(" ");
}

function markerRest(line: string): string | null {
  const match = MARKER.exec(stripEmphasis(line.trim()));
  return match === null ? null : (match[1] ?? "").trim();
}

export function extractReportSummary(body: string): string | null {
  const lines = body.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const rest = markerRest(lines[index] as string);
    if (rest === null) continue;
    const text = clean(rest.length > 0 ? `${rest}${continuation(lines, index + 1)}` : paragraphFrom(lines, index + 1));
    if (text !== "") return cap(text);
  }
  const first = clean(paragraphFrom(lines, 0));
  return first === "" ? null : cap(first);
}

function continuation(lines: readonly string[], start: number): string {
  const found: string[] = [];
  for (let index = start; index < lines.length; index += 1) {
    const line = (lines[index] as string).trim();
    if (line === "" || HEADING.test(line) || RULE.test(line)) break;
    found.push(line);
  }
  return found.length === 0 ? "" : ` ${found.join(" ")}`;
}

export function taskSummary(result: string | null): string | null {
  const text = (result ?? "").trim();
  return text === "" ? null : cap(text);
}
