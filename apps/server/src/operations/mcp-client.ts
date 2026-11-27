import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { delimiter, extname, join } from "node:path";
import { envFileSecrets, redactSecrets, secretValues } from "../secrets.js";

const PROTOCOL_VERSION = "2025-06-18";
const CLIENT_NAME = "cchub-operations";
const CLIENT_VERSION = "1.0.0";
const DEFAULT_TIMEOUT_MS = 15_000;
const STDERR_KEEP = 4096;
const STDERR_STORE_LIMIT = 16_384;
const MAX_LINE_LENGTH = 4 * 1024 * 1024;
const MAX_STDIN_BACKLOG = 1024 * 1024;
const MAX_SERVER_REQUESTS = 50;
const LINES_PER_BATCH = 200;
const MIN_FRAGMENT_LENGTH = 8;
const MAX_LIST_PAGES = 10;
const CLOSE_WAIT_MS = 3000;
const MIN_REDACTED_LENGTH = 4;
const REDACTED = "[redacted]";
const WINDOWS_SHIM = /\.(cmd|bat)$/i;
const PATH_SEPARATOR = /[\\/]/;
const UNSAFE_SHIM_ARG = /["%\r\n]/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

export type McpFailurePhase = "spawn" | "protocol";

export class McpClientError extends Error {
  readonly phase: McpFailurePhase;

  constructor(phase: McpFailurePhase, message: string) {
    super(message);
    this.name = "McpClientError";
    this.phase = phase;
  }
}

export interface McpClientOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  envFile?: string | null;
  cwd?: string;
  timeoutMs?: number;
}

export interface McpToolInfo {
  name: string;
  description: string;
}

export interface McpClient {
  readonly pid: number | null;
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<string>;
  stderrTail(): string;
  redact(text: string): string;
  close(): Promise<void>;
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function unquote(raw: string): string {
  const value = raw.trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.length >= 2) {
    const end = value.lastIndexOf(quote);
    if (end > 0) return value.slice(1, end);
  }
  const comment = value.search(/\s#/);
  return (comment >= 0 ? value.slice(0, comment) : value).trim();
}

export function parseEnvText(source: string): Record<string, string> {
  const out: Record<string, string> = {};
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

export function loadEnvFile(path: string): Record<string, string> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new McpClientError("spawn", `envFile is not readable: ${path}`);
  }
  return parseEnvText(raw);
}

interface Redactor {
  redact: (text: string) => string;
  needles: string[];
}

function buildRedactor(values: Iterable<string>): Redactor {
  const needles = new Set<string>();
  for (const value of values) {
    if (value.length < MIN_REDACTED_LENGTH) continue;
    needles.add(value);
    const escaped = JSON.stringify(value).slice(1, -1);
    if (escaped !== value) needles.add(escaped);
  }
  const ordered = [...needles].sort((a, b) => b.length - a.length);
  const redact = (text: string): string => {
    let out = redactSecrets(text);
    for (const needle of ordered) if (out.includes(needle)) out = out.split(needle).join(REDACTED);
    return out;
  };
  return { redact, needles: ordered };
}

export function makeRedactor(values: Iterable<string>): (text: string) => string {
  return buildRedactor(values).redact;
}

function scrubFragments(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length < MIN_FRAGMENT_LENGTH) continue;
    const max = Math.min(secret.length - 1, out.length);
    for (let length = max; length >= MIN_FRAGMENT_LENGTH; length -= 1) {
      if (out.startsWith(secret.slice(secret.length - length))) {
        out = out.slice(length);
        break;
      }
    }
    const room = Math.min(secret.length - 1, out.length);
    for (let length = room; length >= MIN_FRAGMENT_LENGTH; length -= 1) {
      if (out.endsWith(secret.slice(0, length))) {
        out = out.slice(0, out.length - length);
        break;
      }
    }
  }
  return out;
}

interface StderrSink {
  push(chunk: string): void;
  text(): string;
}

function createStderrSink(redact: (text: string) => string, secrets: string[]): StderrSink {
  const holdBack = Math.max(0, ...secrets.map((secret) => secret.length - 1));
  let stored = "";
  let pending = "";

  const safeCut = (raw: string): number => {
    let cut = Math.max(0, raw.length - holdBack);
    let moved = true;
    while (moved) {
      moved = false;
      for (const secret of secrets) {
        let at = raw.indexOf(secret, Math.max(0, cut - secret.length + 1));
        while (at >= 0 && at < cut) {
          if (at + secret.length > cut) {
            cut = at;
            moved = true;
            break;
          }
          at = raw.indexOf(secret, at + 1);
        }
      }
    }
    return cut;
  };

  const trim = (): void => {
    if (stored.length <= STDERR_STORE_LIMIT) return;
    const window = stored.slice(-STDERR_STORE_LIMIT);
    const newline = window.indexOf("\n");
    stored = newline >= 0 && newline < window.length - 1 ? window.slice(newline + 1) : window;
  };

  return {
    push(chunk) {
      const raw = pending + chunk;
      const cut = safeCut(raw);
      stored += redact(raw.slice(0, cut));
      pending = raw.slice(cut);
      trim();
    },
    text() {
      return scrubFragments(redact(stored + pending).slice(-STDERR_KEEP), secrets).trim();
    },
  };
}

function mergeEnv(base: NodeJS.ProcessEnv, layers: Record<string, string>[]): Record<string, string> {
  const out: Record<string, string> = {};
  const keyOf = (key: string): string => (process.platform === "win32" ? key.toLowerCase() : key);
  const names = new Map<string, string>();
  const put = (key: string, value: string): void => {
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

function envValue(env: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolveWindowsCommand(command: string, env: Record<string, string>): string {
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

function quoteForCmd(value: string): string {
  if (UNSAFE_SHIM_ARG.test(value)) throw new McpClientError("spawn", "argument contains characters that cannot be passed through a .cmd shim");
  return `"${value.replace(/(\\+)$/, "$1$1")}"`;
}

interface Launch {
  file: string;
  args: string[];
  verbatim: boolean;
}

export function planLaunch(command: string, args: string[], env: Record<string, string>, platform: NodeJS.Platform = process.platform): Launch {
  if (platform !== "win32") return { file: command, args, verbatim: false };
  const resolved = resolveWindowsCommand(command, env);
  if (!WINDOWS_SHIM.test(resolved)) return { file: resolved, args, verbatim: false };
  const line = [resolved, ...args].map(quoteForCmd).join(" ");
  return { file: envValue(env, "ComSpec") ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      return;
    }
  }
}

function waitForExit(child: ChildProcess, exited: () => boolean): Promise<void> {
  if (exited()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CLOSE_WAIT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function tryParse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function toolText(result: unknown): { text: string; isError: boolean } {
  if (!isRecord(result)) return { text: "", isError: false };
  const parts: string[] = [];
  if (Array.isArray(result.content)) {
    for (const item of result.content) if (isRecord(item) && item.type === "text" && typeof item.text === "string") parts.push(item.text);
  }
  return { text: parts.join("\n"), isError: result.isError === true };
}

function assertNoNul(label: string, values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value.includes("\0")) throw new McpClientError("spawn", `${label} value for ${key} contains a NUL character`);
  }
}

export async function openMcpClient(options: McpClientOptions): Promise<McpClient> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fileEnv = options.envFile ? loadEnvFile(options.envFile) : {};
  const redactor = buildRedactor(envFileSecrets(fileEnv));
  const redact = redactor.redact;
  const failure = (phase: McpFailurePhase, message: string): McpClientError => new McpClientError(phase, redact(message));

  let child: ChildProcessWithoutNullStreams;
  try {
    assertNoNul("envFile", fileEnv);
    assertNoNul("env", options.env ?? {});
    const env = mergeEnv(process.env, [options.env ?? {}, fileEnv]);
    const launch = planLaunch(options.command, options.args ?? [], env);
    child = spawn(launch.file, launch.args, {
      cwd: options.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
      detached: process.platform !== "win32",
      windowsVerbatimArguments: launch.verbatim,
    });
  } catch (err) {
    throw failure("spawn", err instanceof Error ? err.message : "cannot start the MCP server");
  }

  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (err) => reject(failure("spawn", `cannot start "${options.command}": ${err.message}`)));
  });

  const pid = child.pid ?? null;
  const stderr = createStderrSink(redact, [...redactor.needles, ...secretValues()]);
  let exited = false;
  let exitNote = "";
  let closed = false;
  let abortReason = "";
  let nextId = 1;
  let serverRequests = 0;
  let stdoutBuffer = "";
  let draining = false;
  const pending = new Map<number, Pending>();

  const stderrTail = (): string => stderr.text();

  const failAll = (error: Error): void => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      pending.delete(id);
    }
  };

  const terminate = (): void => {
    if (exited || pid === null) return;
    child.stdin.destroy();
    killTree(pid);
  };

  const abort = (message: string): void => {
    if (closed) return;
    closed = true;
    abortReason = message;
    failAll(failure("protocol", message));
    terminate();
  };

  const write = (message: Json): void => {
    if (exited || closed || !child.stdin.writable) return;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    if (child.stdin.writableLength > MAX_STDIN_BACKLOG) abort("MCP server is not reading its input");
  };

  const onMessage = (message: unknown): void => {
    if (!isRecord(message)) return;
    if (typeof message.method === "string") {
      if (message.id === undefined || message.id === null) return;
      serverRequests += 1;
      if (serverRequests > MAX_SERVER_REQUESTS) {
        abort(`MCP server sent more than ${MAX_SERVER_REQUESTS} requests`);
        return;
      }
      if (message.method === "ping") write({ id: message.id, result: {} });
      else write({ id: message.id, error: { code: -32601, message: `method not supported: ${message.method}` } });
      return;
    }
    const id = typeof message.id === "number" ? message.id : null;
    const entry = id === null ? undefined : pending.get(id);
    if (!entry || id === null) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    if (isRecord(message.error)) {
      const detail = typeof message.error.message === "string" ? message.error.message : "unknown error";
      entry.reject(failure("protocol", `MCP server rejected "${entry.method}": ${detail}`));
      return;
    }
    entry.resolve(message.result);
  };

  const drain = (): void => {
    let start = 0;
    let handled = 0;
    let newline = stdoutBuffer.indexOf("\n", start);
    while (newline >= 0 && !closed) {
      if (handled >= LINES_PER_BATCH) {
        stdoutBuffer = stdoutBuffer.slice(start);
        child.stdout.pause();
        draining = true;
        setImmediate(drain);
        return;
      }
      const line = stdoutBuffer.slice(start, newline).trim();
      start = newline + 1;
      handled += 1;
      if (line.length > 0) onMessage(tryParse(line));
      newline = stdoutBuffer.indexOf("\n", start);
    }
    stdoutBuffer = closed ? "" : stdoutBuffer.slice(start);
    if (stdoutBuffer.length > MAX_LINE_LENGTH) {
      stdoutBuffer = "";
      abort("MCP server sent a line that is too large");
    }
    if (draining) {
      draining = false;
      child.stdout.resume();
    }
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (closed) return;
    stdoutBuffer += chunk;
    drain();
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => stderr.push(chunk));

  child.stdin.on("error", () => undefined);
  child.on("error", () => undefined);
  child.on("exit", (code, signal) => {
    exited = true;
    exitNote = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
  });
  child.on("close", () => {
    const tail = stderrTail();
    failAll(failure("protocol", `MCP server exited (${abortReason || exitNote})${tail ? `: ${tail}` : ""}`));
  });

  const request = (method: string, params: Json, limitMs: number = timeoutMs): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (exited || closed) {
        const tail = stderrTail();
        const note = abortReason || exitNote;
        reject(failure("protocol", `MCP server is not running${note ? ` (${note})` : ""}${tail ? `: ${tail}` : ""}`));
        return;
      }
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => {
        pending.delete(id);
        const message = `MCP request "${method}" timed out after ${limitMs} ms`;
        reject(failure("protocol", message));
        abort(message);
      }, limitMs);
      pending.set(id, { method, resolve, reject, timer });
      write({ id, method, params });
    });

  const close = async (): Promise<void> => {
    if (closed) return waitForExit(child, () => exited);
    closed = true;
    failAll(failure("protocol", "MCP client closed"));
    terminate();
    await waitForExit(child, () => exited);
  };

  const client: McpClient = {
    pid,
    stderrTail,
    redact,
    close,
    async listTools() {
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
        const result = await request("tools/list", cursor ? { cursor } : {});
        if (!isRecord(result) || !Array.isArray(result.tools)) throw failure("protocol", "MCP server answered tools/list without a tools array");
        for (const item of result.tools) {
          if (isRecord(item) && typeof item.name === "string") tools.push({ name: item.name, description: typeof item.description === "string" ? item.description : "" });
        }
        cursor = typeof result.nextCursor === "string" && result.nextCursor.length > 0 ? result.nextCursor : undefined;
        if (!cursor) break;
      }
      return tools;
    },
    async callTool(name, args = {}, limitMs = timeoutMs) {
      const result = await request("tools/call", { name, arguments: args }, limitMs);
      const { text, isError } = toolText(result);
      if (isError) throw failure("protocol", `tool "${name}" failed: ${text}`);
      return text;
    },
  };

  try {
    const init = await request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION } });
    if (!isRecord(init)) throw failure("protocol", "MCP server answered initialize with an invalid result");
    write({ method: "notifications/initialized" });
  } catch (err) {
    await close();
    throw err;
  }
  return client;
}
