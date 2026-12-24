import { useRef } from "react";
import { askedBy, transcriptionDelayMs, type LevelStore } from "../../meetings-model";
import type { Meeting, MeetingCard, MeetingDetail } from "../../meetings-types";
import { AskBox } from "./AskBox";
import { CardsPanel } from "./CardsPanel";
import { LiveHeader } from "./LiveHeader";
import { SummaryPanel } from "./SummaryPanel";
import { TranscriptPanel } from "./TranscriptPanel";
import { useCardArrivals } from "./use-card-arrivals";

interface Props {
  detail: MeetingDetail;
  levels: LevelStore;
  onMeeting: (meeting: Meeting) => void;
  onCard: (meetingId: string, card: MeetingCard) => void;
}

export function LiveMeeting({ detail, levels, onMeeting, onCard }: Props) {
  const { meeting } = detail;
  const locked = meeting.state === "finishing";
  const apply = (card: MeetingCard) => onCard(meeting.id, card);
  const dock = useRef<HTMLDivElement>(null);
  const arrivals = useCardArrivals(detail.cards, dock);
  return (
    <>
      <LiveHeader meeting={meeting} delayMs={transcriptionDelayMs(detail.segments)} levels={levels} onMeeting={onMeeting} />
      <SummaryPanel summary={detail.summary} />
      <div className="meet__dock" ref={dock}>
        <AskBox meetingId={meeting.id} disabled={locked} onCard={apply} />
        {arrivals.unseen && (
          <button type="button" className="act act--focus meet__newcard" onClick={arrivals.jump}>
            New card
          </button>
        )}
      </div>
      <div className="meet__split">
        <div className="meet__cols meet__cols--live">
          <div className="meet__col">
            <CardsPanel cards={detail.cards} actions={{ meetingId: meeting.id, locked, onCard: apply }} fresh={arrivals.fresh} announcement={arrivals.announcement} askedBy={askedBy(detail)} />
          </div>
          <TranscriptPanel meetingId={meeting.id} segments={detail.segments} people={detail.people} live learns={meeting.voices && meeting.state !== "finishing"} />
        </div>
      </div>
    </>
  );
}
