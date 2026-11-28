import { expect, test } from "vitest";
import type { OpsBriefing } from "./operations-types";
import { operationsLine } from "./operations-line";

const briefing = (counts: Partial<OpsBriefing["counts"]>, titles: string[] = []): OpsBriefing => ({
  counts: { criticalAlerts: 0, openDecisions: 0, overdueDecisions: 0, ...counts },
  reports: titles.map((title) => ({ agentName: "Digest", title, createdAt: 1 })),
});

test("the line lists only what there is, in the order critical, decisions, latest", () => {
  expect(operationsLine(briefing({ criticalAlerts: 1, openDecisions: 1 }, ["Weekly"]))).toBe("1 critical · 1 decision · latest: Weekly");
  expect(operationsLine(briefing({ openDecisions: 4, overdueDecisions: 2 }))).toBe("4 decisions (2 overdue)");
  expect(operationsLine(briefing({}, ["Only a report"]))).toBe("latest: Only a report");
  expect(operationsLine(briefing({}))).toBe("");
});
