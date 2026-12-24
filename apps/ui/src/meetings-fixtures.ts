import type { Meeting, MeetingAsset, MeetingCard, MeetingDetail, MeetingSegment, MeetingsStatus } from "./meetings-types";

export const meetingOf = (overrides: Partial<Meeting> = {}): Meeting => ({
  id: "m1",
  title: "Release planning",
  workspace: "api",
  sessionIds: [],
  focus: "",
  listenMe: true,
  listenOthers: true,
  voices: true,
  state: "listening",
  prep: "ready",
  warning: null,
  error: null,
  startedAt: 1_000,
  endedAt: null,
  costUsd: 0,
  ...overrides,
});

export const cardOf = (overrides: Partial<MeetingCard> = {}): MeetingCard => ({
  id: "c1",
  origin: "live",
  question: "When do we ship?",
  answer: "Next sprint.",
  confidence: "known",
  depth: "quick",
  status: "ready",
  sources: [],
  segmentId: null,
  pinned: false,
  dismissed: false,
  latencyMs: 900,
  createdAt: 10,
  updatedAt: 10,
  ...overrides,
});

export const segmentOf = (overrides: Partial<MeetingSegment> = {}): MeetingSegment => ({
  id: 1,
  channel: "others",
  startMs: 65_000,
  endMs: 67_000,
  text: "Can we ship on Friday?",
  sttMs: 400,
  queueMs: 100,
  personId: null,
  ...overrides,
});

export const assetOf = (overrides: Partial<MeetingAsset> = {}): MeetingAsset => ({
  id: "speech",
  name: "Speech model",
  publisher: "NVIDIA",
  license: "CC-BY-4.0",
  version: "v3",
  url: "https://huggingface.co/org/model.bin",
  sizeBytes: 2 * 1024 * 1024,
  sha256: "4d64e9e96c2792186d072fde0034df0ad670cf680a2f53069052ead827fd600e",
  optional: false,
  state: "missing",
  receivedBytes: 0,
  error: null,
  ...overrides,
});

export const statusOf = (overrides: Partial<MeetingsStatus> = {}): MeetingsStatus => ({
  ready: true,
  voicesReady: false,
  engineBinary: true,
  platformSupported: true,
  assets: [assetOf({ state: "ready" })],
  activeMeetingId: null,
  ...overrides,
});

export const detailOf = (overrides: Partial<MeetingDetail> = {}): MeetingDetail => ({
  meeting: meetingOf(),
  segments: [],
  cards: [],
  summary: null,
  people: [],
  ...overrides,
});
