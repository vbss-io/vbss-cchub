import type { CardCheck, Meeting, MeetingAsset, MeetingCard, MeetingChannel, MeetingDetail, MeetingEvent, MeetingPersonLabel, MeetingSegment, MeetingState, MeetingsStatus, StartMeetingInput } from "./meetings-types";

export const DELAY_WARNING_MS = 5000;
const BOTTOM_SLACK_PX = 16;

export interface MeetingsData {
  status: MeetingsStatus | null;
  meetings: Meeting[] | null;
  detail: MeetingDetail | null;
  deletedId: string | null;
}

export type MeetingsAction =
  | { type: "overview"; status: MeetingsStatus; meetings: Meeting[]; replay: MeetingEvent[] }
  | { type: "detail"; detail: MeetingDetail; replay: MeetingEvent[] }
  | { type: "started"; detail: MeetingDetail }
  | { type: "event"; event: MeetingEvent };

export const EMPTY_DATA: MeetingsData = { status: null, meetings: null, detail: null, deletedId: null };

const ACTIVE_STATES: ReadonlySet<MeetingState> = new Set<MeetingState>(["starting", "listening", "paused", "finishing"]);

export const isActive = (state: MeetingState): boolean => ACTIVE_STATES.has(state);

export const STATE_LABELS: Record<MeetingState, string> = {
  starting: "Starting",
  listening: "Listening",
  paused: "Paused",
  finishing: "Finishing",
  done: "Done",
  failed: "Failed",
};

const movesBack = (current: MeetingState, next: MeetingState): boolean =>
  (!isActive(current) && isActive(next)) || (current === "finishing" && next !== "finishing" && isActive(next));

const byStart = (a: Meeting, b: Meeting): number => b.startedAt - a.startedAt || b.id.localeCompare(a.id);

export function upsertMeeting(list: readonly Meeting[], meeting: Meeting): Meeting[] {
  const current = list.find((item) => item.id === meeting.id);
  if (current && movesBack(current.state, meeting.state)) return [...list];
  return [...list.filter((item) => item.id !== meeting.id), meeting].sort(byStart);
}

export function upsertSegment(list: readonly MeetingSegment[], segment: MeetingSegment): MeetingSegment[] {
  return [...list.filter((item) => item.id !== segment.id), segment].sort((a, b) => a.id - b.id);
}

const blanksStream = (current: MeetingCard, next: MeetingCard): boolean =>
  next.status === "pending" && next.answer === "" && current.status === "pending" && current.answer !== "" && next.updatedAt <= current.updatedAt;

export function upsertCard(list: readonly MeetingCard[], card: MeetingCard): MeetingCard[] {
  const index = list.findIndex((item) => item.id === card.id);
  if (index < 0) return [...list, card];
  const current = list[index];
  if (current && (current.updatedAt > card.updatedAt || blanksStream(current, card))) return [...list];
  return list.map((item, at) => (at === index ? card : item));
}

export const personName = (person: MeetingPersonLabel): string => person.name ?? `Person ${person.number ?? person.id}`;

export function speakerName(people: readonly MeetingPersonLabel[], personId: number | null): string | null {
  const person = people.find((item) => item.id === personId);
  return person ? personName(person) : null;
}

const SPEAKER_TONES = 5;

export const speakerTone = (personId: number): number => (personId - 1) % SPEAKER_TONES;

export function askedBy(detail: Pick<MeetingDetail, "cards" | "segments" | "people">): Map<string, string> {
  const lines = new Map(detail.segments.map((segment) => [segment.id, segment.personId]));
  const asked = new Map<string, string>();
  for (const card of detail.cards) {
    const name = card.segmentId === null ? null : speakerName(detail.people, lines.get(card.segmentId) ?? null);
    if (name !== null) asked.set(card.id, name);
  }
  return asked;
}

function relabel(list: MeetingSegment[], changes: readonly { id: number; personId: number | null }[]): MeetingSegment[] {
  const next = new Map(changes.map((change) => [change.id, change.personId]));
  return list.map((segment) => {
    const personId = next.get(segment.id);
    return personId === undefined ? segment : { ...segment, personId };
  });
}

function activeAfter(activeId: string | null, meeting: Meeting): string | null {
  if (isActive(meeting.state)) return meeting.id;
  return activeId === meeting.id ? null : activeId;
}

const onDetail = (data: MeetingsData, meetingId: string, change: (detail: MeetingDetail) => MeetingDetail): MeetingsData =>
  data.detail && data.detail.meeting.id === meetingId ? { ...data, detail: change(data.detail) } : data;

function applyMeeting(data: MeetingsData, meeting: Meeting): MeetingsData {
  const known = data.meetings?.find((item) => item.id === meeting.id) ?? (data.detail?.meeting.id === meeting.id ? data.detail.meeting : null);
  if (known && movesBack(known.state, meeting.state)) return data;
  const next = {
    ...data,
    meetings: data.meetings === null ? null : upsertMeeting(data.meetings, meeting),
    status: data.status === null ? null : { ...data.status, activeMeetingId: activeAfter(data.status.activeMeetingId, meeting) },
  };
  return onDetail(next, meeting.id, (detail) => ({ ...detail, meeting }));
}

export function applyEvent(data: MeetingsData, event: MeetingEvent): MeetingsData {
  switch (event.kind) {
    case "assets":
      return { ...data, status: event.status };
    case "meeting":
      return applyMeeting(data, event.meeting);
    case "segment":
      return onDetail(data, event.meetingId, (detail) => ({ ...detail, segments: upsertSegment(detail.segments, event.segment) }));
    case "people":
      return onDetail(data, event.meetingId, (detail) => ({ ...detail, people: event.people, segments: relabel(detail.segments, event.segments) }));
    case "card":
      return onDetail(data, event.meetingId, (detail) => ({ ...detail, cards: upsertCard(detail.cards, event.card) }));
    case "summary":
      return onDetail(data, event.meetingId, (detail) =>
        detail.summary && detail.summary.updatedAt > event.summary.updatedAt ? detail : { ...detail, summary: event.summary },
      );
    case "deleted":
      return {
        status: data.status && data.status.activeMeetingId === event.meetingId ? { ...data.status, activeMeetingId: null } : data.status,
        meetings: data.meetings?.filter((item) => item.id !== event.meetingId) ?? null,
        detail: data.detail?.meeting.id === event.meetingId ? null : data.detail,
        deletedId: event.meetingId,
      };
    case "level":
      return data;
  }
}

export function meetingsReducer(data: MeetingsData, action: MeetingsAction): MeetingsData {
  switch (action.type) {
    case "overview":
      return action.replay.reduce(applyEvent, { ...data, status: action.status, meetings: [...action.meetings].sort(byStart) });
    case "detail":
      return action.replay.reduce(applyEvent, { ...data, detail: action.detail });
    case "started":
      return applyMeeting({ ...data, detail: action.detail }, action.detail.meeting);
    case "event":
      return applyEvent(data, action.event);
  }
}

export type CardFilter = "all" | "pinned";

export interface CardGroups {
  live: MeetingCard[];
  prepared: MeetingCard[];
}

const byPinThenNewest = (a: MeetingCard, b: MeetingCard): number => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt || b.id.localeCompare(a.id);

export const isPreparedOnly = (card: MeetingCard): boolean => card.origin === "prep" && !card.pinned;

export function groupCards(cards: readonly MeetingCard[], filter: CardFilter): CardGroups {
  const shown = cards.filter((card) => !card.dismissed && (filter === "all" || card.pinned)).sort(byPinThenNewest);
  return { live: shown.filter((card) => !isPreparedOnly(card)), prepared: shown.filter(isPreparedOnly) };
}

export interface AnswerBlock {
  kind: "text" | "list";
  lines: string[];
}

export function answerBlocks(answer: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let open: AnswerBlock | null = null;
  for (const raw of answer.split("\n")) {
    const line = raw.trim();
    const item = /^-(\s+|$)/.exec(line);
    const kind = item ? "list" : "text";
    const text = item ? line.slice(item[0].length) : line;
    if (!line) {
      open = null;
      continue;
    }
    if (!open || open.kind !== kind) {
      open = { kind, lines: [] };
      blocks.push(open);
    }
    if (text) open.lines.push(text);
  }
  return blocks.filter((block) => block.lines.length > 0);
}

export const CHECK_LABELS: Record<CardCheck, string | null> = {
  none: null,
  running: "Checking files...",
  confirmed: "Checked in files",
  updated: "Updated after checking",
};

const ADVICE: Record<number, string> = {
  400: "Check what you typed and try again.",
  404: "Reload the page and try again.",
  409: "Check the meeting state at the top.",
  412: "Download and verify the files again.",
};

const statusOfError = (err: unknown): number | null =>
  typeof err === "object" && err !== null && "status" in err && typeof err.status === "number" ? err.status : null;

export function failureText(what: string, err: unknown): string {
  const status = statusOfError(err);
  if (status === null) return `${what} The Hub did not answer. Check that it is running, then try again.`;
  const reason = err instanceof Error ? err.message.trim() : "";
  const sentence = reason ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}${/[.!?]$/.test(reason) ? "" : "."} ` : "";
  return `${what} ${sentence}${ADVICE[status] ?? "Try again in a moment."}`;
}

export function isOutOfView(rect: { top: number }, coveredTop: number, viewportHeight: number): boolean {
  return rect.top < coveredTop - 1 || rect.top > viewportHeight - 40;
}

export function elapsedMs(meeting: Pick<Meeting, "startedAt" | "endedAt">, now: number): number {
  return Math.max(0, (meeting.endedAt ?? now) - meeting.startedAt);
}

export function formatClock(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

export function transcriptionDelayMs(segments: readonly MeetingSegment[]): number | null {
  const latest = segments[segments.length - 1];
  if (!latest) return null;
  const delay = latest.queueMs + latest.sttMs;
  return delay > DELAY_WARNING_MS ? delay : null;
}

export const levelPercent = (rms: number): number => Math.round(Math.min(1, Math.sqrt(Math.max(0, rms))) * 100);

export const isAtBottom = (scrollTop: number, scrollHeight: number, clientHeight: number): boolean =>
  scrollHeight - scrollTop - clientHeight <= BOTTOM_SLACK_PX;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function originHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const shortHash = (sha256: string): string => sha256.slice(0, 12);

export const downloadPercent = (asset: Pick<MeetingAsset, "receivedBytes" | "sizeBytes">): number =>
  asset.sizeBytes > 0 ? Math.min(100, Math.floor((asset.receivedBytes / asset.sizeBytes) * 100)) : 0;

export interface AssetsProgress {
  busy: boolean;
  pending: boolean;
  failed: boolean;
}

export function assetsProgress(assets: readonly MeetingAsset[]): AssetsProgress {
  return {
    busy: assets.some((asset) => asset.state === "downloading" || asset.state === "verifying"),
    pending: assets.some((asset) => asset.state !== "ready"),
    failed: assets.some((asset) => asset.state === "invalid" || asset.error !== null),
  };
}

export interface StartForm {
  title: string;
  workspace: string;
  sessionIds: string[];
  focus: string;
  participants: string;
  listenMe: boolean;
  listenOthers: boolean;
}

export const EMPTY_FORM: StartForm = { title: "", workspace: "", sessionIds: [], focus: "", participants: "", listenMe: true, listenOthers: true };

export interface StartErrors {
  workspace?: string;
  listen?: string;
}

export function validateStart(form: StartForm): StartErrors {
  const errors: StartErrors = {};
  if (form.workspace.length === 0) errors.workspace = "Pick a workspace.";
  if (!form.listenMe && !form.listenOthers) errors.listen = "Turn on at least one audio source.";
  return errors;
}

export function toStartInput(form: StartForm): StartMeetingInput {
  const title = form.title.trim();
  const focus = form.focus.trim();
  const participants = form.participants.trim();
  return {
    workspace: form.workspace,
    listenMe: form.listenMe,
    listenOthers: form.listenOthers,
    ...(title ? { title } : {}),
    ...(focus ? { focus } : {}),
    ...(participants ? { participants } : {}),
    ...(form.sessionIds.length > 0 ? { sessionIds: form.sessionIds } : {}),
  };
}

export const CHANNEL_LABELS: Record<MeetingChannel, string> = { me: "Me", others: "Others" };

export function exportFileName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "meeting"}.md`;
}

export interface LevelStore {
  subscribe: (listener: () => void) => () => void;
  get: (meetingId: string, channel: MeetingChannel) => number;
  set: (meetingId: string, channel: MeetingChannel, rms: number) => void;
}

export function createLevelStore(): LevelStore {
  const values = new Map<string, number>();
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (meetingId, channel) => values.get(`${meetingId}:${channel}`) ?? 0,
    set: (meetingId, channel, rms) => {
      values.set(`${meetingId}:${channel}`, rms);
      for (const listener of listeners) listener();
    },
  };
}
