export type AssetState = "missing" | "downloading" | "verifying" | "ready" | "invalid";

export interface MeetingAsset {
  id: "engine" | "speech" | "vad" | "voice-runtime" | "voice-model";
  name: string;
  publisher: string;
  license: string;
  version: string;
  url: string;
  sizeBytes: number;
  sha256: string;
  optional: boolean;
  state: AssetState;
  receivedBytes: number;
  error: string | null;
}

export interface MeetingsStatus {
  ready: boolean;
  voicesReady: boolean;
  engineBinary: boolean;
  platformSupported: boolean;
  assets: MeetingAsset[];
  activeMeetingId: string | null;
}

export type MeetingState = "starting" | "listening" | "paused" | "finishing" | "done" | "failed";

export interface StartMeetingInput {
  title?: string;
  workspace: string;
  sessionIds?: string[];
  focus?: string;
  participants?: string;
  listenMe: boolean;
  listenOthers: boolean;
}

export interface Meeting {
  id: string;
  title: string;
  workspace: string;
  sessionIds: string[];
  focus: string;
  participants?: string;
  listenMe: boolean;
  listenOthers: boolean;
  voices: boolean;
  state: MeetingState;
  prep: "running" | "ready" | "failed";
  warning: string | null;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
  costUsd: number;
}

export type MeetingChannel = "me" | "others";

export interface MeetingSegment {
  id: number;
  channel: MeetingChannel;
  startMs: number;
  endMs: number;
  text: string;
  sttMs: number;
  queueMs: number;
  personId: number | null;
}

export interface MeetingPersonLabel {
  id: number;
  name: string | null;
  number?: number;
}

export interface SegmentPerson {
  id: number;
  personId: number | null;
}

export type CardCheck = "none" | "running" | "confirmed" | "updated";

export interface MeetingCard {
  id: string;
  origin: "prep" | "live" | "manual";
  question: string;
  answer: string;
  confidence: "known" | "check";
  depth: "quick" | "deep";
  status: "pending" | "ready" | "failed";
  check?: CardCheck;
  sources: string[];
  segmentId: number | null;
  pinned: boolean;
  dismissed: boolean;
  latencyMs: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface MeetingPerson {
  name: string;
  role: string;
  evidence: string;
}

export interface MeetingSummary {
  overview: string;
  decisions: string[];
  actions: string[];
  openQuestions: string[];
  people?: MeetingPerson[];
  updatedAt: number;
}

export interface MeetingDetail {
  meeting: Meeting;
  segments: MeetingSegment[];
  cards: MeetingCard[];
  summary: MeetingSummary | null;
  people: MeetingPersonLabel[];
}

export type MeetingEvent =
  | { kind: "assets"; status: MeetingsStatus }
  | { kind: "meeting"; meeting: Meeting }
  | { kind: "segment"; meetingId: string; segment: MeetingSegment }
  | { kind: "card"; meetingId: string; card: MeetingCard }
  | { kind: "people"; meetingId: string; people: MeetingPersonLabel[]; segments: SegmentPerson[] }
  | { kind: "summary"; meetingId: string; summary: MeetingSummary }
  | { kind: "level"; meetingId: string; channel: MeetingChannel; rms: number }
  | { kind: "deleted"; meetingId: string };

export type MeetingMessage = MeetingEvent | { kind: "reconnect" };

export type MeetingsSubscribe = (listener: (message: MeetingMessage) => void) => () => void;
