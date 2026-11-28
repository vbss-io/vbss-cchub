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
  resolvePatch,
  snoozePatch,
  snoozeUntil, choiceNote, decisionsByDue, MERGE_UNSUPPORTED } from "./operations-decisions";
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
  expect(resolvePatch("", "Keep")).toEqual({ status: "resolved", chosenOption: "Keep" });
  expect(resolvePatch(" Because ", "Keep")).toEqual({ status: "resolved", resolution: "Because", chosenOption: "Keep" });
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

test("the choice is written into the note for a hub that does not keep it", () => {
  expect(choiceNote("Keep", undefined)).toBe("Chosen: Keep");
  expect(choiceNote("Keep", "  ")).toBe("Chosen: Keep");
  expect(choiceNote("Keep", " Because it pays ")).toBe("Chosen: Keep. Because it pays");
  expect(MERGE_UNSUPPORTED).toBe("This Hub version cannot merge decisions.");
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
