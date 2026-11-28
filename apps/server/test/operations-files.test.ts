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
const source = (extra: Partial<{ exclude: string[]; root: string }> = {}) => ({ root: extra.root ?? root, roots: [{ path: extra.root ?? root, file: false, exclude: extra.exclude ?? EXCLUDE }], hubDataDir: dataDir });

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
  it("lists to the requested depth, folders first, and leaves out excluded, secret and hub data paths silently", async () => {
    const top = (await files.listFolder(source(), null, 1));
    assert.deepEqual(paths(top), ["a", "big", "bin", "certs", "config", "docs", "logs", "long", "src"]);
    assert.ok(!paths(top).some((path) => /private|build|\.env|\.ssh|hub-data/.test(path)));
    const deeper = paths((await files.listFolder(source(), null, 2)));
    assert.ok(deeper.includes("docs/guide.txt"));
    assert.ok(deeper.includes("src/app.ts"));
    assert.ok(!deeper.includes("docs/readme.md"));
    assert.ok(!deeper.includes("logs/app.log"));
    assert.ok(!deeper.includes("certs/server.pem"));
    assert.ok(!deeper.includes("config/.env.local"));
    assert.ok(!deeper.some((path) => path.startsWith("hub-data")));
    const folder = (await files.listFolder(source(), "src", 4));
    assert.ok(paths(folder).includes("src/util/deep/very"));
    assert.ok(paths(folder).includes("src/util/deep/very/deep"));
    assert.ok(!paths(folder).includes("src/util/deep/very/deep/leaf.ts"));
    assert.deepEqual((await files.listFolder(source(), "src/app.ts", 2)).entries, [{ path: "src/app.ts", type: "file", size: statSync(join(root, "src", "app.ts")).size }]);
    assert.ok((await files.listFolder(source(), "src", 1)).entries.every((entry) => entry.type === "dir" || typeof entry.size === "number"));
  });

  it("never follows links or junctions and never shows what they point at", async () => {
    if (!linked) return;
    const everything = paths((await files.listFolder(source(), null, 4)));
    assert.ok(!everything.some((path) => /escape|to-private|stolen/.test(path)));
    for (const path of ["src/escape", "src/escape/stolen.txt", "src/to-private", "src/to-private/plan.txt", "src/stolen-link.txt"]) {
      await assert.rejects(() => files.listFolder(source(), path, 2), /path not found in this source/, path);
    }
    await assert.rejects(() => files.searchFolder(source(), "src/escape", "needle", null), /path not found/);
  });

  it("refuses to leave the source root in every spelling", async () => {
    for (const path of ["..", "../outside", "src/../../outside", "src\\..\\..\\outside", "/etc", "\\Windows", "C:\\Windows", "C:Windows", "C:/Windows/System32", `${outside}`, "src/\u0000x"]) {
      await assert.rejects(() => files.listFolder(source(), path, 1), /path must (be relative|stay inside)/, path);
    }
    await assert.rejects(() => files.listFolder(source(), "missing/dir", 1), /path not found/);
  });

  it("treats excluded and secret targets exactly like missing ones", async () => {
    for (const path of ["private", "private/plan.txt", "private/nested", "docs/readme.md", "logs/app.log", "build", "build/out.js", ".env", ".ssh", ".ssh/id_rsa", "certs/server.pem", "hub-data", "hub-data/other.txt", "Private", "PRIVATE/plan.txt"]) {
      await assert.rejects(() => files.listFolder(source(), path, 1), /path not found in this source/, path);
      await assert.rejects(() => files.searchFolder(source(), path, "needle", null), /path not found in this source/, path);
    }
    assert.ok((await files.listFolder(source(), "docs/guide.txt", 1)).entries.length === 1);
  });

  it("handles trailing dots and spaces the way the guard does on Windows", async () => {
    if (process.platform !== "win32") return;
    for (const path of ["private.", "private /plan.txt", "PRIVATE./plan.txt", "private::$INDEX_ALLOCATION", "..."]) {
      await assert.rejects(() => files.listFolder(source(), path, 1), /path (not found|must)/, path);
    }
    assert.deepEqual(paths((await files.listFolder(source(), "a./", 1))), ["a/one.txt"]);
  });

  it("caps the walk and reports it", async () => {
    const capped = (await files.listFolder(source(), null, 4, { walkMax: 3 }));
    assert.equal(capped.entries.length, 3);
    assert.equal(capped.capped, true);
    assert.equal((await files.listFolder(source(), null, 1)).capped, false);
  });

  it("lists a single file source by its name and honours a source without excludes", async () => {
    const only = join(root, "a", "one.txt");
    assert.deepEqual((await files.listFolder({ root: only, roots: [{ path: only, file: true, exclude: [] }], hubDataDir: dataDir }, null, 1)).entries, [{ path: "one.txt", type: "file", size: 4 }]);
    assert.deepEqual((await files.searchFolder({ root: only, roots: [{ path: only, file: true, exclude: [] }], hubDataDir: dataDir }, null, "ONE", null)).matches, [{ file: "one.txt", line: 1, text: "one" }]);
    assert.ok(paths((await files.listFolder(source({ exclude: [] }), "docs", 1))).includes("docs/readme.md"));
    await assert.rejects(() => files.listFolder({ root: join(tmp, "nowhere"), roots: [], hubDataDir: dataDir }, null, 1), /source folder is not available/);
  });
});

describe("search", () => {
  const found = (query: string, fileGlob: string | null = null, path: string | null = null) => files.searchFolder(source(), path, query, fileGlob);
  const hits = async (query: string, fileGlob: string | null = null, path: string | null = null): Promise<string[]> =>
    (await found(query, fileGlob, path)).matches.map((match) => `${match.file}:${match.line}`).sort();

  it("finds literal text case-insensitively with file, line and a cut line, and skips excluded, secret, large and binary files", async () => {
    const result = await found("needle");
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
    assert.deepEqual(await hits("OTHER"), ["src/app.ts:2"]);
    assert.deepEqual(await hits("a literal (with) [regex] .* chars"), []);
  });

  it("narrows by path and by file name, with a simple glob or a name part", async () => {
    assert.deepEqual(await hits("needle", "*.ts"), ["src/app.ts:1", "src/util/deep/very/deep/leaf.ts:1"]);
    assert.deepEqual(await hits("needle", "NOTES"), ["src/notes.md:1"]);
    assert.deepEqual(await hits("needle", "app.t?"), ["src/app.ts:1"]);
    assert.deepEqual(await hits("needle", "  "), await hits("needle"));
    assert.deepEqual(await hits("needle", null, "src"), ["src/app.ts:1", "src/notes.md:1", "src/util/deep/very/deep/leaf.ts:1"]);
    assert.deepEqual(await hits("needle", null, "src/app.ts"), ["src/app.ts:1"]);
    assert.deepEqual(await hits("needle", "*.dat"), []);
  });

  it("matches wildcards in linear time and refuses a glob that is too long or has too many wildcards", async () => {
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
    await assert.rejects(() => found("needle", "x".repeat(101)), /at most 100 characters/);
    await assert.rejects(() => found("needle", "*?*?*?*?*"), /at most 8 wildcards/);
    assert.deepEqual(await hits("needle", "*".repeat(8)), await hits("needle"));
  });

  it("validates the query and stops at the match and scan limits", async () => {
    await assert.rejects(() => found("   "), /query is required/);
    await assert.rejects(() => found("x".repeat(201)), /at most 200/);
    const capped = (await files.searchFolder(source(), null, "needle", null, { matchesMax: 2 }));
    assert.equal(capped.matches.length, 2);
    assert.equal(capped.capped, true);
    const limited = (await files.searchFolder(source(), null, "needle", null, { scanFilesMax: 2 }));
    assert.equal(limited.scanLimitReached, true);
    assert.ok(limited.scannedFiles <= 2);
  });

  it("counts every visited file against the scan cap, even the ones a file filter rejects", async () => {
    const limited = await files.searchFolder(source(), null, "needle", "*.nomatch", { scanFilesMax: 3 });
    assert.equal(limited.scanLimitReached, true);
    assert.equal(limited.scannedFiles, 0);
    assert.deepEqual(limited.matches, []);
  });

  it("stops with what it found when the time budget is spent, in both listing and search", async () => {
    const searched = await files.searchFolder(source(), null, "needle", null, { timeBudgetMs: -1 });
    assert.equal(searched.timedOut, true);
    assert.equal(searched.matches.length, 0);
    const listed = await files.listFolder(source(), null, 4, { timeBudgetMs: -1 });
    assert.equal(listed.timedOut, true);
    assert.equal(listed.entries.length, 0);
    assert.equal((await files.listFolder(source(), null, 1)).timedOut, false);
  });

  it("yields and honours the time budget inside a single huge folder, even when every entry is hidden", async () => {
    for (let index = 0; index < 450; index += 1) write(`hidden-many/h-${String(index).padStart(3, "0")}.log`, "x");
    const order: string[] = [];
    setImmediate(() => order.push("loop"));
    const listed = await files.listFolder(source(), "hidden-many", 1);
    order.push("listed");
    assert.deepEqual(order, ["loop", "listed"]);
    assert.equal(listed.entries.length, 0);
    assert.equal(listed.timedOut, false);
    const spent = await files.listFolder(source(), "hidden-many", 1, { timeBudgetMs: -1 });
    assert.equal(spent.timedOut, true);
    const searched = await files.searchFolder(source(), "hidden-many", "x", null, { timeBudgetMs: -1 });
    assert.equal(searched.timedOut, true);
    const small = await files.listFolder(source(), "hidden-many", 1, { yieldEvery: 10 });
    assert.equal(small.timedOut, false);
  });

  it("reads files asynchronously so a batch of large files does not stall the loop", async () => {
    const big = "bigscan needle" + "z".repeat(900_000) + String.fromCharCode(10);
    for (let index = 0; index < 6; index += 1) write(`bigscan/f${index}.txt`, big);
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    const found = await files.searchFolder(source(), "bigscan", "bigscan needle", null);
    clearInterval(timer);
    assert.equal(found.matches.length, 6);
    assert.ok(ticks > 0, "the loop never ran during the search");
  });

  it("gives the event loop a turn while it walks", async () => {
    for (let index = 0; index < 450; index += 1) write(`yield/f-${String(index).padStart(3, "0")}.txt`, "yieldneedle" + String.fromCharCode(10));
    const order: string[] = [];
    setImmediate(() => order.push("loop"));
    const listed = await files.listFolder(source(), "yield", 1);
    order.push("listed");
    assert.deepEqual(order, ["loop", "listed"]);
    assert.equal(listed.entries.length, 450);
    const other: string[] = [];
    setImmediate(() => other.push("loop"));
    const found = await files.searchFolder(source(), "yield", "yieldneedle", null);
    other.push("searched");
    assert.deepEqual(other, ["loop", "searched"]);
    assert.equal(found.matches.length, 450);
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

  it("builds the same pattern and regular expression for every glob shape", async () => {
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

  it("points Glob and Grep denials of an excluded source at ops_files and leaves every other denial as it was", async () => {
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

  it("hides the names the guard cannot parse and folds case exactly like the guard", async () => {
    const base = join(root, "folding");
    const exclude = ["kelvin", "stra\u00DFe"];
    const folders = ["\u212Aelvin", "STRA\u1E9EE", "Plain", "$dollar", "pct%", "100%done", "a$b"];
    write("folding/top.txt", "foldneedle" + String.fromCharCode(10));
    for (const folder of folders) write(`folding/${folder}/f.txt`, "foldneedle" + String.fromCharCode(10));
    const source = { root: base, roots: [{ path: base, file: false, exclude }], hubDataDir: dataDir };
    const policy = JSON.stringify({ mcp: [], roots: [{ path: base, file: false, exclude }], deny: [dataDir] });
    const allowed = (path: string): boolean => {
      const result = spawnSync(process.execPath, [guardPath], {
        input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: path }, cwd: base }),
        encoding: "utf8",
        env: { ...process.env, HUB_GUARD_SHELL: "0", HUB_GUARD_POLICY: policy },
        timeout: 10_000,
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim() === "";
    };
    const listed = (await files.listFolder(source, null, 3)).entries.filter((entry) => entry.type === "file").map((entry) => join(base, entry.path));
    const found = (await files.searchFolder(source, null, "foldneedle", null)).matches.map((match) => join(base, match.file));
    const everything = ["top.txt", ...folders.map((folder) => `${folder}/f.txt`)].map((file) => join(base, file));
    for (const file of everything) {
      assert.equal(allowed(file), listed.includes(file), `list ${file}`);
      assert.equal(allowed(file), found.includes(file), `search ${file}`);
    }
    assert.ok(listed.includes(join(base, "top.txt")) && listed.includes(join(base, "Plain", "f.txt")));
    for (const folder of ["$dollar", "pct%", "100%done", "a$b"]) {
      await assert.rejects(() => files.listFolder(source, folder, 1), /path not found in this source/, folder);
      await assert.rejects(() => files.searchFolder(source, `${folder}/f.txt`, "foldneedle", null), /path not found in this source/, folder);
    }
    if (process.platform === "win32" || process.platform === "darwin") {
      for (const folder of ["\u212Aelvin", "STRA\u1E9EE"]) await assert.rejects(() => files.listFolder(source, folder, 1), /path not found in this source/, folder);
    }
  });

  it("never shows a file the guard would deny, and hides what the guard denies", async () => {
    const shown = paths((await files.listFolder(source(), null, 4))).filter((path) => !/(^|\/)(a|big|bin|certs|config|docs|long|logs|src|util|deep|very)$/.test(path));
    assert.ok(shown.length >= 7, shown.join(","));
    for (const path of shown) assert.equal(read(join(root, path)), null, path);
    for (const path of ["private/plan.txt", "docs/readme.md", "logs/app.log", "build/out.js", ".env", ".ssh/id_rsa", "certs/server.pem", "config/.env.local", "hub-data/other.txt", "hub-data/hub.db"]) {
      assert.notEqual(read(join(root, path)), null, path);
      assert.ok(!paths((await files.listFolder(source(), null, 4))).includes(path), path);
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
    assert.equal(missing.status, 409);
    assert.match(missing.text, /not readable in this run: .*not found/);
    assert.equal((await call(`sourceId=${gone}&action=list`)).status, 404);
  });

  const overlapFiles = ["ov/top.txt", "ov/sub/ok.txt", "ov/sub/secret/y.txt", "ov/sub/open/z.txt", "ov/other/w.txt"];

  async function overlap(a: { exclude: string[] }, b: { exclude: string[] }): Promise<{ a: string; b: string; agentId: string }> {
    for (const file of overlapFiles) write(file, "ovneedle" + String.fromCharCode(10));
    const first = store.createSource({ name: "Wide", kind: "path", projects: [], config: { kind: "path", path: join(root, "ov"), excludePaths: a.exclude } as SourceConfig, mode: "investigation" }).id;
    const second = store.createSource({ name: "Narrow", kind: "path", projects: [], config: { kind: "path", path: join(root, "ov", "sub"), excludePaths: b.exclude } as SourceConfig, mode: "investigation" }).id;
    const agent = store.createAgent("Overlap reader", settingsConfig([first, second]));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    runToken = token.issueRunToken(run.id);
    return { a: first, b: second, agentId: agent.id };
  }

  const shownBy = async (sourceId: string, path: string | null = null): Promise<string[]> => {
    const listed = (await call(`sourceId=${sourceId}&action=list&depth=4${path ? `&path=${path}` : ""}`)).json as { entries?: { path: string; type: string }[] };
    return (listed.entries ?? []).filter((entry) => entry.type === "file").map((entry) => entry.path);
  };

  it("never shows through one source what an overlapping source of the same run excludes", async () => {
    const { a, b } = await overlap({ exclude: [] }, { exclude: ["secret"] });
    const search = (await call(`sourceId=${a}&action=search&query=ovneedle&path=sub`)).json as { matches: { file: string }[] };
    assert.deepEqual(search.matches.map((match) => match.file).sort(), ["sub/ok.txt", "sub/open/z.txt"]);
    assert.ok(!(await shownBy(a)).some((path) => path.includes("secret")));
    assert.equal((await call(`sourceId=${a}&action=list&path=sub/secret`)).status, 404);
    assert.equal((await call(`sourceId=${b}&action=list&path=secret`)).status, 404);
    assert.ok((await shownBy(b)).includes("open/z.txt"));
  });

  it("applies the exclude of the wide source when reading through the narrow one", async () => {
    const { a, b } = await overlap({ exclude: ["sub/open"] }, { exclude: [] });
    assert.deepEqual((await shownBy(b)).sort(), ["ok.txt", "secret/y.txt"]);
    assert.equal((await call(`sourceId=${b}&action=list&path=open`)).status, 404);
    const search = (await call(`sourceId=${b}&action=search&query=ovneedle`)).json as { matches: { file: string }[] };
    assert.ok(!search.matches.some((match) => match.file.startsWith("open/")));
    assert.ok((await shownBy(a)).includes("sub/secret/y.txt"));
  });

  it("refuses a source the run file guard dropped", async () => {
    const dropped = store.createSource({ name: "Pilot with a missing server", kind: "workspace", projects: [], config: { kind: "workspace", workspace: "pilot", mcpServers: ["no-such-server"], excludePaths: [] } as SourceConfig, mode: "investigation" }).id;
    const agent = store.createAgent("Dropped reader", settingsConfig([pathSource, dropped]));
    const run = store.createAgentRun({ agentId: agent.id, revision: 1, trigger: "manual", status: "analyzing" });
    runToken = token.issueRunToken(run.id);
    const refused = await call(`sourceId=${dropped}&action=list`);
    assert.equal(refused.status, 409);
    assert.match(refused.text, /not readable in this run/);
    assert.equal((await call(`sourceId=${pathSource}&action=list&depth=1`)).status, 200);
  });

  it("shows exactly the files the real guard of the run allows, with overlapping roots", async () => {
    const profile = await import("../src/operations/profile.js");
    for (const [wide, narrow] of [
      [[], ["secret"]],
      [["sub/open"], []],
      [["other/**"], ["secret", "ok.txt"]],
      [["sub/secret"], ["open"]],
    ] as const) {
      db.exec(`DELETE FROM ops_sources; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions;`);
      const { a, b, agentId } = await overlap({ exclude: [...wide] }, { exclude: [...narrow] });
      const agent = store.getAgent(agentId) ?? assert.fail("agent");
      const view = profile.runGuardView(agent.config);
      assert.equal(view.roots.length, 2);
      const policy = JSON.stringify({ mcp: [], roots: view.roots.map(({ path, file, exclude }) => ({ path, file, exclude: [...exclude] })), deny: [dataDir] });
      const allowed = (path: string): boolean => {
        const result = spawnSync(process.execPath, [guardPath], {
          input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: path }, cwd: root }),
          encoding: "utf8",
          env: { ...process.env, HUB_GUARD_SHELL: "0", HUB_GUARD_POLICY: policy },
          timeout: 10_000,
        });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim() === "";
      };
      const shown = new Set([...(await shownBy(a)).map((path) => join(root, "ov", path)), ...(await shownBy(b)).map((path) => join(root, "ov", "sub", path))]);
      for (const file of overlapFiles) {
        const absolute = join(root, file);
        assert.equal(allowed(absolute), shown.has(absolute), `${file} wide=${wide} narrow=${narrow}`);
      }
      for (const path of await shownBy(b)) assert.ok(allowed(join(root, "ov", "sub", path)), `narrow ${path}`);
    }
  });
});
