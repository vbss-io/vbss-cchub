import { controlMeeting } from "../../meetings-api";
import { useAction, useNow } from "../../meetings-hooks";
import { elapsedMs, formatClock, STATE_LABELS, type LevelStore } from "../../meetings-model";
import type { Meeting, MeetingState } from "../../meetings-types";
import { LevelMeter } from "./LevelMeter";

const STATE_TAGS: Record<MeetingState, string> = {
  starting: "tag--pend",
  listening: "tag--go",
  paused: "tag--idle",
  finishing: "tag--pend",
  done: "tag--muted",
  failed: "tag--hold",
};

function Elapsed({ meeting }: { meeting: Meeting }) {
  const now = useNow(meeting.endedAt === null);
  return (
    <span className="meet__elapsed" aria-label="Elapsed time">
      {formatClock(elapsedMs(meeting, now))}
    </span>
  );
}

interface Props {
  meeting: Meeting;
  delayMs: number | null;
  levels: LevelStore;
  onMeeting: (meeting: Meeting) => void;
}

export function LiveHeader({ meeting, delayMs, levels, onMeeting }: Props) {
  const action = useAction();
  const paused = meeting.state === "paused";
  const finishing = meeting.state === "finishing";
  const listening = meeting.state === "listening";
  const control = (verb: "pause" | "resume" | "stop") =>
    void action.run(async () => onMeeting(await controlMeeting(meeting.id, verb)), `Could not ${verb} the meeting.`);

  return (
    <header className="panel meet__head">
      <div className="meet__headtop">
        <div className="meet__headtitle">
          <h2 className="meet__title">{meeting.title}</h2>
          <p className="hint">{meeting.workspace}</p>
        </div>
        <div className="meet__row">
          <button type="button" className="act" disabled={action.busy || finishing || meeting.state === "starting"} onClick={() => control(paused ? "resume" : "pause")}>
            {paused ? "Resume" : "Pause"}
          </button>
          <button type="button" className="act act--danger" disabled={action.busy || finishing} onClick={() => control("stop")}>
            Stop
          </button>
        </div>
      </div>
      <div className="meet__row meet__row--wide">
        <span className={`tag ${STATE_TAGS[meeting.state]}`} role="status">
          {STATE_LABELS[meeting.state]}
        </span>
        <Elapsed meeting={meeting} />
        {meeting.listenMe && <LevelMeter levels={levels} meetingId={meeting.id} channel="me" label="Mic" active={listening} />}
        {meeting.listenOthers && <LevelMeter levels={levels} meetingId={meeting.id} channel="others" label="Computer" active={listening} />}
      </div>
      {delayMs !== null && (
        <p className="meet__warn" role="status">
          Transcription is running {Math.round(delayMs / 1000)}s behind.
        </p>
      )}
      {meeting.prep === "running" && <p className="hint">Reading the workspace. Listening has already started.</p>}
      {meeting.prep === "failed" && <p className="meet__warn">Workspace preparation failed. Cards are created without that context.</p>}
      {meeting.listenOthers && meeting.voices === false && <p className="hint">Voices are not being told apart.</p>}
      {meeting.warning && (
        <p className="meet__warn" role="status">
          {meeting.warning}
        </p>
      )}
      {meeting.error && (
        <p className="error" role="alert">
          {meeting.error}
        </p>
      )}
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
    </header>
  );
}
