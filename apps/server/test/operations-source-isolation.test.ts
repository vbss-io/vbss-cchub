import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-source-isolation-", { HUB_DELEGATION: "1" });

const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const profile = await import("../src/operations/profile.js");
const validation = await import("../src/operations/validation.js");
const { db } = await import("../src/db.js");

const config = (sources: string[]): AgentConfig => ({
  objective: "Look at files",
  expectedOutcomes: [],
  projects: [],
  sources,
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 5, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
});

const source = (name: string, sourceConfig: SourceConfig): string =>
  store.createSource({ name, kind: sourceConfig.kind, projects: [], config: sourceConfig, mode: "investigation" }).id;

const build = (sources: string[]) => {
  const agent = store.createAgent(`Agent ${sources.length}`, config(sources));
  const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "waiting" });
  return profile.buildOpsProfile({ agentId: agent.id, revision: 1, opsRunId: run.id }, `task-${run.id}`);
};

const mcpFile = (): string => join(box.contextDir, ".mcp.json");

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
});

after(() => {
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs;`);
  writeFileSync(mcpFile(), JSON.stringify({ mcpServers: { alpha: { command: "node", args: ["a.js"] } } }));
});

describe("excludePaths on file sources", () => {
  it("defaults to an empty list and accepts relative globs for path and workspace sources", () => {
    assert.deepEqual(validation.parseSourceConfig({ kind: "path", path: "C:/x" }), { kind: "path", path: "C:/x", excludePaths: [] });
    assert.deepEqual(validation.parseSourceConfig({ kind: "workspace", workspace: "pilot", excludePaths: ["private/**", ".local", "docs/*.md"] }), {
      kind: "workspace",
      workspace: "pilot",
      mcpServers: [],
      excludePaths: ["private/**", ".local", "docs/*.md"],
    });
  });

  it("rejects absolute, escaping, oversized and non-string globs", () => {
    for (const [value, message] of [
      [["/etc/x"], /relative to the source folder/],
      [["\\\\server\\share"], /relative to the source folder/],
      [["C:x"], /relative to the source folder/],
      [["../x"], /cannot leave the source folder/],
      [["a\\..\\b"], /cannot leave the source folder/],
      [["x".repeat(301)], /at most 300 characters/],
      [[3], /must be a non-empty string/],
      ["x", /must be an array of strings/],
    ] as const) {
      assert.throws(() => validation.parseSourceConfig({ kind: "path", path: "C:/x", excludePaths: value }), message, JSON.stringify(value));
    }
  });

  it("reads legacy rows without excludePaths as an empty list", () => {
    const id = source("Legacy", { kind: "path", path: box.repoA });
    db.prepare(`UPDATE ops_sources SET config = ? WHERE id = ?`).run(JSON.stringify({ kind: "path", path: box.repoA }), id);
    assert.deepEqual(store.getSource(id)?.config, { kind: "path", path: box.repoA, excludePaths: [] });
    const mcp = source("Server", { kind: "mcp", serverName: "srv", command: "node", args: [], env: {}, envFile: null });
    assert.equal("excludePaths" in (store.getSource(mcp)?.config ?? {}), false);
  });
});

describe("the operations guard policy of a run", () => {
  it("allows exactly the file of a file source, carries excludes and denies the data folder and run config", () => {
    const filePath = join(box.repoB, "export.csv");
    writeFileSync(filePath, "a,b\n");
    const built = build([
      source("Export", { kind: "path", path: filePath, excludePaths: ["ignored"] }),
      source("Repo", { kind: "path", path: box.repoA, excludePaths: ["private/**"] }),
      source("Pilot", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha"], excludePaths: [".local/**"] }),
    ]);
    try {
      assert.equal(built.guard, "readonly");
      assert.deepEqual(built.guardPolicy, {
        mcp: ["alpha"],
        roots: [
          { path: filePath, file: true, exclude: [] },
          { path: box.repoA, file: false, exclude: ["private/**"] },
          { path: box.contextDir, file: false, exclude: [".local/**"] },
        ],
        deny: [box.dataDir, built.mcpConfigPath],
      });
      for (const rule of ["Read(**/.kube/**)", "Read(**/.azure/**)", "Read(**/*kubeconfig*)", "Read(**/hub.db*)", "Read(**/.env)"]) assert.ok(built.disallowedTools?.includes(rule), rule);
      assert.match(built.systemContext, /always pass an absolute path inside a source/);
      const plan = profile.planSources(config([source("Export again", { kind: "path", path: filePath })]));
      assert.deepEqual(plan.paths, [box.repoB]);
    } finally {
      built.cleanup();
    }
  });

  it("drops every file of a workspace whose .mcp.json cannot be parsed", () => {
    writeFileSync(mcpFile(), "{ not json");
    const built = build([source("Pilot", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha"] })]);
    try {
      assert.deepEqual(built.guardPolicy.roots, []);
      assert.deepEqual(built.tools, []);
      assert.deepEqual(built.guardPolicy.mcp, []);
      assert.match(built.systemContext, /could not be parsed/);
      assert.deepEqual(JSON.parse(readFileSync(built.mcpConfigPath ?? "", "utf8")), { mcpServers: {} });
    } finally {
      built.cleanup();
    }
  });
});
