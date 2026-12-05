import { BadRequestError } from "../delegation-launch.js";
import { parseSchedule } from "../routine-schedule.js";
import { isSecretKeyName } from "../secrets.js";
import {
  AGENT_ACCESS_MODES,
  AGENT_STATES,
  DEFAULT_AGENT_ACCESS,
  DEFAULT_AGENT_LIMITS,
  DEFAULT_AGENT_MEMORY,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_AGENT_TRIGGERS,
  DEFAULT_COLLECT_SETTINGS,
  MEMORY_MODES,
  PERMISSION_LEVELS,
  SERVER_NAME_RE,
  SOURCE_KINDS,
  SOURCE_MODES,
  type AgentAccess,
  type AgentConfig,
  type AgentLimits,
  type AgentMemoryConfig,
  type AgentPermissions,
  type AgentState,
  type AgentTriggers,
  type Audience,
  type CollectSettings,
  type GlobalLimits,
  type McpSourceConfig,
  type SourceConfig,
  type SourceKind,
  type SourceMode,
} from "./types.js";
import { SLUG_MAX, SLUG_RE } from "./project-slug.js";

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

const TIMEZONE_NAME_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

export function canonicalTimezone(zone: string): string | null {
  if (!TIMEZONE_NAME_RE.test(zone)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function parseTimezone(value: unknown, path: string): string {
  const zone = requiredText(value, path, MAX_NAME).trim();
  return canonicalTimezone(zone) ?? bad(`${path} must be a valid IANA time zone`);
}

export const parseName = (value: unknown, path: string): string => requiredText(value, path, MAX_NAME).trim();

export function parseAgentId(value: unknown, path = "id"): string {
  return typeof value === "string" && SERVER_NAME_RE.test(value) ? value : bad(`${path} must match ${SERVER_NAME_RE.source}`);
}

export function parseId(value: unknown, path: string): string {
  return typeof value === "string" && ID_RE.test(value) ? value : bad(`${path} must match ${ID_RE.source}`);
}

export function parseSlug(value: unknown, path: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  return SLUG_RE.test(text) ? text : bad(`${path} must be 1-${SLUG_MAX} lowercase letters, digits or hyphens, starting with a letter or digit`);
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

function boundedNumber(value: unknown, path: string, fallback: number, min: number, max: number, integer = false): number {
  if (value === undefined) return fallback;
  const valid = typeof value === "number" && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value));
  return valid ? value : bad(`${path} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
}

export const MAX_COLLECT_EVERY_HOURS = 168;
export const MAX_LOOKBACK_DAYS = 400;
export const MAX_CHANGE_THRESHOLD_PCT = 1000;
export const MAX_DEBOUNCE_HOURS = 720;

export function parseCollectSettings(value: unknown): CollectSettings {
  const source = object(value, "config.collect");
  return {
    everyHours: boundedNumber(source.everyHours, "config.collect.everyHours", DEFAULT_COLLECT_SETTINGS.everyHours, 1, MAX_COLLECT_EVERY_HOURS),
    lookbackDays: boundedNumber(source.lookbackDays, "config.collect.lookbackDays", DEFAULT_COLLECT_SETTINGS.lookbackDays, 1, MAX_LOOKBACK_DAYS, true),
    changeThresholdPct: boundedNumber(source.changeThresholdPct, "config.collect.changeThresholdPct", DEFAULT_COLLECT_SETTINGS.changeThresholdPct, 0, MAX_CHANGE_THRESHOLD_PCT),
  };
}

export function parseAgentTriggers(value: unknown): AgentTriggers {
  const source = object(value, "config.triggers");
  return {
    onSourceChange: [...new Set(stringList(source.onSourceChange, "config.triggers.onSourceChange"))],
    debounceHours: boundedNumber(source.debounceHours, "config.triggers.debounceHours", DEFAULT_AGENT_TRIGGERS.debounceHours, 0, MAX_DEBOUNCE_HOURS),
    ...(source.onBreach === undefined || source.onBreach === null ? {} : { onBreach: typeof source.onBreach === "boolean" ? source.onBreach : bad("config.triggers.onBreach must be true or false") }),
  };
}

export function parseAgentPermissions(value: unknown): AgentPermissions {
  const source = object(value, "config.permissions");
  const level =
    source.level === undefined
      ? DEFAULT_AGENT_PERMISSIONS.level
      : (PERMISSION_LEVELS.find((item) => item === source.level) ?? bad(`config.permissions.level must be one of: ${PERMISSION_LEVELS.join(", ")}`));
  return { level, consults: [...new Set(stringList(source.consults, "config.permissions.consults"))] };
}

export const AREA_MAX = 40;
export const MEMORY_MAX_NOTES = 50;
export const MEMORY_MAX_TTL_DAYS = 365;

export function parseAgentArea(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return bad("config.area must be a string or null");
  const area = value.trim();
  if (area.length > AREA_MAX) return bad(`config.area must be at most ${AREA_MAX} characters`);
  return area === "" ? null : area;
}

export function parseAgentMemory(value: unknown): AgentMemoryConfig {
  const source = object(value, "config.memory");
  const mode = source.mode === undefined ? DEFAULT_AGENT_MEMORY.mode : (MEMORY_MODES.find((item) => item === source.mode) ?? bad(`config.memory.mode must be one of: ${MEMORY_MODES.join(", ")}`));
  return {
    mode,
    maxNotes: boundedInt(source.maxNotes, "config.memory.maxNotes", DEFAULT_AGENT_MEMORY.maxNotes, MEMORY_MAX_NOTES),
    ttlDays: boundedInt(source.ttlDays, "config.memory.ttlDays", DEFAULT_AGENT_MEMORY.ttlDays, MEMORY_MAX_TTL_DAYS),
  };
}

export const memoryOf = (config: AgentConfig): AgentMemoryConfig => config.memory ?? { ...DEFAULT_AGENT_MEMORY };

export const permissionsOf = (config: AgentConfig): AgentPermissions => config.permissions ?? { ...DEFAULT_AGENT_PERMISSIONS, consults: [] };

export function assertConsults(config: AgentConfig, selfId: string | null, exists: (id: string) => boolean): void {
  for (const id of config.permissions?.consults ?? []) {
    if (selfId !== null && id === selfId) bad("config.permissions.consults cannot include the agent itself");
    if (!exists(id)) bad(`config.permissions.consults references unknown agent "${id}"`);
  }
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
    ...(source.triggers === undefined || source.triggers === null ? {} : { triggers: parseAgentTriggers(source.triggers) }),
    ...(source.permissions === undefined || source.permissions === null ? {} : { permissions: parseAgentPermissions(source.permissions) }),
    ...(source.area === undefined ? {} : { area: parseAgentArea(source.area) }),
    ...(source.memory === undefined || source.memory === null ? {} : { memory: parseAgentMemory(source.memory) }),
    ...(source.commitDailyNote === undefined || source.commitDailyNote === null ? {} : { commitDailyNote: typeof source.commitDailyNote === "boolean" ? source.commitDailyNote : bad("config.commitDailyNote must be true or false") }),
  };
}

export const agentSourceIds = (config: AgentConfig): string[] => [...new Set([...config.sources, ...(config.triggers?.onSourceChange ?? [])])];

export interface CredentialFinding {
  location: string;
  reason: string;
  fix: string;
}

interface EnvFinding extends CredentialFinding {
  key: string;
  field: "key" | "value";
}

interface TokenFinding extends CredentialFinding {
  index: number;
  kind: "inline" | "next" | "value";
}

const ENV_FIX = "keep it empty and put the value in envFile";
const LINE_FIX = "put it in envFile";
const KEY_FIX = "remove it";
const COMMAND_PLACEHOLDER = "REPLACE_ME";
const COMMAND_REMOVED = "command removed because it contained a credential; set it before using the source";
const COMMAND_PLACEHOLDER_FIX = `replace ${COMMAND_PLACEHOLDER} with the real command`;

const tokenRule = (body: string): RegExp => new RegExp(`(?:^|[^A-Za-z0-9])(?:${body})`);

const TOKEN_RULES: readonly (readonly [string, RegExp])[] = [
  ["a GitHub token", tokenRule("(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}")],
  ["a GitLab token", tokenRule("glpat-[A-Za-z0-9_-]{20,}")],
  ["an API secret key", tokenRule("sk-[A-Za-z0-9_-]{20,}")],
  ["a Stripe key", tokenRule("(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}")],
  ["a Slack token", tokenRule("xox[abprs]-[A-Za-z0-9-]{10,}")],
  ["an AWS access key id", tokenRule("(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])")],
  ["a Google API key", tokenRule("AIza[0-9A-Za-z_-]{35}")],
];

const PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/g;
const JWT_SEGMENT = /^eyJ[A-Za-z0-9_-]{8,}$/;
const SCHEME_CHAR = /[A-Za-z0-9+.-]/;
const AUTHORITY_END = /[/?#\s]/g;
const AUTH_VALUE = /(?:^|[^A-Za-z])(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{12,}/i;
const SCHEME_AUTH_START = /^\s*(?:bearer|basic)\s/i;

const CREDENTIAL_FLAGS: ReadonlySet<string> = new Set([
  "token",
  "access-token",
  "auth-token",
  "api-key",
  "apikey",
  "password",
  "passwd",
  "pass",
  "secret",
  "client-secret",
  "passphrase",
  "private-key",
]);

const isTokenChar = (char: string | undefined): boolean => char !== undefined && /[A-Za-z0-9_-]/.test(char);

function endsWithJwtHeader(segment: string): boolean {
  let start = segment.length;
  while (start > 0 && isTokenChar(segment[start - 1])) start -= 1;
  const run = segment.slice(start);
  for (let at = run.indexOf("eyJ"); at >= 0; at = run.indexOf("eyJ", at + 1)) {
    if (run.length - at >= 11 && (at === 0 || !/[A-Za-z0-9]/.test(run[at - 1] as string))) return true;
  }
  return false;
}

function hasJwt(value: string): boolean {
  const segments = value.split(".");
  for (let index = 0; index + 2 < segments.length; index += 1) {
    if (JWT_SEGMENT.test(segments[index + 1] as string) && endsWithJwtHeader(segments[index] as string)) return true;
  }
  return false;
}

function hasUrlPassword(value: string): boolean {
  for (let at = value.indexOf("://"); at >= 0; at = value.indexOf("://", at + 3)) {
    if (at === 0 || !SCHEME_CHAR.test(value[at - 1] as string)) continue;
    const start = at + 3;
    AUTHORITY_END.lastIndex = start;
    const end = AUTHORITY_END.exec(value)?.index ?? value.length;
    const authority = value.slice(start, end);
    const userinfo = authority.slice(0, Math.max(authority.lastIndexOf("@"), 0));
    const colon = userinfo.indexOf(":");
    if (authority.includes("@") && colon >= 0 && userinfo.length > colon + 1) return true;
  }
  return false;
}

function hasAuthorizationValue(value: string): boolean {
  if (!value.toLowerCase().includes("authorization") && !SCHEME_AUTH_START.test(value)) return false;
  return AUTH_VALUE.test(value);
}

export function valueReason(value: string): string | null {
  const variants = value.includes("%") ? [value, value.replace(PERCENT_ESCAPE, " ")] : [value];
  for (const [label, rule] of TOKEN_RULES) {
    if (variants.some((variant) => rule.test(variant))) return `looks like ${label}`;
  }
  if (hasJwt(value)) return "looks like a JWT";
  if (hasUrlPassword(value)) return "carries a URL that contains a password";
  if (hasAuthorizationValue(value)) return "looks like an authorization header value";
  return null;
}

export const isSecretVariable = isSecretKeyName;

function scanEnv(env: Record<string, string>, baseline: Record<string, string> | undefined): EnvFinding[] {
  const findings: EnvFinding[] = [];
  Object.keys(env)
    .sort()
    .forEach((key, index) => {
      const value = env[key] as string;
      if (baseline !== undefined && baseline[key] === value) return;
      const keyReason = valueReason(key);
      if (keyReason !== null) {
        findings.push({ key, field: "key", location: `config.env key[${index}]`, reason: keyReason, fix: KEY_FIX });
        return;
      }
      const reason = value !== "" && isSecretVariable(key) ? "looks like a secret" : valueReason(value);
      if (reason !== null) findings.push({ key, field: "value", location: `config.env.${key}`, reason, fix: ENV_FIX });
    });
  return findings;
}

function credentialFlag(token: string): { inline: boolean; value: string } | null {
  if (!token.startsWith("-")) return null;
  const equals = token.indexOf("=");
  const name = (equals < 0 ? token : token.slice(0, equals)).replace(/^-+/, "").toLowerCase().replaceAll("_", "-");
  if (!CREDENTIAL_FLAGS.has(name)) return null;
  return { inline: equals >= 0, value: equals >= 0 ? token.slice(equals + 1) : "" };
}

function scanTokens(tokens: string[], locate: (index: number) => string): TokenFinding[] {
  const findings: TokenFinding[] = [];
  tokens.forEach((token, index) => {
    const flag = credentialFlag(token);
    const next = tokens[index + 1];
    if (flag?.inline && flag.value !== "") {
      findings.push({ index, kind: "inline", location: locate(index), reason: "uses a credential flag", fix: LINE_FIX });
    } else if (flag && !flag.inline && next !== undefined && next !== "" && !next.startsWith("-")) {
      findings.push({ index: index + 1, kind: "next", location: locate(index + 1), reason: "is the value of a credential flag", fix: LINE_FIX });
    }
    const reason = valueReason(token);
    if (reason !== null) findings.push({ index, kind: "value", location: locate(index), reason, fix: LINE_FIX });
  });
  return findings;
}

const commandTokens = (command: string): string[] => command.split(/\s+/).filter((token) => token !== "");

function scanCommand(command: string): TokenFinding[] {
  const findings = scanTokens(commandTokens(command), () => "config.command");
  if (findings.length > 0) return findings;
  const reason = valueReason(command);
  return reason === null ? [] : [{ index: 0, kind: "value", location: "config.command", reason, fix: LINE_FIX }];
}

const scanArgs = (args: string[]): TokenFinding[] => scanTokens(args, (index) => `config.args[${index}]`);

function findingValues(tokens: string[], findings: TokenFinding[]): string[] {
  return findings.flatMap((finding) => {
    const token = tokens[finding.index] ?? "";
    return finding.kind === "inline" ? [token, token.slice(token.indexOf("=") + 1)] : [token];
  });
}

export const credentialArgValues = (args: string[]): string[] => findingValues(args, scanArgs(args));

export function credentialCommandValues(command: string): string[] {
  const tokens = commandTokens(command);
  const found = findingValues(tokens, scanTokens(tokens, () => "config.command"));
  if (found.length > 0) return found;
  return valueReason(command) === null ? [] : [command];
}

function scrubTokens(tokens: string[], findings: TokenFinding[]): string[] {
  const dropped = new Set<number>();
  const trimmed = new Map<number, string>();
  for (const finding of findings) {
    const token = tokens[finding.index] ?? "";
    if (finding.kind === "inline") trimmed.set(finding.index, token.slice(0, token.indexOf("=") + 1));
    else {
      dropped.add(finding.index);
      if (finding.kind === "next") dropped.add(finding.index - 1);
    }
  }
  return tokens.flatMap((token, index) => (dropped.has(index) ? [] : [trimmed.get(index) ?? token]));
}

function scrubArgs(args: string[]): string[] {
  let current = args;
  for (let pass = 0; pass <= args.length; pass += 1) {
    const findings = scanArgs(current);
    if (findings.length === 0) break;
    current = scrubTokens(current, findings);
  }
  return current;
}

function scrubCommand(command: string, findings: TokenFinding[]): string {
  if (findings.length === 0) return command;
  const tokens = commandTokens(command);
  const rebuilt = scrubTokens(tokens, findings).join(" ");
  if (rebuilt !== "" && scanCommand(rebuilt).length === 0) return rebuilt;
  const first = tokens[0] ?? "";
  return scanCommand(first).length === 0 ? first : "";
}

export function scrubMcpConfig(config: McpSourceConfig): { config: McpSourceConfig; findings: CredentialFinding[] } {
  const commandFindings = scanCommand(config.command);
  const argFindings = scanArgs(config.args);
  const envFindings = scanEnv(config.env, undefined);
  const dropped = new Set(envFindings.filter((finding) => finding.field === "key").map((finding) => finding.key));
  const cleared = new Set(envFindings.filter((finding) => finding.field === "value").map((finding) => finding.key));
  const env: Record<string, string> = {};
  for (const key of Object.keys(config.env).sort()) {
    if (!dropped.has(key)) env[key] = cleared.has(key) ? "" : (config.env[key] as string);
  }
  const scrubbedCommand = scrubCommand(config.command, commandFindings);
  const findings: CredentialFinding[] = [...commandFindings, ...argFindings, ...envFindings].map(({ location, reason, fix }) => ({ location, reason, fix }));
  if (scrubbedCommand === "") findings.push({ location: "config.command", reason: COMMAND_REMOVED, fix: COMMAND_PLACEHOLDER_FIX });
  return {
    config: { ...config, command: scrubbedCommand === "" ? COMMAND_PLACEHOLDER : scrubbedCommand, args: scrubArgs(config.args), env },
    findings,
  };
}

function rejectFirst(findings: CredentialFinding[]): void {
  const first = findings[0];
  if (first) bad(`${first.location} ${first.reason}: ${first.fix}`);
}

function parseEnvShape(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  const source = object(value, "config.env");
  const env: Record<string, string> = {};
  Object.keys(source)
    .sort()
    .forEach((key, index) => {
      const entry = source[key];
      if (typeof entry !== "string") {
        const location = valueReason(key) === null ? `config.env.${key}` : `config.env key[${index}]`;
        bad(`${location} must be a string`);
      } else env[key] = entry;
    });
  return env;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function parseMcpConfig(source: Record<string, unknown>, baseline: McpSourceConfig | undefined): McpSourceConfig {
  const serverName = typeof source.serverName === "string" && SERVER_NAME_RE.test(source.serverName) ? source.serverName : bad(`config.serverName must match ${SERVER_NAME_RE.source}`);
  const command = requiredText(source.command, "config.command", 1000);
  const args = stringList(source.args, "config.args");
  const env = parseEnvShape(source.env);
  if (baseline?.command !== command) rejectFirst(scanCommand(command));
  if (baseline === undefined || !sameJson(baseline.args, args)) rejectFirst(scanArgs(args));
  rejectFirst(scanEnv(env, baseline?.env));
  const collect = source.collect === undefined || source.collect === null ? {} : { collect: parseCollectSettings(source.collect) };
  const agentAccess = parseAgentAccess(source.agentAccess);
  return { kind: "mcp", serverName, command, args, env, envFile: nullableText(source.envFile, "config.envFile"), ...collect, ...(agentAccess === DEFAULT_AGENT_ACCESS ? {} : { agentAccess }) };
}

export function parseAgentAccess(value: unknown): AgentAccess {
  if (value === undefined || value === null) return DEFAULT_AGENT_ACCESS;
  return AGENT_ACCESS_MODES.find((mode) => mode === value) ?? bad(`config.agentAccess must be one of: ${AGENT_ACCESS_MODES.join(", ")}`);
}

export const isSnapshotsOnly = (config: SourceConfig): boolean => config.kind === "mcp" && config.agentAccess === "snapshots";

const COLLECT_MCP_ONLY = "config.collect is only supported for mcp and path sources";
const AGENT_ACCESS_MCP_ONLY = "config.agentAccess is only supported for mcp sources";
export const SNAPSHOTS_NEED_COLLECT = 'config.agentAccess "snapshots" requires mode "collect"';

const MAX_EXCLUDE = 300;
const DRIVE_PATH = /^[A-Za-z]:/;

export function parseExcludePaths(value: unknown): string[] {
  return stringList(value, "config.excludePaths").map((glob, index) => {
    const path = `config.excludePaths[${index}]`;
    if (glob.length > MAX_EXCLUDE) return bad(`${path} must be at most ${MAX_EXCLUDE} characters`);
    const rest = glob.startsWith("/") ? glob.slice(1) : glob;
    if (rest === "" || /^[\\/]/.test(rest) || glob.startsWith("\\") || DRIVE_PATH.test(rest)) {
      return bad(`${path} must be relative to the source folder (start with / to match from the source root)`);
    }
    if (glob.split(/[\\/]/).includes("..")) return bad(`${path} cannot leave the source folder`);
    if (rest.replace(/[\\/]+$/, "").split(/[\\/]/).some((segment) => segment === "." || segment === "")) {
      return bad(`${path} cannot contain "." or empty path segments`);
    }
    return glob;
  });
}

export function parseSourceConfig(value: unknown, baseline?: SourceConfig): SourceConfig {
  const source = object(value, "config");
  if (source.kind === "mcp") return parseMcpConfig(source, baseline?.kind === "mcp" ? baseline : undefined);
  if (source.agentAccess !== undefined && source.agentAccess !== null) return bad(AGENT_ACCESS_MCP_ONLY);
  if (source.kind === "path") {
    const collect = source.collect === undefined || source.collect === null ? {} : { collect: parseCollectSettings(source.collect) };
    return { kind: "path", path: requiredText(source.path, "config.path", 1000), excludePaths: parseExcludePaths(source.excludePaths), ...collect };
  }
  if (source.collect !== undefined && source.collect !== null) return bad(COLLECT_MCP_ONLY);
  if (source.kind === "workspace") {
    return {
      kind: "workspace",
      workspace: requiredText(source.workspace, "config.workspace", 200),
      mcpServers: stringList(source.mcpServers, "config.mcpServers"),
      excludePaths: parseExcludePaths(source.excludePaths),
    };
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

export function parseSourceInput(value: unknown, path = "source", baseline?: SourceConfig): SourceInput {
  const source = object(value, path);
  const config = parseSourceConfig(source.config, baseline);
  if (source.kind !== undefined && source.kind !== config.kind) return bad(`${path}.kind must match config.kind`);
  const mode = parseMode(source.mode);
  if (isSnapshotsOnly(config) && mode !== "collect") return bad(SNAPSHOTS_NEED_COLLECT);
  return {
    name: parseName(source.name, `${path}.name`),
    kind: config.kind,
    projects: stringList(source.projects, `${path}.projects`),
    config,
    mode,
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

export const REMOTE_MCP_PROBLEM = "http/sse servers are not supported in agent runs";

export function isRemoteMcpEntry(entry: Record<string, unknown>): boolean {
  if (entry.type !== undefined && entry.type !== "stdio") return true;
  return typeof entry.command !== "string" || entry.command.trim() === "";
}
