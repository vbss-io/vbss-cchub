import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import { s2Until } from "./helpers/s2-env.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-profile-", { HUB_DELEGATION: "1", FAKE_CLAUDE_DELAY_MS: "20" });

const delegation = await import("../src/delegation-store.js");
const launch = await import("../src/delegation-launch.js");
const store = await import("../src/operations/store.js");
const profile = await import("../src/operations/profile.js");
const secrets = await import("../src/secrets.js");
const { db } = await import("../src/db.js");

const envFile = join(box.tmp, "demo.env");
const SECRET = "sk-demo-secret-0123456789";
const WS_SECRET = "ws-alpha-secret-abcdef";
const RUN_ID = "0f0e0d0c-1111-4222-8333-444455556666";
const HUB_READ_TOOLS = ["ops_list_projects", "ops_project_overview", "ops_list_agents", "ops_latest_report", "ops_digest", "ops_snapshots", "ops_decisions", "ops_ask", "ops_unmatched_series", "ops_files", "ops_memory", "ops_remember", "ops_confirm_note", "ops_forget", "ops_dashboard_catalog", "ops_dashboard_get"].map((tool) => `mcp__ops-hub__${tool}`);

const config = (extra: Partial<AgentConfig> = {}): AgentConfig => ({
  objective: "Summarise the week",
  expectedOutcomes: [],
  projects: [],
  sources: [],
  model: null,
  limits: { maxTurns: 12, maxDurationMin: 5, maxTokensPerRun: 5000, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
  ...extra,
});

const source = (name: string, sourceConfig: SourceConfig): string =>
  store.createSource({ name, kind: sourceConfig.kind, projects: [], config: sourceConfig, mode: "investigation" }).id;

const mcpConfig = (serverName: string, extra: Partial<Extract<SourceConfig, { kind: "mcp" }>> = {}): SourceConfig => ({
  kind: "mcp",
  serverName,
  command: "node",
  args: ["server.js"],
  env: { REGION: "eu" },
  envFile: null,
  ...extra,
});

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, autonomy: "full", features: { operations: true, delegated: true } });
  writeFileSync(envFile, ["# demo", "", `API_TOKEN="${SECRET}"`, "export SHORT=abc", "PLAIN = value-1", "not a line"].join("\n"));
  writeFileSync(
    join(box.contextDir, ".mcp.json"),
    JSON.stringify({ mcpServers: { alpha: { command: "node", args: ["a.js"], env: { ALPHA_KEY: WS_SECRET } }, "beta.srv": { type: "http", url: "http://127.0.0.1:1", headers: { Authorization: "Bearer header-secret-xyz" } } } }),
  );
});

after(() => {
  launch.abortActiveRuns("test over");
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_reports;`);
});

describe("ops createdBy", () => {
  it("round-trips the agent, revision and run ids and rejects malformed values", () => {
    const ref = { agentId: "agent-1", revision: 3, opsRunId: RUN_ID };
    assert.equal(profile.opsCreatedBy(ref), `ops:agent-1:3:${RUN_ID}`);
    assert.deepEqual(profile.parseOpsCreatedBy(`ops:agent-1:3:${RUN_ID}`), ref);
    for (const bad of [null, "", "routine:x", "share:a:b", "ops:a:b", `ops:a:0:${RUN_ID}`, `ops:a:x:${RUN_ID}`, `ops::1:${RUN_ID}`, "ops:a:1:", `ops:a:1:${RUN_ID}:extra`, "ops:a:1:run-9"]) {
      assert.equal(profile.parseOpsCreatedBy(bad), null, String(bad));
    }
  });
});

describe("env files", () => {
  it("parses comments, quotes, export prefixes and skips junk", () => {
    assert.deepEqual(profile.parseEnvFile(readFileSync(envFile, "utf8")), { API_TOKEN: SECRET, SHORT: "abc", PLAIN: "value-1" });
    assert.deepEqual(profile.parseEnvFile("A='single quoted'\r\nB=\"\"\nC='"), { A: "single quoted", B: "", C: "'" });
  });
});

describe("source plan", () => {
  it("collects paths, workspace roots and MCP servers, and marks unavailable sources instead of failing", () => {
    const filePath = join(box.repoB, "export.csv");
    writeFileSync(filePath, "a,b\n");
    const ids = [
      source("Demo MCP", mcpConfig("demo-source")),
      source("Repo A", { kind: "path", path: box.repoA }),
      source("Export", { kind: "path", path: filePath }),
      source("Pilot", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha", "beta.srv"] }),
      source("Relative", { kind: "path", path: "relative/dir" }),
      source("Gone", { kind: "path", path: join(box.tmp, "missing") }),
      source("Nowhere", { kind: "workspace", workspace: "nowhere", mcpServers: [] }),
    ];
    const archived = source("Archived", { kind: "path", path: box.repoA });
    store.archiveSource(archived);
    const plan = profile.planSources(config({ sources: [...ids, archived, "unknown-id"] }));
    assert.deepEqual(plan.sources.map((item) => item.name), ["Demo MCP", "Repo A", "Export", "Pilot"]);
    assert.deepEqual(plan.paths, [box.repoA, box.repoB]);
    assert.deepEqual(plan.workspaceRoots, [box.contextDir]);
    assert.deepEqual(plan.serverSources, { "demo-source": ids[0], alpha: ids[3], beta_srv: ids[3] });
    assert.deepEqual(
      plan.unavailable.map((item) => item.reason),
      ["the path must be absolute", "the path does not exist", 'workspace "nowhere" not found', "the source was removed", "the source was removed"],
    );
  });

  it("refuses two sources exposing the same MCP server name", () => {
    const first = source("One", mcpConfig("dup"));
    const second = source("Two", mcpConfig("dup"));
    assert.throws(() => profile.planSources(config({ sources: [first, second] })), /two sources expose the MCP server "dup"/);
  });

  it("reports a workspace without a usable folder", () => {
    writeFileSync(join(box.root, "empty.code-workspace"), JSON.stringify({ folders: [] }));
    assert.throws(() => profile.workspaceRoot("empty"), /has no usable folder/);
  });
});

describe("MCP config", () => {
  it("uses only the chosen servers, merges the env file and collects every secret value", () => {
    const ids = [source("Demo MCP", mcpConfig("demo-source", { envFile })), source("Pilot", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha"] })];
    const built = profile.buildMcpConfig(profile.planSources(config({ sources: ids })));
    assert.deepEqual(Object.keys(built.mcpServers).sort(), ["alpha", "demo-source"]);
    const launcher = profile.opsLauncherScript();
    assert.equal(existsSync(launcher), true);
    assert.deepEqual(built.mcpServers["demo-source"], { command: process.execPath, args: [launcher, "--source-env-file", envFile, "--", "node", "server.js"], env: { REGION: "eu" } });
    assert.deepEqual(built.mcpServers.alpha, { command: process.execPath, args: [launcher, "--workspace-mcp", join(box.contextDir, ".mcp.json"), "--server", "alpha"] });
    assert.deepEqual(built.secrets.sort(), [SECRET, WS_SECRET].sort());
    assert.deepEqual(built.unavailable, []);
  });

  it("collects header values and marks unreadable env files, missing servers and broken .mcp.json as unavailable", () => {
    const headers = source("Beta", { kind: "workspace", workspace: "pilot", mcpServers: ["beta.srv"] });
    const missingEnv = source("No env", mcpConfig("no-env", { envFile: join(box.tmp, "absent.env") }));
    const missingServer = source("No server", { kind: "workspace", workspace: "pilot", mcpServers: ["gamma"] });
    const built = profile.buildMcpConfig(profile.planSources(config({ sources: [headers, missingEnv, missingServer] })));
    assert.deepEqual(Object.keys(built.mcpServers), ["beta_srv"]);
    assert.ok(built.secrets.includes("Bearer header-secret-xyz"));
    assert.deepEqual(built.unavailable.map((item) => item.reason), ['source "No env" envFile could not be read', 'workspace "pilot" has no MCP server "gamma"']);
    const original = readFileSync(join(box.contextDir, ".mcp.json"), "utf8");
    try {
      writeFileSync(join(box.contextDir, ".mcp.json"), "{ not json");
      const broken = profile.buildMcpConfig(profile.planSources(config({ sources: [headers] })));
      assert.deepEqual(broken.unavailable.map((item) => item.reason), ['workspace "pilot" .mcp.json could not be parsed']);
      writeFileSync(join(box.contextDir, ".mcp.json"), JSON.stringify({ servers: {} }));
      assert.match(profile.buildMcpConfig(profile.planSources(config({ sources: [headers] }))).unavailable[0]?.reason ?? "", /could not be parsed/);
      rmSync(join(box.contextDir, ".mcp.json"));
      assert.deepEqual(profile.buildMcpConfig(profile.planSources(config({ sources: [headers] }))).unavailable.map((item) => item.reason), ['workspace "pilot" has no .mcp.json']);
    } finally {
      writeFileSync(join(box.contextDir, ".mcp.json"), original);
    }
  });
});

describe("secret-free run config", () => {
  it("writes no env file value and no workspace env value to the run config file", () => {
    const longFile = join(box.tmp, "long.env");
    const fileSecrets = ["file-secret-one-0123456789", "file-plain-value-abcdef"];
    writeFileSync(longFile, `ONE_TOKEN=${fileSecrets[0]}
CLIENT_SECRET='${fileSecrets[1]}'
`);
    const ids = [
      source("Demo MCP", mcpConfig("demo-source", { envFile: longFile, env: { REGION: "eu-north" } })),
      source("Pilot", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha", "beta.srv"] }),
      source("Plain", mcpConfig("plain-source")),
    ];
    const agent = store.createAgent("Secret free", config({ sources: ids }));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" });
    const built = profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: run.id }, "task-secret-free");
    try {
      const text = readFileSync(built.mcpConfigPath ?? "", "utf8");
      const written = JSON.parse(text) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
      const hubToken = written.mcpServers["ops-hub"]?.env.OPS_RUN_TOKEN ?? "";
      assert.ok(built.secrets.includes(hubToken));
      for (const value of [...fileSecrets, WS_SECRET, "Bearer header-secret-xyz", "header-secret-xyz"]) assert.ok(built.secrets.includes(value) || value === "header-secret-xyz", value);
      for (const value of [...built.secrets.filter((secret) => secret !== hubToken), "header-secret-xyz"]) {
        assert.equal(text.includes(value), false, `config file leaks ${value}`);
        assert.equal(text.includes(JSON.stringify(value).slice(1, -1)), false, `config file leaks ${value}`);
      }
      assert.deepEqual(Object.keys(written.mcpServers).sort(), ["alpha", "beta_srv", "demo-source", "ops-hub", "plain-source"]);
      assert.deepEqual(written.mcpServers["ops-hub"]?.args, [profile.opsHubScript()]);
      for (const [name, entry] of Object.entries(written.mcpServers)) {
        if (name === "ops-hub") continue;
        assert.equal(entry.command, process.execPath);
        assert.equal(entry.args[0], profile.opsLauncherScript());
      }
      assert.deepEqual(written.mcpServers["plain-source"]?.args.slice(1), ["--", "node", "server.js"]);
      assert.deepEqual(written.mcpServers["demo-source"]?.env, { REGION: "eu-north" });
    } finally {
      built.cleanup();
    }
  });

  it("marks an MCP source unavailable when its own settings still hold a credential", () => {
    const legacy = source("Legacy", mcpConfig("legacy-source"));
    db.prepare(`UPDATE ops_sources SET config = ? WHERE id = ?`).run(
      JSON.stringify({ kind: "mcp", serverName: "legacy-source", command: "node", args: ["--conn", "Server=x;Password=legacy-pass-0123"], env: { API_TOKEN: "legacy-token-0123456789" }, envFile: null }),
      legacy,
    );
    const built = profile.buildMcpConfig(profile.planSources(config({ sources: [legacy] })));
    assert.deepEqual(built.mcpServers, {});
    assert.match(built.unavailable[0]?.reason ?? "", /keeps a credential in its settings/);
    assert.ok(built.secrets.includes("legacy-pass-0123"));
    assert.ok(built.secrets.includes("legacy-token-0123456789"));
  });
});

describe("legacy and remote sources", () => {
  it("marks an MCP source unavailable when its command still holds a credential", () => {
    const legacy = source("Legacy command", mcpConfig("legacy-cmd"));
    db.prepare(`UPDATE ops_sources SET config = ? WHERE id = ?`).run(
      JSON.stringify({ kind: "mcp", serverName: "legacy-cmd", command: "node --token tok-legacy-9911 postgres://u:Ypass9988@h", args: [], env: {}, envFile: null }),
      legacy,
    );
    const built = profile.buildMcpConfig(profile.planSources(config({ sources: [legacy] })));
    assert.deepEqual(built.mcpServers, {});
    assert.match(built.unavailable[0]?.reason ?? "", /keeps a credential in its settings/);
    assert.ok(built.secrets.includes("tok-legacy-9911"));
    assert.ok(built.secrets.includes("postgres://u:Ypass9988@h"));
  });

  it("lists a workspace http/sse server as unavailable in the run prompt and keeps the source files", () => {
    const remote = source("Remote", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha", "beta.srv"] });
    const agent = store.createAgent("Remote", config({ sources: [remote] }));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" });
    const built = profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: run.id }, "task-remote");
    try {
      assert.match(built.systemContext, /Sources unavailable in this run/);
      assert.match(built.systemContext, new RegExp(`- ${remote}: .*"beta.srv".*http/sse servers are not supported in agent runs`));
      assert.doesNotMatch(built.systemContext, /"alpha"/);
      assert.deepEqual(built.guardPolicy.roots.map((root) => root.path), [box.contextDir]);
      assert.ok(built.guardPolicy.mcp.includes("alpha"));
    } finally {
      built.cleanup();
    }
    const plain = source("Plain", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha"] });
    const clean = profile.buildMcpConfig(profile.planSources(config({ sources: [plain] })));
    assert.deepEqual(clean.gaps, []);
    assert.equal(profile.buildMcpConfig(profile.planSources(config({ sources: [remote] }))).gaps.length, 1);
  });
});

describe("operations run profile", () => {
  it("closes every built-in tool when the agent has no file source and writes an empty MCP config", () => {
    const agent = store.createAgent("No sources", config());
    const runId = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" }).id;
    const built = profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: runId }, "task-empty");
    try {
      assert.deepEqual(built.tools, []);
      assert.deepEqual(built.allowedTools, HUB_READ_TOOLS);
      assert.equal(built.guard, "readonly");
      assert.deepEqual(built.guardPolicy, { mcp: ["ops-hub"], roots: [], deny: [box.dataDir, profile.opsMcpConfigPath(runId)] });
      assert.equal(built.permissionMode, "dontAsk");
      assert.equal(built.permissionPrompts, "none");
      assert.equal(built.restricted, true);
      assert.equal(built.strictMcpConfig, true);
      assert.equal(built.maxTurns, 12);
      assert.equal(built.maxTokens, 5000);
      assert.equal(built.timeoutMs, 5 * 60_000);
      assert.ok(built.disallowedTools?.includes("Bash"));
      assert.ok(built.disallowedTools?.includes("PowerShell"));
      assert.ok(built.disallowedTools?.includes("Read(**/.env)"));
      assert.equal(built.mcpConfigPath, profile.opsMcpConfigPath(runId));
      assert.deepEqual(Object.keys((JSON.parse(readFileSync(built.mcpConfigPath ?? "", "utf8")) as { mcpServers: Record<string, unknown> }).mcpServers), ["ops-hub"]);
      assert.doesNotMatch(built.systemContext, /unavailable/);
    } finally {
      built.cleanup();
    }
    assert.equal(existsSync(profile.opsMcpConfigPath(runId)), false);
  });

  it("keeps the readonly guard for file-only agents and keeps it with an MCP allow-list once an MCP server is in play", () => {
    const repo = source("Repo A", { kind: "path", path: box.repoA });
    const fileOnly = store.createAgent("Files", config({ sources: [repo, "unknown-id"] }));
    const files = profile.buildOpsProfile({ agentId: fileOnly.id, revision: 1, opsRunId: store.createAgentRun({ agentId: fileOnly.id, revision: 1, trigger: "manual", status: "waiting" }).id }, "task-files");
    assert.deepEqual(files.tools, ["Read", "Grep", "Glob", "LS"]);
    assert.deepEqual(files.allowedTools, ["Read", "Grep", "Glob", "LS", ...HUB_READ_TOOLS]);
    assert.equal(files.guard, "readonly");
    assert.match(files.systemContext, /Sources unavailable in this run[\s\S]*unknown-id: the source was removed/);
    files.cleanup();
    const mcp = source("Demo MCP", mcpConfig("demo-source", { envFile }));
    const mixed = store.createAgent("Mixed", config({ sources: [repo, mcp] }));
    const both = profile.buildOpsProfile({ agentId: mixed.id, revision: 1, opsRunId: store.createAgentRun({ agentId: mixed.id, revision: 1, trigger: "manual", status: "waiting" }).id }, "task-mixed");
    assert.equal(both.guard, "readonly");
    assert.deepEqual(both.guardPolicy.mcp, ["demo-source", "ops-hub"]);
    assert.deepEqual(both.guardPolicy.roots, [{ path: box.repoA, file: false, exclude: [] }]);
    assert.deepEqual(both.allowedTools, ["Read", "Grep", "Glob", "LS", "mcp__demo-source__*", ...HUB_READ_TOOLS]);
    assert.ok(both.secrets.includes(SECRET));
    if (process.platform !== "win32") assert.equal(statSync(both.mcpConfigPath ?? "").mode & 0o777, 0o600);
    both.cleanup();
  });

  it("fails for an unknown run or revision", () => {
    assert.throws(() => profile.buildOpsProfile({ agentId: "missing", revision: 1, opsRunId: RUN_ID }, "task-x"), /not an operations run/);
    const agent = store.createAgent("Old", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 4, trigger: "manual", status: "waiting" });
    assert.throws(() => profile.buildOpsProfile({ agentId: agent.id, revision: 4, opsRunId: run.id }, "task-x"), /revision 4 not found/);
  });

  it("removes stale MCP config files except the ones still in use", () => {
    mkdirSync(profile.opsRunsDir(), { recursive: true });
    const live = "aaaaaaaa-1111-4222-8333-444455556666";
    for (const id of ["bbbbbbbb-1111-4222-8333-444455556666", "cccccccc-1111-4222-8333-444455556666", live]) writeFileSync(profile.opsMcpConfigPath(id), "{}");
    writeFileSync(join(profile.opsRunsDir(), "notes.txt"), "keep");
    assert.equal(profile.cleanupStaleOpsMcpConfigs(new Set([live])), 2);
    assert.equal(existsSync(profile.opsMcpConfigPath(live)), true);
    assert.equal(existsSync(join(profile.opsRunsDir(), "notes.txt")), true);
    rmSync(profile.opsRunsDir(), { recursive: true, force: true });
    assert.equal(profile.cleanupStaleOpsMcpConfigs(), 0);
  });
});

describe("per-run redaction", () => {
  it("redacts values, scrubs a clipped secret prefix and ignores values too short to be secrets", () => {
    const redact = secrets.createRunRedactor([SECRET, "abc", "abc"]);
    assert.equal(redact(`token ${SECRET} and ${SECRET}`), "token [redacted] and [redacted]");
    assert.equal(redact(`clipped ${SECRET.slice(0, 9)}`), "clipped [redacted]");
    assert.equal(redact("abc stays"), "abc stays");
    assert.deepEqual(secrets.runSecretValues(["abcdef", "abc", "abcdefgh", "abcdef"]), ["abcdefgh", "abcdef"]);
  });

  it("never lets a secret through when the stream splits it across chunks", () => {
    const stream = secrets.createStreamRedactor([SECRET, "other-secret-value"]);
    const pieces = `start ${SECRET} middle ${SECRET}${SECRET} end`.match(/.{1,5}/g) ?? [];
    let out = "";
    for (const piece of pieces) out += stream.push(piece);
    out += stream.end();
    assert.equal(out, "start [redacted] middle [redacted][redacted] end");
    const overlap = secrets.createStreamRedactor(["aaaaaab", "aaab-xyz"]);
    const text = overlap.push("xxaaaaaab-xyz") + overlap.end();
    assert.doesNotMatch(text, /aaaaaab|aaab-xyz/);
    const none = secrets.createStreamRedactor([]);
    assert.equal(none.push("plain") + none.end(), "plain");
  });
});

describe("ops tasks in the launcher", () => {
  it("always runs Claude for an ops task even when the task asks for Codex", async () => {
    rmSync(box.claudeCapture, { force: true });
    rmSync(box.codexCapture, { force: true });
    const agent = store.createAgent("Codex refused", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const task = launch.createInternalTask({ title: "ops codex", prompt: "hello", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "codex", createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id }) });
    launch.startRun(task, "launch", "hello", null, null);
    const done = await s2Until(() => {
      const detail = delegation.getTaskDetail(task.id);
      return detail && detail.task.status !== "running" && detail.task.status !== "pending" ? detail : null;
    });
    assert.equal(done.runs[0]?.runner, "claude");
    assert.equal(done.runs[0]?.permissionMode, "dontAsk");
    assert.equal(existsSync(box.codexCapture), false);
    const argv = (JSON.parse(readFileSync(box.claudeCapture, "utf8")) as { argv: string[] }).argv;
    assert.ok(argv.includes("--restricted"));
    assert.equal(argv[argv.indexOf("--tools") + 1], "");
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("refuses a second run of a busy ops task without touching the live config, and cleans up when the store refuses", async () => {
    const agent = store.createAgent("Busy", config());
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    const createdBy = profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: run.id });
    const task = launch.createInternalTask({ title: "ops busy", prompt: "sleep:3000", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "claude", createdBy });
    launch.startRun(task, "launch", "sleep:3000", null, null);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), true);
    assert.throws(() => launch.startRun(task, "continue", "again", null, null), delegation.TaskBusyError);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), true);
    launch.abortRun(task.id, "stop");
    await s2Until(() => !launch.isTaskActive(task.id));
    const staleRun = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" });
    const stale = launch.createInternalTask({ title: "ops stale", prompt: "x", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "claude", createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 1, opsRunId: staleRun.id }) });
    delegation.beginRun({ taskId: stale.id, kind: "launch", runner: "claude", prompt: "x", model: null, permissionMode: null, sessionId: null });
    assert.throws(() => launch.startRun(stale, "launch", "x", null, null), delegation.TaskBusyError);
    assert.equal(existsSync(profile.opsMcpConfigPath(staleRun.id)), false);
    assert.equal(existsSync(profile.opsMcpConfigPath(run.id)), false);
  });

  it("fails the run at start, without spawning, when the profile cannot be built", async () => {
    rmSync(box.claudeCapture, { force: true });
    const finished: string[] = [];
    const stop = launch.onRunFinished((info) => finished.push(`${info.status}:${info.error ?? ""}`));
    try {
      const agent = store.createAgent("Ghost", config());
      const run = store.createAgentRun({ agentId: agent.id, revision: 4, trigger: "manual", status: "analyzing" });
      const task = launch.createInternalTask({ title: "ops broken", prompt: "hello", workspace: "operations", cwd: box.tmp, addDirs: [], runner: "claude", createdBy: profile.opsCreatedBy({ agentId: agent.id, revision: 4, opsRunId: run.id }) });
      launch.startRun(task, "launch", "hello", null, null);
      const detail = delegation.getTaskDetail(task.id);
      assert.equal(detail?.task.status, "failed");
      assert.match(detail?.runs[0]?.error ?? "", /revision 4 not found/);
      assert.deepEqual(finished, []);
      await Promise.resolve();
      assert.deepEqual(finished, [`failed:agent ${agent.id} revision 4 not found`]);
      assert.equal(existsSync(box.claudeCapture), false);
    } finally {
      stop();
    }
  });
});
