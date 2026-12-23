export interface MeetingLimits {
  coalesceMs: number;
  meDelayMs: number;
  echoHoldMs: number;
  echoSlackMs: number;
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
  autoDeepenQueue: number;
  engineReadyTimeoutMs: number;
  engineStopTimeoutMs: number;
}

export const MEETING_LIMITS: MeetingLimits = {
  coalesceMs: 300,
  meDelayMs: 4000,
  echoHoldMs: 2000,
  echoSlackMs: 1000,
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
  autoDeepenQueue: 2,
  engineReadyTimeoutMs: 60_000,
  engineStopTimeoutMs: 8000,
};
