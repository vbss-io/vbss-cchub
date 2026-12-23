import { useSyncExternalStore } from "react";
import { levelPercent, type LevelStore } from "../../meetings-model";
import type { MeetingChannel } from "../../meetings-types";

interface Props {
  levels: LevelStore;
  meetingId: string;
  channel: MeetingChannel;
  label: string;
  active: boolean;
}

export function LevelMeter({ levels, meetingId, channel, label, active }: Props) {
  const rms = useSyncExternalStore(levels.subscribe, () => levels.get(meetingId, channel));
  const percent = active ? levelPercent(rms) : 0;
  return (
    <span className="meet__level">
      <span>{label}</span>
      <span className="meet__meter" role="meter" aria-label={`${label} level`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span className="meet__meterfill" style={{ width: `${percent}%` }} />
      </span>
    </span>
  );
}
