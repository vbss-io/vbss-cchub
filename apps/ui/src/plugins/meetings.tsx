import type { HubPlugin } from "./types";

function IconMeetings({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.5V21M8.5 21h7" />
    </svg>
  );
}

export const meetingsPlugin: HubPlugin = {
  id: "meetings",
  name: "Meetings",
  description: "Listens to a meeting you start, transcribes it on this PC and suggests answer cards.",
  core: false,
  featureKey: "meetings",
  views: [{ key: "meetings", label: "Meetings", icon: <IconMeetings />, subtitle: "Live transcript and answer cards for the meetings you start" }],
};
