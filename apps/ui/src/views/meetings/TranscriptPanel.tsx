import { useLayoutEffect, useRef, useState } from "react";
import { CHANNEL_LABELS, formatClock, isAtBottom } from "../../meetings-model";
import type { MeetingSegment } from "../../meetings-types";

export function TranscriptPanel({ segments, live }: { segments: MeetingSegment[]; live: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(live);

  useLayoutEffect(() => {
    const element = box.current;
    if (following && element) element.scrollTop = element.scrollHeight;
  }, [following, segments]);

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
                  <strong>{CHANNEL_LABELS[segment.channel]}</strong> {formatClock(segment.startMs)}
                </span>
                <span>{segment.text}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
