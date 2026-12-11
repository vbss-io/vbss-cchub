import { APPROVAL_MAX, type ApprovalInput, type ApprovedActionTool } from "./approved-actions.js";
import { bad, object } from "./validation.js";

export function parseApproval(value: unknown, tools: readonly ApprovedActionTool[]): ApprovalInput | null {
  if (value === undefined) return null;
  const body = object(value, "approval");
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text === "") bad("approval.text must be the words of the person approving this change");
  if (text.length > APPROVAL_MAX) bad(`approval.text must be at most ${APPROVAL_MAX} characters`);
  const tool = tools.find((item) => item === body.tool) ?? bad(`approval.tool must be one of: ${tools.join(", ")}`);
  return { text, tool };
}
