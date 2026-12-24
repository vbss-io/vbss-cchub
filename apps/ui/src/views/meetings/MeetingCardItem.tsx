import { useEffect, useState } from "react";
import { deepenMeetingCard, patchMeetingCard } from "../../meetings-api";
import { useAction } from "../../meetings-hooks";
import { CHECK_LABELS } from "../../meetings-model";
import type { MeetingCard } from "../../meetings-types";
import { CardAnswer } from "./CardAnswer";

export interface CardActions {
  meetingId: string;
  locked: boolean;
  onCard: (card: MeetingCard) => void;
  onDismissed: () => void;
}

export const NOTHING_NEW = "Go deeper did not return anything new. Try again in a moment, or ask a more specific question.";

function useDeepenOutcome(card: MeetingCard) {
  const [asked, setAsked] = useState<{ before: MeetingCard; started: boolean } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!asked) return;
    if (card.status === "pending") {
      if (!asked.started) setAsked({ ...asked, started: true });
      return;
    }
    if (!asked.started) return;
    const { before } = asked;
    if (card.status === "ready" && card.answer === before.answer && card.depth === before.depth && card.check === before.check) setNote(NOTHING_NEW);
    setAsked(null);
  }, [card, asked]);

  return {
    note,
    begin: () => {
      setNote(null);
      setAsked({ before: card, started: false });
    },
    cancel: () => setAsked(null),
  };
}

function CardBody({ card, live }: { card: MeetingCard; live: boolean }) {
  return (
    <div className="meet__body">
      {card.answer ? <CardAnswer answer={card.answer} /> : card.status === "pending" && <p className="hint">Answering...</p>}
      {card.status === "failed" && <p className="error">{live ? "Could not answer this question. Use Go deeper to try again." : "This question was not answered."}</p>}
    </div>
  );
}

interface Props {
  card: MeetingCard;
  actions: CardActions | null;
  fresh?: boolean;
  askedBy?: string | undefined;
}

export function MeetingCardItem({ card, actions, fresh = false, askedBy }: Props) {
  const action = useAction();
  const deepen = useDeepenOutcome(card);
  const checked = CHECK_LABELS[card.check ?? "none"];
  const run = (request: () => Promise<MeetingCard>, what: string, after?: () => void) =>
    void action.run(async () => {
      actions?.onCard(await request());
      after?.();
    }, what);
  const goDeeper = (meetingId: string) => {
    deepen.begin();
    run(async () => {
      try {
        return await deepenMeetingCard(meetingId, card.id);
      } catch (err) {
        deepen.cancel();
        throw err;
      }
    }, "Could not go deeper.");
  };

  return (
    <li className={`meet__card ${card.pinned ? "meet__card--pinned" : ""} ${fresh ? "meet__card--fresh" : ""}`} data-card={card.id} tabIndex={-1}>
      <article aria-label={card.question} aria-busy={card.status === "pending"}>
        <h3 className="meet__question">{card.question}</h3>
        {askedBy !== undefined && <p className="meet__asked">Asked by {askedBy}</p>}
        <CardBody card={card} live={actions !== null} />
        <div className="meet__row">
          <span className={`tag ${card.depth === "deep" ? "tag--unread" : "tag--muted"}`}>{card.depth}</span>
          {card.confidence === "check" && <span className="tag tag--pend">Check</span>}
          {card.pinned && <span className="tag tag--go">Pinned</span>}
          {card.status === "pending" && card.answer && <span className="meet__state">Answering...</span>}
          {checked && <span className={`meet__state meet__state--${card.check}`}>{checked}</span>}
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
              onClick={() => run(() => patchMeetingCard(actions.meetingId, card.id, { pinned: !card.pinned }), card.pinned ? "Could not unpin the card." : "Could not pin the card.")}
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
            <button type="button" className="act" disabled={action.busy || actions.locked || card.status === "pending"} onClick={() => goDeeper(actions.meetingId)}>
              Go deeper
            </button>
          </div>
        )}
        {action.error && (
          <p className="error" role="alert">
            {action.error}
          </p>
        )}
        {deepen.note && !action.error && (
          <p className="meet__warn" role="status">
            {deepen.note}
          </p>
        )}
      </article>
    </li>
  );
}
