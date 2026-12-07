import { opendirSync, statSync } from "node:fs";
import { dailyRoot } from "./daily.js";
import { getSettings } from "./delegation-store.js";
import type { RoutineRecord } from "./routine-store.js";
import { findRepo, findWorkspace } from "./workspaces.js";

export function folderReachable(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
    const dir = opendirSync(path);
    try {
      dir.readSync();
    } finally {
      dir.closeSync();
    }
    return true;
  } catch {
    return false;
  }
}

function workspaceFolder(name: string, repoName: string | null): string | null {
  const root = getSettings().workspacesRoot;
  if (!root) return null;
  if (!folderReachable(root)) return root;
  const workspace = findWorkspace(root, name);
  if (!workspace) return null;
  const repo = repoName ? findRepo(workspace, repoName) : null;
  return workspace.contextPath ?? repo?.path ?? workspace.repos[0]?.path ?? null;
}

export function routineFolder(routine: Pick<RoutineRecord, "action" | "agentId" | "chainId" | "workspace" | "repo" | "cwd">): string | null {
  if (routine.action === "daily") {
    const settings = getSettings();
    return settings.features.daily ? dailyRoot(settings) : null;
  }
  if (routine.agentId || routine.chainId) return null;
  if (routine.workspace) return workspaceFolder(routine.workspace, routine.repo);
  return routine.cwd;
}

export function unreachableFolder(routine: Pick<RoutineRecord, "action" | "agentId" | "chainId" | "workspace" | "repo" | "cwd">): string | null {
  const folder = routineFolder(routine);
  return folder !== null && folder !== "" && !folderReachable(folder) ? folder : null;
}
