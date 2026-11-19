import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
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
    assert.equal(decide("Glob", { pattern: "**/*.ts", path: join(ws, "src") }), null);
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

const msys = (path: string): string => `/${path.slice(0, 1).toLowerCase()}/${path.slice(3).split("\\").join("/")}`;

describe("operations guard Windows drive forms", { skip: process.platform !== "win32" }, () => {
  const driveRoot = { ...policy, roots: [{ path: `${ws.slice(0, 2)}${sep}`, file: false, exclude: [] }] };

  it("reads /c/... paths as drive paths, the way the CLI does", () => {
    assert.match(decide("Read", { file_path: msys(join(data, "notes.txt")) }, driveRoot) ?? "", /off limits/);
    assert.match(decide("Grep", { pattern: "x", path: msys(data) }, driveRoot) ?? "", /off limits/);
    assert.match(decide("LS", { path: `  ${msys(data)}` }, driveRoot) ?? "", /off limits/);
    assert.match(decide("Glob", { pattern: `${msys(data)}/**` }, driveRoot) ?? "", /off limits/);
    assert.match(decide("Read", { file_path: msys(join(outside, "x.txt")) }) ?? "", /outside the sources/);
    assert.match(decide("LS", { path: "/z" }, driveRoot) ?? "", /outside the sources/);
    assert.match(decide("Read", { file_path: "/z/x.txt" }, driveRoot) ?? "", /outside the sources/);
    assert.equal(decide("Read", { file_path: msys(join(ws, "src", "a.ts")) }), null);
    assert.equal(decide("Glob", { pattern: `${msys(ws)}/src/*.ts` }), null);
  });
});

describe("operations guard run config and pattern checks", () => {
  it("treats any name ending in .mcp.json as a secret file", () => {
    for (const name of ["0f0e0d0c-1111-4222-8333-444455556666.mcp.json", "team.mcp.json", "A.MCP.JSON"]) {
      assert.match(decide("Read", { file_path: join(ws, "src", name) }) ?? "", /secret file/, name);
    }
    assert.match(decide("Glob", { pattern: "src/*.mcp.json" }) ?? "", /secret/);
    assert.equal(decide("Read", { file_path: join(ws, "src", "mcp.json.md") }), null);
  });

  it("checks the folder a relative Glob pattern or Grep glob lists", () => {
    const excluded = { ...policy, roots: [{ path: ws, file: false, exclude: ["private", "docs/sub/**"] }] };
    assert.match(decide("Glob", { pattern: "private/*", path: ws }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "private/**/*.md" }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "{src,private}/*" }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "sub/*", path: join(ws, "docs") }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "src"), glob: "{a,.hubdata}/../x" }) ?? "", /cannot leave/);
    assert.match(decide("Glob", { pattern: "{.env,x}" }, excluded) ?? "", /secret/);
    assert.equal(decide("Glob", { pattern: "src/**/*.ts" }, excluded), null);
    assert.equal(decide("Glob", { pattern: "**/*.ts", path: join(ws, "src") }, excluded), null);
    assert.equal(decide("Glob", { pattern: "docs/*.md" }, excluded), null);
  });

  it("refuses single-level wildcards that step into a wholly excluded folder", () => {
    const excluded = { ...policy, roots: [{ path: ws, file: false, exclude: ["private", "/docs/sub/**", "docs/*.md"] }] };
    assert.match(decide("Glob", { pattern: "privat?/*" }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "src/[pq]rivate/x" }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "*/*.md" }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "docs/s*/*" }, excluded) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "*/sub/*", path: ws }, excluded) ?? "", /excluded by the source/);
    assert.equal(decide("Glob", { pattern: "privat?" }, excluded), null);
    assert.equal(decide("Glob", { pattern: "docs/*" }, excluded), null);
    assert.equal(decide("Glob", { pattern: "src/*/a.ts" }, { ...policy, roots: [{ path: ws, file: false, exclude: ["/docs/sub/**"] }] }), null);
    assert.match(decide("Glob", { pattern: "**/*.ts" }, excluded) ?? "", /\*\* pattern would list names/);
  });

  it("refuses relative patterns that would list the hub data folder", () => {
    const inside = { ...policy, roots: [{ path: ws, file: false, exclude: [] }], deny: [join(ws, ".hubdata")] };
    assert.match(decide("Glob", { pattern: ".hubdata/*" }, inside) ?? "", /off limits/);
    assert.match(decide("Glob", { pattern: "*/notes.txt" }, inside) ?? "", /hub data folder/);
    assert.match(decide("Glob", { pattern: "**/*.txt" }, inside) ?? "", /hub data folder/);
    assert.match(decide("Glob", { pattern: ".hub?ata/**" }, inside) ?? "", /hub data folder/);
    assert.equal(decide("Glob", { pattern: "src/**" }, inside), null);
    assert.equal(decide("Glob", { pattern: "*" }, inside), null);
  });

  it("labels ops denials as the run guard and keeps the share label otherwise", () => {
    assert.match(decide("Write", { file_path: join(ws, "src", "b.ts"), content: "x" }) ?? "", /^CC Hub run guard: /);
    assert.match(decide("Read", { file_path: join(ws, "src", "a.ts") }, "not json") ?? "", /^CC Hub run guard: /);
    assert.match(decide("mcp__demo-source__snapshot", {}, null) ?? "", /^CC Hub share guard: /);
  });
});

describe("operations guard anchored excludes", () => {
  const anchored = { ...policy, roots: [{ path: ws, file: false, exclude: ["/notes.md", "/.hubdata/**", "readme.md"] }] };

  it("matches a leading-slash pattern only from the source root", () => {
    writeFileSync(join(ws, "notes.md"), "x");
    writeFileSync(join(ws, "src", "notes.md"), "x");
    assert.match(decide("Read", { file_path: join(ws, "notes.md") }, anchored) ?? "", /excluded by the source/);
    assert.equal(decide("Read", { file_path: join(ws, "src", "notes.md") }, anchored), null);
    assert.match(decide("Read", { file_path: join(ws, ".hubdata", "notes.txt") }, anchored) ?? "", /excluded by the source/);
    assert.match(decide("Read", { file_path: join(ws, "docs", "sub", "readme.md") }, anchored) ?? "", /excluded by the source/);
  });

  it("blocks Grep only on folders that can contain an anchored pattern", () => {
    const rootOnly = { ...policy, roots: [{ path: ws, file: false, exclude: ["/notes.md", "/private/**"] }] };
    assert.match(decide("Grep", { pattern: "x", path: ws }, rootOnly) ?? "", /search covers a folder excluded/);
    assert.equal(decide("Grep", { pattern: "x", path: join(ws, "src") }, rootOnly), null);
    assert.equal(decide("Grep", { pattern: "x", path: join(ws, "docs") }, rootOnly), null);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "private") }, rootOnly) ?? "", /excluded|search covers/);
  });
});

describe("operations guard trailing dots and spaces", { skip: process.platform !== "win32" }, () => {
  const hidden = { ...policy, roots: [{ path: ws, file: false, exclude: ["private", "/docs/sub/**"] }], deny: [join(ws, ".hubdata")] };
  const marks = [".", "..", ". .", " ", ". "];

  it("denies an excluded folder reached through a name that Windows normalises", () => {
    for (const mark of marks) {
      const folder = `private${mark}`;
      assert.match(decide("Read", { file_path: `${ws}\\${folder}\\notes.md` }, hidden) ?? "", /excluded by the source/, `read ${JSON.stringify(folder)}`);
      assert.match(decide("Grep", { pattern: "x", path: `${ws}\\${folder}\\sub` }, hidden) ?? "", /excluded by the source|secret|outside/, `grep ${JSON.stringify(folder)}`);
      assert.match(decide("Glob", { pattern: `${folder}\\*` }, hidden) ?? "", /excluded by the source/, `glob ${JSON.stringify(folder)}`);
      assert.match(decide("Glob", { pattern: `{src,${folder}}/*` }, hidden) ?? "", /excluded by the source/, `glob braces ${JSON.stringify(folder)}`);
    }
    assert.match(decide("Grep", { pattern: "x", path: `${ws}\\private.` }, hidden) ?? "", /excluded by the source/);
    assert.match(decide("Grep", { pattern: "x", path: `${ws}\\private..` }, hidden) ?? "", /excluded by the source/);
    assert.match(decide("Read", { file_path: `${ws}\\docs. \\sub.\\readme.md` }, hidden) ?? "", /excluded by the source/);
  });

  it("denies the hub data folder and files under it through those names", () => {
    for (const mark of marks) {
      const folder = `.hubdata${mark}`;
      assert.match(decide("Grep", { pattern: "x", path: `${ws}\\${folder}` }, hidden) ?? "", /off limits|hub data folder/, `grep ${JSON.stringify(folder)}`);
      assert.match(decide("Read", { file_path: `${ws}\\${folder}\\notes.txt` }, hidden) ?? "", /off limits/, `read ${JSON.stringify(folder)}`);
      assert.match(decide("Glob", { pattern: `${folder}\\*` }, hidden) ?? "", /off limits|hub data folder/, `glob ${JSON.stringify(folder)}`);
      assert.match(decide("LS", { path: `${ws}\\${folder}` }, hidden) ?? "", /off limits|hub data folder/, `ls ${JSON.stringify(folder)}`);
    }
    assert.match(decide("Read", { file_path: `${ws}\\.hubdata.\\notes.txt` }, hidden) ?? "", /off limits/);
  });

  it("normalises the data folder and the root declared in the policy", () => {
    const declared = { ...policy, roots: [{ path: `${ws}.`, file: false, exclude: ["private."] }], deny: [`${join(ws, ".hubdata")}.`] };
    assert.match(decide("Read", { file_path: join(ws, ".hubdata", "notes.txt") }, declared) ?? "", /off limits/);
    assert.match(decide("Read", { file_path: join(ws, "private", "notes.md") }, declared) ?? "", /excluded by the source/);
    assert.equal(decide("Read", { file_path: join(ws, "src", "a.ts") }, declared), null);
  });

  it("refuses segments made only of dots and spaces other than . and ..", () => {
    assert.match(decide("Read", { file_path: `${ws}\\src\\...\\a.ts` }, hidden) ?? "", /unsupported path form/);
    assert.match(decide("Glob", { pattern: "src/. ./*" }, hidden) ?? "", /unsupported pattern form/);
    assert.equal(decide("Read", { file_path: `${ws}\\src\\.\\a.ts` }, hidden), null);
  });

  it("leaves names with inner dots and secret names alone", () => {
    writeFileSync(join(ws, "src", "a.b"), "x");
    assert.equal(decide("Read", { file_path: join(ws, "src", "a.b") }, hidden), null);
    assert.equal(decide("Glob", { pattern: "src/a.b" }, hidden), null);
    assert.equal(decide("Read", { file_path: join(ws, "src", "x.test.ts") }, hidden), null);
    assert.match(decide("Read", { file_path: join(ws, "src", ".env.example") }, hidden) ?? "", /secret file/);
    assert.match(decide("Read", { file_path: `${ws}\\src.\\.env.example` }, hidden) ?? "", /secret file/);
    assert.match(decide("Glob", { pattern: "src./.env.*" }, hidden) ?? "", /secret/);
  });
});

describe("operations guard ** listings over excluded folders", () => {
  const concrete = { ...policy, roots: [{ path: ws, file: false, exclude: ["/private/**", "docs/sub/**"] }], deny: [data] };
  const anywhere = { ...policy, roots: [{ path: ws, file: false, exclude: ["private"] }], deny: [data] };
  const wildcardOnly = { ...policy, roots: [{ path: ws, file: false, exclude: ["docs/*.md", "docs/s*/**"] }], deny: [data] };
  const reason = /\*\* pattern would list names inside a folder excluded/;

  it("denies a Glob with ** whose root is an ancestor of an excluded folder", () => {
    assert.match(decide("Glob", { pattern: "**/*.md" }, concrete) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**" }, concrete) ?? "", reason);
    assert.match(decide("Glob", { pattern: "docs/**/*.md" }, concrete) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**/*.md", path: join(ws, "docs") }, concrete) ?? "", reason);
    assert.match(decide("Glob", { pattern: "{src,docs}/**/*.md" }, concrete) ?? "", reason);
    assert.match(decide("Glob", { pattern: `${ws.split("\\").join("/")}/**/*.txt` }, concrete) ?? "", reason);
  });

  it("denies a Glob with ** under a root that holds a folder with an excluded name anywhere", () => {
    assert.match(decide("Glob", { pattern: "**/*.md" }, anywhere) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**/notes.md" }, anywhere) ?? "", reason);
  });

  it("allows a Glob with ** that cannot reach an excluded folder", () => {
    assert.equal(decide("Glob", { pattern: "src/**/*.ts" }, concrete), null);
    assert.equal(decide("Glob", { pattern: "**/*.md", path: join(ws, "docs", "sub") }, { ...concrete, roots: [{ path: ws, file: false, exclude: ["/private/**"] }] }), null);
    assert.equal(decide("Glob", { pattern: "src/**/*.ts" }, anywhere), null);
    assert.equal(decide("Glob", { pattern: "**/*.md", path: join(ws, "docs") }, anywhere), null);
    assert.equal(decide("Glob", { pattern: "*.ts", path: join(ws, "src") }, concrete), null);
    assert.equal(decide("Glob", { pattern: "docs/*" }, concrete), null);
    assert.equal(decide("Glob", { pattern: "**/*.ts" }, { ...policy, roots: [{ path: ws, file: false, exclude: [] }], deny: [data] }), null);
  });

  it("treats a listing root that cannot be read as holding no excluded folder", () => {
    assert.equal(decide("Glob", { pattern: "**/*.md", path: join(ws, "missing-folder") }, anywhere), null);
  });

  it("ignores excludes that name files or wildcards instead of a folder", () => {
    assert.equal(decide("Glob", { pattern: "src/**/*.ts" }, wildcardOnly), null);
    assert.equal(decide("Glob", { pattern: "**/*.ts", path: join(ws, "src") }, wildcardOnly), null);
  });

  it("denies a Glob with ** from an ancestor of an excluded folder that has wildcards", () => {
    const raw = { ...policy, roots: [{ path: ws, file: false, exclude: ["data/raw-*/**"] }], deny: [data] };
    assert.match(decide("Glob", { pattern: "**" }, raw) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**/*.csv" }, raw) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**", path: join(ws, "data") }, raw) ?? "", reason);
    assert.match(decide("Glob", { pattern: "data/**" }, raw) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**", path: join(ws, "data", "raw-2026") }, raw) ?? "", /excluded by the source/);
    assert.equal(decide("Glob", { pattern: "**", path: join(ws, "data", "clean") }, raw), null);
    assert.equal(decide("Glob", { pattern: "**/*.ts", path: join(ws, "src") }, raw), null);
    assert.equal(decide("Glob", { pattern: "data/*" }, raw), null);
    assert.equal(decide("Glob", { pattern: "**" }, null), null);
  });

  it("follows wildcard segments deeper than the static prefix", () => {
    const deep = { ...policy, roots: [{ path: ws, file: false, exclude: ["a/*/c/**"] }], deny: [data] };
    assert.match(decide("Glob", { pattern: "**", path: join(ws, "a") }, deep) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**", path: join(ws, "a", "b") }, deep) ?? "", reason);
    assert.match(decide("Glob", { pattern: "**", path: join(ws, "a", "b", "c") }, deep) ?? "", /excluded by the source/);
    assert.equal(decide("Glob", { pattern: "**", path: join(ws, "src") }, deep), null);
    const middle = { ...policy, roots: [{ path: ws, file: false, exclude: ["a/**/c-*"] }], deny: [data] };
    assert.match(decide("Glob", { pattern: "**", path: join(ws, "a", "x", "y") }, middle) ?? "", reason);
  });

  it("denies a ** Glob for an exclude that starts with a wildcard whenever the two may meet", () => {
    for (const exclude of ["*-secret/**", "secret-*", "**/secret-*/**", "?rivate/**", "[ps]rivate"]) {
      const rules = { ...policy, roots: [{ path: ws, file: false, exclude: [exclude] }], deny: [data] };
      assert.match(decide("Glob", { pattern: "**" }, rules) ?? "", reason, exclude);
    }
    for (const exclude of ["secret-*", "**/secret-*/**", "[ps]rivate", "**/sec*"]) {
      const rules = { ...policy, roots: [{ path: ws, file: false, exclude: [exclude] }], deny: [data] };
      assert.match(decide("Glob", { pattern: "**/*.ts", path: join(ws, "src") }, rules) ?? "", reason, exclude);
    }
    for (const exclude of ["*-secret/**", "?rivate/**"]) {
      const rules = { ...policy, roots: [{ path: ws, file: false, exclude: [exclude] }], deny: [data] };
      assert.equal(decide("Glob", { pattern: "**/*.ts", path: join(ws, "src") }, rules), null, `${exclude} is anchored at the source root and "src" cannot match its first segment`);
    }
    const rules = { ...policy, roots: [{ path: ws, file: false, exclude: ["secret-*"] }], deny: [data] };
    assert.equal(decide("Glob", { pattern: "src/*.ts" }, rules), null);
  });

  it("denies Globs without ** that walk into a wildcard exclude, the same way as a literal exclude", () => {
    const step = /excluded by the source/;
    for (const exclude of ["a/*/secret/**", "a/b/secret/**", "/a/b/secret"]) {
      const rules = { ...policy, roots: [{ path: ws, file: false, exclude: [exclude] }], deny: [data] };
      for (const pattern of ["a/*/secret/*", "a/*/*/*", "*/*/*/*", "a/b/secret/*", "a/?/s[ae]cret/*.txt", "{x,a}/*/secret/*"]) {
        assert.match(decide("Glob", { pattern }, rules) ?? "", step, `${exclude} vs ${pattern}`);
      }
      assert.match(decide("Glob", { pattern: "*/secret/*", path: join(ws, "a") }, rules) ?? "", step, exclude);
      assert.match(decide("Grep", { pattern: "x", path: join(ws, "src", "a.ts"), glob: "../a/*/secret/*" }, rules) ?? "", /cannot leave/, exclude);
      for (const pattern of ["a/*/secret", "a/*/other/*", "b/*/secret/*", "a/*/*", "*/*/*"]) {
        assert.equal(decide("Glob", { pattern }, rules), null, `${exclude} vs ${pattern}`);
      }
    }
    const anywhere = { ...policy, roots: [{ path: ws, file: false, exclude: ["**/sec*"] }], deny: [data] };
    for (const pattern of ["*/*", "*/*.ts", "a/*/*/*", "src/secrets/*", "*/s*/*.txt"]) assert.match(decide("Glob", { pattern }, anywhere) ?? "", step, pattern);
    for (const pattern of ["*", "src/*", "src/*.ts", "src/other/*"]) assert.equal(decide("Glob", { pattern }, anywhere), null, pattern);
    const grepRules = { ...policy, roots: [{ path: ws, file: false, exclude: ["src/*/secret/**"] }], deny: [data] };
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "src", "a.ts"), glob: "*/secret/*" }, grepRules) ?? "", step);
    assert.equal(decide("Grep", { pattern: "x", path: join(ws, "src", "a.ts"), glob: "*.ts" }, grepRules), null);
  });

  it("allows Globs that cannot meet any exclude", () => {
    const raw = { ...policy, roots: [{ path: ws, file: false, exclude: ["data/raw-*/**"] }], deny: [data] };
    for (const pattern of ["b/**", "logs/*.txt", "src/**/*.ts", "data/clean/**", "data/*", "data/raw-*", "*.md"]) assert.equal(decide("Glob", { pattern }, raw), null, pattern);
    for (const pattern of ["data/*/*", "*/raw-x/*", "data/raw-*/**", "*/*/*.csv"]) assert.match(decide("Glob", { pattern }, raw) ?? "", /excluded by the source|\*\* pattern would list names/, pattern);
    const typed = { ...policy, roots: [{ path: ws, file: false, exclude: ["logs/*.log/**"] }], deny: [data] };
    assert.equal(decide("Glob", { pattern: "logs/*.txt/*" }, typed), null);
    assert.match(decide("Glob", { pattern: "logs/app*/*" }, typed) ?? "", /excluded by the source/);
  });

  it("keeps Grep globs and non-Glob tools on the previous rules", () => {
    assert.equal(decide("Grep", { pattern: "x", path: join(ws, "src"), glob: "**/*.ts" }, concrete), null);
    assert.equal(decide("LS", { path: ws }, concrete), null);
    assert.equal(decide("Read", { file_path: join(ws, "src", "a.ts") }, concrete), null);
  });

  it("does not touch the share guard", () => {
    assert.equal(decide("Glob", { pattern: "**/*.md" }, null), null);
    assert.equal(decide("Glob", { pattern: "**/*.ts", path: ws }, null), null);
  });
});
