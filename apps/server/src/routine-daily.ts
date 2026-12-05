import { DailyBusyError, generateDaily } from "./daily.js";
import { db } from "./db.js";
import { BadRequestError } from "./delegation-launch.js";
import { activeDailyTask, getSettings, getTask } from "./delegation-store.js";
import type { TaskRecord } from "./delegation-types.js";
import { localDate } from "./second-brain.js";

export class RoutineSkip extends Error {}

type Statement = ReturnType<typeof db.prepare>;

let completedDailyStmt: Statement | null = null;

function completedDailyQuery(): Statement {
  completedDailyStmt ??= db.prepare(`SELECT 1 AS hit FROM hub_tasks WHERE created_by = 'daily' AND daily_date = ? AND status = 'completed' LIMIT 1`);
  return completedDailyStmt;
}

export function dailyGeneratedFor(date: string): boolean {
  return completedDailyQuery().get(date) !== undefined;
}

export function launchDailyAction(options: { manual: boolean; now: number }): TaskRecord {
  const settings = getSettings();
  if (!settings.features.daily) throw new RoutineSkip("the daily feature is off");
  if (!settings.secondBrainRoot) throw new RoutineSkip("the second brain root is not set");
  const date = localDate(new Date(options.now));
  if (activeDailyTask(date)) throw new RoutineSkip(`daily note for ${date} already running`);
  if (!options.manual && dailyGeneratedFor(date)) throw new RoutineSkip(`daily note for ${date} already generated today`);
  let taskId: string;
  try {
    taskId = generateDaily(date, null).taskId;
  } catch (err) {
    if (err instanceof DailyBusyError) throw new RoutineSkip(`daily note for ${date} already running`);
    if (err instanceof BadRequestError) throw new RoutineSkip(err.message);
    throw err;
  }
  const task = getTask(taskId);
  if (!task) throw new Error("the daily task was not created");
  return task;
}
