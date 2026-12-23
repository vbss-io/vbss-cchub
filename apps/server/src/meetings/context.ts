import { basename, dirname, join } from "node:path";
import { config } from "../config.js";
import { getSession } from "../db.js";
import { getSettings } from "../delegation-store.js";
import { guessTranscriptIn } from "../live.js";
import { maskSecrets } from "./secrets.js";
import { readTranscriptTailAsync } from "../transcript.js";
import { findWorkspace, isDirectory } from "../workspaces.js";
import type { SessionHistory } from "./prompts.js";
import { MeetingError } from "./types.js";

const TAIL_ENTRIES = 30;
const MAX_ENTRY_CHARS = 600;
const MAX_HISTORY_CHARS = 12_000;

export interface MeetingWorkspace {
  cwd: string;
  repos: string[];
}

export function resolveWorkspace(name: string): MeetingWorkspace {
  const workspace = findWorkspace(getSettings().workspacesRoot, name);
  if (!workspace) throw new MeetingError(400, `unknown workspace: ${name}`);
  const repos = workspace.repos.map((repo) => repo.path).filter(isDirectory);
  const cwd = [workspace.contextPath, join(dirname(workspace.file), workspace.name), ...repos].find((path): path is string => path !== null && isDirectory(path));
  if (!cwd) throw new MeetingError(400, `the workspace ${name} has no folder on disk`);
  return { cwd, repos: repos.filter((path) => path !== cwd) };
}

export function assertSessions(sessionIds: readonly string[]): void {
  const unknown = sessionIds.find((id) => !getSession(id));
  if (unknown !== undefined) throw new MeetingError(400, `unknown session: ${unknown}`);
}

export async function sessionHistory(sessionIds: readonly string[]): Promise<SessionHistory[]> {
  const budget = Math.floor(MAX_HISTORY_CHARS / Math.max(sessionIds.length, 1));
  const histories: SessionHistory[] = [];
  for (const id of sessionIds) {
    const session = getSession(id);
    if (!session) continue;
    const path = session.transcriptPath ?? guessTranscriptIn(config.claudeProjectsDir, session.cwd, id);
    const entries = await readTranscriptTailAsync(path, TAIL_ENTRIES);
    const lines: string[] = [];
    let used = 0;
    for (const entry of entries.reverse()) {
      if (entry.role !== "user" && entry.role !== "assistant") continue;
      const line = `${entry.role}: ${maskSecrets(entry.text).slice(0, MAX_ENTRY_CHARS)}`;
      used += line.length;
      if (used > budget) break;
      lines.unshift(line);
    }
    histories.push({ title: session.title ?? (session.cwd ? basename(session.cwd) : id), lines });
  }
  return histories;
}
