import { useId, useRef, useState } from "react";
import { groupCards, type CardFilter } from "../../meetings-model";
import type { MeetingCard } from "../../meetings-types";
import { MeetingCardItem, type CardActions } from "./MeetingCardItem";

const FILTERS: readonly { key: CardFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pinned", label: "Pinned" },
];

const NOTHING_FRESH: ReadonlySet<string> = new Set();
const NOBODY_ASKED: ReadonlyMap<string, string> = new Map();

interface Props {
  cards: MeetingCard[];
  actions: Omit<CardActions, "onDismissed"> | null;
  fresh?: ReadonlySet<string>;
  announcement?: string;
  askedBy?: ReadonlyMap<string, string>;
}

export function CardsPanel({ cards, actions, fresh = NOTHING_FRESH, announcement = "", askedBy = NOBODY_ASKED }: Props) {
  const [filter, setFilter] = useState<CardFilter>("all");
  const [open, setOpen] = useState(false);
  const preparedId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { live, prepared } = groupCards(cards, filter);
  const itemActions: CardActions | null = actions && { ...actions, onDismissed: () => heading.current?.focus() };
  const empty = filter === "pinned" ? "No pinned cards." : actions ? "No cards from the meeting yet. Cards answer what other people ask. To ask something yourself, say Claudio or type it." : "No cards from the meeting.";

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
      {live.length === 0 ? (
        <p className="hint">{empty}</p>
      ) : (
        <ul className="meet__cardlist meet__cardlist--live" aria-label="Cards from the meeting">
          {live.map((card) => (
            <MeetingCardItem key={card.id} card={card} actions={itemActions} fresh={fresh.has(card.id)} askedBy={askedBy.get(card.id)} />
          ))}
        </ul>
      )}
      {prepared.length > 0 && (
        <div className="meet__section">
          <button type="button" className="meet__prepared" aria-expanded={open} aria-controls={open ? preparedId : undefined} onClick={() => setOpen((value) => !value)}>
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
            Prepared before the meeting ({prepared.length})
          </button>
          {open && (
            <ul id={preparedId} className="meet__cardlist" aria-label="Prepared cards">
              {prepared.map((card) => (
                <MeetingCardItem key={card.id} card={card} actions={itemActions} askedBy={askedBy.get(card.id)} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
