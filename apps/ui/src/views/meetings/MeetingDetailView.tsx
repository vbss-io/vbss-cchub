import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { deleteMeeting, downloadMarkdown, fetchMeetingExport } from "../../meetings-api";
import { useAction } from "../../meetings-hooks";
import { askedBy, elapsedMs, exportFileName, formatClock, STATE_LABELS } from "../../meetings-model";
import type { MeetingDetail } from "../../meetings-types";
import { CardsPanel } from "./CardsPanel";
import { SummaryPanel } from "./SummaryPanel";
import { TranscriptPanel } from "./TranscriptPanel";

interface Props {
  detail: MeetingDetail;
  onBack: () => void;
  onDeleted: () => void;
}

export function MeetingDetailView({ detail, onBack, onDeleted }: Props) {
  const { meeting } = detail;
  const [confirming, setConfirming] = useState(false);
  const action = useAction();
  const exportMarkdown = () =>
    void action.run(async () => downloadMarkdown(exportFileName(meeting.title), await fetchMeetingExport(meeting.id)), "Could not export the meeting.");
  const remove = () => {
    setConfirming(false);
    void action.run(async () => {
      await deleteMeeting(meeting.id);
      onDeleted();
    }, "Could not delete the meeting.");
  };

  return (
    <>
      <header className="panel meet__head">
        <div className="meet__headtop">
          <div className="meet__headtitle">
            <h2 className="meet__title">{meeting.title}</h2>
            <p className="hint">
              {meeting.workspace} · {new Date(meeting.startedAt).toLocaleString()}
              {meeting.endedAt !== null && ` · ${formatClock(elapsedMs(meeting, meeting.endedAt))}`}
            </p>
          </div>
          <div className="meet__row">
            <button type="button" className="act" onClick={onBack}>
              Back to meetings
            </button>
            <button type="button" className="act" disabled={action.busy} onClick={exportMarkdown}>
              Export .md
            </button>
            <button type="button" className="act act--danger" disabled={action.busy} onClick={() => setConfirming(true)}>
              Delete
            </button>
          </div>
        </div>
        <div className="meet__row">
          <span className={`tag ${meeting.state === "failed" ? "tag--hold" : "tag--muted"}`}>{STATE_LABELS[meeting.state]}</span>
        </div>
        {meeting.focus && <p className="meet__focus">Focus: {meeting.focus}</p>}
        {meeting.participants && <p className="meet__focus">Participants: {meeting.participants}</p>}
        {meeting.warning && <p className="meet__warn">{meeting.warning}</p>}
        {meeting.error && <p className="error">{meeting.error}</p>}
        {action.error && (
          <p className="error" role="alert">
            {action.error}
          </p>
        )}
      </header>
      <SummaryPanel summary={detail.summary} open />
      <div className="meet__split">
        <div className="meet__cols">
          <div className="meet__col">
            <CardsPanel cards={detail.cards} actions={null} askedBy={askedBy(detail)} />
          </div>
          <TranscriptPanel meetingId={meeting.id} segments={detail.segments} people={detail.people} live={false} learns={false} />
        </div>
      </div>
      {confirming && (
        <ConfirmDialog
          title="Delete meeting"
          body={`Delete "${meeting.title}" with its transcript and cards? This removes it from the Hub. Daily database backups may keep a copy for up to 7 days.`}
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={remove}
        />
      )}
    </>
  );
}
