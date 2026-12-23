import { deepenMeetingCard, patchMeetingCard } from "../../meetings-api";
import { useAction } from "../../meetings-hooks";
import type { MeetingCard } from "../../meetings-types";

export interface CardActions {
  meetingId: string;
  locked: boolean;
  onCard: (card: MeetingCard) => void;
  onDismissed: () => void;
}

export function MeetingCardItem({ card, actions }: { card: MeetingCard; actions: CardActions | null }) {
  const action = useAction();
  const run = (request: () => Promise<MeetingCard>, fallback: string, after?: () => void) =>
    void action.run(async () => {
      actions?.onCard(await request());
      after?.();
    }, fallback);

  return (
    <li className={`meet__card ${card.pinned ? "meet__card--pinned" : ""}`}>
      <article aria-label={card.question} aria-busy={card.status === "pending"}>
        <h3 className="meet__question">{card.question}</h3>
        {card.status === "pending" && <p className="hint">Thinking...</p>}
        {card.status === "failed" && <p className="error">Could not answer this question.</p>}
        {card.answer && <p className="meet__answer">{card.answer}</p>}
        <div className="meet__row">
          <span className={`tag ${card.depth === "deep" ? "tag--unread" : "tag--muted"}`}>{card.depth}</span>
          {card.confidence === "check" && <span className="tag tag--pend">Check</span>}
          {card.pinned && <span className="tag tag--go">Pinned</span>}
        </div>
        {card.sources.length > 0 && (
          <ul className="meet__sources" aria-label="Sources">
            {card.sources.map((source, index) => (
              <li key={`${index}-${source}`}>
                <code>{source}</code>
              </li>
            ))}
          </ul>
        )}
        {actions && (
          <div className="meet__row meet__cardactions">
            <button
              type="button"
              className="act"
              aria-pressed={card.pinned}
              disabled={action.busy}
              onClick={() => run(() => patchMeetingCard(actions.meetingId, card.id, { pinned: !card.pinned }), "Could not pin the card.")}
            >
              {card.pinned ? "Unpin" : "Pin"}
            </button>
            <button
              type="button"
              className="act"
              disabled={action.busy}
              onClick={() => run(() => patchMeetingCard(actions.meetingId, card.id, { dismissed: true }), "Could not dismiss the card.", actions.onDismissed)}
            >
              Dismiss
            </button>
            <button
              type="button"
              className="act"
              disabled={action.busy || actions.locked || card.status === "pending"}
              onClick={() => run(() => deepenMeetingCard(actions.meetingId, card.id), "Could not go deeper.")}
            >
              Go deeper
            </button>
          </div>
        )}
        {action.error && (
          <p className="error" role="alert">
            {action.error}
          </p>
        )}
      </article>
    </li>
  );
}
