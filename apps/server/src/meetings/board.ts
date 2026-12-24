import { randomUUID } from "node:crypto";
import { sameQuestion } from "./similarity.js";
import { getCard, listCards, saveCard } from "./store.js";
import type { MeetingCard } from "./types.js";

export type NewCard = Pick<MeetingCard, "origin" | "question" | "answer" | "confidence" | "depth" | "status" | "sources" | "segmentId" | "latencyMs"> & Partial<Pick<MeetingCard, "check">>;

export const borrowing = (card: MeetingCard, borrowed: MeetingCard | null): MeetingCard =>
  borrowed ? { ...card, answer: borrowed.answer, confidence: borrowed.confidence, depth: borrowed.depth, sources: borrowed.sources } : card;

export class CardBoard {
  constructor(
    private readonly meetingId: string,
    private readonly now: () => number,
    private readonly publish: (card: MeetingCard) => void,
  ) {}

  get(cardId: string): MeetingCard | null {
    return getCard(this.meetingId, cardId);
  }

  questions(): string[] {
    return listCards(this.meetingId).map((card) => card.question);
  }

  covered(except: string): string[] {
    return listCards(this.meetingId)
      .filter((card) => card.id !== except && card.origin !== "prep" && card.status !== "failed" && !(card.dismissed && card.answer === ""))
      .map((card) => card.question);
  }

  prepared(): MeetingCard[] {
    return listCards(this.meetingId).filter((card) => card.origin === "prep" && !card.dismissed && card.check === "none");
  }

  matches(question: string, also: ReadonlySet<string> = new Set()): MeetingCard[] {
    return listCards(this.meetingId).filter((card) => also.has(card.id) || sameQuestion(card.question, question));
  }

  earlier(question: string, also: ReadonlySet<string> = new Set()): MeetingCard | null {
    const answered = this.matches(question, also).filter((card) => card.answer !== "" && card.status !== "failed");
    const checked = answered.filter((card) => card.check === "confirmed" || card.check === "updated" || card.origin === "prep");
    return checked.at(-1) ?? answered.at(-1) ?? null;
  }

  preview(card: MeetingCard): void {
    this.publish({ ...card, updatedAt: this.now() });
  }

  save(card: MeetingCard, borrowed: MeetingCard | null = null): MeetingCard {
    const stored = { ...card, updatedAt: this.now() };
    saveCard(this.meetingId, stored);
    this.publish(borrowing(stored, borrowed));
    return stored;
  }

  add(draft: NewCard, borrowed: MeetingCard | null = null): MeetingCard {
    const at = this.now();
    return this.save({ check: "none", ...draft, id: randomUUID(), pinned: false, dismissed: false, createdAt: at, updatedAt: at }, borrowed);
  }

  settlePending(): void {
    for (const card of listCards(this.meetingId)) {
      if (card.status !== "pending" && card.check !== "running") continue;
      const status = card.status === "pending" ? (card.answer === "" ? "failed" : "ready") : card.status;
      this.save({ ...card, status, check: card.check === "running" ? "none" : card.check });
    }
  }
}
