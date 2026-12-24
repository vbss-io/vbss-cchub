export interface MeetingLimits {
  coalesceMs: number;
  echoHoldMs: number;
  echoSlackMs: number;
  joinGapMs: number;
  gateRepeatMs: number;
  streamEveryMs: number;
  answerTimeoutMs: number;
  answerWarmTimeoutMs: number;
  answerTurnsPerLane: number;
  checkTimeoutMs: number;
  checkQueue: number;
  maxMeetingMs: number;
  maxSilenceMs: number;
  tickMs: number;
  summaryEveryMs: number;
  quickTimeoutMs: number;
  quickCooldownMs: number;
  quickTurnsPerLane: number;
  prepTimeoutMs: number;
  deepTimeoutMs: number;
  summaryTimeoutMs: number;
  engineReadyTimeoutMs: number;
  engineStopTimeoutMs: number;
  splitTimeoutMs: number;
}

export const MEETING_LIMITS: MeetingLimits = {
  coalesceMs: 300,
  echoHoldMs: 700,
  echoSlackMs: 1000,
  joinGapMs: 1500,
  gateRepeatMs: 60_000,
  streamEveryMs: 200,
  answerTimeoutMs: 25_000,
  answerWarmTimeoutMs: 90_000,
  answerTurnsPerLane: 24,
  checkTimeoutMs: 90_000,
  checkQueue: 6,
  maxMeetingMs: 4 * 60 * 60_000,
  maxSilenceMs: 15 * 60_000,
  tickMs: 5000,
  summaryEveryMs: 3 * 60_000,
  quickTimeoutMs: 20_000,
  quickCooldownMs: 30_000,
  quickTurnsPerLane: 40,
  prepTimeoutMs: 4 * 60_000,
  deepTimeoutMs: 2 * 60_000,
  summaryTimeoutMs: 45_000,
  engineReadyTimeoutMs: 60_000,
  engineStopTimeoutMs: 8000,
  splitTimeoutMs: 2000,
};
