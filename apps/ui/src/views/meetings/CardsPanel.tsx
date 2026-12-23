import { useEffect, useRef, useState } from "react";
import { visibleCards, type CardFilter } from "../../meetings-model";
import type { MeetingCard } from "../../meetings-types";
import { MeetingCardItem, type CardActions } from "./MeetingCardItem";

const FILTERS: readonly { key: CardFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pinned", label: "Pinned" },
];

function useNewCardAnnouncement(cards: readonly MeetingCard[]): string {
  const seen = useRef<Set<string> | null>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    if (seen.current === null) {
      seen.current = new Set(cards.map((card) => card.id));
      return;
    }
    const added = cards.filter((card) => !seen.current?.has(card.id));
    if (added.length === 0) return;
    for (const card of added) seen.current.add(card.id);
    setText(added.length === 1 ? `New card: ${added[0]?.question ?? ""}` : `${added.length} new cards`);
  }, [cards]);
  return text;
}

interface Props {
  cards: MeetingCard[];
  actions: Omit<CardActions, "onDismissed"> | null;
}

export function CardsPanel({ cards, actions }: Props) {
  const [filter, setFilter] = useState<CardFilter>("all");
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = visibleCards(cards, filter);
  const announcement = useNewCardAnnouncement(cards);
  const itemActions: CardActions | null = actions && { ...actions, onDismissed: () => heading.current?.focus() };

  return (
    <section className="meet__section meet__cards" aria-labelledby="meet-cards-title">
      <div className="meet__sectionhead">
        <h2 id="meet-cards-title" className="meet__title" ref={heading} tabIndex={-1}>
          Cards
        </h2>
        <div className="filters" role="group" aria-label="Filter cards">
          {FILTERS.map((item) => (
            <button key={item.key} type="button" className={`pill ${filter === item.key ? "pill--on" : ""}`} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <p className="meet__sr" aria-live="polite">
        {announcement}
      </p>
      {shown.length === 0 ? (
        <p className="hint">{filter === "pinned" ? "No pinned cards." : "No cards yet."}</p>
      ) : (
        <ul className="meet__cardlist">
          {shown.map((card) => (
            <MeetingCardItem key={card.id} card={card} actions={itemActions} />
          ))}
        </ul>
      )}
    </section>
  );
}
