import type { OpsBriefing } from "./operations-types";

export function operationsLine(briefing: OpsBriefing): string {
  const { criticalAlerts, openDecisions, overdueDecisions } = briefing.counts;
  const latest = briefing.reports[0]?.title ?? null;
  return [
    criticalAlerts > 0 ? `${criticalAlerts} critical` : null,
    openDecisions > 0 ? `${openDecisions} ${openDecisions === 1 ? "decision" : "decisions"}${overdueDecisions > 0 ? ` (${overdueDecisions} overdue)` : ""}` : null,
    latest === null ? null : `latest: ${latest}`,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}
