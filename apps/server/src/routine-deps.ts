import { hasSlotOnLocalDay, localDayBounds } from "./routine-schedule.js";
import { getRoutine, hasSettledRunBetween, listRoutines, type RoutineRecord } from "./routine-store.js";

export function pendingDependencies(routine: RoutineRecord, at: number): RoutineRecord[] {
  const { start, end } = localDayBounds(at);
  const pending: RoutineRecord[] = [];
  for (const id of routine.waitFor) {
    if (id === routine.id) continue;
    const dependency = getRoutine(id);
    if (!dependency || !dependency.enabled || !hasSlotOnLocalDay(dependency.schedule, at)) continue;
    if (!hasSettledRunBetween(dependency.id, start, end)) pending.push(dependency);
  }
  return pending;
}

function reaches(fromId: string, targetId: string, seen: Set<string>): boolean {
  if (fromId === targetId) return true;
  if (seen.has(fromId)) return false;
  seen.add(fromId);
  const routine = getRoutine(fromId);
  return routine ? routine.waitFor.some((next) => reaches(next, targetId, seen)) : false;
}

export function dependencyError(routineId: string | null, waitFor: string[]): string | null {
  for (const id of waitFor) {
    if (routineId !== null && id === routineId) return "a routine cannot wait for itself";
    const dependency = getRoutine(id);
    if (!dependency) return `waitFor: routine not found: ${id}`;
    if (dependency.schedule.kind === "interval") return `"${dependency.name}" runs on an interval schedule and cannot be waited for`;
    if (routineId !== null && reaches(dependency.id, routineId, new Set())) return `waiting for "${dependency.name}" would create a cycle`;
  }
  return null;
}

export function dependentsOf(routineId: string): RoutineRecord[] {
  return listRoutines().filter((routine) => routine.id !== routineId && routine.waitFor.includes(routineId));
}
