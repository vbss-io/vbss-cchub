import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const guard = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "guard.mjs");
const tmp = mkdtempSync(join(tmpdir(), "cch-guard-ops-"));
const ws = join(tmp, "ws");
const data = join(tmp, "data");
const files = join(tmp, "files");
const outside = join(tmp, "outside");
const runConfig = join(data, "operations", "runs", "0f0e0d0c-1111-4222-8333-444455556666.mcp.json");
const exportFile = join(files, "export.csv");

for (const dir of [join(ws, "src"), join(ws, ".local", ".kube"), join(ws, ".local", ".azure"), join(ws, "private"), join(ws, "docs", "sub"), join(ws, ".hubdata"), dirname(runConfig), files, outside]) {
  mkdirSync(dir, { recursive: true });
}
for (const file of [join(ws, "src", "a.ts"), join(ws, ".local", ".kube", "config.yaml"), join(ws, "private", "notes.md"), join(ws, "docs", "readme.md"), join(ws, "docs", "sub", "readme.md"), join(ws, ".hubdata", "notes.txt"), join(data, "hub.db"), runConfig, exportFile, join(files, "other.csv"), join(outside, "x.txt")]) {
  writeFileSync(file, "x");
}

let linked = false;
try {
  symlinkSync(outside, join(ws, "src", "escape"), "junction");
  linked = true;
} catch {
  linked = false;
}

after(() => {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const policy = {
  mcp: ["demo-source", "alpha"],
  roots: [
    { path: ws, file: false, exclude: ["private/**", "docs/*.md"] },
    { path: exportFile, file: true, exclude: [] },
  ],
  deny: [data, runConfig],
};

function decide(toolName: string, toolInput: Record<string, unknown>, rules: unknown = policy, cwd: string = ws): string | null {
  const env: NodeJS.ProcessEnv = { ...process.env, HUB_GUARD_SHELL: "0" };
  if (rules === null) delete env.HUB_GUARD_POLICY;
  else env.HUB_GUARD_POLICY = typeof rules === "string" ? rules : JSON.stringify(rules);
  const result = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: toolName, tool_input: toolInput, cwd }),
    encoding: "utf8",
    env,
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.trim();
  if (!line) return null;
  const parsed = JSON.parse(line) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  return parsed.hookSpecificOutput.permissionDecisionReason;
}

describe("operations guard policy", () => {
  it("allows only the MCP servers of the run", () => {
    assert.equal(decide("mcp__demo-source__snapshot", { query: "x" }), null);
    assert.equal(decide("mcp__alpha__list", {}), null);
    assert.match(decide("mcp__cchub__hub_delegate", { workspace: "vbss" }) ?? "", /MCP server not allowed in this run/);
    assert.match(decide("mcp__demo-sourcex__snapshot", {}) ?? "", /MCP server not allowed/);
    assert.match(decide("mcp__other__x", {}) ?? "", /MCP server not allowed/);
  });

  it("allows normal files of the sources, relative paths and the exact file of a file source", () => {
    assert.equal(decide("Read", { file_path: join(ws, "src", "a.ts") }), null);
    assert.equal(decide("Read", { file_path: "src/a.ts" }), null);
    assert.equal(decide("Read", { file_path: join(ws, "docs", "sub", "readme.md") }), null);
    assert.equal(decide("Read", { file_path: exportFile }), null);
    assert.equal(decide("LS", { path: join(ws, "src") }), null);
    assert.equal(decide("Grep", { pattern: "TODO", path: join(ws, "src") }), null);
    assert.equal(decide("Grep", { pattern: "TODO", path: join(ws, "src", "a.ts"), glob: "*.ts" }), null);
    assert.equal(decide("Glob", { pattern: "**/*.ts" }), null);
    assert.equal(decide("Glob", { pattern: `${ws.split("\\").join("/")}/src/**/*.ts` }), null);
  });

  it("denies the hub data folder, the run config and secret files and folders under a source", () => {
    assert.match(decide("Read", { file_path: join(data, "hub.db") }) ?? "", /secret file|off limits/);
    assert.match(decide("Read", { file_path: runConfig }) ?? "", /secret file|off limits/);
    assert.match(decide("Read", { file_path: join(ws, ".local", ".kube", "config.yaml") }) ?? "", /secret folder/);
    assert.match(decide("LS", { path: join(ws, ".local", ".azure") }) ?? "", /secret/);
    for (const name of [".env", ".env.local", "prod.env", ".mcp.json", ".mcp.json.bak", "cert.pem", "id.key", "a.pfx", "b.p12", "id_rsa.pub", "id_ed25519", "credentials.json", ".credentials.json", "kubeconfig-prod.yaml", "settings.local.json", ".claude.json", "hub.db-wal", "hub.token"]) {
      assert.match(decide("Read", { file_path: join(ws, "src", name) }) ?? "", /secret/, name);
    }
    assert.match(decide("Read", { file_path: join(ws, ".config", "gcloud", "creds.db") }) ?? "", /secret folder/);
    assert.match(decide("Read", { file_path: join(ws, ".ssh", "known_hosts") }) ?? "", /secret/);
    assert.match(decide("Read", { file_path: join(ws, ".docker", "config.json") }) ?? "", /secret/);
    assert.match(decide("Read", { file_path: join(ws, ".gnupg", "pubring.kbx") }) ?? "", /secret/);
    assert.match(decide("Read", { file_path: join(ws, ".aws", "config") }) ?? "", /secret/);
  });

  it("denies the hub data folder even when a source contains it, and searches that would cover it", () => {
    const inside = { ...policy, deny: [join(ws, ".hubdata")] };
    assert.match(decide("Read", { file_path: join(ws, ".hubdata", "notes.txt") }, inside) ?? "", /off limits/);
    assert.match(decide("Grep", { pattern: "x", path: ws }, { ...inside, roots: [{ path: ws, file: false, exclude: [] }] }) ?? "", /would cover the hub data folder/);
    assert.equal(decide("Grep", { pattern: "x", path: join(ws, "src") }, { ...inside, roots: [{ path: ws, file: false, exclude: [] }] }), null);
  });

  it("confines every file tool to the sources, including a sibling of a file source", () => {
    assert.match(decide("Read", { file_path: join(files, "other.csv") }) ?? "", /outside the sources of this run/);
    assert.match(decide("LS", { path: files }) ?? "", /outside the sources/);
    assert.match(decide("Read", { file_path: join(outside, "x.txt") }) ?? "", /outside the sources/);
    assert.match(decide("Read", { file_path: "../outside/x.txt" }) ?? "", /outside the sources/);
    assert.match(decide("Grep", { pattern: "x", path: outside }) ?? "", /outside the sources/);
    assert.match(decide("Glob", { pattern: "*.txt", path: outside }) ?? "", /outside the sources/);
    assert.match(decide("Glob", { pattern: "../outside/*" }) ?? "", /cannot leave the sources/);
    assert.match(decide("Glob", { pattern: `${outside.split("\\").join("/")}/*.txt` }) ?? "", /outside the sources/);
    assert.match(decide("Grep", { pattern: "x" }, policy, outside) ?? "", /outside the sources/);
    assert.match(decide("NotebookRead", { notebook_path: join(outside, "n.ipynb") }) ?? "", /outside the sources/);
    if (linked) assert.match(decide("Read", { file_path: join(ws, "src", "escape", "x.txt") }) ?? "", /outside the sources/);
  });

  it("applies the exclude globs of a source to reads and to searches that would cover them", () => {
    assert.match(decide("Read", { file_path: join(ws, "private", "notes.md") }) ?? "", /excluded by the source/);
    assert.match(decide("Read", { file_path: join(ws, "docs", "readme.md") }) ?? "", /excluded by the source/);
    assert.match(decide("Grep", { pattern: "x" }) ?? "", /search covers a folder excluded/);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "docs") }) ?? "", /search covers a folder excluded/);
    const anywhere = { ...policy, roots: [{ path: ws, file: false, exclude: ["secret.txt", "./notes/?.md"] }] };
    assert.match(decide("Read", { file_path: join(ws, "src", "deep", "secret.txt") }, anywhere) ?? "", /excluded by the source/);
    assert.match(decide("Read", { file_path: join(ws, "notes", "a.md") }, anywhere) ?? "", /excluded by the source/);
    assert.equal(decide("Read", { file_path: join(ws, "notes", "ab.md") }, anywhere), null);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "src") }, anywhere) ?? "", /search covers a folder excluded/);
    const nested = { ...policy, roots: [{ path: ws, file: false, exclude: ["src/deep/**"] }] };
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "src") }, nested) ?? "", /search covers a folder excluded/);
    assert.equal(decide("Grep", { pattern: "x", path: join(ws, "docs") }, nested), null);
  });

  it("denies secret names in Glob patterns and Grep globs, writes and the shell", () => {
    assert.match(decide("Glob", { pattern: "**/.kube/*" }) ?? "", /secret/);
    assert.match(decide("Glob", { pattern: "**/*kubeconfig*" }) ?? "", /secret/);
    assert.match(decide("Glob", { pattern: ".config/gcloud/**" }) ?? "", /secret/);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "src"), glob: "*.env" }) ?? "", /secret/);
    assert.match(decide("Write", { file_path: join(ws, "src", "b.ts"), content: "x" }) ?? "", /read-only/);
    assert.match(decide("Edit", { file_path: join(ws, "src", "a.ts"), old_string: "x", new_string: "y" }) ?? "", /read-only/);
    assert.match(decide("Bash", { command: "ls" }) ?? "", /no shell/);
    assert.match(decide("WebFetch", { url: "https://example.com" }) ?? "", /no network/);
  });

  it("fails closed on a broken policy and keeps share runs on the old rules", () => {
    assert.match(decide("Read", { file_path: join(ws, "src", "a.ts") }, "not json") ?? "", /policy is invalid/);
    assert.match(decide("Read", { file_path: join(ws, "src", "a.ts") }, { mcp: [], deny: [] }) ?? "", /policy is invalid/);
    assert.match(decide("Read", { file_path: join(ws, "src", "a.ts") }, { mcp: [1], roots: [], deny: [] }) ?? "", /policy is invalid/);
    assert.equal(decide("Read", { file_path: join(outside, "x.txt") }, null), null);
    assert.match(decide("mcp__demo-source__snapshot", {}, null) ?? "", /MCP servers of the owner/);
  });
});

function decideAsHome(toolName: string, toolInput: Record<string, unknown>): string | null {
  const env: NodeJS.ProcessEnv = { ...process.env, HUB_GUARD_SHELL: "0", HOME: tmp, USERPROFILE: tmp, HUB_GUARD_POLICY: JSON.stringify(policy) };
  const result = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: toolName, tool_input: toolInput, cwd: ws }),
    encoding: "utf8",
    env,
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.trim();
  if (!line) return null;
  return (JSON.parse(line) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
}

describe("operations guard path forms", () => {
  it("expands a leading tilde to the home folder before checking", () => {
    assert.match(decideAsHome("Grep", { pattern: "x", path: "~" }) ?? "", /outside the sources|data folder/);
    assert.match(decideAsHome("Grep", { pattern: "x", path: "~/data/operations/runs" }) ?? "", /off limits|secret/);
    assert.match(decideAsHome("Grep", { pattern: "x", path: "~\\data" }) ?? "", /off limits|secret/);
    assert.match(decideAsHome("Glob", { pattern: "*", path: "~/data" }) ?? "", /off limits|secret/);
    assert.match(decideAsHome("LS", { path: "~/outside" }) ?? "", /outside the sources/);
    assert.match(decideAsHome("Glob", { pattern: "~/data/**" }) ?? "", /off limits|secret|outside/);
    assert.equal(decideAsHome("Grep", { pattern: "x", path: "~/ws/src" }), null);
  });

  it("trims surrounding whitespace before checking", () => {
    assert.match(decideAsHome("Grep", { pattern: "x", path: ` ${data}` }) ?? "", /off limits|data folder/);
    assert.match(decideAsHome("Read", { file_path: `${join(data, "hub.db")} ` }) ?? "", /secret file|off limits/);
    assert.match(decideAsHome("Glob", { pattern: "*", path: `\t${outside}\n` }) ?? "", /outside the sources/);
    assert.equal(decideAsHome("Grep", { pattern: "x", path: " src " }), null);
  });

  it("refuses other home or variable forms instead of guessing", () => {
    assert.match(decideAsHome("Grep", { pattern: "x", path: "~someone/data" }) ?? "", /unsupported path form/);
    assert.match(decideAsHome("Grep", { pattern: "x", path: "$HOME/data" }) ?? "", /unsupported path form/);
    assert.match(decideAsHome("LS", { path: "%USERPROFILE%\\data" }) ?? "", /unsupported path form/);
    assert.match(decideAsHome("Glob", { pattern: "$HOME/**" }) ?? "", /unsupported pattern form/);
  });
});
