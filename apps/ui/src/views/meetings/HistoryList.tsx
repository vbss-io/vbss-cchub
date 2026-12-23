import { elapsedMs, formatClock, STATE_LABELS } from "../../meetings-model";
import type { Meeting } from "../../meetings-types";

export function HistoryList({ meetings, onOpen }: { meetings: Meeting[]; onOpen: (id: string) => void }) {
  return (
    <section className="meet__section" aria-label="Meeting history">
      <h2 className="meet__title">History</h2>
      {meetings.length === 0 ? (
        <p className="hint">No past meetings yet.</p>
      ) : (
        <ul className="meet__history">
          {meetings.map((meeting) => (
            <li key={meeting.id}>
              <button type="button" className="meet__historyrow" onClick={() => onOpen(meeting.id)}>
                <span className="meet__historytitle">{meeting.title}</span>
                <span className="meet__historymeta">
                  {meeting.workspace} · {new Date(meeting.startedAt).toLocaleString()}
                  {meeting.endedAt !== null && ` · ${formatClock(elapsedMs(meeting, meeting.endedAt))}`}
                </span>
                <span className={`tag ${meeting.state === "failed" ? "tag--hold" : "tag--muted"}`}>{STATE_LABELS[meeting.state]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
