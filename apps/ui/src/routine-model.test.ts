import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  buildManagedPayload,
  buildPayload,
  catchUpLabel,
  catchUpOptions,
  conditionsNote,
  describeSchedule,
  emptyRoutineForm,
  formFromRoutine,
  formProblem,
  formatClock,
  formatLocalTime,
  gateNote,
  creatorLabel,
  isRoutineTask,
  markAll,
  markItem,
  nextFireLabel,
  parseStartDelay,
  routineIdOfTask,
  RUN_STATUS_LABEL,
  runDetail,
  runTone,
  scheduleFromForm,
  sessionsBadgeWithRoutines,
  routineFailureNotice,
  shouldNotifyTask,
  startDelayLine,
  START_DELAY_MINUTES_MAX,
  START_DELAY_MINUTES_MIN,
  targetLabel,
  toggleDay,
  waitableRoutines,
  waitsForFolder,
  unreadOf,
  WEEKDAY_SHORT,
  type RoutineForm,
} from "./routine-model";
import type { CostTotals, RoutineRecord, RoutineRunRecord } from "./types";

const at = (day: number, hour: number, minute = 0): number => new Date(2026, 10, day, hour, minute).getTime();

const noCost: CostTotals = { costUsd: null, tokensIn: null, tokensOut: null, runs: 0, pricedRuns: 0 };

const filled = (patch: Partial<RoutineForm> = {}): RoutineForm => ({ ...emptyRoutineForm("acme"), name: "Morning triage", prompt: "Check the board", ...patch });

const routine = (patch: Partial<RoutineRecord> = {}): RoutineRecord => ({
  id: "r1",
  name: "Morning triage",
  prompt: "Check the board",
  workspace: "acme",
  repo: null,
  cwd: null,
  runner: "claude",
  model: null,
  schedule: { kind: "daily", time: "09:00" },
  enabled: true,
  anchorAt: 0,
  nextFireAt: null,
  lastFiredAt: null,
  createdAt: 0,
  updatedAt: 0,
  agentId: null,
  chainId: null,
  action: "default",
  onlyIfActivity: false,
  waitFor: [],
  waitLimitMinutes: 180,
  running: false,
  waiting: false,
  lastRun: null,
  cost: noCost,
  ...patch,
});

const defaultOptions = { action: "default", onlyIfActivity: false, waitFor: [], waitLimitMinutes: 180 } as const;

const run = (patch: Partial<RoutineRunRecord> = {}): RoutineRunRecord => ({
  id: "x1",
  routineId: "r1",
  routineName: "Morning triage",
  taskId: "t1",
  trigger: "schedule",
  status: "completed",
  dueAt: null,
  startedAt: 0,
  finishedAt: null,
  summary: null,
  error: null,
  note: null,
  missedSlots: null,
  read: false,
  readAt: null,
  cost: noCost,
  ...patch,
});

describe("scheduleFromForm", () => {
  it("builds a daily schedule from the time", () => {
    assert.deepEqual(scheduleFromForm(filled({ scheduleKind: "daily", time: "07:30" })), { kind: "daily", time: "07:30" });
  });

  it("builds a weekdays schedule with sorted unique days", () => {
    assert.deepEqual(scheduleFromForm(filled({ scheduleKind: "weekdays", time: "18:05", days: [5, 1, 1, 3] })), { kind: "weekdays", days: [1, 3, 5], time: "18:05" });
  });

  it("builds an interval schedule from whole hours", () => {
    assert.deepEqual(scheduleFromForm(filled({ scheduleKind: "interval", everyHours: " 6 " })), { kind: "interval", everyHours: 6 });
  });

  it("rejects a bad time, no days and bad hours with a message", () => {
    assert.equal(typeof scheduleFromForm(filled({ time: "9:00" })), "string");
    assert.equal(typeof scheduleFromForm(filled({ time: "24:00" })), "string");
    assert.equal(typeof scheduleFromForm(filled({ scheduleKind: "weekdays", days: [] })), "string");
    assert.equal(typeof scheduleFromForm(filled({ scheduleKind: "interval", everyHours: "0" })), "string");
    assert.equal(typeof scheduleFromForm(filled({ scheduleKind: "interval", everyHours: "169" })), "string");
    assert.equal(typeof scheduleFromForm(filled({ scheduleKind: "interval", everyHours: "1.5" })), "string");
  });
});

describe("formProblem", () => {
  it("accepts a complete form", () => {
    assert.equal(formProblem(filled()), null);
  });

  it("asks for each missing piece in order", () => {
    assert.match(formProblem(filled({ name: "  " })) ?? "", /name/i);
    assert.match(formProblem(filled({ prompt: "" })) ?? "", /what the routine should do/i);
    assert.match(formProblem(filled({ workspace: "" })) ?? "", /workspace/i);
    assert.match(formProblem(filled({ target: "cwd", cwd: "" })) ?? "", /folder/i);
  });

  it("limits the name length", () => {
    assert.match(formProblem(filled({ name: "x".repeat(81) })) ?? "", /80/);
  });
});

describe("buildPayload", () => {
  it("sends workspace and repo without cwd", () => {
    const payload = buildPayload(filled({ repo: " vbss-cchub " }));
    assert.deepEqual(payload, {
      name: "Morning triage",
      prompt: "Check the board",
      runner: "claude",
      schedule: { kind: "daily", time: "09:00" },
      enabled: true,
      workspace: "acme",
      repo: "vbss-cchub",
      ...defaultOptions,
    });
  });

  it("sends a null repo when empty so an edit can clear it", () => {
    const payload = buildPayload(filled());
    assert.deepEqual(typeof payload === "string" ? null : payload.repo, null);
  });

  it("sends cwd alone for a folder target", () => {
    const payload = buildPayload(filled({ target: "cwd", cwd: " C:\\tmp\\scratch ", workspace: "acme", runner: "codex", enabled: false }));
    assert.deepEqual(payload, {
      name: "Morning triage",
      prompt: "Check the board",
      runner: "codex",
      schedule: { kind: "daily", time: "09:00" },
      enabled: false,
      cwd: "C:\\tmp\\scratch",
      ...defaultOptions,
    });
  });

  it("returns the problem text for an invalid form", () => {
    assert.equal(typeof buildPayload(filled({ name: "" })), "string");
  });
});

describe("formFromRoutine", () => {
  it("round trips a weekdays routine through the form and back to the same payload", () => {
    const source = routine({ schedule: { kind: "weekdays", days: [1, 2, 3], time: "08:15" }, repo: "vbss-cchub", runner: "codex", enabled: false });
    const payload = buildPayload(formFromRoutine(source));
    assert.deepEqual(payload, {
      name: "Morning triage",
      prompt: "Check the board",
      runner: "codex",
      schedule: { kind: "weekdays", days: [1, 2, 3], time: "08:15" },
      enabled: false,
      workspace: "acme",
      repo: "vbss-cchub",
      ...defaultOptions,
    });
  });

  it("round trips an interval routine with a folder target", () => {
    const source = routine({ workspace: null, cwd: "C:\\tmp\\scratch", schedule: { kind: "interval", everyHours: 12 } });
    const form = formFromRoutine(source);
    assert.equal(form.target, "cwd");
    assert.equal(form.everyHours, "12");
    assert.deepEqual(buildPayload(form), {
      name: "Morning triage",
      prompt: "Check the board",
      runner: "claude",
      schedule: { kind: "interval", everyHours: 12 },
      enabled: true,
      cwd: "C:\\tmp\\scratch",
      ...defaultOptions,
    });
  });
});

describe("toggleDay", () => {
  it("adds and removes days keeping them sorted", () => {
    assert.deepEqual(toggleDay([1, 3], 2), [1, 2, 3]);
    assert.deepEqual(toggleDay([1, 2, 3], 2), [1, 3]);
    assert.deepEqual(toggleDay([], 0), [0]);
  });
});

describe("describeSchedule", () => {
  it("names the common shapes", () => {
    assert.equal(describeSchedule({ kind: "daily", time: "09:00" }), "Every day at 09:00");
    assert.equal(describeSchedule({ kind: "weekdays", days: [1, 2, 3, 4, 5], time: "09:00" }), "Weekdays at 09:00");
    assert.equal(describeSchedule({ kind: "weekdays", days: [6, 0], time: "10:30" }), "Weekends at 10:30");
    assert.equal(describeSchedule({ kind: "weekdays", days: [0, 1, 2, 3, 4, 5, 6], time: "10:30" }), "Every day at 10:30");
    assert.equal(describeSchedule({ kind: "weekdays", days: [5, 1], time: "07:00" }), "Mon, Fri at 07:00");
    assert.equal(describeSchedule({ kind: "interval", everyHours: 1 }), "Every hour");
    assert.equal(describeSchedule({ kind: "interval", everyHours: 6 }), "Every 6 hours");
  });
});

describe("formatLocalTime", () => {
  const now = at(16, 14, 30);

  it("uses today, tomorrow and yesterday in the local calendar", () => {
    assert.equal(formatLocalTime(at(16, 18, 5), now), "Today 18:05");
    assert.equal(formatLocalTime(at(17, 9, 0), now), "Tomorrow 09:00");
    assert.equal(formatLocalTime(at(15, 23, 59), now), "Yesterday 23:59");
  });

  it("uses the weekday inside the next week and the date after that", () => {
    const later = at(19, 7, 0);
    assert.equal(formatLocalTime(later, now), `${WEEKDAY_SHORT[new Date(later).getDay()]} 07:00`);
    assert.equal(formatLocalTime(at(25, 7, 0), now), "Nov 25 07:00");
  });

  it("treats a time just after local midnight as the next day", () => {
    assert.equal(formatLocalTime(at(17, 0, 5), at(16, 23, 50)), "Tomorrow 00:05");
  });

  it("formats the clock as 24 hour HH:MM", () => {
    assert.equal(formatClock(at(16, 5, 7)), "05:07");
    assert.equal(formatClock(at(16, 23, 0)), "23:00");
  });
});

describe("nextFireLabel", () => {
  const now = at(16, 14, 30);

  it("shows the next fire in local time", () => {
    assert.equal(nextFireLabel(routine({ nextFireAt: at(17, 9, 0) }), now), "Next Tomorrow 09:00");
  });

  it("shows paused for a disabled routine even with a stored time", () => {
    assert.equal(nextFireLabel(routine({ enabled: false, nextFireAt: at(17, 9, 0) }), now), "Paused");
  });

  it("shows running while a run is in progress", () => {
    assert.equal(nextFireLabel(routine({ running: true, nextFireAt: at(17, 9, 0) }), now), "Running now");
  });

  it("says not scheduled without a time", () => {
    assert.equal(nextFireLabel(routine({ nextFireAt: null }), now), "Not scheduled");
  });
});

describe("runTone and runDetail", () => {
  it("colours only states that need a look", () => {
    assert.equal(runTone("running"), "go");
    assert.equal(runTone("completed"), "muted");
    assert.equal(runTone("failed"), "hold");
    assert.equal(runTone("interrupted"), "hold");
    assert.equal(runTone("attention"), "pend");
    assert.equal(runTone("missed"), "pend");
    assert.equal(runTone("skipped"), "muted");
  });

  it("explains a missed run with its slot count when the server gave no note", () => {
    assert.equal(runDetail(run({ status: "missed", missedSlots: 3 })), "3 runs skipped while the hub was off");
    assert.equal(runDetail(run({ status: "missed", missedSlots: 1 })), "1 run skipped while the hub was off");
  });

  it("prefers the server note and adds the error of a failed run", () => {
    assert.equal(runDetail(run({ status: "missed", missedSlots: 3, note: "older than 12 hours" })), "older than 12 hours");
    assert.equal(runDetail(run({ status: "failed", error: "exit 1" })), "exit 1");
    assert.equal(runDetail(run({ status: "completed", error: "ignored" })), null);
  });
});

describe("routine tasks and notifications", () => {
  it("recognises tasks created by a routine", () => {
    assert.equal(isRoutineTask({ createdBy: "routine:abc" }), true);
    assert.equal(isRoutineTask({ createdBy: "review:abc" }), false);
    assert.equal(isRoutineTask({ createdBy: null }), false);
  });

  it("skips the generic notification only for routine tasks", () => {
    assert.equal(shouldNotifyTask({ createdBy: "routine:abc" }), false);
    assert.equal(shouldNotifyTask({ createdBy: "mcp" }), true);
    assert.equal(shouldNotifyTask({ createdBy: null }), true);
    const base = { runId: "run-1", taskId: "task-1", routineName: "nightly check", error: "error_max_turns" };
    assert.deepEqual(routineFailureNotice({ ...base, status: "failed" }), { id: "task-1", title: "nightly check", detail: "error_max_turns" });
    assert.deepEqual(routineFailureNotice({ ...base, taskId: null, routineName: null, status: "failed" }), { id: "run-1", title: "Routine", detail: "error_max_turns" });
    for (const status of ["completed", "running", "skipped", "missed", "cancelled", "interrupted", "attention"] as const) assert.equal(routineFailureNotice({ ...base, status }), null, status);
  });

  it("labels the creator of routine and review tasks without the internal id", () => {
    assert.equal(creatorLabel("routine:abc", "mcp"), "routine");
    assert.equal(creatorLabel("review:abc", "mcp"), "review");
    assert.equal(creatorLabel("claude-code", "mcp"), "claude-code");
    assert.equal(creatorLabel(null, "mcp"), "mcp");
  });

  it("reads the routine id from the creator", () => {
    assert.equal(routineIdOfTask({ createdBy: "routine:abc" }), "abc");
    assert.equal(routineIdOfTask({ createdBy: "mcp" }), null);
  });
});

describe("inbox helpers", () => {
  const items = [run({ id: "a", read: false }), run({ id: "b", read: true, readAt: 5 }), run({ id: "c", read: false })];

  it("counts unread items", () => {
    assert.equal(unreadOf(items), 2);
  });

  it("marks one item read and back to unread", () => {
    const read = markItem(items, "a", true, 100);
    assert.deepEqual(read.map((item) => [item.id, item.read, item.readAt]), [["a", true, 100], ["b", true, 5], ["c", false, null]]);
    assert.equal(unreadOf(read), 1);
    assert.equal(unreadOf(markItem(read, "a", false, 200)), 2);
  });

  it("marks all read without touching items already read", () => {
    const read = markAll(items, 300);
    assert.equal(unreadOf(read), 0);
    assert.equal(read.find((item) => item.id === "b")?.readAt, 5);
    assert.equal(read.find((item) => item.id === "a")?.readAt, 300);
  });
});

describe("sessionsBadgeWithRoutines", () => {
  it("keeps the attention count and mentions unread results in the title", () => {
    assert.deepEqual(sessionsBadgeWithRoutines("Sessions (2): 2 sessions need you", 2, 3), { count: 2, quiet: false, title: "Sessions (2): 2 sessions need you; 3 routine results unread" });
  });

  it("shows a quiet count when only routine results are unread", () => {
    assert.deepEqual(sessionsBadgeWithRoutines("Sessions", 0, 1), { count: 1, quiet: true, title: "Sessions: 1 routine result unread" });
  });

  it("shows nothing when nothing is waiting", () => {
    assert.deepEqual(sessionsBadgeWithRoutines("Sessions", 0, 0), { count: 0, quiet: false, title: "Sessions" });
  });
});

describe("catch-up choices", () => {
  it("labels hours and the never option", () => {
    assert.equal(catchUpLabel(0), "Never catch up");
    assert.equal(catchUpLabel(1), "Within 1 hour");
    assert.equal(catchUpLabel(12), "Within 12 hours");
  });

  it("keeps an unusual saved value in the list in order", () => {
    assert.deepEqual(catchUpOptions(5).map((option) => option.value), [0, 1, 3, 5, 6, 12, 24, 48, 72]);
    assert.deepEqual(catchUpOptions(12).map((option) => option.value), [0, 1, 3, 6, 12, 24, 48, 72]);
  });
});

describe("targetLabel and gateNote", () => {
  it("shows the folder or workspace with repo", () => {
    assert.equal(targetLabel({ workspace: null, repo: null, cwd: "C:\\tmp" }), "C:\\tmp");
    assert.equal(targetLabel({ workspace: "acme", repo: "vbss-cchub", cwd: null }), "acme / vbss-cchub");
    assert.equal(targetLabel({ workspace: "acme", repo: null, cwd: null }), "acme");
  });

  it("prefers the plugin gate over the scheduler gate", () => {
    assert.equal(gateNote("Delegated is off", "scheduler paused"), "Delegated is off");
    assert.equal(gateNote(null, "scheduler paused"), "scheduler paused");
    assert.equal(gateNote(null, null), null);
  });
});

describe("routine options", () => {
  it("builds a daily note payload without a prompt or a target", () => {
    assert.deepEqual(buildPayload(filled({ action: "daily", prompt: "", workspace: "" })), {
      name: "Morning triage",
      prompt: "",
      action: "daily",
      schedule: { kind: "daily", time: "09:00" },
      enabled: true,
      onlyIfActivity: false,
      waitFor: [],
      waitLimitMinutes: 180,
    });
  });

  it("only asks for a valid wait limit once something is waited for", () => {
    assert.equal(formProblem(filled({ waitLimit: "1" })), null);
    assert.match(formProblem(filled({ waitFor: ["x"], waitLimit: "4" })) ?? "", /from 5 to 1440/);
    assert.match(formProblem(filled({ waitFor: ["x"], waitLimit: "1441" })) ?? "", /from 5 to 1440/);
    assert.equal(formProblem(filled({ waitFor: ["x"], waitLimit: "1440" })), null);
  });

  it("builds a managed payload with only the dependency and activity keys", () => {
    assert.deepEqual(buildManagedPayload(filled({ name: "", onlyIfActivity: true, waitFor: ["a"], waitLimit: "30" })), { onlyIfActivity: true, waitFor: ["a"], waitLimitMinutes: 30 });
    assert.equal(typeof buildManagedPayload(filled({ waitFor: ["a"], waitLimit: "x" })), "string");
    assert.equal(formProblem(filled({ name: "" }), true), null);
  });

  it("offers every routine except itself and interval ones", () => {
    const list = [routine({ id: "a" }), routine({ id: "b", schedule: { kind: "interval", everyHours: 2 } }), routine({ id: "c", schedule: { kind: "weekdays", days: [1], time: "08:00" } })];
    assert.deepEqual(waitableRoutines(list, "a").map((item) => item.id), ["c"]);
    assert.deepEqual(waitableRoutines(list, null).map((item) => item.id), ["a", "c"]);
  });

  it("leaves out routines that already wait for this one, directly or through others", () => {
    const list = [routine({ id: "a" }), routine({ id: "b", waitFor: ["a"] }), routine({ id: "c", waitFor: ["b"] }), routine({ id: "d" })];
    assert.deepEqual(waitableRoutines(list, "a").map((item) => item.id), ["d"]);
    assert.deepEqual(waitableRoutines(list, "c").map((item) => item.id), ["a", "b", "d"]);
  });

  it("round trips the options of a routine through the form", () => {
    const form = formFromRoutine(routine({ action: "daily", onlyIfActivity: true, waitFor: ["a", "b"], waitLimitMinutes: 60 }));
    assert.equal(form.action, "daily");
    assert.equal(form.waitLimit, "60");
    assert.deepEqual(buildPayload(form), {
      name: "Morning triage",
      prompt: "",
      action: "daily",
      schedule: { kind: "daily", time: "09:00" },
      enabled: true,
      onlyIfActivity: true,
      waitFor: ["a", "b"],
      waitLimitMinutes: 60,
    });
  });

  it("describes the conditions of a routine and tells deleted dependencies apart", () => {
    assert.equal(conditionsNote(routine(), []), null);
    assert.equal(conditionsNote(routine({ onlyIfActivity: true, waitFor: ["a", "z"], waitLimitMinutes: 30 }), [{ id: "a", name: "Daily note" }]), "Only if there was activity today · Waits for Daily note, a deleted routine (up to 30 min)");
  });

  it("treats a waiting routine as neither idle nor running", () => {
    const base = { enabled: true, nextFireAt: at(20, 9), running: false, waiting: false };
    assert.equal(nextFireLabel({ ...base, waiting: true }, at(20, 8)), "Waiting for other routines");
    assert.equal(nextFireLabel({ ...base, running: true }, at(20, 8)), "Running now");
    assert.match(nextFireLabel(base, at(20, 8)), /^Next /);
    assert.equal(RUN_STATUS_LABEL.waiting, "Waiting");
    assert.equal(runTone("waiting"), "pend");
    assert.equal(runDetail({ status: "waiting", note: "waiting for Daily note", error: null, summary: null, missedSlots: null }), "waiting for Daily note");
  });
});

describe("start delay and folder waits", () => {
  it("accepts whole minutes from 0 to 120 and explains anything else", () => {
    assert.equal(START_DELAY_MINUTES_MIN, 0);
    assert.equal(START_DELAY_MINUTES_MAX, 120);
    assert.equal(parseStartDelay("0"), 0);
    assert.equal(parseStartDelay(" 10 "), 10);
    assert.equal(parseStartDelay("120"), 120);
    for (const raw of ["", "121", "-1", "2.5", "1e1", "ten"]) assert.equal(parseStartDelay(raw), "Use a whole number of minutes from 0 to 120.");
  });

  it("shows when scheduled runs start only while the delay is running", () => {
    const until = at(20, 8, 31);
    assert.equal(startDelayLine(until, at(20, 8, 22)), "Scheduled runs start at 08:31 (start delay)");
    assert.equal(startDelayLine(until, until), null);
    assert.equal(startDelayLine(null, at(20, 8, 22)), null);
    assert.equal(startDelayLine(undefined, at(20, 8, 22)), null);
  });

  it("tells a folder wait apart from a dependency wait", () => {
    const base = { enabled: true, nextFireAt: at(20, 9), running: false, waiting: true };
    const folderNote = "catch-up run: the slot was missed while the hub was off; waiting for D:/brain to be available";
    assert.equal(waitsForFolder(folderNote), true);
    assert.equal(waitsForFolder('waiting for "Daily note"'), false);
    assert.equal(waitsForFolder("waited 7 min for D:/brain"), false);
    assert.equal(waitsForFolder(null), false);
    assert.equal(nextFireLabel({ ...base, lastRun: { status: "waiting", note: folderNote } }, at(20, 8)), "Waiting for its folder");
    assert.equal(nextFireLabel({ ...base, lastRun: { status: "waiting", note: 'waiting for "Daily note"' } }, at(20, 8)), "Waiting for other routines");
    assert.equal(nextFireLabel({ ...base, lastRun: { status: "completed", note: folderNote } }, at(20, 8)), "Waiting for other routines");
    assert.equal(runDetail({ status: "waiting", note: "waiting for D:/brain to be available", error: null, summary: null, missedSlots: null }), "waiting for D:/brain to be available");
    assert.equal(runDetail({ status: "failed", note: null, error: "D:/brain was not available for 180 min", summary: null, missedSlots: null }), "D:/brain was not available for 180 min");
  });
});
