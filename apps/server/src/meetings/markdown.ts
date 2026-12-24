import { personLabel } from "./names.js";
import type { MeetingDetail } from "./types.js";

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const clockOf = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
};

const listOf = (heading: string, items: readonly string[]): string[] => (items.length > 0 ? [`### ${heading}`, "", ...items.map((item) => `- ${oneLine(item)}`), ""] : []);

export function exportMarkdown({ meeting, segments, cards, summary, people }: MeetingDetail): string {
  const names = new Map(people.map((person) => [person.id, personLabel(person)]));
  const out = [
    `# ${oneLine(meeting.title)}`,
    "",
    `- Workspace: ${meeting.workspace}`,
    `- Started: ${new Date(meeting.startedAt).toISOString()}`,
    ...(meeting.endedAt === null ? [] : [`- Ended: ${new Date(meeting.endedAt).toISOString()}`]),
    ...(meeting.participants ? [`- Participants: ${oneLine(meeting.participants)}`] : []),
    "",
  ];
  if (summary) {
    out.push("## Summary", "", oneLine(summary.overview), "");
    out.push(...listOf("People", summary.people.map((person) => (person.role ? `${person.name} (${person.role})` : person.name))));
    out.push(...listOf("Decisions", summary.decisions), ...listOf("Action items", summary.actions), ...listOf("Open questions", summary.openQuestions));
  }
  const kept = cards.filter((card) => !card.dismissed);
  if (kept.length > 0) {
    out.push("## Cards", "");
    for (const card of kept) {
      out.push(`### ${oneLine(card.question)}`, "", card.answer.trim() || "(no answer)", "");
      if (card.confidence === "check") out.push("Check before relying on this answer.", "");
      if (card.sources.length > 0) out.push(`Sources: ${card.sources.map(oneLine).join(", ")}`, "");
    }
  }
  if (segments.length > 0) {
    out.push("## Transcript", "");
    for (const segment of segments) {
      const speaker = segment.channel === "me" ? "Me" : (names.get(segment.personId ?? 0) ?? "Others");
      out.push(`- [${clockOf(segment.startMs)}] ${speaker}: ${oneLine(segment.text)}`);
    }
    out.push("");
  }
  return out.join("\n");
}
