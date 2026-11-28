import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const guard = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "guard.mjs");
const tmp = mkdtempSync(join(tmpdir(), "cch-guard-sources-"));
const ws = join(tmp, "ws");
const finance = join(ws, "ops", "financas");
const sibling = join(tmp, "other");
const data = join(tmp, "data");

for (const dir of [join(ws, "src"), join(ws, "ops", "notes"), join(ws, "ops", "env", "deep"), join(finance, "private"), join(finance, "2026"), join(finance, "secret"), join(sibling, "secret"), data]) mkdirSync(dir, { recursive: true });
for (const file of [join(ws, "src", "a.ts"), join(ws, "ops", "notes", "n.md"), join(finance, "report.md"), join(finance, "private", "p.md"), join(finance, "2026", "q.md"), join(sibling, "secret", "s.md"), join(sibling, "ok.md"), join(finance, ".env"), join(data, "hub.db"), join(ws, "ops", "env", "a.md"), join(finance, "secret", "k.txt"), join(ws, "ops", "env", "deep", "b.md")]) {
  writeFileSync(file, "x");
}

after(() => {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Root {
  path: string;
  file: boolean;
  exclude: string[];
}

const dirRoot = (path: string, exclude: string[] = []): Root => ({ path, file: false, exclude });
const policyOf = (...roots: Root[]) => ({ mcp: [], roots, deny: [data] });

function decide(toolName: string, toolInput: Record<string, unknown>, rules: unknown, cwd: string = ws): string | null {
  const result = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: toolName, tool_input: toolInput, cwd }),
    encoding: "utf8",
    env: { ...process.env, HUB_GUARD_SHELL: "0", HUB_GUARD_POLICY: JSON.stringify(rules) },
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.trim();
  if (!line) return null;
  const parsed = JSON.parse(line) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  return parsed.hookSpecificOutput.permissionDecisionReason;
}

const nestedSources = policyOf(dirRoot(ws, ["/ops/financas/**"]), dirRoot(finance, ["/private/**"]));
const SEARCH_COVERS = /search covers a folder excluded/;
const GLOB_LISTS = /\*\* pattern would list names inside a folder excluded/;

const parentGrant = policyOf(dirRoot(ws, ["/ops/env/**"]), dirRoot(join(ws, "ops")));

const WIDE = "/ops/financas/**";
const NARROW = "/ops/financas/secret/**";
const SECRET_NAMES = /excluded by the source|\*\* pattern would list names inside a folder excluded|search covers a folder excluded/;

describe("operations guard honours every exclude that matches, whatever the order", () => {
  const variants: [string, ReturnType<typeof policyOf>][] = [
    ["wide first", policyOf(dirRoot(ws, [WIDE, NARROW]), dirRoot(finance))],
    ["narrow first", policyOf(dirRoot(ws, [NARROW, WIDE]), dirRoot(finance))],
    ["granting source first", policyOf(dirRoot(finance), dirRoot(ws, [NARROW, WIDE]))],
    ["wildcard narrow", policyOf(dirRoot(ws, [WIDE, "**/secret/**"]), dirRoot(finance))],
    ["wildcard narrow first", policyOf(dirRoot(ws, ["**/secret/**", WIDE]), dirRoot(finance))],
  ];

  for (const [name, policy] of variants) {
    it(`keeps the narrower secret exclude inside a granted folder (${name})`, () => {
      assert.equal(decide("Read", { file_path: join(finance, "report.md") }, policy), null);
      assert.match(decide("Read", { file_path: join(finance, "secret", "k.txt") }, policy) ?? "", /excluded by the source/);
      assert.match(decide("Glob", { pattern: "secret/*", path: finance }, policy) ?? "", SECRET_NAMES);
      assert.match(decide("Glob", { pattern: "**/*", path: finance }, policy) ?? "", SECRET_NAMES);
      assert.match(decide("Glob", { pattern: "*", path: join(finance, "secret") }, policy) ?? "", SECRET_NAMES);
      assert.match(decide("Grep", { pattern: "x", path: finance }, policy) ?? "", SECRET_NAMES);
      assert.match(decide("Grep", { pattern: "x", path: join(finance, "secret") }, policy) ?? "", SECRET_NAMES);
      assert.equal(decide("Glob", { pattern: "*.md", path: finance }, policy), null);
      assert.equal(decide("Glob", { pattern: "2026/*.md", path: finance }, policy), null);
    });
  }

  it("allows the narrower folder only to a source rooted at or below it", () => {
    const below = policyOf(dirRoot(ws, [WIDE, NARROW]), dirRoot(join(finance, "secret")));
    assert.equal(decide("Read", { file_path: join(finance, "secret", "k.txt") }, below), null);
    assert.match(decide("Read", { file_path: join(finance, "report.md") }, below) ?? "", /excluded by the source/);
  });
});

describe("operations guard exclusions are per source", () => {
  it("never lets a source that grants a parent of the excluded path expose it", () => {
    assert.match(decide("Read", { file_path: join(ws, "ops", "env", "a.md") }, parentGrant) ?? "", /excluded by the source/);
    assert.match(decide("Read", { file_path: join(ws, "ops", "env", "deep", "b.md") }, parentGrant) ?? "", /excluded by the source/);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "ops") }, parentGrant) ?? "", SEARCH_COVERS);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "ops", "env") }, parentGrant) ?? "", /excluded by the source|search covers/);
    assert.match(decide("Glob", { pattern: "**/*.md", path: join(ws, "ops") }, parentGrant) ?? "", GLOB_LISTS);
    assert.match(decide("Glob", { pattern: "env/*.md", path: join(ws, "ops") }, parentGrant) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "*.md", path: join(ws, "ops", "env") }, parentGrant) ?? "", /excluded by the source/);
    assert.equal(decide("Read", { file_path: join(ws, "ops", "notes", "n.md") }, parentGrant), null);
    const reversed = policyOf(dirRoot(join(ws, "ops")), dirRoot(ws, ["/ops/env/**"]));
    assert.match(decide("Read", { file_path: join(ws, "ops", "env", "a.md") }, reversed) ?? "", /excluded by the source/);
  });

  it("lets a source rooted at or below the excluded folder grant what is inside its own root", () => {
    const atFolder = policyOf(dirRoot(ws, ["/ops/env/**"]), dirRoot(join(ws, "ops", "env")));
    assert.equal(decide("Read", { file_path: join(ws, "ops", "env", "a.md") }, atFolder), null);
    assert.equal(decide("Read", { file_path: join(ws, "ops", "env", "deep", "b.md") }, atFolder), null);
    assert.equal(decide("Grep", { pattern: "x", path: join(ws, "ops") }, atFolder), null);
    const below = policyOf(dirRoot(ws, ["/ops/env/**"]), dirRoot(join(ws, "ops", "env", "deep")));
    assert.equal(decide("Read", { file_path: join(ws, "ops", "env", "deep", "b.md") }, below), null);
    assert.match(decide("Read", { file_path: join(ws, "ops", "env", "a.md") }, below) ?? "", /excluded by the source/);
    assert.match(decide("Grep", { pattern: "x", path: join(ws, "ops") }, below) ?? "", SEARCH_COVERS);
  });

  it("lets a nested source grant a folder the enclosing source excludes (the reproduced finance case)", () => {
    assert.equal(decide("Read", { file_path: join(finance, "report.md") }, nestedSources), null);
    assert.equal(decide("Read", { file_path: join(finance, "2026", "q.md") }, nestedSources), null);
    assert.equal(decide("LS", { path: finance }, nestedSources), null);
    assert.equal(decide("Glob", { pattern: "2026/*.md", path: finance }, nestedSources), null);
    assert.equal(decide("Glob", { pattern: "*.md", path: finance }, nestedSources), null);
    assert.equal(decide("Grep", { pattern: "x", path: finance }, policyOf(dirRoot(ws, ["/ops/financas/**"]), dirRoot(finance))), null);
  });

  it("keeps the excludes of the nested source for its own folder", () => {
    assert.match(decide("Read", { file_path: join(finance, "private", "p.md") }, nestedSources) ?? "", /excluded by the source/);
    assert.match(decide("Grep", { pattern: "x", path: finance }, policyOf(dirRoot(finance, ["/private/**"]))) ?? "", SEARCH_COVERS);
  });

  it("keeps the enclosing exclusion for paths no other source grants", () => {
    const onlyWorkspace = policyOf(dirRoot(ws, ["/ops/financas/**"]));
    assert.match(decide("Read", { file_path: join(finance, "report.md") }, onlyWorkspace) ?? "", /excluded by the source/);
    assert.match(decide("Glob", { pattern: "*.md", path: finance }, onlyWorkspace) ?? "", /excluded by the source/);
  });

  it("gives the same answer whichever source is declared first", () => {
    const reversed = policyOf(dirRoot(finance, ["/private/**"]), dirRoot(ws, ["/ops/financas/**"]));
    assert.equal(decide("Read", { file_path: join(finance, "report.md") }, reversed), null);
    assert.match(decide("Read", { file_path: join(finance, "private", "p.md") }, reversed) ?? "", /excluded by the source/);
    const open = policyOf(dirRoot(ws), dirRoot(finance, ["/private/**"]));
    assert.match(decide("Read", { file_path: join(finance, "private", "p.md") }, open) ?? "", /excluded by the source/);
    assert.equal(decide("Read", { file_path: join(finance, "report.md") }, open), null);
  });

  it("denies a path excluded by one source when the other source does not grant it", () => {
    const split = policyOf(dirRoot(ws, ["/ops/**"]), dirRoot(sibling));
    assert.match(decide("Read", { file_path: join(ws, "ops", "notes", "n.md") }, split) ?? "", /excluded by the source/);
    assert.equal(decide("Read", { file_path: join(sibling, "ok.md") }, split), null);
    assert.match(decide("Read", { file_path: join(tmp, "elsewhere.md") }, split) ?? "", /outside the sources of this run/);
  });

  it("denies a path that two overlapping sources both exclude and allows it when only one does", () => {
    const both = policyOf(dirRoot(ws, ["/ops/notes/**"]), dirRoot(join(ws, "ops"), ["/notes/**"]));
    assert.match(decide("Read", { file_path: join(ws, "ops", "notes", "n.md") }, both) ?? "", /excluded by the source/);
    const oneSided = policyOf(dirRoot(ws, ["/ops/notes/**"]), dirRoot(join(ws, "ops"), ["/other/**"]));
    assert.match(decide("Read", { file_path: join(ws, "ops", "notes", "n.md") }, oneSided) ?? "", /excluded by the source/);
    const lower = policyOf(dirRoot(ws, ["/ops/notes/**"]), dirRoot(join(ws, "ops", "notes"), ["/other/**"]));
    assert.equal(decide("Read", { file_path: join(ws, "ops", "notes", "n.md") }, lower), null);
  });

  it("lets a search from the enclosing folder cover a folder only another source grants", () => {
    assert.equal(decide("Grep", { pattern: "x", path: ws }, policyOf(dirRoot(ws, ["/ops/financas/**"]), dirRoot(finance))), null);
    assert.equal(decide("Glob", { pattern: "**/*.md" }, policyOf(dirRoot(ws, ["/ops/financas/**"]), dirRoot(finance))), null);
  });

  it("still blocks a search whose excluded folder the other source grants only in part", () => {
    assert.match(decide("Grep", { pattern: "x", path: ws }, nestedSources) ?? "", SEARCH_COVERS);
    assert.match(decide("Glob", { pattern: "**/*.md" }, nestedSources) ?? "", GLOB_LISTS);
  });

  it("does not hand over wildcard excludes or folders no other source covers", () => {
    assert.match(decide("Grep", { pattern: "x", path: ws }, policyOf(dirRoot(ws, ["**/financas"]), dirRoot(finance))) ?? "", SEARCH_COVERS);
    assert.match(decide("Read", { file_path: join(finance, "report.md") }, policyOf(dirRoot(ws, ["**/financas/**"]), dirRoot(sibling))) ?? "", /excluded by the source/);
    assert.match(decide("Grep", { pattern: "x", path: ws }, policyOf(dirRoot(ws, ["/ops/financas/**"]), dirRoot(sibling))) ?? "", SEARCH_COVERS);
    assert.match(decide("Grep", { pattern: "x", path: ws }, policyOf(dirRoot(ws, ["/"]), dirRoot(sibling))) ?? "", SEARCH_COVERS);
  });

  it("keeps secrets and the hub data folder ahead of any grant", () => {
    const wide = policyOf(dirRoot(ws), dirRoot(finance), dirRoot(tmp));
    assert.match(decide("Read", { file_path: join(finance, ".env") }, wide) ?? "", /secret file/);
    assert.match(decide("Read", { file_path: join(data, "hub.db") }, wide) ?? "", /off limits|secret file/);
    assert.match(decide("Grep", { pattern: "x", path: tmp }, wide) ?? "", /would cover the hub data folder/);
  });

  it("keeps denying paths outside every source and unsupported forms", () => {
    assert.match(decide("Read", { file_path: join(sibling, "ok.md") }, nestedSources) ?? "", /outside the sources of this run/);
    assert.match(decide("Read", { file_path: "$HOME/x" }, nestedSources) ?? "", /unsupported path form/);
    assert.match(decide("Glob", { pattern: "../other/*.md" }, nestedSources) ?? "", /cannot leave the sources/);
  });
});
