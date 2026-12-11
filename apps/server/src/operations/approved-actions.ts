export const DECISION_APPROVAL_TOOLS = ["ops_decision_resolve", "ops_decision_outcome"] as const;
export const ALERT_APPROVAL_TOOLS = ["ops_alerts_mark_read"] as const;
export const APPROVED_ACTION_TOOLS = [...DECISION_APPROVAL_TOOLS, ...ALERT_APPROVAL_TOOLS] as const;
export type ApprovedActionTool = (typeof APPROVED_ACTION_TOOLS)[number];

export const HUB_MCP_SERVER = "cchub";
export const APPROVAL_MAX = 1000;
export const APPROVALS_KEPT = 20;
export const MARK_READ_MAX = 20;

export interface ApprovalInput {
  text: string;
  tool: ApprovedActionTool;
}

export const approvedActionRules = (servers: readonly string[]): string[] => [...new Set(servers)].flatMap((server) => APPROVED_ACTION_TOOLS.map((tool) => `mcp__${server}__${tool}`));
