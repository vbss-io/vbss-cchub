import { useLayoutEffect, useRef, useState } from "react";
import { CHANNEL_LABELS, formatClock, isAtBottom, speakerName, speakerTone } from "../../meetings-model";
import type { MeetingPersonLabel, MeetingSegment } from "../../meetings-types";
import { PersonMenu } from "./PersonMenu";

interface Props {
  meetingId: string;
  segments: MeetingSegment[];
  people: MeetingPersonLabel[];
  live: boolean;
  learns: boolean;
}

interface OpenMenu {
  segmentId: number;
  personId: number | null;
  anchor: HTMLButtonElement;
}

export function TranscriptPanel({ meetingId, segments, people, live, learns }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(live);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const line = menu && segments.find((segment) => segment.id === menu.segmentId);

  useLayoutEffect(() => {
    const element = box.current;
    if (following && !menu && element) element.scrollTop = element.scrollHeight;
  }, [following, segments, menu]);

  const close = (restoreFocus: boolean) => {
    if (restoreFocus && menu?.anchor.isConnected) menu.anchor.focus({ preventScroll: true });
    setMenu(null);
  };

  const who = (segment: MeetingSegment) => {
    if (segment.channel !== "others" || people.length === 0) return <strong>{CHANNEL_LABELS[segment.channel]}</strong>;
    const name = speakerName(people, segment.personId);
    const open = menu?.segmentId === segment.id;
    return (
      <button
        type="button"
        className={`meet__who ${name !== null && segment.personId !== null ? `meet__who--${speakerTone(segment.personId)}` : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${name ?? CHANNEL_LABELS.others}, who said the line at ${formatClock(segment.startMs)}`}
        onClick={(event) => setMenu(open ? null : { segmentId: segment.id, personId: name === null ? null : segment.personId, anchor: event.currentTarget })}
      >
        {name ?? CHANNEL_LABELS.others}
      </button>
    );
  };

  return (
    <section className="meet__section meet__transcript" aria-labelledby="meet-transcript-title">
      <div className="meet__sectionhead">
        <h2 id="meet-transcript-title" className="meet__title">
          Transcript
        </h2>
        {live && !following && (
          <button type="button" className="act" onClick={() => setFollowing(true)}>
            Jump to latest
          </button>
        )}
      </div>
      <div
        ref={box}
        className="meet__scroll"
        role="region"
        aria-label="Transcript lines"
        tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (live) setFollowing(isAtBottom(element.scrollTop, element.scrollHeight, element.clientHeight));
        }}
      >
        {segments.length === 0 ? (
          <p className="hint">Nothing transcribed yet.</p>
        ) : (
          <ol className="meet__lines">
            {segments.map((segment) => (
              <li key={segment.id} className={`meet__line meet__line--${segment.channel}`}>
                <span className="meet__linemeta">
                  {who(segment)} {formatClock(segment.startMs)}
                </span>
                <span>{segment.text}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
      {menu && line && (
        <PersonMenu
          key={menu.segmentId}
          meetingId={meetingId}
          segmentId={menu.segmentId}
          personId={menu.personId}
          linePersonId={line.personId}
          people={people}
          anchor={menu.anchor}
          learns={learns}
          onClose={close}
        />
      )}
    </section>
  );
}
