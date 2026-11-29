import { createHash } from "node:crypto";
import { getSettings } from "../delegation-store.js";
import { findRepo, findWorkspace } from "../workspaces.js";
import { isGitRoot, REPO_ROOT_PROBLEM } from "./repo-root.js";
import { getAgent } from "./store.js";
import { DECISION_ACTION_KINDS, type AgentConfig, type DecisionAction, type DecisionActionView, type PermissionLevel, type RunTrigger } from "./types.js";
import { isObject, isSecretVariable, permissionsOf, valueReason } from "./validation.js";

export const DECISION_ACTIONS_MAX = 5;
export const ACTION_QUESTION_MAX = 1000;
export const ACTION_TITLE_MAX = 120;
export const ACTION_PROMPT_MAX = 20_000;
export const ACTION_LIST_CUT = 300;
const NAME_ECHO_MAX = 80;
export const OPTIONS_MAX = 10;
const DIGEST_LENGTH = 32;
const INVISIBLE = /[\p{Cc}\p{Cf}]/u;
const INVISIBLE_ALL = /[\p{Cc}\p{Cf}]/gu;
const FORMAT_ALL = /\p{Cf}/gu;
const PEM_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const ASSIGNMENT = /(?:^|[^A-Za-z0-9_.-])([A-Za-z_][A-Za-z0-9_.-]{1,63})["']?[ 	]*[:=][ 	]*["']?([^\s"']{8,})/g;
const PLACEHOLDER_VALUE = /^(?:<.*|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\*+|x{4,}|\.{3,}|redacted.*|changeme.*|your[-_].*|\[.*\])$/i;

export interface ActionAuthor {
  id: string;
  config: AgentConfig;
  trigger?: RunTrigger;
}

export interface ParsedActions {
  actions: DecisionAction[];
  problems: string[];
}

type Parsed<T> = { ok: true; value: T } | { ok: false; problem: string };

const fail = (problem: string): Parsed<never> => ({ ok: false, problem });
const pass = <T>(value: T): Parsed<T> => ({ ok: true, value });

const authorLevel = (author: ActionAuthor): PermissionLevel => (author.trigger === "request" ? "read" : permissionsOf(author.config).level);

export function credentialReason(value: string): string | null {
  const stripped = value.replace(FORMAT_ALL, "");
  const generic = valueReason(value) ?? valueReason(stripped);
  if (generic !== null) return generic;
  if (PEM_KEY.test(stripped)) return "looks like a private key";
  for (const match of stripped.matchAll(ASSIGNMENT)) {
    const name = match[1] as string;
    const secret = (match[2] as string).replace(/[.,;)]+$/, "");
    if (secret.length >= 8 && !PLACEHOLDER_VALUE.test(secret) && isSecretVariable(name)) return `assigns a value to the secret-like name ${name.slice(0, NAME_ECHO_MAX)}`;
  }
  return null;
}

const optionKey = (option: string): string => option.normalize("NFKC").replace(/\s+/g, " ").replace(INVISIBLE_ALL, "").trim().toLowerCase();

export interface CleanedOptions {
  options: string[];
  problems: string[];
}

export function cleanOptions(raw: readonly string[]): CleanedOptions {
  const options: string[] = [];
  const problems: string[] = [];
  const seen = new Map<string, number>();
  raw.forEach((option, index) => {
    const key = optionKey(option);
    const twin = seen.get(key);
    if (INVISIBLE.test(option)) problems.push(`options[${index}] contains a control or zero-width character`);
    else if (key === "") problems.push(`options[${index}] is empty`);
    else if (twin !== undefined) problems.push(`options[${index}] repeats options[${twin}] once case, spacing and look-alike forms are normalized`);
    else if (options.length >= OPTIONS_MAX) problems.push(`options[${index}]: at most ${OPTIONS_MAX} options per decision`);
    else {
      seen.set(key, index);
      options.push(option);
    }
  });
  return { options, problems };
}

export function actionDigest(action: DecisionAction): string {
  const canonical = {
    option: action.option,
    kind: action.kind,
    agentId: action.kind === "investigate" ? action.agentId : null,
    question: action.kind === "investigate" ? action.question : null,
    workspace: action.kind === "delegate" ? action.workspace : null,
    repo: action.kind === "delegate" ? (action.repo ?? null) : null,
    title: action.kind === "delegate" ? action.title : null,
    prompt: action.kind === "delegate" ? action.prompt : null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, DIGEST_LENGTH);
}

function plainText(value: unknown, name: string, max: number): Parsed<string> {
  if (typeof value !== "string" || value.trim() === "") return fail(`${name} is required`);
  if (value.length > max) return fail(`${name} must be at most ${max} characters`);
  const reason = credentialReason(value);
  return reason === null ? pass(value) : fail(`${name} ${reason}; a credential never goes into an action`);
}

function investigate(option: string, entry: Record<string, unknown>, author: ActionAuthor): Parsed<DecisionAction> {
  const agentId = typeof entry.agentId === "string" ? entry.agentId.trim() : "";
  const target = agentId === "" ? null : getAgent(agentId);
  if (!target) return fail(`agentId "${agentId.slice(0, NAME_ECHO_MAX)}" is not an Operations agent`);
  if (target.state === "archived") return fail(`agent "${target.id}" is archived`);
  if (target.id !== author.id && !permissionsOf(author.config).consults.includes(target.id)) return fail(`an action may only investigate with its own agent or one this agent may consult, not "${target.id}"`);
  const question = plainText(entry.question, "question", ACTION_QUESTION_MAX);
  if (!question.ok) return question;
  return pass({ option, kind: "investigate", agentId: target.id, question: question.value.trim() });
}

function delegate(option: string, entry: Record<string, unknown>, author: ActionAuthor): Parsed<DecisionAction> {
  if (authorLevel(author) !== "hub-actions") return fail("a delegate action needs the hub-actions permission level");
  const name = typeof entry.workspace === "string" ? entry.workspace.trim() : "";
  const workspace = name === "" ? null : findWorkspace(getSettings().workspacesRoot, name);
  if (!workspace) return fail(`workspace "${name.slice(0, NAME_ECHO_MAX)}" not found`);
  const repoName = entry.repo === undefined || entry.repo === null || entry.repo === "" ? null : typeof entry.repo === "string" ? entry.repo.trim() : undefined;
  if (repoName === undefined) return fail("repo must be a string");
  const repo = repoName === null ? null : findRepo(workspace, repoName);
  if (repoName !== null && !repo) return fail(`repo "${repoName.slice(0, NAME_ECHO_MAX)}" is not in workspace "${workspace.name}"`);
  if (repo && !isGitRoot(repo.path)) return fail(REPO_ROOT_PROBLEM);
  const title = plainText(entry.title, "title", ACTION_TITLE_MAX);
  if (!title.ok) return title;
  const prompt = plainText(entry.prompt, "prompt", ACTION_PROMPT_MAX);
  if (!prompt.ok) return prompt;
  return pass({ option, kind: "delegate", workspace: workspace.name, ...(repo ? { repo: repo.name } : {}), title: title.value.trim(), prompt: prompt.value });
}

function parseEntry(entry: unknown, options: readonly string[], used: ReadonlySet<string>, author: ActionAuthor): Parsed<DecisionAction> {
  if (!isObject(entry)) return fail("must be an object");
  const option = typeof entry.option === "string" ? entry.option : null;
  if (option === null || !options.includes(option)) return fail("option must be one of the options of the decision, written exactly");
  if (used.has(option)) return fail("only one action is allowed per option");
  const kind = DECISION_ACTION_KINDS.find((item) => item === entry.kind);
  if (!kind) return fail(`kind must be one of: ${DECISION_ACTION_KINDS.join(", ")}`);
  return kind === "investigate" ? investigate(option, entry, author) : delegate(option, entry, author);
}

export function parseDecisionActions(raw: unknown, options: readonly string[], author: ActionAuthor): ParsedActions {
  if (raw === undefined || raw === null) return { actions: [], problems: [] };
  if (!Array.isArray(raw)) return { actions: [], problems: ["actions must be an array"] };
  const actions: DecisionAction[] = [];
  const problems: string[] = [];
  const used = new Set<string>();
  raw.forEach((entry: unknown, index) => {
    if (actions.length >= DECISION_ACTIONS_MAX) {
      problems.push(`actions[${index}]: at most ${DECISION_ACTIONS_MAX} actions per decision`);
      return;
    }
    const parsed = parseEntry(entry, options, used, author);
    if (!parsed.ok) {
      problems.push(`actions[${index}]: ${parsed.problem}`);
      return;
    }
    used.add(parsed.value.option);
    actions.push(parsed.value);
  });
  return { actions, problems };
}

const cutText = (text: string): { text: string; truncated: boolean } => (text.length > ACTION_LIST_CUT ? { text: `${text.slice(0, ACTION_LIST_CUT)}...`, truncated: true } : { text, truncated: false });

export function actionViews(actions: readonly DecisionAction[]): DecisionActionView[] {
  return actions.map((action): DecisionActionView => {
    const digest = actionDigest(action);
    if (action.kind === "investigate") {
      const cut = cutText(action.question);
      return { ...action, question: cut.text, truncated: cut.truncated, digest };
    }
    const cut = cutText(action.prompt);
    return { ...action, prompt: cut.text, truncated: cut.truncated, digest };
  });
}
