import { open } from "node:fs/promises";

export interface HistoryLimits {
  chunkBytes: number;
  maxBytes: number;
  lineBytes: number;
  entryChars: number;
}

export const HISTORY_LIMITS: HistoryLimits = { chunkBytes: 1_000_000, maxBytes: 48_000_000, lineBytes: 4_000_000, entryChars: 2000 };

type Json = Record<string, unknown>;

const NEWLINE = 10;
const INJECTED = /<(system-reminder|local-command-caveat|local-command-stdout|command-name|command-message|command-args|task-notification)>[\s\S]*?(?:<\/\1>|$)/g;

const asObject = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const item = asObject(part);
      return item?.type === "text" && typeof item.text === "string" ? item.text : "";
    })
    .filter((text) => text !== "")
    .join("\n");
}

function spokenLine(raw: string, clean: (text: string) => string, maxChars: number): string | null {
  let entry: Json | null;
  try {
    entry = asObject(JSON.parse(raw));
  } catch {
    return null;
  }
  if (!entry || entry.isMeta === true || entry.isSidechain === true || entry.isCompactSummary === true) return null;
  const role = entry.type;
  if (role !== "user" && role !== "assistant") return null;
  const text = textOf(asObject(entry.message)?.content)
    .replace(INJECTED, "")
    .trim();
  return text === "" ? null : `${role}: ${clean(text).slice(0, maxChars)}`;
}

export async function readSpoken(path: string, budget: number, clean: (text: string) => string, limits: HistoryLimits = HISTORY_LIMITS): Promise<string[]> {
  const lines: string[] = [];
  let used = 0;
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    let end = size;
    let carry = Buffer.alloc(0);
    let skipping = false;
    const take = (slice: Buffer): boolean => {
      if (slice.length === 0 || slice.length > limits.lineBytes) return true;
      const line = spokenLine(slice.toString("utf8"), clean, Math.min(limits.entryChars, budget));
      if (line === null) return true;
      if (used + line.length > budget) return false;
      used += line.length;
      lines.unshift(line);
      return true;
    };
    while (end > 0 && size - end < limits.maxBytes) {
      const start = Math.max(0, end - limits.chunkBytes);
      const chunk = Buffer.alloc(end - start);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, start);
      let data = Buffer.concat([chunk.subarray(0, bytesRead), carry]);
      end = start;
      if (skipping) {
        const cut = data.lastIndexOf(NEWLINE);
        if (cut < 0) continue;
        data = data.subarray(0, cut);
        skipping = false;
      }
      let stop = data.length;
      for (let at = data.lastIndexOf(NEWLINE); at >= 0; at = at === 0 ? -1 : data.lastIndexOf(NEWLINE, at - 1)) {
        if (!take(data.subarray(at + 1, stop))) return lines;
        stop = at;
      }
      carry = Buffer.from(data.subarray(0, stop));
      if (carry.length > limits.lineBytes) {
        carry = Buffer.alloc(0);
        skipping = true;
      }
    }
    if (end === 0) take(carry);
    return lines;
  } finally {
    await handle.close();
  }
}
