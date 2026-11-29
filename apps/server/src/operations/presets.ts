import { lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  AGENT_ACCESS_MODES,
  SERVER_NAME_RE,
  SOURCE_KINDS,
  SOURCE_MODES,
  type AgentAccess,
  type SourceKind,
  type SourceMode,
} from "./types.js";
import {
  bad,
  credentialArgValues,
  credentialCommandValues,
  isSecretVariable,
  MAX_COLLECT_EVERY_HOURS,
  MAX_LOOKBACK_DAYS,
  valueReason,
} from "./validation.js";

export const PRESET_FILE_SUFFIX = ".preset.json";
export const MAX_PRESET_BYTES = 64 * 1024;
export const MAX_PRESETS = 200;
export const MAX_PRESET_DIRS = 20;
export const PRESET_ID_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
const PLACEHOLDER_PART = "<[A-Za-z][A-Za-z0-9_]{0,31}>";
export const PRESET_ENV_KEY_RE = new RegExp(`^(?:[A-Za-z_]|${PLACEHOLDER_PART})(?:[A-Za-z0-9_]|${PLACEHOLDER_PART})*$`);
export const PRESET_ENV_KEY_MAX = 64;
export const isPatternEnvKey = (key: string): boolean => key.includes("<");
export const ENV_TEMPLATE_NAME_RE = /^(?:\.env|[^\x00-\x1f\\/:*?"<>|]+\.env)$/i;
export const MAX_FILES_PER_DIR = 500;
export const MAX_PROBLEMS = 50;
const MAX_REASON = 200;
const MAX_COMMENT = 200;

const MAX_NAME = 80;
const MAX_DESCRIPTION = 500;
const MAX_COMMAND = 1000;
const MAX_ARGS = 50;
const MAX_ARG = 500;
const MAX_ENV = 50;
const MAX_ENV_DESCRIPTION = 300;
const MAX_EXAMPLE = 200;
const MAX_STEPS = 20;
const MAX_STEP = 500;
const MAX_URL = 300;
const MAX_DIR = 500;

export interface PresetEnvKey {
  key: string;
  description: string;
  required: boolean;
  secret: boolean;
  example?: string;
}

export interface PresetMcp {
  serverName: string;
  command: string;
  args: string[];
  collect?: { everyHours: number; lookbackDays: number };
  agentAccess?: AgentAccess;
}

export interface SourcePreset {
  id: string;
  name: string;
  description: string;
  kind: SourceKind;
  mode: SourceMode;
  mcp?: PresetMcp;
  env: PresetEnvKey[];
  steps: string[];
  docsUrl?: string;
}

export interface PresetProblem {
  file: string;
  reason: string;
}

export interface PresetCatalog {
  presets: SourcePreset[];
  problems: PresetProblem[];
}

export const BUILT_IN_PRESETS: readonly SourcePreset[] = [
  {
    id: "folder",
    name: "Folder of files",
    description: "A folder on this machine that agents read: exports, notes, reports or any files you drop there.",
    kind: "path",
    mode: "investigation",
    env: [],
    steps: [
      "Create or pick a folder and use its absolute path.",
      "Add exclude patterns for anything agents must never read (secrets, private notes).",
      "Test the source: it becomes ready once the folder has at least one file.",
      "Give the source to an agent and run it.",
    ],
  },
  {
    id: "custom-mcp",
    name: "Custom MCP server",
    description: "Any MCP server that implements the source contract (source_health and source_snapshot), so the Hub can collect snapshots from it on a schedule.",
    kind: "mcp",
    mode: "collect",
    mcp: { serverName: "my-source", command: "REPLACE_ME", args: [], collect: { everyHours: 24, lookbackDays: 35 }, agentAccess: "snapshots" },
    env: [{ key: "SOURCE_API_TOKEN", description: "Credential the MCP server needs to read its data.", required: true, secret: true }],
    steps: [
      "Replace REPLACE_ME with the command that starts your MCP server over stdio, and add its arguments.",
      "Create the env file template, fill in the values yourself and point the source at that file; never type secrets into the source form.",
      "Test the source: the Hub calls source_health and checks the answer.",
      "Collect once and open the latest snapshot to confirm the series look right.",
    ],
  },
];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function fail(path: string, expected: string): never {
  throw new Error(`${path} ${expected}`);
}

function record(value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) return fail(path, "must be an object");
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  return extra === undefined ? value : fail(path, `has an unknown field "${extra}"`);
}

function text(value: unknown, path: string, max: number, singleLine = true): string {
  if (typeof value !== "string" || value.trim().length === 0) return fail(path, "must be a non-empty string");
  if (value.length > max) return fail(path, `must be at most ${max} characters`);
  return singleLine && CONTROL_CHARS.test(value) ? fail(path, "must be a single line of plain text") : value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fail(path, `must be one of: ${allowed.join(", ")}`);
}

function boundedInt(value: unknown, path: string, max: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max ? value : fail(path, `must be an integer between 1 and ${max}`);
}

function list(value: unknown, path: string, max: number): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return fail(path, "must be an array");
  return value.length > max ? fail(path, `must have at most ${max} items`) : value;
}

function parseCollect(value: unknown): { everyHours: number; lookbackDays: number } {
  const source = record(value, "mcp.collect", ["everyHours", "lookbackDays"]);
  return {
    everyHours: boundedInt(source.everyHours, "mcp.collect.everyHours", MAX_COLLECT_EVERY_HOURS),
    lookbackDays: boundedInt(source.lookbackDays, "mcp.collect.lookbackDays", MAX_LOOKBACK_DAYS),
  };
}

function parseMcp(value: unknown): PresetMcp {
  const source = record(value, "mcp", ["serverName", "command", "args", "collect", "agentAccess"]);
  const serverName = typeof source.serverName === "string" && SERVER_NAME_RE.test(source.serverName) ? source.serverName : fail("mcp.serverName", `must match ${SERVER_NAME_RE.source}`);
  const command = text(source.command, "mcp.command", MAX_COMMAND);
  const args = list(source.args, "mcp.args", MAX_ARGS).map((arg, index) => text(arg, `mcp.args[${index}]`, MAX_ARG));
  if (credentialCommandValues(command).length > 0 || credentialArgValues(args).length > 0 || args.some((arg) => valueReason(arg) !== null)) {
    fail("mcp", "must not carry a credential in the command or the arguments");
  }
  return {
    serverName,
    command,
    args,
    ...(source.collect === undefined ? {} : { collect: parseCollect(source.collect) }),
    ...(source.agentAccess === undefined ? {} : { agentAccess: oneOf(source.agentAccess, AGENT_ACCESS_MODES, "mcp.agentAccess") }),
  };
}

function parseEnvKey(value: unknown, index: number): PresetEnvKey {
  const path = `env[${index}]`;
  const source = record(value, path, ["key", "description", "required", "secret", "example"]);
  const key =
    typeof source.key === "string" && source.key.length <= PRESET_ENV_KEY_MAX && PRESET_ENV_KEY_RE.test(source.key)
      ? source.key
      : fail(`${path}.key`, `must match [A-Za-z_][A-Za-z0-9_]{0,${PRESET_ENV_KEY_MAX - 1}}, where a <NAME> placeholder may stand in any part of the key`);
  const required = typeof source.required === "boolean" ? source.required : fail(`${path}.required`, "must be a boolean");
  const secret = typeof source.secret === "boolean" ? source.secret : fail(`${path}.secret`, "must be a boolean");
  if (!secret && isSecretVariable(key)) fail(`${path}.secret`, `must be true because ${key} looks like a secret`);
  const entry: PresetEnvKey = { key, description: text(source.description, `${path}.description`, MAX_ENV_DESCRIPTION), required, secret };
  if (source.example !== undefined) {
    if (secret) fail(`${path}.example`, "must be omitted for a secret key");
    const example = text(source.example, `${path}.example`, MAX_EXAMPLE);
    if (valueReason(example) !== null) fail(`${path}.example`, "must not look like a credential");
    entry.example = example;
  }
  return entry;
}

function parseDocsUrl(value: unknown): string {
  const raw = text(value, "docsUrl", MAX_URL);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail("docsUrl", "must be a valid http or https URL");
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username !== "" || url.password !== "") {
    return fail("docsUrl", "must be an http or https URL without credentials");
  }
  return raw;
}

export function parsePreset(value: unknown): SourcePreset {
  const source = record(value, "preset", ["id", "name", "description", "kind", "mode", "mcp", "env", "steps", "docsUrl"]);
  const id = typeof source.id === "string" && PRESET_ID_RE.test(source.id) ? source.id : fail("id", `must match ${PRESET_ID_RE.source}`);
  const kind = oneOf(source.kind, SOURCE_KINDS, "kind");
  const mode = oneOf(source.mode, SOURCE_MODES, "mode");
  if (mode === "collect" && kind !== "mcp") fail("mode", 'can only be "collect" for an mcp preset');
  if (kind === "mcp" && source.mcp === undefined) fail("mcp", 'is required when kind is "mcp"');
  if (kind !== "mcp" && source.mcp !== undefined) fail("mcp", 'is only allowed when kind is "mcp"');
  const mcp = source.mcp === undefined ? undefined : parseMcp(source.mcp);
  if (mcp?.agentAccess === "snapshots" && mode !== "collect") fail("mcp.agentAccess", '"snapshots" requires mode "collect"');
  const env = list(source.env, "env", MAX_ENV).map(parseEnvKey);
  if (kind !== "mcp" && env.length > 0) fail("env", 'is only allowed when kind is "mcp"');
  const duplicate = env.find((entry, index) => env.findIndex((other) => other.key === entry.key) !== index);
  if (duplicate) fail("env", `lists ${duplicate.key} twice`);
  return {
    id,
    name: text(source.name, "name", MAX_NAME),
    description: text(source.description, "description", MAX_DESCRIPTION),
    kind,
    mode,
    ...(mcp ? { mcp } : {}),
    env,
    steps: list(source.steps, "steps", MAX_STEPS).map((step, index) => text(step, `steps[${index}]`, MAX_STEP)),
    ...(source.docsUrl === undefined ? {} : { docsUrl: parseDocsUrl(source.docsUrl) }),
  };
}

const BOM = 0xfeff;

const messageOf = (err: unknown): string => {
  const message = err instanceof Error ? err.message : "invalid preset";
  return message.length > MAX_REASON ? `${message.slice(0, MAX_REASON)}...` : message;
};

function readPresetFile(file: string): SourcePreset {
  const stats = lstatSync(file);
  if (stats.isSymbolicLink()) return fail("file", "is a symbolic link; links are not followed");
  if (!stats.isFile()) return fail("file", "is not a regular file");
  if (stats.size > MAX_PRESET_BYTES) return fail("file", `is larger than ${MAX_PRESET_BYTES / 1024} KB`);
  let json: unknown;
  try {
    const raw = readFileSync(file, "utf8");
    json = JSON.parse(raw.charCodeAt(0) === BOM ? raw.slice(1) : raw);
  } catch {
    return fail("file", "is not valid JSON");
  }
  return parsePreset(json);
}

function presetFileNames(dir: string, problems: PresetProblem[]): string[] {
  let names: string[];
  try {
    if (lstatSync(dir).isSymbolicLink()) {
      problems.push({ file: dir, reason: "the preset folder is a symbolic link; links are not followed" });
      return [];
    }
    names = readdirSync(dir);
  } catch {
    problems.push({ file: dir, reason: "the preset folder cannot be read" });
    return [];
  }
  const matching = names.filter((name) => name.endsWith(PRESET_FILE_SUFFIX)).sort();
  if (matching.length > MAX_FILES_PER_DIR) {
    problems.push({ file: dir, reason: `more than ${MAX_FILES_PER_DIR} preset files in this folder; the rest were not examined` });
  }
  return matching.slice(0, MAX_FILES_PER_DIR);
}

export function loadPresets(dirs: readonly string[]): PresetCatalog {
  const presets: SourcePreset[] = [...BUILT_IN_PRESETS];
  const problems: PresetProblem[] = [];
  const origin = new Map<string, string>(BUILT_IN_PRESETS.map((preset) => [preset.id, "built-in"]));
  let loaded = 0;
  for (const dir of dirs) {
    for (const name of presetFileNames(dir, problems)) {
      const file = join(dir, name);
      if (loaded >= MAX_PRESETS) {
        problems.push({ file, reason: `more than ${MAX_PRESETS} presets; this file was ignored` });
        continue;
      }
      try {
        const preset = readPresetFile(file);
        const earlier = origin.get(preset.id);
        if (earlier !== undefined) fail("id", `"${preset.id}" is already used by ${earlier}`);
        origin.set(preset.id, file);
        presets.push(preset);
        loaded += 1;
      } catch (err) {
        problems.push({ file, reason: messageOf(err) });
      }
    }
  }
  if (problems.length <= MAX_PROBLEMS) return { presets, problems };
  return { presets, problems: [...problems.slice(0, MAX_PROBLEMS), { file: "", reason: `and ${problems.length - MAX_PROBLEMS} more` }] };
}

const NETWORK_OR_DEVICE_PREFIX = /^[\\/]{2}/;
const DRIVE_LETTER = /^[A-Za-z]:/;

export function windowsPathProblem(path: string): string | null {
  if (NETWORK_OR_DEVICE_PREFIX.test(path)) return "network (UNC), device and extended-length paths are not allowed";
  const afterDrive = DRIVE_LETTER.test(path) ? path.slice(2) : path;
  if (afterDrive.includes(":")) return 'a ":" is only allowed right after the drive letter (alternate data streams are not allowed)';
  return null;
}

export function parsePresetDirs(value: unknown): string[] {
  if (!Array.isArray(value)) return bad("presetDirs must be an array of absolute folder paths");
  if (value.length > MAX_PRESET_DIRS) return bad(`presetDirs must have at most ${MAX_PRESET_DIRS} folders`);
  const dirs = value.map((entry, index) => {
    if (typeof entry !== "string" || entry.trim().length === 0 || entry.length > MAX_DIR || entry.includes("\0")) {
      return bad(`presetDirs[${index}] must be a non-empty path of at most ${MAX_DIR} characters`);
    }
    const problem = windowsPathProblem(entry);
    if (problem) return bad(`presetDirs[${index}]: ${problem}`);
    return isAbsolute(entry) ? resolve(entry) : bad(`presetDirs[${index}] must be an absolute path`);
  });
  return [...new Set(dirs)];
}

const CONTROL_RUNS = /[\p{C}\p{Zl}\p{Zp}]+/gu;

const comment = (value: string): string => value.replace(CONTROL_RUNS, " ").trim().slice(0, MAX_COMMENT);

export function renderEnvTemplate(preset: SourcePreset): string {
  const lines = [
    `# ${comment(preset.name)} - environment variables`,
    "# Fill in the values yourself and keep this file private. CC Hub never writes values into it.",
    "",
  ];
  for (const entry of preset.env) {
    lines.push(`# ${comment(entry.description)} (${entry.required ? "required" : "optional"}${entry.secret ? ", secret" : ""}${isPatternEnvKey(entry.key) ? ", pattern: copy the commented line and replace each <NAME> with a real value" : ""})`);
    if (entry.example !== undefined) lines.push(`# example: ${comment(entry.example)}`);
    lines.push(`${isPatternEnvKey(entry.key) ? "# " : ""}${entry.key}=`, "");
  }
  return lines.join("\n");
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function writeEnvTemplate(preset: SourcePreset, target: unknown): string {
  if (typeof target !== "string" || target.trim().length === 0 || target.includes("\0")) return bad("path must be a non-empty absolute file path");
  const windows = windowsPathProblem(target);
  if (windows) return bad(`path: ${windows}`);
  if (!isAbsolute(target)) return bad("path must be absolute");
  if (target.split(/[\\/]/).includes("..")) return bad('path cannot contain ".." segments');
  if (preset.env.length === 0) return bad(`preset "${preset.id}" has no environment variables`);
  const full = resolve(target);
  if (!ENV_TEMPLATE_NAME_RE.test(basename(full))) return bad("path must name an env file: exactly .env or <name>.env, with nothing after .env");
  if (!isDirectory(resolve(full, ".."))) return bad("the folder of the path does not exist");
  if (exists(full)) return bad("path already exists; the Hub never overwrites a file");
  try {
    writeFileSync(full, renderEnvTemplate(preset), { flag: "wx", mode: 0o600 });
  } catch {
    return bad("could not create the file; check that the folder is writable and the file does not exist");
  }
  return full;
}
