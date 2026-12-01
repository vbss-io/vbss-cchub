import { getSettings } from "../delegation-store.js";
import { discoverWorkspaces } from "../workspaces.js";
import { hasGitEntry } from "./repo-root.js";
import { parseOwnerAction } from "./decision-action-parse.js";
import type { OwnerActInput } from "./decision-actions.js";
import { getAgent, listActiveAgentRuns, listAgents } from "./store.js";
import type { AgentState, DecisionRecord } from "./types.js";
import { bad, isObject, permissionsOf } from "./validation.js";

export const SUGGESTED_TITLE_MAX = 100;
export const TASK_PLACEHOLDER = "<describe what to do>";

export interface ActOptions {
  agents: { id: string; name: string; area: string | null; state: AgentState; suggested: boolean; busy: boolean }[];
  workspaces: { name: string; repos: string[] }[];
  suggestedQuestion: string;
  suggestedTitle: string;
  suggestedPrompt: string;
}

const covers = (projects: readonly string[], decision: DecisionRecord): boolean => projects.some((project) => decision.projects.includes(project));

export function suggestedAgentIds(decision: DecisionRecord): Set<string> {
  const author = getAgent(decision.agentId);
  if (!author || author.state === "archived") return new Set();
  const consulted = permissionsOf(author.config)
    .consults.map((id) => getAgent(id))
    .filter((agent) => agent !== null && agent.state !== "archived" && covers(agent.config.projects, decision));
  return new Set(consulted.length > 0 ? consulted.map((agent) => agent?.id as string) : [author.id]);
}

export const suggestedPrompt = (decision: DecisionRecord): string =>
  `Context: an Operations decision.\nQuestion: ${decision.question}\nOptions: ${decision.options.join("; ")}\nChosen: ${decision.chosenOption ?? "not chosen yet"}\n\nTask: ${TASK_PLACEHOLDER}\n\nReport back what you changed and what you could not do.`;

export function actOptions(decision: DecisionRecord): ActOptions {
  const suggested = suggestedAgentIds(decision);
  const busy = new Set(listActiveAgentRuns().map((run) => run.agentId));
  return {
    agents: listAgents().map((agent) => ({ id: agent.id, name: agent.name, area: agent.config.area ?? null, state: agent.state, suggested: suggested.has(agent.id), busy: busy.has(agent.id) })),
    workspaces: discoverWorkspaces(getSettings().workspacesRoot).map((workspace) => ({ name: workspace.name, repos: workspace.repos.filter((repo) => hasGitEntry(repo.path)).map((repo) => repo.name) })),
    suggestedQuestion: decision.question,
    suggestedTitle: decision.question.slice(0, SUGGESTED_TITLE_MAX),
    suggestedPrompt: suggestedPrompt(decision),
  };
}

function optionalText(body: Record<string, unknown>, field: string): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : bad(`${field} must be a string`);
}

export function parseActBody(raw: unknown): Omit<OwnerActInput, "id" | "now"> {
  if (!isObject(raw)) return bad("body must be an object");
  const parsed = parseOwnerAction(raw);
  if (!parsed.ok) return bad(parsed.problem);
  if (raw.resolve !== undefined && typeof raw.resolve !== "boolean") bad("resolve must be a boolean");
  const resolve = raw.resolve === true;
  const chosenOption = optionalText(raw, "chosenOption");
  const resolution = optionalText(raw, "resolution");
  const followUp = raw.followUpInDays;
  if (followUp !== undefined && followUp !== null && (typeof followUp !== "number" || !Number.isInteger(followUp))) bad("followUpInDays must be an integer");
  if (!resolve && (chosenOption !== null || resolution !== null || (followUp ?? null) !== null)) bad("chosenOption, resolution and followUpInDays only apply together with resolve: true");
  const patch = resolve ? { status: "resolved" as const, resolution, chosenOption, followUpInDays: (followUp ?? null) as number | null } : null;
  return { action: parsed.value, resolve, chosenOption, patch };
}
