import { isHubRun } from "../../clients";
import type { WorkspaceRecord } from "../../delegation";
import { isEmpty } from "../../stale";
import type { SessionRecord } from "../../types";
import { shortFolder, workspaceOf } from "../../wsmatch";

export function sessionChoices(sessions: Record<string, SessionRecord>, workspaces: WorkspaceRecord[], workspace: string): { id: string; label: string }[] {
  if (!workspace) return [];
  return Object.values(sessions)
    .filter((session) => session.archivedAt == null && !isEmpty(session) && !isHubRun(session.client) && workspaceOf(workspaces, session.cwd) === workspace)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((session) => ({ id: session.sessionId, label: session.customTitle ?? session.title ?? shortFolder(session.cwd) }));
}
