import { maskSecrets } from "./secrets.js";
import type { MeetingPersonLabel, MeetingSummary } from "./types.js";

const UNSAFE = /[\p{Cc}\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uE000\uE001\uFEFF]/gu;
const MARKS = /[\uE000\uE001]/g;
const MENTION = /\uE000(\d+)\uE001/g;

export const cleanName = (raw: string): string => maskSecrets(raw.replace(UNSAFE, " ").replace(/\s+/g, " ").trim());

export const personLabel = (person: MeetingPersonLabel): string => person.name ?? `Person ${person.number ?? person.id}`;

export const spokenLabel = (person: MeetingPersonLabel): string => personLabel(person).replace(/\[/g, "(").replace(/\]/g, ")");

export const mentionOf = (personId: number): string => `\uE000${personId}\uE001`;

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const rewrite = (summary: MeetingSummary, change: (text: string) => string): MeetingSummary => ({
  ...summary,
  overview: change(summary.overview),
  decisions: summary.decisions.map(change),
  actions: summary.actions.map(change),
  openQuestions: summary.openQuestions.map(change),
  people: summary.people.map((person) => ({ name: change(person.name), role: change(person.role), evidence: person.evidence.replace(MARKS, "") })),
});

export function sealSummary(summary: MeetingSummary, people: readonly MeetingPersonLabel[]): MeetingSummary {
  const ids = new Map<string, number>();
  for (const person of people) {
    for (const label of [personLabel(person), spokenLabel(person)]) if (!ids.has(label)) ids.set(label, person.id);
  }
  const alternatives = [...ids.keys()].sort((a, b) => b.length - a.length).map((label) => literal(label).replace(/^Person (?=\d+$)/, "[Pp]erson "));
  const mentioned = alternatives.length > 0 ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}_])`, "gu") : null;
  return rewrite(summary, (text) => {
    const plain = text.replace(MARKS, "");
    if (!mentioned) return plain;
    return plain.replace(mentioned, (found) => {
      const id = ids.get(found) ?? ids.get(`P${found.slice(1)}`);
      return id === undefined ? found : mentionOf(id);
    });
  });
}

export function openSummary(summary: MeetingSummary, people: readonly MeetingPersonLabel[]): MeetingSummary {
  const labels = new Map(people.map((person) => [person.id, personLabel(person)]));
  return rewrite(summary, (text) => text.replace(MENTION, (_, id: string) => labels.get(Number(id)) ?? `Person ${id}`));
}
