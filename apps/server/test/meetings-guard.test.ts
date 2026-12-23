import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { tempFolder } from "./fixtures/meetings-kit.js";

const tmp = tempFolder("cch-meet-guard-");
process.env.HUB_DATA_DIR = join(tmp.path, "data");
process.env.HUB_HOME = join(tmp.path, "home");
process.env.HUB_PORT = "4395";

const { deepLaunch } = await import("../src/meetings/lane-config.js");
const { isSecretFile, meetingGuardPolicy, SECRET_DENY_RULES } = await import("../src/meetings/lane-guard.js");
const { PROMPT_FOLDER } = await import("../src/meetings/prompt-file.js");

const guard = fileURLToPath(new URL("../hooks/guard.mjs", import.meta.url));
const workspace = join(tmp.path, "ws");
const repo = join(tmp.path, "repo");
const outside = join(tmp.path, "outside");

function put(root: string, path: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "FAKE-VALUE-123\n");
}

const secrets = [
  ".env",
  "apps/api/.env.local",
  "apps/api/prod.env",
  "apps/api/prod.env.bak",
  "cchub-operation/env/FAKE.env",
  "cchub-operation/env/plain.txt",
  ".local/.envs/FAKE.env",
  ".local/.kube/FAKE.yaml",
  "cfg/.envs/notes.txt",
  "cfg/.kube/config",
  "cfg/.azure/token.json",
  "cfg/.aws/config",
  "cfg/.ssh/known_hosts",
  "cfg/.npm/cache.txt",
  "cfg/.npmrc",
  "cfg/.mcp.json",
  "cfg/.claude.json",
  "cfg/.claude/settings.local.json",
  "cfg/.claude/.credentials.json",
  "cfg/aws-credentials.ts",
  "keys/a.pem",
  "keys/a.key",
  "keys/a.pfx",
  "keys/a.p12",
  "keys/a.jks",
  "keys/a.keystore",
  "infra/prod.tfvars",
  "infra/main.tfstate.backup",
  "infra/kubeconfig-prod",
  "infra/client-secret.json",
  "infra/secrets/values.yaml",
  ".git/config",
  "data/hub.db",
  "data/hub.token",
];
const readable = ["src/app.ts", "src/secrets/loader.ts", "src/env.ts", "docs/plan.md", "docs/guide/setup.md", "README.md"];

for (const path of [...secrets, ...readable]) put(workspace, path);
put(repo, "lib/index.ts");
put(repo, "deploy/.env");
put(outside, ".claude/.credentials.json");
put(outside, "vault/note.md");
mkdirSync(join(workspace, "notes"), { recursive: true });
symlinkSync(join(workspace, ".local"), join(workspace, "notes", "shortcut"), "junction");
symlinkSync(outside, join(workspace, "notes", "away"), "junction");

const launch = await deepLaunch({ cwd: workspace, addDirs: [repo] });

function verdict(tool: string, input: Record<string, string>, env: NodeJS.ProcessEnv = launch.env): string | null {
  const run = spawnSync(process.execPath, [guard], { input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: workspace }), env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  if (run.stdout.trim() === "") return null;
  const output = JSON.parse(run.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(output.hookSpecificOutput.permissionDecision, "deny");
  return output.hookSpecificOutput.permissionDecisionReason;
}

const refused = (tool: string, input: Record<string, string>, env?: NodeJS.ProcessEnv): void => assert.notEqual(verdict(tool, input, env), null, `${tool} ${JSON.stringify(input)} must be refused`);
const allowed = (tool: string, input: Record<string, string>, env?: NodeJS.ProcessEnv): void => assert.equal(verdict(tool, input, env), null, `${tool} ${JSON.stringify(input)} must be allowed`);

after(() => tmp.remove());

describe("the guard policy of the deep lane, run through the real guard hook", () => {
  it("only names the workspace and its repositories as roots and keeps the hub data folder denied", () => {
    const policy = JSON.parse(String(launch.env.HUB_GUARD_POLICY)) as { mcp: string[]; roots: { path: string; exclude: string[] }[]; deny: string[] };
    assert.deepEqual(policy.roots.map((root) => root.path), [workspace, repo]);
    assert.deepEqual(policy.mcp, []);
    assert.deepEqual(policy.deny, [process.env.HUB_DATA_DIR]);
    assert.ok(policy.roots[0]?.exclude.includes("/.local"));
    assert.ok(policy.roots[0]?.exclude.includes("/notes/shortcut"));
    assert.equal(launch.env.HUB_GUARD_SHELL, "0");
    for (const rule of ["Read(**/*.tfvars*)", "Read(**/env/**)", "Read(**/*secret*.json)"]) assert.ok(launch.args.includes(rule), rule);
    assert.equal(SECRET_DENY_RULES.every((rule) => launch.args.includes(rule)), true);
  });

  it("refuses every secret file by path for Read and Grep", () => {
    for (const path of secrets) {
      refused("Read", { file_path: join(workspace, path) });
      refused("Grep", { pattern: "FAKE", path: join(workspace, path) });
    }
    refused("Read", { file_path: join(repo, "deploy/.env") });
  });

  it("refuses case variants, traversal, junctions and anything outside the roots", () => {
    for (const path of [".ENV", "CCHUB-OPERATION/ENV/fake.ENV", ".Local/.Envs/FAKE.env", "KEYS/A.PEM", "Infra/Client-Secret.JSON"]) refused("Read", { file_path: join(workspace, path) });
    refused("Read", { file_path: `${workspace}/src/../.env` });
    refused("Read", { file_path: `${workspace}/docs/../infra/prod.tfvars` });
    refused("Read", { file_path: "../outside/vault/note.md" });
    refused("Read", { file_path: join(workspace, "notes/shortcut/.envs/FAKE.env") });
    refused("Read", { file_path: join(workspace, "notes/away/vault/note.md") });
    refused("Grep", { pattern: "FAKE", path: join(workspace, "notes") });
    refused("Read", { file_path: join(outside, "vault/note.md") });
    refused("Read", { file_path: join(outside, ".claude/.credentials.json") });
    refused("Read", { file_path: "~/.claude/.credentials.json" });
    refused("Grep", { pattern: "FAKE", path: outside });
    refused("Glob", { pattern: "**/*", path: outside });
    refused("Write", { file_path: join(workspace, "src/app.ts") });
  });

  it("refuses every Grep and Glob that would reach closed content", () => {
    refused("Grep", { pattern: "FAKE" });
    refused("Grep", { pattern: "FAKE", path: workspace });
    refused("Grep", { pattern: "FAKE", glob: "*.env" });
    refused("Grep", { pattern: "FAKE", glob: "**/.env*", path: workspace });
    refused("Grep", { pattern: "FAKE", path: repo });
    for (const folder of ["cchub-operation", "cchub-operation/env", ".local", ".local/.kube", "apps", "apps/api", "cfg", "infra", "keys", "data", ".git"]) {
      refused("Grep", { pattern: "FAKE", path: join(workspace, folder) });
    }
    refused("Glob", { pattern: "**/*" });
    refused("Glob", { pattern: "**/.env" });
    refused("Glob", { pattern: "cchub-operation/env/*" });
    refused("Glob", { pattern: ".local/**" });
    refused("Glob", { pattern: "../outside/**" });
  });

  it("keeps normal source and documents readable and searchable by subfolder", () => {
    for (const path of readable) allowed("Read", { file_path: join(workspace, path) });
    allowed("Read", { file_path: join(repo, "lib/index.ts") });
    for (const folder of ["src", "docs", "docs/guide"]) allowed("Grep", { pattern: "FAKE", path: join(workspace, folder) });
    allowed("Grep", { pattern: "FAKE", path: join(workspace, "docs"), glob: "*.md" });
    allowed("Grep", { pattern: "FAKE", path: join(repo, "lib") });
    allowed("Grep", { pattern: "FAKE", path: join(workspace, "README.md") });
    allowed("Glob", { pattern: "*" });
    allowed("Glob", { pattern: "src/**/*.ts" });
    allowed("Glob", { pattern: "**/*.md", path: join(workspace, "docs") });
  });

  it("falls back to closed name patterns when the tree is too large to list, never to an open policy", async () => {
    const policy = await meetingGuardPolicy([workspace], [], 3);
    const env = { ...launch.env, HUB_GUARD_POLICY: JSON.stringify(policy) };
    for (const path of secrets) refused("Read", { file_path: join(workspace, path) }, env);
    for (const path of readable) allowed("Read", { file_path: join(workspace, path) }, env);
    refused("Grep", { pattern: "FAKE", path: join(workspace, "docs") }, env);
    allowed("Grep", { pattern: "FAKE", path: join(workspace, "docs/plan.md") }, env);
  });

  it("keeps the folder of the system prompt files closed even when a root contains it", async () => {
    put(PROMPT_FOLDER, "abc.txt");
    const wide = await deepLaunch({ cwd: tmp.path, addDirs: [PROMPT_FOLDER] });
    const file = join(PROMPT_FOLDER, "abc.txt");
    for (const env of [launch.env, wide.env]) {
      refused("Read", { file_path: file }, env);
      refused("Grep", { pattern: "FAKE", path: file }, env);
      refused("Grep", { pattern: "FAKE", path: PROMPT_FOLDER }, env);
      refused("Glob", { pattern: "*", path: PROMPT_FOLDER }, env);
    }
    refused("Grep", { pattern: "FAKE", path: tmp.path }, wide.env);
  });

  it("classifies secret data but not source that only talks about secrets", () => {
    assert.equal(isSecretFile("app-secret.yaml"), true);
    assert.equal(isSecretFile("secret"), true);
    assert.equal(isSecretFile("values.yaml", true), true);
    assert.equal(isSecretFile("loader.ts", true), false);
    assert.equal(isSecretFile("secrets.ts"), false);
  });
});
