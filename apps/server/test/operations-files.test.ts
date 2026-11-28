import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { AgentConfig, SourceConfig } from "../src/operations/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const guardPath = join(here, "..", "hooks", "guard.mjs");
const box = s1Sandbox("cch-ops-files-", { HUB_DELEGATION: "1" });

const files = await import("../src/operations/ops-files.js");
const delegation = await import("../src/delegation-store.js");
const store = await import("../src/operations/store.js");
const token = await import("../src/operations/run-token.js");
const stats = await import("../src/operations/stats.js");
const { operationsRouter } = await import("../src/operations/routes.js");
const { db } = await import("../src/db.js");

const tmp = mkdtempSync(join(tmpdir(), "cch-ops-files-tree-"));
const root = join(tmp, "src-root");
const outside = join(tmp, "outside");
const dataDir = join(root, "hub-data");
const EXCLUDE = ["private/**", "docs/*.md", "**/*.log", "build"];
const source = (extra: Partial<{ exclude: string[]; root: string }> = {}) => ({ root: extra.root ?? root, exclude: extra.exclude ?? EXCLUDE, hubDataDir: dataDir });

let linked = false;
let web: S1Listening;

const write = (rel: string, text: string | Buffer = "text\n"): void => {
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
};

before(async () => {
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "stolen.txt"), "Needle outside the root\n");
  write("src/app.ts", "export const Needle = 1;\nconst other = 2;\n");
  write("src/util/deep/very/deep/leaf.ts", "needle deep\n");
  write("src/notes.md", "A NEEDLE in notes\n");
  write("private/plan.txt", "needle private\n");
  write("private/nested/x.txt", "needle nested private\n");
  write("docs/readme.md", "needle docs md\n");
  write("docs/guide.txt", "needle docs txt\n");
  write("logs/app.log", "needle log\n");
  write("build/out.js", "needle build\n");
  write(".env", "TOKEN=needle\n");
  write("config/.env.local", "needle env\n");
  write(".ssh/id_rsa", "needle key\n");
  write("certs/server.pem", "needle pem\n");
  write("hub-data/hub.db", "needle db\n");
  write("hub-data/other.txt", "needle in data dir\n");
  write("big/huge.txt", `needle ${"x".repeat(1_000_001)}\n`);
  write("bin/blob.dat", Buffer.concat([Buffer.from("needle "), Buffer.from([0, 1, 2, 3])]));
  write("long/line.txt", `needle ${"y".repeat(400)}\n`);
  write("a/one.txt", "one\n");
  try {
    symlinkSync(outside, join(root, "src", "escape"), "junction");
    symlinkSync(join(root, "private"), join(root, "src", "to-private"), "junction");
    symlinkSync(join(outside, "stolen.txt"), join(root, "src", "stolen-link.txt"), "file");
    linked = true;
  } catch {
    linked = false;
  }
  delegation.updateSettings({ workspacesRoot: box.root, features: { operations: true, delegated: true } });
  const app = express();
  app.use(express.json());
  app.use("/ops", operationsRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const paths = (result: { entries: { path: string }[] }): string[] => result.entries.map((entry) => entry.path);

describe("listing", () => {
  it("lists to the requested depth, folders first, and leaves out excluded, secret and hub data paths silently", () => {
    const top = files.listFolder(source(), null, 1);
    assert.deepEqual(paths(top), ["a", "big", "bin", "certs", "config", "docs", "logs", "long", "src"]);
    assert.ok(!paths(top).some((path) => /private|build|\.env|\.ssh|hub-data/.test(path)));
    const deeper = paths(files.listFolder(source(), null, 2));
    assert.ok(deeper.includes("docs/guide.txt"));
    assert.ok(deeper.includes("src/app.ts"));
    assert.ok(!deeper.includes("docs/readme.md"));
    assert.ok(!deeper.includes("logs/app.log"));
    assert.ok(!deeper.includes("certs/server.pem"));
    assert.ok(!deeper.includes("config/.env.local"));
    assert.ok(!deeper.some((path) => path.startsWith("hub-data")));
    const folder = files.listFolder(source(), "src", 4);
    assert.ok(paths(folder).includes("src/util/deep/very"));
    assert.ok(paths(folder).includes("src/util/deep/very/deep"));
    assert.ok(!paths(folder).includes("src/util/deep/very/deep/leaf.ts"));
    assert.deepEqual(files.listFolder(source(), "src/app.ts", 2).entries, [{ path: "src/app.ts", type: "file", size: statSync(join(root, "src", "app.ts")).size }]);
    assert.ok(files.listFolder(source(), "src", 1).entries.every((entry) => entry.type === "dir" || typeof entry.size === "number"));
  });

  it("never follows links or junctions and never shows what they point at", () => {
    if (!linked) return;
    const everything = paths(files.listFolder(source(), null, 4));
    assert.ok(!everything.some((path) => /escape|to-private|stolen/.test(path)));
    for (const path of ["src/escape", "src/escape/stolen.txt", "src/to-private", "src/to-private/plan.txt", "src/stolen-link.txt"]) {
      assert.throws(() => files.listFolder(source(), path, 2), /path not found in this source/, path);
    }
    assert.throws(() => files.searchFolder(source(), "src/escape", "needle", null), /path not found/);
  });

  it("refuses to leave the source root in every spelling", () => {
    for (const path of ["..", "../outside", "src/../../outside", "src\\..\\..\\outside", "/etc", "\\Windows", "C:\\Windows", "C:Windows", "C:/Windows/System32", `${outside}`, "src/\u0000x"]) {
      assert.throws(() => files.listFolder(source(), path, 1), /path must (be relative|stay inside)/, path);
    }
    assert.throws(() => files.listFolder(source(), "missing/dir", 1), /path not found/);
  });

  it("treats excluded and secret targets exactly like missing ones", () => {
    for (const path of ["private", "private/plan.txt", "private/nested", "docs/readme.md", "logs/app.log", "build", "build/out.js", ".env", ".ssh", ".ssh/id_rsa", "certs/server.pem", "hub-data", "hub-data/other.txt", "Private", "PRIVATE/plan.txt"]) {
      assert.throws(() => files.listFolder(source(), path, 1), /path not found in this source/, path);
      assert.throws(() => files.searchFolder(source(), path, "needle", null), /path not found in this source/, path);
    }
    assert.ok(files.listFolder(source(), "docs/guide.txt", 1).entries.length === 1);
  });

  it("handles trailing dots and spaces the way the guard does on Windows", () => {
    if (process.platform !== "win32") return;
    for (const path of ["private.", "private /plan.txt", "PRIVATE./plan.txt", "private::$INDEX_ALLOCATION", "..."]) {
      assert.throws(() => files.listFolder(source(), path, 1), /path (not found|must)/, path);
    }
    assert.deepEqual(paths(files.listFolder(source(), "a./", 1)), ["a/one.txt"]);
  });

  it("caps the walk and reports it", () => {
    const capped = files.listFolder(source(), null, 4, 3);
    assert.equal(capped.entries.length, 3);
    assert.equal(capped.capped, true);
    assert.equal(files.listFolder(source(), null, 1).capped, false);
  });

  it("lists a single file source by its name and honours a source without excludes", () => {
    const only = join(root, "a", "one.txt");
    assert.deepEqual(files.listFolder({ root: only, exclude: [], hubDataDir: dataDir }, null, 1).entries, [{ path: "one.txt", type: "file", size: 4 }]);
    assert.deepEqual(files.searchFolder({ root: only, exclude: [], hubDataDir: dataDir }, null, "ONE", null).matches, [{ file: "one.txt", line: 1, text: "one" }]);
    assert.ok(paths(files.listFolder(source({ exclude: [] }), "docs", 1)).includes("docs/readme.md"));
    assert.throws(() => files.listFolder({ root: join(tmp, "nowhere"), exclude: [], hubDataDir: dataDir }, null, 1), /source folder is not available/);
  });
});

describe("search", () => {
  const found = (query: string, fileGlob: string | null = null, path: string | null = null) => files.searchFolder(source(), path, query, fileGlob);
  const hits = (query: string, fileGlob: string | null = null, path: string | null = null): string[] =>
    found(query, fileGlob, path)
      .matches.map((match) => `${match.file}:${match.line}`)
      .sort();

  it("finds literal text case-insensitively with file, line and a cut line, and skips excluded, secret, large and binary files", () => {
    const result = found("needle");
    assert.deepEqual(
      result.matches.map((match) => match.file).sort(),
      ["long/line.txt", "src/app.ts", "src/notes.md", "src/util/deep/very/deep/leaf.ts", "docs/guide.txt"].sort(),
    );
    assert.equal(result.skippedLarge, 1);
    assert.equal(result.capped, false);
    const long = result.matches.find((match) => match.file === "long/line.txt");
    assert.equal(long?.text.length, 203);
    assert.ok(long?.text.endsWith("..."));
    assert.deepEqual(result.matches.find((match) => match.file === "src/app.ts"), { file: "src/app.ts", line: 1, text: "export const Needle = 1;" });
    assert.deepEqual(hits("OTHER"), ["src/app.ts:2"]);
    assert.deepEqual(hits("a literal (with) [regex] .* chars"), []);
  });

  it("narrows by path and by file name, with a simple glob or a name part", () => {
    assert.deepEqual(hits("needle", "*.ts"), ["src/app.ts:1", "src/util/deep/very/deep/leaf.ts:1"]);
    assert.deepEqual(hits("needle", "NOTES"), ["src/notes.md:1"]);
    assert.deepEqual(hits("needle", "app.t?"), ["src/app.ts:1"]);
    assert.deepEqual(hits("needle", "  "), hits("needle"));
    assert.deepEqual(hits("needle", null, "src"), ["src/app.ts:1", "src/notes.md:1", "src/util/deep/very/deep/leaf.ts:1"]);
    assert.deepEqual(hits("needle", null, "src/app.ts"), ["src/app.ts:1"]);
    assert.deepEqual(hits("needle", "*.dat"), []);
  });

  it("matches wildcards in linear time and refuses a glob that is too long or has too many wildcards", () => {
    const started = performance.now();
    assert.equal(files.wildcardMatch("*?*?*?*?*?*?*?*?#", "a".repeat(58)), false);
    assert.equal(files.wildcardMatch("*a*a*a*a*a*a*a*a*b", "a".repeat(58)), false);
    assert.ok(performance.now() - started < 50, `${performance.now() - started} ms`);
    for (const [pattern, name, expected] of [
      ["*.ts", "App.TS", true],
      ["a?c", "abc", true],
      ["a?c", "ac", false],
      ["*", "", true],
      ["a*", "", false],
      ["**b", "ab", true],
      ["*a*b", "xxaxxb", true],
      ["*a*b", "xxaxxc", false],
      ["abc", "abcd", false],
    ] as const) assert.equal(files.wildcardMatch(pattern, name), expected, `${pattern} ${name}`);
    assert.throws(() => found("needle", "x".repeat(101)), /at most 100 characters/);
    assert.throws(() => found("needle", "*?*?*?*?*"), /at most 8 wildcards/);
    assert.deepEqual(hits("needle", "*".repeat(8)), hits("needle"));
  });

  it("validates the query and stops at the match and scan limits", () => {
    assert.throws(() => found("   "), /query is required/);
    assert.throws(() => found("x".repeat(201)), /at most 200/);
    const capped = files.searchFolder(source(), null, "needle", null, { matchesMax: 2 });
    assert.equal(capped.matches.length, 2);
    assert.equal(capped.capped, true);
    const limited = files.searchFolder(source(), null, "needle", null, { scanFilesMax: 2 });
    assert.equal(limited.scanLimitReached, true);
    assert.equal(limited.scannedFiles, 2);
  });
});

describe("matcher parity with the run guard", () => {
  const guardSource = readFileSync(guardPath, "utf8").split(String.fromCharCode(13)).join("");
  const fn = (name: string): string => {
    const start = guardSource.indexOf(name.startsWith("const ") ? name : `function ${name}(`);
    assert.ok(start >= 0, name);
    const end = name.startsWith("const ") ? guardSource.indexOf("\n", start) : guardSource.indexOf("\n}\n", start) + 2;
    return guardSource.slice(start, end);
  };
  const guard = new Function(
    "process",
    [fn("stripTrailing"), fn("const declared"), fn("const globText"), fn("excludePattern"), fn("excludeMatcher"), "return { excludeMatcher, excludePattern, stripTrailing };"].join("\n"),
  )(process) as { excludeMatcher: (glob: string) => RegExp; excludePattern: (glob: string) => string; stripTrailing: (path: string) => string | null };

  it("builds the same pattern and regular expression for every glob shape", () => {
    const globs = ["private/**", "docs/*.md", "**/*.log", "build", "*.key", "/abs/only", "./rel/dir/", "a/**/b", "x?y", "c.d+e", "dir\\win\\path", "trail./dot ", "**", "deep/**/*.tmp", "[ab]/c", "{a,b}/c"];
    for (const glob of globs) {
      assert.equal(files.excludePattern(glob), guard.excludePattern(glob), glob);
      assert.equal(files.excludeMatcher(glob).source, guard.excludeMatcher(glob).source, glob);
      assert.equal(files.excludeMatcher(glob).flags, guard.excludeMatcher(glob).flags, glob);
    }
    for (const path of ["a.", "a /b", "..", "x/..", "...", "ok"]) assert.equal(files.stripTrailing(path), guard.stripTrailing(path), path);
  });

  const decide = (tool: string, input: Record<string, unknown>): string | null => {
    const result = spawnSync(process.execPath, [guardPath], {
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, cwd: root }),
      encoding: "utf8",
      env: { ...process.env, HUB_GUARD_SHELL: "0", HUB_GUARD_POLICY: JSON.stringify({ mcp: [], roots: [{ path: root, file: false, exclude: EXCLUDE }], deny: [dataDir] }) },
      timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim() === "" ? null : (JSON.parse(result.stdout) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
  };
  const read = (path: string): string | null => decide("Read", { file_path: path });

  it("points Glob and Grep denials of an excluded source at ops_files and leaves every other denial as it was", () => {
    for (const [tool, input] of [
      ["Grep", { pattern: "needle", path: join(root, "private") }],
      ["Grep", { pattern: "needle", path: join(root, "docs") }],
      ["Glob", { pattern: "private/*.txt", path: root }],
    ] as const) {
      const reason = decide(tool, input);
      assert.match(reason ?? "", /excluded by the source/, `${tool} ${JSON.stringify(input)}`);
      assert.match(reason ?? "", /ops_files tool of ops-hub/, `${tool} ${JSON.stringify(input)}`);
    }
    for (const [tool, input] of [
      ["Read", { file_path: join(root, "private", "plan.txt") }],
      ["Read", { file_path: join(root, ".env") }],
      ["Grep", { pattern: "x", path: outside }],
      ["Glob", { pattern: "../*", path: root }],
      ["Write", { file_path: join(root, "x.txt"), content: "x" }],
    ] as const) {
      const reason = decide(tool, input);
      assert.ok(reason !== null, `${tool} ${JSON.stringify(input)}`);
      assert.doesNotMatch(reason ?? "", /ops_files/, `${tool} ${JSON.stringify(input)}`);
    }
  });

  it("never shows a file the guard would deny, and hides what the guard denies", () => {
    const shown = paths(files.listFolder(source(), null, 4)).filter((path) => !/(^|\/)(a|big|bin|certs|config|docs|long|logs|src|util|deep|very)$/.test(path));
    assert.ok(shown.length >= 7, shown.join(","));
    for (const path of shown) assert.equal(read(join(root, path)), null, path);
    for (const path of ["private/plan.txt", "docs/readme.md", "logs/app.log", "build/out.js", ".env", ".ssh/id_rsa", "certs/server.pem", "config/.env.local", "hub-data/other.txt", "hub-data/hub.db"]) {
      assert.notEqual(read(join(root, path)), null, path);
      assert.ok(!paths(files.listFolder(source(), null, 4)).includes(path), path);
    }
  });
});

describe("the files tool of an agent", () => {
  const API = "/ops/agent-api";
  const settingsConfig = (sources: string[]): AgentConfig => ({
    objective: "Read the folder",
    expectedOutcomes: [],
    projects: [],
    sources,
    model: null,
    limits: { maxTurns: 5, maxDurationMin: 2, maxTokensPerRun: null, maxRunsPerDay: null },
    audience: null,
    outputFormat: "markdown",
    stopConditions: [],
    schedule: null,
    instructions: "",
  });
  let pathSource = "";
  let runToken = "";
  let runId = "";

  const call = (query: string) => s1Request(web.base, "GET", `${API}/files?${query}`, undefined, { "X-Ops-Run-Token": runToken });

  beforeEach(() => {
    db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs; DELETE FROM ops_sources; DELETE FROM ops_run_sources;`);
    pathSource = store.createSource({ name: "Docs", kind: "path", projects: [], config: { kind: "path", path: root, excludePaths: EXCLUDE } as SourceConfig, mode: "investigation" }).id;
    const agent = store.createAgent("Reader", settingsConfig([pathSource]));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    runId = run.id;
    runToken = token.issueRunToken(run.id);
  });

  it("lists and searches through the Hub, pages with a cursor and counts the source as used", async () => {
    const listed = await call(`sourceId=${pathSource}&action=list&path=src&depth=1`);
    assert.equal(listed.status, 200, listed.text);
    const body = listed.json as { entries: { path: string }[]; total: number; returned: number; nextCursor: string | null; sourceId: string; depth: number };
    assert.deepEqual([body.sourceId, body.depth, body.nextCursor], [pathSource, 1, null]);
    assert.ok(body.entries.some((entry) => entry.path === "src/app.ts"));
    const searched = await call(`sourceId=${pathSource}&action=search&query=NEEDLE&fileGlob=*.ts`);
    assert.deepEqual(((searched.json as { matches: { file: string }[] }).matches).map((match) => match.file).sort(), ["src/app.ts", "src/util/deep/very/deep/leaf.ts"]);
    const run = store.getAgentRun(runId);
    assert.ok(run);
    assert.deepEqual(stats.sourcesUsedByRun({ ...run, taskId: "task-1" }), [pathSource]);
  });

  it("tells the agent about skipped large files in a search without a file filter", async () => {
    const found = (await call(`sourceId=${pathSource}&action=search&query=needle`)).json as { searchNote?: string; matches: unknown[] };
    assert.match(found.searchNote ?? "", /1 file\(s\) over 1 MB were skipped\./);
    assert.ok(found.matches.length >= 5);
  });

  it("pages a large folder 400 entries at a time", async () => {
    for (let index = 0; index < 450; index += 1) write(`many/file-${String(index).padStart(3, "0")}.txt`);
    const first = (await call(`sourceId=${pathSource}&action=list&path=many`)).json as { entries: unknown[]; nextCursor: string | null; total: number };
    assert.equal(first.entries.length, 400);
    assert.equal(first.total, 450);
    assert.equal(first.nextCursor, "400");
    const second = (await call(`sourceId=${pathSource}&action=list&path=many&cursor=400`)).json as { entries: unknown[]; nextCursor: string | null };
    assert.deepEqual([second.entries.length, second.nextCursor], [50, null]);
    for (let index = 0; index < 120; index += 1) write(`many/hit-${index}.txt`, "zzmarker\n");
    const page = (await call(`sourceId=${pathSource}&action=search&query=zzmarker`)).json as { matches: unknown[]; nextCursor: string | null; total: number };
    assert.deepEqual([page.matches.length, page.total, page.nextCursor], [100, 120, "100"]);
  });

  it("answers the escape attempts and bad requests with clear errors", async () => {
    assert.equal((await call(`sourceId=${pathSource}&action=list&path=..%2Foutside`)).status, 400);
    assert.equal((await call(`sourceId=${pathSource}&action=list&path=private`)).status, 404);
    assert.equal((await call(`sourceId=${pathSource}&action=list&depth=5`)).status, 400);
    assert.equal((await call(`sourceId=${pathSource}&action=list&depth=x`)).status, 400);
    assert.equal((await call(`sourceId=${pathSource}&action=sideways`)).status, 400);
    assert.equal((await call(`sourceId=${pathSource}&action=search`)).status, 400);
    assert.equal((await call(`action=list`)).status, 400);
    assert.equal((await call(`sourceId=other&action=list`)).status, 403);
  });

  it("only reads folder sources the agent has", async () => {
    const mcp = store.createSource({ name: "Remote", kind: "mcp", projects: [], config: { kind: "mcp", serverName: "remote", command: "node", args: ["x.js"], env: {}, envFile: null } as SourceConfig, mode: "investigation" }).id;
    const workspace = store.createSource({ name: "Pilot", kind: "workspace", projects: [], config: { kind: "workspace", workspace: "pilot", mcpServers: [], excludePaths: [] } as SourceConfig, mode: "investigation" }).id;
    const ghost = store.createSource({ name: "Ghost", kind: "workspace", projects: [], config: { kind: "workspace", workspace: "no-such-workspace", mcpServers: [] } as SourceConfig, mode: "investigation" }).id;
    const gone = store.createSource({ name: "Gone", kind: "path", projects: [], config: { kind: "path", path: root } as SourceConfig, mode: "investigation" }).id;
    store.archiveSource(gone);
    const agent = store.createAgent("Wide reader", settingsConfig([pathSource, mcp, workspace, ghost, gone]));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    runToken = token.issueRunToken(run.id);
    const refused = await call(`sourceId=${mcp}&action=list`);
    assert.equal(refused.status, 400);
    assert.match(refused.text, /only reads folder sources/);
    assert.equal((await call(`sourceId=${workspace}&action=list&depth=1`)).status, 200);
    const missing = await call(`sourceId=${ghost}&action=list`);
    assert.equal(missing.status, 404);
    assert.match(missing.text, /not found/);
    assert.equal((await call(`sourceId=${gone}&action=list`)).status, 404);
  });
});
