import { spawn } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const WINDOWS_SHIM = /\.(cmd|bat)$/i;
const PATH_SEPARATOR = /[\\/]/;
const UNSAFE_SHIM_ARG = /["%\r\n]/;
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];
const USAGE = "usage: ops-mcp-launch [--source-env-file <path>] -- <command> [args...] | --workspace-mcp <file> --server <name>";

export class LaunchError extends Error {}

const fail = (message) => {
  throw new LaunchError(message);
};

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function unquote(raw) {
  const value = raw.trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.length >= 2) {
    const end = value.lastIndexOf(quote);
    if (end > 0) return value.slice(1, end);
  }
  const comment = value.search(/\s#/);
  return (comment >= 0 ? value.slice(0, comment) : value).trim();
}

export function parseEnvText(source) {
  const out = {};
  for (const rawLine of source.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice(7).trimStart() : line;
    const eq = body.indexOf("=");
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!ENV_KEY.test(key)) continue;
    out[key] = unquote(body.slice(eq + 1));
  }
  return out;
}

export function parseLaunchArgs(argv) {
  if (argv[0] === "--workspace-mcp") {
    const [, file, flag, server, ...rest] = argv;
    if (!file || flag !== "--server" || !server || rest.length > 0) fail(USAGE);
    return { mode: "workspace", file, server };
  }
  let envFile = null;
  let index = 0;
  if (argv[0] === "--source-env-file") {
    envFile = argv[1] ?? "";
    if (envFile === "") fail(USAGE);
    index = 2;
  }
  if (argv[index] !== "--") fail(USAGE);
  const command = argv[index + 1] ?? "";
  if (command === "") fail(USAGE);
  return { mode: "command", envFile, command, args: argv.slice(index + 2) };
}

function mergeEnv(base, layers, platform = process.platform) {
  const out = {};
  const keyOf = (key) => (platform === "win32" ? key.toLowerCase() : key);
  const names = new Map();
  const put = (key, value) => {
    const slot = keyOf(key);
    const existing = names.get(slot);
    if (existing !== undefined && existing !== key) delete out[existing];
    names.set(slot, key);
    out[key] = value;
  };
  for (const [key, value] of Object.entries(base)) if (typeof value === "string") put(key, value);
  for (const layer of layers) for (const [key, value] of Object.entries(layer)) put(key, value);
  return out;
}

function envValue(env, name) {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolveWindowsCommand(command, env) {
  if (PATH_SEPARATOR.test(command)) return command;
  const extensions = (envValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((ext) => ext.length > 0);
  const names = extname(command).length > 0 ? [command, ...extensions.map((ext) => `${command}${ext}`)] : extensions.map((ext) => `${command}${ext}`);
  for (const dir of (envValue(env, "PATH") ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return command;
}

function quoteForCmd(value) {
  if (UNSAFE_SHIM_ARG.test(value)) fail("argument contains characters that cannot be passed through a .cmd shim");
  return `"${value.replace(/(\\+)$/, "$1$1")}"`;
}

export function planLaunch(command, args, env, platform = process.platform) {
  if (platform !== "win32") return { file: command, args, verbatim: false };
  const resolved = resolveWindowsCommand(command, env);
  if (!WINDOWS_SHIM.test(resolved)) return { file: resolved, args, verbatim: false };
  const line = [resolved, ...args].map(quoteForCmd).join(" ");
  return { file: envValue(env, "ComSpec") ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

function assertNoNul(label, values) {
  for (const [key, value] of Object.entries(values)) {
    if (value.includes("\0")) fail(`${label} value for ${key} contains a NUL character`);
  }
}

function loadEnvFile(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    fail(`envFile is not readable: ${path}`);
  }
  const values = parseEnvText(raw);
  assertNoNul("envFile", values);
  return values;
}

function expand(text, env, where) {
  return text.replace(VARIABLE, (_, name, fallback) => {
    const value = envValue(env, name);
    if (value !== undefined && value !== "") return value;
    if (fallback !== undefined) return fallback;
    return fail(`${where}: environment variable ${name} is not set`);
  });
}

function readWorkspaceServers(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    fail(`workspace .mcp.json could not be read: ${file}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(`workspace .mcp.json could not be parsed: ${file}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) fail(`workspace .mcp.json could not be parsed: ${file}`);
  return parsed.mcpServers;
}

function workspaceSpec(request, base) {
  const servers = readWorkspaceServers(request.file);
  const entry = Object.hasOwn(servers, request.server) ? servers[request.server] : undefined;
  const label = `MCP server "${request.server}"`;
  if (!isRecord(entry)) fail(`workspace .mcp.json has no MCP server "${request.server}"`);
  if (entry.type !== undefined && entry.type !== "stdio") {
    fail(`${label} is a ${typeof entry.type === "string" ? entry.type : "remote"} server; operations runs only start stdio servers`);
  }
  if (typeof entry.command !== "string" || entry.command.trim() === "") {
    fail(`${label} is a remote server or has no command; operations runs only start stdio servers`);
  }
  if (entry.args !== undefined && !(Array.isArray(entry.args) && entry.args.every((item) => typeof item === "string"))) fail(`${label}: args must be a list of strings`);
  if (entry.env !== undefined && !(isRecord(entry.env) && Object.values(entry.env).every((item) => typeof item === "string"))) fail(`${label}: env must map names to strings`);
  const literal = entry.env ?? {};
  assertNoNul(`${label} env`, literal);
  const env = {};
  for (const [key, value] of Object.entries(literal)) env[key] = expand(value, base, `${label} env ${key}`);
  const command = expand(entry.command, base, `${label} command`);
  const args = (entry.args ?? []).map((item) => expand(item, base, `${label} args`));
  assertNoNul(`${label} command or args`, Object.fromEntries([command, ...args].map((item, index) => [String(index), item])));
  return { command, args, env: mergeEnv(base, [env]) };
}

function commandSpec(request, base) {
  const fileEnv = request.envFile === null ? {} : loadEnvFile(request.envFile);
  assertNoNul("command or args", Object.fromEntries([request.command, ...request.args].map((item, index) => [String(index), item])));
  return { command: request.command, args: request.args, env: mergeEnv(base, [fileEnv]) };
}

export function prepareLaunch(argv, base = process.env) {
  const request = parseLaunchArgs(argv);
  const spec = request.mode === "workspace" ? workspaceSpec(request, base) : commandSpec(request, base);
  return { spec, launch: planLaunch(spec.command, spec.args, spec.env) };
}

function report(message) {
  process.stderr.write(`ops-mcp-launch: ${message}\n`);
}

export function main(argv = process.argv.slice(2)) {
  let prepared;
  try {
    prepared = prepareLaunch(argv);
  } catch (err) {
    report(err instanceof LaunchError ? err.message : "cannot prepare the MCP server");
    process.exitCode = 2;
    return;
  }
  const { spec, launch } = prepared;
  let child;
  try {
    child = spawn(launch.file, launch.args, { env: spec.env, stdio: "inherit", windowsHide: true, shell: false, windowsVerbatimArguments: launch.verbatim });
  } catch (err) {
    report(`cannot start "${spec.command}": ${err instanceof Error ? err.message : "spawn failed"}`);
    process.exitCode = 2;
    return;
  }
  const forwarders = [];
  for (const signal of FORWARDED_SIGNALS) {
    const forward = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    };
    try {
      process.on(signal, forward);
      forwarders.push([signal, forward]);
    } catch {
      continue;
    }
  }
  const release = () => {
    for (const [name, forward] of forwarders) process.off(name, forward);
  };
  child.on("error", (err) => {
    release();
    report(`cannot start "${spec.command}": ${err.message}`);
    process.exit(2);
  });
  child.on("exit", (code, signal) => {
    release();
    if (signal) {
      try {
        process.kill(process.pid, signal);
        return;
      } catch {
        process.exit(1);
      }
    }
    process.exit(code ?? 1);
  });
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = realpathSync(fileURLToPath(import.meta.url));
    const target = realpathSync(resolve(entry));
    return process.platform === "win32" ? self.toLowerCase() === target.toLowerCase() : self === target;
  } catch {
    return false;
  }
}

if (invokedDirectly()) main();
