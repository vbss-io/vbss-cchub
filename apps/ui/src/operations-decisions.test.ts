import { expect, test } from "vitest";
import {
  acknowledgePatch,
  DECISION_STATUS_LABEL,
  DECISION_STATUS_TONE,
  DECISION_STATUSES,
  decisionCounts,
  decisionsForProject,
  decisionsWithStatus,
  reopenPatch,
  resolvePatch,
  snoozePatch,
  snoozeUntil,
} from "./operations-decisions";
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

test("counts every status, including empty ones", () => {
  expect(decisionCounts(sample)).toEqual({ open: 2, acknowledged: 0, snoozed: 1, resolved: 1 });
  expect(decisionCounts([])).toEqual({ open: 0, acknowledged: 0, snoozed: 0, resolved: 0 });
});

test("filters by status, newest update first, and by project", () => {
  expect(decisionsWithStatus(sample, "open").map((item) => item.id)).toEqual(["d2", "d1"]);
  expect(decisionsWithStatus(sample, "acknowledged")).toEqual([]);
  expect(decisionsForProject(sample, "p2").map((item) => item.id)).toEqual(["d2"]);
});

test("builds the PATCH bodies for each action", () => {
  expect(acknowledgePatch()).toEqual({ status: "acknowledged" });
  expect(reopenPatch()).toEqual({ status: "open" });
  expect(snoozePatch(NOW, 3)).toEqual({ status: "snoozed", snoozedUntil: NOW + 3 * 86_400_000 });
  expect(snoozeUntil(NOW, 1)).toBe(NOW + 86_400_000);
  expect(resolvePatch("  Kept it  ")).toEqual({ status: "resolved", resolution: "Kept it" });
  expect(resolvePatch("   ")).toEqual({ status: "resolved" });
});
