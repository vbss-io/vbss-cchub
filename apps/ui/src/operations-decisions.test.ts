import { expect, test } from "vitest";
import {
  acknowledgePatch,
  DECISION_STATUS_LABEL,
  DECISION_STATUS_TONE,
  DECISION_STATUSES,
  lengthProblem,
  QUESTION_MAX,
  questionProblem,
  RESOLUTION_MAX,
  resolutionProblem,
  cutQuestion,
  decisionsWithStatus,
  duplicateCandidates,
  raisedLabel,
  reopenPatch,
  noteFitsOption,
  optionNoteLimit,
  resolutionNote,
  resolvePatch,
  snoozePatch,
  snoozeUntil, choiceNote, decisionsByDue, hasSimilar, isMissingRoute, MERGE_UNSUPPORTED, similarQuestion } from "./operations-decisions";
import { followUpDays, followUpDaysProblem, followUpsDue, isFollowUpDue, LATER_OPTIONS, outcomePatch, outcomeProblem, OUTCOME_MAX, postponePatch } from "./operations-decisions";
import { decision, NOW } from "./test-support/operations-fixtures";

const sample = [
  decision({ id: "d1", status: "open", updatedAt: 1 }),
  decision({ id: "d2", status: "open", updatedAt: 5, projects: ["p2"] }),
  decision({ id: "d3", status: "snoozed", snoozedUntil: NOW + 10 }),
  decision({ id: "d4", status: "resolved", resolution: "Done" }),
];

test("every status has a label and a tone", () => {
  expect(DECISION_STATUSES).toEqual(["open", "acknowledged", "snoozed", "resolved"]);
  expect(DECISION_STATUS_LABEL.acknowledged).toBe("Acknowledged");
  expect(DECISION_STATUS_TONE.resolved).toBe("go");
});

test("the question and the resolution note mirror the server limits", () => {
  expect(QUESTION_MAX).toBe(1000);
  expect(RESOLUTION_MAX).toBe(2000);
  expect(questionProblem("x".repeat(1000))).toBeNull();
  expect(questionProblem(`  ${"x".repeat(1000)}  `)).toBeNull();
  expect(questionProblem("x".repeat(1001))).toBe("The question can have up to 1000 characters. It has 1001.");
  expect(resolutionProblem("x".repeat(2000))).toBeNull();
  expect(resolutionProblem("x".repeat(2001))).toBe("The resolution note can have up to 2000 characters. It has 2001.");
  expect(lengthProblem("abc", "Text", 2)).toBe("Text can have up to 2 characters. It has 3.");
});

test("filters by status, newest update first", () => {
  expect(decisionsWithStatus(sample, "open").map((item) => item.id)).toEqual(["d2", "d1"]);
  expect(decisionsWithStatus(sample, "acknowledged")).toEqual([]);
});

test("builds the PATCH bodies for each action", () => {
  expect(acknowledgePatch()).toEqual({ status: "acknowledged" });
  expect(reopenPatch()).toEqual({ status: "open" });
  expect(snoozePatch(NOW, 3)).toEqual({ status: "snoozed", snoozedUntil: NOW + 3 * 86_400_000 });
  expect(snoozeUntil(NOW, 1)).toBe(NOW + 86_400_000);
  expect(resolvePatch("  Kept it  ")).toEqual({ status: "resolved", resolution: "Kept it" });
  expect(resolvePatch("   ")).toEqual({ status: "resolved" });
});

test("a resolve can carry the chosen option and keeps the note optional", () => {
  expect(resolvePatch("", "Keep")).toEqual({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep" });
  expect(resolvePatch(" Because ", "Keep")).toEqual({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep. Because" });
});

test("the raised label only shows above one", () => {
  expect(raisedLabel(undefined)).toBeNull();
  expect(raisedLabel(1)).toBeNull();
  expect(raisedLabel(3)).toBe("raised 3 times");
});

test("duplicate candidates are the other unresolved decisions, newest first", () => {
  const list = [decision({ id: "a", updatedAt: 1 }), decision({ id: "b", status: "snoozed", updatedAt: 9 }), decision({ id: "c", status: "resolved" }), decision({ id: "d", status: "acknowledged", updatedAt: 5 })];
  expect(duplicateCandidates(list, "a").map((item) => item.id)).toEqual(["b", "d"]);
});

test("a long question is cut with an ellipsis", () => {
  expect(cutQuestion("short")).toBe("short");
  expect(cutQuestion("x".repeat(100))).toHaveLength(80);
  expect(cutQuestion("x".repeat(100)).endsWith("…")).toBe(true);
});

test("the note limit is worked out per option, never below zero, and a long option is cut with an ellipsis", () => {
  expect(optionNoteLimit("Keep")).toBe(1986);
  expect(optionNoteLimit("Remove")).toBe(1984);
  expect(optionNoteLimit("y".repeat(1991))).toBe(0);
  expect(optionNoteLimit("y".repeat(5000))).toBe(0);
  expect(noteFitsOption("x".repeat(1984), "Remove")).toBe(true);
  expect(noteFitsOption("x".repeat(1985), "Remove")).toBe(false);
  expect(noteFitsOption("", "y".repeat(5000))).toBe(true);
  expect(noteFitsOption("a", "y".repeat(5000))).toBe(false);
  const cut = choiceNote("y".repeat(2500), undefined);
  expect(cut.length).toBe(2000);
  expect(cut.endsWith("…")).toBe(true);
  expect(choiceNote("y".repeat(1992), undefined).length).toBe(2000);
  expect(choiceNote("y".repeat(1993), undefined).length).toBeLessThanOrEqual(2000);
  expect(resolutionProblem("x".repeat(2000))).toBeNull();
  expect(resolutionProblem("x".repeat(2001))).toBe("The resolution note can have up to 2000 characters. It has 2001.");
});

test("the note of a cut option is still shown without the prefix", () => {
  const option = "y".repeat(2500);
  const resolution = choiceNote(option, undefined);
  expect(resolutionNote({ resolution, chosenOption: option })).toBeNull();
});

test("the note is shown without the choice prefix once the hub keeps the choice", () => {
  expect(resolutionNote({ resolution: null, chosenOption: "Keep" })).toBeNull();
  expect(resolutionNote({ resolution: "Chosen: Keep", chosenOption: "Keep" })).toBeNull();
  expect(resolutionNote({ resolution: "Chosen: Keep. Because", chosenOption: "Keep" })).toBe("Because");
  expect(resolutionNote({ resolution: "Chosen: Keep. Because", chosenOption: null })).toBe("Chosen: Keep. Because");
  expect(resolutionNote({ resolution: "Other words", chosenOption: "Keep" })).toBe("Other words");
});

test("the choice is written into the note for a hub that does not keep it", () => {
  expect(choiceNote("Keep", undefined)).toBe("Chosen: Keep");
  expect(choiceNote("Keep", "  ")).toBe("Chosen: Keep");
  expect(choiceNote("Keep", " Because it pays ")).toBe("Chosen: Keep. Because it pays");
  expect(isMissingRoute("not found")).toBe(true);
  expect(isMissingRoute("Not Found")).toBe(true);
  expect(isMissingRoute("Cannot POST /x/merge")).toBe(true);
  expect(isMissingRoute("")).toBe(true);
  expect(isMissingRoute("decision not found")).toBe(false);
  expect(isMissingRoute("target is resolved")).toBe(false);
  expect(MERGE_UNSUPPORTED).toBe("This Hub version cannot merge decisions.");
});

test("a similar decision is named only when it is loaded and still unresolved", () => {
  const list = [decision({ id: "d1", question: "Keep the item?" }), decision({ id: "d2", question: "Settled?", status: "resolved" })];
  expect(similarQuestion({ similarTo: "d1", status: "open" }, list)).toBe("Keep the item?");
  expect(similarQuestion({ similarTo: "d2", status: "open" }, list)).toBeNull();
  expect(similarQuestion({ similarTo: "gone", status: "open" }, list)).toBeNull();
  expect(similarQuestion({ similarTo: null, status: "open" }, list)).toBeNull();
  expect(similarQuestion({ status: "open" }, list)).toBeNull();
  expect(similarQuestion({ similarTo: "d1", status: "resolved" }, list)).toBeNull();
  expect(hasSimilar(null)).toBe(false);
  expect(hasSimilar([decision({ similarTo: "d1" })])).toBe(true);
  expect(hasSimilar([decision({ similarTo: "d1", status: "resolved" }), decision({ similarTo: null })])).toBe(false);
});

test("decisions by due go dated first, earliest first, then the rest newest first", () => {
  const sorted = decisionsByDue([
    decision({ id: "text", due: "soon", createdAt: 5 }),
    decision({ id: "late", due: "2026-12-30" }),
    decision({ id: "early", due: "2026-11-01" }),
    decision({ id: "none", due: null, createdAt: 9 }),
  ]);
  expect(sorted.map((item) => item.id)).toEqual(["early", "late", "none", "text"]);
});

const settled = (overrides: Parameters<typeof decision>[0] = {}) => decision({ id: "f1", status: "resolved", resolution: "Chosen: Keep", chosenOption: "Keep", followUpAt: NOW - 1000, outcome: null, ...overrides });

test("resolving can ask for a follow-up in days and leaves the field out otherwise", () => {
  expect(resolvePatch("", "Keep", 7)).toEqual({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep", followUpInDays: 7 });
  expect(resolvePatch("done", undefined, 3)).toEqual({ status: "resolved", resolution: "done", followUpInDays: 3 });
  expect(resolvePatch("", "Keep", null)).toEqual({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep" });
  expect(resolvePatch("", "Keep")).toEqual({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep" });
});

test("days for the follow-up are whole numbers from 1 to 365", () => {
  expect(followUpDays("7")).toBe(7);
  expect(followUpDays(" 365 ")).toBe(365);
  for (const bad of ["0", "366", "-1", "1.5", "", "x"]) {
    expect(followUpDays(bad)).toBeNull();
    expect(followUpDaysProblem(bad)).toBe("Days must be a whole number from 1 to 365.");
  }
  expect(followUpDaysProblem("14")).toBeNull();
});

test("a follow-up is due only for a resolved decision whose date has come and that has no outcome", () => {
  expect(isFollowUpDue(settled(), NOW)).toBe(true);
  expect(isFollowUpDue(settled({ followUpAt: NOW }), NOW)).toBe(true);
  expect(isFollowUpDue(settled({ followUpAt: NOW + 1 }), NOW)).toBe(false);
  expect(isFollowUpDue(settled({ outcome: "Done" }), NOW)).toBe(false);
  expect(isFollowUpDue(settled({ followUpAt: null }), NOW)).toBe(false);
  expect(isFollowUpDue(settled({ followUpAt: undefined }), NOW)).toBe(false);
  expect(isFollowUpDue(settled({ status: "open" }), NOW)).toBe(false);
});

test("an older hub that returns every decision gives no follow-ups, and the due ones come oldest first", () => {
  expect(followUpsDue([decision({ id: "a" }), decision({ id: "b", status: "resolved" })], NOW)).toEqual([]);
  expect(followUpsDue(null, NOW)).toEqual([]);
  expect(followUpsDue([settled({ id: "late", followUpAt: NOW - 10 }), settled({ id: "early", followUpAt: NOW - 500 }), settled({ id: "future", followUpAt: NOW + 5 })], NOW).map((item) => item.id)).toEqual(["early", "late"]);
});

test("recording the outcome and asking later keep the choice and the note so nothing is lost", () => {
  expect(outcomePatch(settled(), "  It shipped  ")).toEqual({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep", outcome: "It shipped" });
  expect(postponePatch(settled(), 14)).toEqual({ status: "resolved", chosenOption: "Keep", resolution: "Chosen: Keep", followUpInDays: 14 });
  expect(postponePatch(settled({ chosenOption: null, resolution: null }), 1)).toEqual({ status: "resolved", followUpInDays: 1 });
  expect(LATER_OPTIONS.map((option) => option.days)).toEqual([1, 3, 7, 14]);
});

test("the outcome is bounded like the server", () => {
  expect(outcomeProblem("x".repeat(OUTCOME_MAX))).toBeNull();
  expect(outcomeProblem("x".repeat(OUTCOME_MAX + 1))).toBe("The outcome can have up to 2000 characters. It has 2001.");
});
