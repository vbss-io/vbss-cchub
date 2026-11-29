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
      [["//server/share"], /relative to the source folder/],
      [["/"], /relative to the source folder/],
      [["/C:/x"], /relative to the source folder/],
      [["/\\x"], /relative to the source folder/],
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

  it("accepts patterns anchored to the source root with one leading slash", () => {
    assert.deepEqual(validation.parseExcludePaths(["/financas.md", "/.local/**", "private"]), ["/financas.md", "/.local/**", "private"]);
    assert.throws(() => validation.parseExcludePaths(["/../x"]), /cannot leave the source folder/);
  });

  it("rejects dot and empty path segments that could never match", () => {
    for (const glob of ["/./secret", "./secret", "a/./b", ".", "a//b", "a/b/.", "a\\.\\b", "a\\\\b"]) {
      assert.throws(() => validation.parseExcludePaths([glob]), /cannot contain "\." or empty path segments/, glob);
    }
    assert.deepEqual(validation.parseExcludePaths(["a.b/c", "/.local/x", "private/", "docs/*.md", "...x"]), ["a.b/c", "/.local/x", "private/", "docs/*.md", "...x"]);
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
        mcp: ["alpha", "ops-hub"],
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
      assert.deepEqual(built.guardPolicy.mcp, ["ops-hub"]);
      assert.match(built.systemContext, /could not be parsed/);
      assert.deepEqual(Object.keys((JSON.parse(readFileSync(built.mcpConfigPath ?? "", "utf8")) as { mcpServers: Record<string, unknown> }).mcpServers), ["ops-hub"]);
    } finally {
      built.cleanup();
    }
  });
});

describe("per-run redaction set", () => {
  it("keeps env file values and credential-shaped settings, and leaves ordinary words alone", () => {
    const envFile = join(box.tmp, "redaction.env");
    writeFileSync(envFile, ["API_TOKEN=sk-file-secret-0123456789abcdef", "PLAIN=value-1", ""].join("\n"));
    writeFileSync(
      mcpFile(),
      JSON.stringify({
        mcpServers: {
          alpha: {
            command: "node",
            args: ["--token", "ghp_abcdefghijklmnopqrstuvwxyz0123", "--port", "5432", "--api-key=supersecretvalue1"],
            env: { REGION: "useast-region-1", DB_PASSWORD: "hunter2hunter2", CONN: "postgres://u:pw123456@db.example/x", MODE: "production", EMPTY_TOKEN: "" },
          },
          web: { type: "http", url: "https://user:pass1234@api.example/mcp", headers: { Authorization: "Bearer header-secret-xyz", Accept: "application/json" } },
          plain: { type: "http", url: "https://api.example/mcp", args: "not-a-list" },
        },
      }),
    );
    const built = build([
      source("Server", { kind: "mcp", serverName: "srv", command: "node", args: ["server.js", "--verbose"], env: { REGION: "eu-west-region" }, envFile }),
      source("Pilot", { kind: "workspace", workspace: "pilot", mcpServers: ["alpha", "web", "plain"] }),
    ]);
    try {
      const secrets = new Set(built.secrets);
      for (const value of [
        "sk-file-secret-0123456789abcdef",
        "hunter2hunter2",
        "postgres://u:pw123456@db.example/x",
        "ghp_abcdefghijklmnopqrstuvwxyz0123",
        "--api-key=supersecretvalue1",
        "supersecretvalue1",
        "https://user:pass1234@api.example/mcp",
        "Bearer header-secret-xyz",
      ]) {
        assert.ok(secrets.has(value), value);
      }
      for (const value of ["useast-region-1", "production", "5432", "application/json", "eu-west-region", "server.js", "--verbose", "https://api.example/mcp", "value-1", ""]) {
        assert.equal(secrets.has(value), false, value);
      }
    } finally {
      built.cleanup();
    }
  });

  it("exposes the reused credential checks", () => {
    assert.deepEqual(validation.credentialArgValues(["--password", "pw-123456", "--name", "demo"]), ["pw-123456"]);
    assert.equal(validation.isSecretVariable("GITHUB_PAT"), true);
    assert.equal(validation.isSecretVariable("REGION"), false);
    assert.match(validation.valueReason("Bearer abcdefghijklmnop") ?? "", /authorization header/);
    assert.deepEqual(profile.serverSecrets({ env: "x", headers: null }), []);
  });

  it("redacts passwords inside connection strings under ordinary keys", () => {
    assert.deepEqual(profile.serverSecrets({ env: { DB_LINK: "Server=x;Password=hunter2hunter2;Database=y" } }), ["hunter2hunter2"]);
    assert.deepEqual(profile.serverSecrets({ env: { CONNECTION_STRING: "Server=x;Password=hunter2hunter2;Database=y" } }), ["Server=x;Password=hunter2hunter2;Database=y"]);
    assert.deepEqual(profile.serverSecrets({ env: { DSN: "host=db; pwd = s3cretvalue ;" } }), ["s3cretvalue"]);
    assert.deepEqual(profile.serverSecrets({ env: { REGION: "north", NOTE: "password policy is strict" } }), []);
  });

  it("redacts connection-string passwords in args and keeps quoted values whole", () => {
    assert.deepEqual(profile.serverSecrets({ args: ["--conn", "Server=x;Password=Sup3rS3cret!"] }), ["Sup3rS3cret!"]);
    assert.deepEqual(profile.serverSecrets({ args: ["--connection-string=Server=x;Password=Sup3rS3cret!"] }), ["Sup3rS3cret!"]);
    assert.deepEqual(profile.serverSecrets({ args: ["--conn=Pwd=Sup3rS3cret!;Server=x"] }), ["Sup3rS3cret!"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Server=x;Password='a;b9Secret'" } }), ["a;b9Secret"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: 'Server=x;Password="c;d9Secret";Database=y' } }), ["c;d9Secret"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Server=x;User Password=Sup3rS3cret!" } }), ["Sup3rS3cret!"]);
    assert.deepEqual(profile.serverSecrets({ args: ["--port", "5432", "Server=x;Database=y"] }), []);
  });

  it("captures whole quoted connection-string passwords with escaped quotes and braces", () => {
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Server=x;Password='ab''cdSECRET';Database=y" } }), ["ab'cdSECRET", "ab''cdSECRET"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: 'Server=x;Password="ab""cdSECRET";Database=y' } }), ['ab"cdSECRET', 'ab""cdSECRET']);
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Server=x;Pwd={se;cretXYZ};Database=y" } }), ["se;cretXYZ"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Server=x;Pwd={se}}cret;XYZ};Database=y" } }), ["se}cret;XYZ", "se}}cret;XYZ"]);
    assert.deepEqual(profile.serverSecrets({ args: ["--conn=Pwd={se;cretXYZ};Server=x"] }), ["se;cretXYZ"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Password='a;Pwd=hiddenValue1';Pwd=realValue99" } }), ["a;Pwd=hiddenValue1", "realValue99"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Password='open;Database=y" } }), ["'open"]);
    assert.deepEqual(profile.serverSecrets({ env: { DB: "Password=''" } }), []);
  });

  it("applies the credential checks to the command too", () => {
    assert.deepEqual(profile.serverSecrets({ command: "node" }), []);
    assert.deepEqual(profile.serverSecrets({ command: "node --token tok-9911 postgres://u:Y9password@h" }), ["tok-9911", "postgres://u:Y9password@h"]);
    assert.deepEqual(profile.serverSecrets({ command: "node --api-key=inl-7788" }), ["--api-key=inl-7788", "inl-7788"]);
    assert.deepEqual(profile.serverSecrets({ command: "run Server=x;Password=cmdPass123" }), ["cmdPass123"]);
    assert.deepEqual(profile.serverSecrets({ command: 7 }), []);
  });
});
