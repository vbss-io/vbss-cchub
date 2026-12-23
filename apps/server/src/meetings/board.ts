import { randomUUID } from "node:crypto";
import { sameQuestion } from "./similarity.js";
import { getCard, listCards, saveCard } from "./store.js";
import type { MeetingCard } from "./types.js";

export type NewCard = Pick<MeetingCard, "origin" | "question" | "answer" | "confidence" | "depth" | "status" | "sources" | "segmentId" | "latencyMs">;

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

  find(question: string): MeetingCard | null {
    const matches = listCards(this.meetingId).filter((card) => sameQuestion(card.question, question));
    return matches.find((card) => !card.dismissed) ?? matches[0] ?? null;
  }

  save(card: MeetingCard): MeetingCard {
    const stored = { ...card, updatedAt: this.now() };
    saveCard(this.meetingId, stored);
    this.publish(stored);
    return stored;
  }

  add(draft: NewCard): MeetingCard {
    const at = this.now();
    return this.save({ ...draft, id: randomUUID(), pinned: false, dismissed: false, createdAt: at, updatedAt: at });
  }

  merge(draft: NewCard): MeetingCard {
    const match = this.find(draft.question);
    if (!match) return this.add(draft);
    const keep = draft.depth === "quick" && match.depth === "deep" && match.status !== "failed";
    return this.save({
      ...match,
      answer: keep ? match.answer : draft.answer,
      confidence: keep ? match.confidence : draft.confidence,
      sources: keep ? match.sources : draft.sources,
      depth: keep ? match.depth : draft.depth,
      status: keep ? match.status : draft.status,
      segmentId: draft.segmentId ?? match.segmentId,
      latencyMs: draft.latencyMs ?? match.latencyMs,
    });
  }

  absorb(targetId: string, duplicateId: string): boolean {
    const target = this.get(targetId);
    const duplicate = this.get(duplicateId);
    if (!target || !duplicate || target.id === duplicate.id) return false;
    this.save({ ...duplicate, dismissed: true, pinned: false, status: "ready" });
    this.save({
      ...target,
      question: duplicate.question,
      segmentId: duplicate.segmentId ?? target.segmentId,
      latencyMs: duplicate.latencyMs ?? target.latencyMs,
      pinned: target.pinned || duplicate.pinned,
      dismissed: false,
    });
    return true;
  }

  settlePending(): void {
    for (const card of listCards(this.meetingId)) {
      if (card.status === "pending") this.save({ ...card, status: card.answer === "" ? "failed" : "ready" });
    }
  }
}
