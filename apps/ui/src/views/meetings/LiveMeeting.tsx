import { transcriptionDelayMs, type LevelStore } from "../../meetings-model";
import type { Meeting, MeetingCard, MeetingDetail } from "../../meetings-types";
import { AskBox } from "./AskBox";
import { CardsPanel } from "./CardsPanel";
import { LiveHeader } from "./LiveHeader";
import { SummaryPanel } from "./SummaryPanel";
import { TranscriptPanel } from "./TranscriptPanel";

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
  return (
    <>
      <LiveHeader meeting={meeting} delayMs={transcriptionDelayMs(detail.segments)} levels={levels} onMeeting={onMeeting} />
      <SummaryPanel summary={detail.summary} />
      <div className="meet__split">
        <div className="meet__cols">
          <div className="meet__col">
            <AskBox meetingId={meeting.id} disabled={locked} onCard={apply} />
            <CardsPanel cards={detail.cards} actions={{ meetingId: meeting.id, locked, onCard: apply }} />
          </div>
          <TranscriptPanel segments={detail.segments} live />
        </div>
      </div>
    </>
  );
}
