import { dependentsOf } from "../routine-deps.js";
import type { RoutineSchedule } from "../routine-schedule.js";
import { getRoutineByAgent, getRoutineByChain, type RoutineRecord } from "../routine-store.js";
import { bad } from "./validation.js";

function assertNoWaiters(routine: RoutineRecord | null, schedule: RoutineSchedule | null): void {
  if (routine === null || schedule === null || schedule.kind !== "interval") return;
  const waiting = dependentsOf(routine.id);
  if (waiting.length === 0) return;
  const names = waiting.map((item) => `"${item.name}"`).join(", ");
  bad(`config.schedule cannot be an interval: ${names} ${waiting.length === 1 ? "waits" : "wait"} for the routine "${routine.name}". Remove that dependency in the Routines screen first, or use a daily or weekdays schedule.`);
}

export const assertAgentScheduleFree = (agentId: string, schedule: RoutineSchedule | null): void => assertNoWaiters(getRoutineByAgent(agentId), schedule);

export const assertChainScheduleFree = (chainId: string, schedule: RoutineSchedule | null): void => assertNoWaiters(getRoutineByChain(chainId), schedule);
