import { BadRequestError } from "../delegation-launch.js";
import { parseSchedule } from "../routine-schedule.js";
import { isSecretEnvName } from "../secrets.js";
import {
  AGENT_STATES,
  DEFAULT_AGENT_LIMITS,
  SERVER_NAME_RE,
  SOURCE_KINDS,
  SOURCE_MODES,
  type AgentConfig,
  type AgentLimits,
  type AgentState,
  type Audience,
  type GlobalLimits,
  type McpSourceConfig,
  type SourceConfig,
  type SourceKind,
  type SourceMode,
} from "./types.js";

export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_NAME = 120;
const MAX_TEXT = 20_000;
const MAX_LIST = 200;
const MAX_TURNS = 200;
const MAX_DURATION_MIN = 240;

export const bad = (message: string): never => {
  throw new BadRequestError(message);
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function object(value: unknown, path: string): Record<string, unknown> {
  return isObject(value) ? value : bad(`${path} must be an object`);
}

export function requiredText(value: unknown, path: string, max = MAX_TEXT): string {
  if (typeof value !== "string" || value.trim().length === 0) return bad(`${path} is required`);
  return value.length > max ? bad(`${path} must be at most ${max} characters`) : value;
}

export function optionalText(value: unknown, path: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string") return bad(`${path} must be a string`);
  return value.length > MAX_TEXT ? bad(`${path} must be at most ${MAX_TEXT} characters`) : value;
}

export const parseName = (value: unknown, path: string): string => requiredText(value, path, MAX_NAME).trim();

export function parseId(value: unknown, path: string): string {
  return typeof value === "string" && ID_RE.test(value) ? value : bad(`${path} must match ${ID_RE.source}`);
}

export function stringList(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return bad(`${path} must be an array of strings`);
  if (value.length > MAX_LIST) return bad(`${path} must have at most ${MAX_LIST} items`);
  return value.map((item, index) => (typeof item === "string" && item.length > 0 ? item : bad(`${path}[${index}] must be a non-empty string`)));
}

function nullableText(value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && value.trim().length > 0 ? value : bad(`${path} must be a non-empty string or null`);
}

function nullablePositive(value: unknown, path: string, fallback: number | null): number | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : bad(`${path} must be a positive integer or null`);
}

function boundedInt(value: unknown, path: string, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max ? value : bad(`${path} must be an integer between 1 and ${max}`);
}

export function parseAgentLimits(value: unknown): AgentLimits {
  const source = value === undefined ? {} : object(value, "config.limits");
  return {
    maxTurns: boundedInt(source.maxTurns, "config.limits.maxTurns", DEFAULT_AGENT_LIMITS.maxTurns, MAX_TURNS),
    maxDurationMin: boundedInt(source.maxDurationMin, "config.limits.maxDurationMin", DEFAULT_AGENT_LIMITS.maxDurationMin, MAX_DURATION_MIN),
    maxTokensPerRun: nullablePositive(source.maxTokensPerRun, "config.limits.maxTokensPerRun", DEFAULT_AGENT_LIMITS.maxTokensPerRun),
    maxRunsPerDay: nullablePositive(source.maxRunsPerDay, "config.limits.maxRunsPerDay", DEFAULT_AGENT_LIMITS.maxRunsPerDay),
  };
}

export function parseAgentConfig(value: unknown): AgentConfig {
  const source = object(value, "config");
  let schedule: AgentConfig["schedule"] = null;
  if (source.schedule !== undefined && source.schedule !== null) {
    const parsed = parseSchedule(source.schedule);
    schedule = typeof parsed === "string" ? bad(parsed) : parsed;
  }
  return {
    objective: requiredText(source.objective, "config.objective"),
    expectedOutcomes: stringList(source.expectedOutcomes, "config.expectedOutcomes"),
    projects: stringList(source.projects, "config.projects"),
    sources: stringList(source.sources, "config.sources"),
    model: nullableText(source.model, "config.model"),
    limits: parseAgentLimits(source.limits),
    audience: nullableText(source.audience, "config.audience"),
    outputFormat: optionalText(source.outputFormat, "config.outputFormat", "markdown"),
    stopConditions: stringList(source.stopConditions, "config.stopConditions"),
    schedule,
    instructions: optionalText(source.instructions, "config.instructions", ""),
  };
}

const CREDENTIAL_VALUE =
  /(?:^|[\s=:"'])(?:(?:ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|sk-|sk_live_|rk_live_|xoxb-|xoxp-|AKIA|ASIA|AIza)[A-Za-z0-9_-]|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/;
const SECRET_FLAG = /^--(?:[a-z0-9]+-)*(?:token|password|secret|api-key|apikey|client-secret|passphrase)(=|$)/i;

const looksLikeCredential = (value: string): boolean => CREDENTIAL_VALUE.test(value);
const isSecretVariable = (name: string): boolean => isSecretEnvName(name) || /_PAT$/i.test(name) || /PASSPHRASE/i.test(name);

function parseArgs(value: unknown): string[] {
  const args = stringList(value, "config.args");
  args.forEach((arg, index) => {
    const flag = SECRET_FLAG.exec(arg);
    if (flag && flag[1] === "=" && arg.slice(arg.indexOf("=") + 1) !== "") {
      bad(`config.args[${index}] passes a secret on the command line: put it in envFile`);
    }
    if (flag && flag[1] === "" && index + 1 < args.length && !(args[index + 1] as string).startsWith("-")) {
      bad(`config.args[${index + 1}] is the value of a secret flag: put it in envFile`);
    }
    if (looksLikeCredential(arg)) bad(`config.args[${index}] looks like a credential: put it in envFile`);
  });
  return args;
}

function parseEnv(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  const source = object(value, "config.env");
  const env: Record<string, string> = {};
  for (const key of Object.keys(source).sort()) {
    const entry = source[key];
    if (typeof entry !== "string") return bad(`config.env.${key} must be a string`);
    if (isSecretVariable(key) && entry !== "") {
      return bad(`config.env.${key} looks like a secret: keep it empty and put the value in envFile`);
    }
    if (looksLikeCredential(entry)) return bad(`config.env.${key} holds a credential-looking value: keep it empty and put the value in envFile`);
    env[key] = entry;
  }
  return env;
}

function parseMcpConfig(source: Record<string, unknown>): McpSourceConfig {
  const serverName = typeof source.serverName === "string" && SERVER_NAME_RE.test(source.serverName) ? source.serverName : bad(`config.serverName must match ${SERVER_NAME_RE.source}`);
  return {
    kind: "mcp",
    serverName,
    command: requiredText(source.command, "config.command", 1000),
    args: parseArgs(source.args),
    env: parseEnv(source.env),
    envFile: nullableText(source.envFile, "config.envFile"),
  };
}

export function parseSourceConfig(value: unknown): SourceConfig {
  const source = object(value, "config");
  if (source.kind === "mcp") return parseMcpConfig(source);
  if (source.kind === "path") return { kind: "path", path: requiredText(source.path, "config.path", 1000) };
  if (source.kind === "workspace") {
    return { kind: "workspace", workspace: requiredText(source.workspace, "config.workspace", 200), mcpServers: stringList(source.mcpServers, "config.mcpServers") };
  }
  return bad(`config.kind must be one of: ${SOURCE_KINDS.join(", ")}`);
}

export function parseMode(value: unknown): SourceMode {
  if (value === undefined) return "investigation";
  return typeof value === "string" && (SOURCE_MODES as readonly string[]).includes(value) ? (value as SourceMode) : bad(`mode must be one of: ${SOURCE_MODES.join(", ")}`);
}

export function parseAgentState(value: unknown): AgentState {
  return typeof value === "string" && (AGENT_STATES as readonly string[]).includes(value) ? (value as AgentState) : bad(`state must be one of: ${AGENT_STATES.join(", ")}`);
}

export interface SourceInput {
  name: string;
  kind: SourceKind;
  projects: string[];
  config: SourceConfig;
  mode: SourceMode;
}

export function parseSourceInput(value: unknown, path = "source"): SourceInput {
  const source = object(value, path);
  const config = parseSourceConfig(source.config);
  if (source.kind !== undefined && source.kind !== config.kind) return bad(`${path}.kind must match config.kind`);
  return {
    name: parseName(source.name, `${path}.name`),
    kind: config.kind,
    projects: stringList(source.projects, `${path}.projects`),
    config,
    mode: parseMode(source.mode),
  };
}

export function parseGlobalLimits(value: unknown, current: GlobalLimits): GlobalLimits {
  const source = object(value, "limits");
  return {
    maxRunsPerDay: nullablePositive(source.maxRunsPerDay, "limits.maxRunsPerDay", current.maxRunsPerDay),
    maxTokensPerDay: nullablePositive(source.maxTokensPerDay, "limits.maxTokensPerDay", current.maxTokensPerDay),
  };
}

export function parseAudience(value: unknown, path: string): Audience {
  const source = object(value, path);
  return {
    id: parseId(source.id, `${path}.id`),
    name: parseName(source.name, `${path}.name`),
    description: optionalText(source.description, `${path}.description`, ""),
  };
}
