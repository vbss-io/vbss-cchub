import type { PermissionLevel } from "./types.js";

export const OPS_HUB_SERVER = "ops-hub";
export const OPS_HUB_SCRIPT = "ops-hub-mcp.mjs";
export const AGENT_API_MOUNT = "/delegation/operations/agent-api";

export const READ_HUB_TOOLS = ["ops_list_projects", "ops_project_overview", "ops_list_agents", "ops_latest_report", "ops_digest", "ops_snapshots", "ops_decisions", "ops_ask", "ops_unmatched_series", "ops_files", "ops_memory", "ops_remember", "ops_confirm_note", "ops_forget", "ops_dashboard_catalog", "ops_dashboard_get"] as const;
export const ACTION_HUB_TOOLS = ["ops_create_decision", "ops_notify", "ops_open_investigation", "ops_propose_delegation", "ops_dashboard_propose"] as const;

export const hubToolName = (tool: string): string => `mcp__${OPS_HUB_SERVER}__${tool}`;

export const hubToolsFor = (level: PermissionLevel): string[] => (level === "hub-actions" ? [...READ_HUB_TOOLS, ...ACTION_HUB_TOOLS] : [...READ_HUB_TOOLS]);
