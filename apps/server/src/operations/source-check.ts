import { accessSync, constants, opendirSync, readFileSync, statSync, type Dir, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { getSettings } from "../delegation-store.js";
import { broadcast } from "../sse.js";
import { findWorkspace } from "../workspaces.js";
import { McpClientError, openMcpClient, type McpClient } from "./mcp-client.js";
import { parseSourceHealth, SOURCE_HEALTH_TOOL, SOURCE_SNAPSHOT_TOOL, type SourceHealth } from "./source-contract.js";
import { recordSourceCheck } from "./store.js";
import { isTableFileName, TABLE_FILE_SUFFIX } from "./table-files.js";
import { isRemoteMcpEntry, REMOTE_MCP_PROBLEM } from "./validation.js";
import type { McpSourceConfig, PathSourceConfig, SourceCheck, SourceRecord, SourceState, WorkspaceSourceConfig } from "./types.js";

export const CHECK_REQUEST_TIMEOUT_MS = 20_000;
export const CHECK_HEALTH_TIMEOUT_MS = 90_000;
const PATH_FILE_CAP = 1000;
const PATH_SCAN_CAP = 5000;
const COLLECT_PROBLEM = "collect mode needs source_health and source_snapshot";

export interface PathFs {
  statSync(path: string): Stats;
  accessSync(path: string, mode: number): void;
  opendirSync(path: string): Dir;
}

const realFs: PathFs = { statSync, accessSync, opendirSync };

export interface SourceCheckOptions {
  timeoutMs?: number;
  healthTimeoutMs?: number;
  fs?: PathFs;
}

export interface SourceCheckResult {
  state: SourceState;
  check: SourceCheck;
}

export interface SourceTestResult extends SourceCheckResult {
  source: SourceRecord;
}

const outcome = (state: SourceState, summary: string, problems: string[], extra: Partial<SourceCheck> = {}): SourceCheckResult => ({
  state,
  check: { ok: state === "ready", connectionChecked: true, checkedAt: Date.now(), summary, tools: [], health: null, problems, ...extra },
});

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error ? err.message : fallback);

const codeOf = (err: unknown): string => {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "UNKNOWN";
};

export function redactDeep<T>(value: T, redact: (text: string) => string): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, redact)) as T;
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const safeKey = redact(key);
      if (Object.hasOwn(out, safeKey)) continue;
      Object.defineProperty(out, safeKey, { value: redactDeep(entry, redact), enumerable: true, writable: true, configurable: true });
    }
    return out as T;
  }
  return value;
}

function parseHealth(text: string): SourceHealth {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("source_health did not return JSON");
  }
  return parseSourceHealth(json);
}

function judgeHealth(health: SourceHealth, toolCount: number): SourceCheckResult {
  const common = { health };
  if (health.credential.state === "expired") {
    return outcome("credential-expired", "The source credential has expired", health.problems, common);
  }
  if (!health.ok || health.problems.length > 0) {
    const problems = health.problems.length > 0 ? health.problems : ["the source reported itself as not ok"];
    return outcome("degraded", `The source reported problems (${problems.length})`, problems, common);
  }
  const expiring = health.credential.state === "expiring" ? ", credential expiring" : "";
  const latest = health.latestDataAt ? `, latest data ${health.latestDataAt}` : "";
  return outcome("ready", `Connected, ${toolCount} tools, health ok${expiring}${latest}`, [], common);
}

async function evaluateConnected(client: McpClient, mode: SourceRecord["mode"], healthTimeoutMs: number): Promise<SourceCheckResult> {
  const tools = (await client.listTools()).map((tool) => tool.name);
  const hasHealth = tools.includes(SOURCE_HEALTH_TOOL);
  const hasSnapshot = tools.includes(SOURCE_SNAPSHOT_TOOL);
  if (mode === "collect" && !(hasHealth && hasSnapshot)) {
    return outcome("degraded", `Collect mode is not available: ${COLLECT_PROBLEM}`, [COLLECT_PROBLEM], { tools });
  }
  if (!hasHealth) return outcome("ready", `Connected, ${tools.length} tools (no ${SOURCE_HEALTH_TOOL} tool)`, [], { tools });
  let health: SourceHealth;
  try {
    health = parseHealth(await client.callTool(SOURCE_HEALTH_TOOL, {}, healthTimeoutMs));
  } catch (err) {
    const message = messageOf(err, "source_health failed");
    return outcome("degraded", "Connected, but the health check failed", [message], { tools });
  }
  const judged = judgeHealth(health, tools.length);
  return { state: judged.state, check: { ...judged.check, tools } };
}

const connectionProven = (result: SourceCheckResult): SourceCheckResult => ({ ...result, check: { ...result.check, connectionChecked: result.check.health !== null } });

async function checkMcp(source: SourceRecord, config: McpSourceConfig, options: SourceCheckOptions): Promise<SourceCheckResult> {
  const timeoutMs = options.timeoutMs ?? CHECK_REQUEST_TIMEOUT_MS;
  const healthTimeoutMs = options.healthTimeoutMs ?? options.timeoutMs ?? CHECK_HEALTH_TIMEOUT_MS;
  let client: McpClient;
  try {
    client = await openMcpClient({ command: config.command, args: config.args, env: config.env, envFile: config.envFile, timeoutMs });
  } catch (err) {
    const message = err instanceof McpClientError ? err.message : "cannot start the MCP server";
    if (err instanceof McpClientError && err.phase === "spawn") return connectionProven(outcome("not-configured", `Cannot start the MCP server: ${message}`, [message]));
    return connectionProven(outcome("degraded", `The MCP server did not initialize: ${message}`, [message]));
  }
  try {
    const result = await evaluateConnected(client, source.mode, healthTimeoutMs);
    return redactDeep(connectionProven(result), client.redact);
  } catch (err) {
    const message = client.redact(messageOf(err, "the MCP server failed"));
    return connectionProven(outcome("degraded", `The MCP server failed: ${message}`, [message]));
  } finally {
    await client.close();
  }
}

function closeQuietly(handle: Dir): void {
  try {
    handle.closeSync();
  } catch {
    return;
  }
}

function fileEntries(dir: string, fs: PathFs): { count: number; capped: boolean; bytes: number; latest: number } {
  let count = 0;
  let bytes = 0;
  let latest = 0;
  let capped = false;
  let scanned = 0;
  const handle = fs.opendirSync(dir);
  try {
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (scanned >= PATH_SCAN_CAP) {
        capped = true;
        break;
      }
      scanned += 1;
      if (!entry.isFile()) continue;
      if (count >= PATH_FILE_CAP) {
        capped = true;
        break;
      }
      try {
        const stats = fs.statSync(join(dir, entry.name));
        count += 1;
        bytes += stats.size;
        latest = Math.max(latest, stats.mtimeMs);
      } catch {
        continue;
      }
    }
  } finally {
    closeQuietly(handle);
  }
  return { count, capped, bytes, latest };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const TABLE_COLLECT_PROBLEM = `collect mode on a folder needs at least one *${TABLE_FILE_SUFFIX} file`;

function tableFileCount(dir: string, fs: PathFs): number {
  const handle = fs.opendirSync(dir);
  let count = 0;
  let scanned = 0;
  try {
    for (let entry = handle.readSync(); entry !== null && scanned < PATH_SCAN_CAP; entry = handle.readSync()) {
      scanned += 1;
      if (entry.isFile() && isTableFileName(entry.name)) count += 1;
    }
  } finally {
    closeQuietly(handle);
  }
  return count;
}

function checkPath(config: PathSourceConfig, fs: PathFs, mode: SourceRecord["mode"] = "investigation"): SourceCheckResult {
  let stats: Stats;
  try {
    stats = fs.statSync(config.path);
  } catch (err) {
    const code = codeOf(err);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return outcome("waiting-file", `Waiting for the path to appear: ${config.path}`, [`path does not exist: ${config.path}`]);
    }
    return outcome("degraded", `The path is not accessible: ${config.path}`, [`path not accessible (${code})`]);
  }
  try {
    fs.accessSync(config.path, constants.R_OK);
  } catch (err) {
    return outcome("degraded", `The path is not readable: ${config.path}`, [`path not readable (${codeOf(err)})`]);
  }
  let summary: { count: number; capped: boolean; bytes: number; latest: number };
  try {
    summary = stats.isDirectory() ? fileEntries(config.path, fs) : { count: 1, capped: false, bytes: stats.size, latest: stats.mtimeMs };
  } catch (err) {
    return outcome("degraded", `The path is not readable: ${config.path}`, [`path not readable (${codeOf(err)})`]);
  }
  if (summary.count === 0) return outcome("waiting-file", `The folder is empty: ${config.path}`, ["no files found in the folder"]);
  const count = `${summary.count}${summary.capped ? "+" : ""} file${summary.count === 1 ? "" : "s"}`;
  const latest = new Date(summary.latest).toISOString();
  if (mode !== "collect") return outcome("ready", `${count}, ${formatBytes(summary.bytes)}, latest change ${latest}`, []);
  if (!stats.isDirectory()) return outcome("degraded", "Collect mode needs a folder, not a single file", [TABLE_COLLECT_PROBLEM]);
  let tables: number;
  try {
    tables = tableFileCount(config.path, fs);
  } catch (err) {
    return outcome("degraded", `The path is not readable: ${config.path}`, [`path not readable (${codeOf(err)})`]);
  }
  if (tables === 0) return outcome("degraded", `Collect mode is not available: ${TABLE_COLLECT_PROBLEM}`, [TABLE_COLLECT_PROBLEM]);
  return outcome("ready", `${count}, ${tables} table file${tables === 1 ? "" : "s"}, ${formatBytes(summary.bytes)}, latest change ${latest}`, []);
}

function mcpServerEntries(file: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const servers = (parsed as { mcpServers?: unknown }).mcpServers;
  return typeof servers === "object" && servers !== null && !Array.isArray(servers) ? (servers as Record<string, unknown>) : {};
}

const isRemoteServer = (entry: unknown): boolean => typeof entry === "object" && entry !== null && !Array.isArray(entry) && isRemoteMcpEntry(entry as Record<string, unknown>);

function checkWorkspace(config: WorkspaceSourceConfig): SourceCheckResult {
  const root = getSettings().workspacesRoot;
  const workspace = findWorkspace(root, config.workspace);
  if (!workspace) {
    const problem = `workspace "${config.workspace}" was not found`;
    return outcome("degraded", `Workspace not found: ${config.workspace}`, [problem]);
  }
  if (workspace.error) {
    return outcome("degraded", `Workspace "${config.workspace}" is unreadable`, [`workspace "${config.workspace}" could not be read`]);
  }
  if (config.mcpServers.length === 0) return outcome("ready", `Workspace ${config.workspace} found, no MCP servers selected`, []);
  const base = workspace.contextPath ?? (root ? resolve(root, workspace.name) : null);
  const entries = base ? mcpServerEntries(join(base, ".mcp.json")) : null;
  if (entries === null) {
    return outcome("degraded", `Workspace ${config.workspace} has no readable .mcp.json`, ["the workspace root has no readable .mcp.json"]);
  }
  const missing = config.mcpServers.filter((name) => !Object.hasOwn(entries, name));
  const remote = config.mcpServers.filter((name) => Object.hasOwn(entries, name) && isRemoteServer(entries[name]));
  const found = `${config.mcpServers.length - missing.length} of ${config.mcpServers.length} MCP servers found`;
  if (missing.length === 0 && remote.length === 0) return outcome("ready", `Workspace ${config.workspace}: ${found}`, []);
  const unsupported = remote.length > 0 ? `, ${remote.length} not supported in agent runs` : "";
  const problems = [
    ...missing.map((name) => `MCP server "${name}" is not in the workspace .mcp.json`),
    ...remote.map((name) => `MCP server "${name}": ${REMOTE_MCP_PROBLEM}`),
  ];
  return outcome("degraded", `Workspace ${config.workspace}: ${found}${unsupported}`, problems);
}

export async function evaluateSource(source: SourceRecord, options: SourceCheckOptions = {}): Promise<SourceCheckResult> {
  const config = source.config;
  try {
    if (config.kind === "mcp") return await checkMcp(source, config, options);
    if (config.kind === "path") return checkPath(config, options.fs ?? realFs, source.mode);
    return checkWorkspace(config);
  } catch (err) {
    return outcome("degraded", "The check failed unexpectedly", [`check failed (${codeOf(err)})`]);
  }
}

export async function checkSource(source: SourceRecord, options: SourceCheckOptions = {}): Promise<SourceTestResult> {
  const result = await evaluateSource(source, options);
  const updated = recordSourceCheck(source.id, result.state, result.check);
  broadcast("operations", { changedAt: Date.now() });
  return { ...result, source: updated };
}
