import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";

const box = s2Sandbox("cch-ops-presets-", { HUB_DELEGATION: "1" });

type Presets = typeof import("../src/operations/presets.js");
let presets: Presets;
let hub: S2Hub;
let dbHandle: import("better-sqlite3").Database;
let work: string;

const BASE = "/delegation/operations";

const mcpPreset = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "example-analytics",
  name: "Example analytics",
  description: "Reads page views from an example analytics server.",
  kind: "mcp",
  mode: "collect",
  mcp: { serverName: "example-analytics", command: "npx", args: ["-y", "example-analytics-mcp"], collect: { everyHours: 12, lookbackDays: 30 }, agentAccess: "snapshots" },
  env: [
    { key: "EXAMPLE_API_TOKEN", description: "Read-only API token.", required: true, secret: true },
    { key: "EXAMPLE_SITE_ID", description: "Site identifier.", required: false, secret: false, example: "site-123" },
  ],
  steps: ["Create the token.", "Fill in the env file."],
  docsUrl: "https://example.test/docs/analytics",
  ...extra,
});

const folder = (name: string): string => {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const writePreset = (dir: string, name: string, value: unknown): string => {
  const file = join(dir, name);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
};

before(async () => {
  presets = await import("../src/operations/presets.js");
  dbHandle = (await import("../src/db.js")).db;
  hub = await s2StartHub(box);
  work = mkdtempSync(join(box.tmp, "work-"));
  const res = await hub.http("PUT", "/delegation/settings", { features: { operations: true } });
  assert.equal(res.status, 200, res.text);
});

after(async () => {
  await hub.close();
  if (dbHandle.open) dbHandle.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

describe("preset validation", () => {
  it("ships exactly the two generic presets and they pass the strict validator", () => {
    assert.deepEqual(presets.BUILT_IN_PRESETS.map((preset) => preset.id), ["folder", "custom-mcp"]);
    for (const preset of presets.BUILT_IN_PRESETS) assert.deepEqual(presets.parsePreset(JSON.parse(JSON.stringify(preset))), preset);
  });

  it("accepts a complete mcp preset and keeps every field", () => {
    const parsed = presets.parsePreset(mcpPreset());
    assert.equal(parsed.mcp?.collect?.everyHours, 12);
    assert.equal(parsed.env[1]?.example, "site-123");
    assert.equal(parsed.docsUrl, "https://example.test/docs/analytics");
    assert.deepEqual(parsed.steps, ["Create the token.", "Fill in the env file."]);
  });

  const rejected: [string, Record<string, unknown>, RegExp][] = [
    ["an unknown field", { extra: 1 }, /unknown field "extra"/],
    ["an id with uppercase letters", { id: "Example" }, /id must match/],
    ["a missing name", { name: "  " }, /name must be a non-empty string/],
    ["a name with a line break", { name: "a\nb" }, /single line/],
    ["a long description", { description: "x".repeat(501) }, /at most 500/],
    ["an unknown kind", { kind: "database" }, /kind must be one of/],
    ["an unknown mode", { mode: "stream" }, /mode must be one of/],
    ["an mcp preset without mcp", { mcp: undefined }, /mcp is required/],
    ["a path preset with an mcp block", { kind: "path", mode: "investigation" }, /mcp is only allowed/],
    ["collect mode on a path preset", { kind: "path", mcp: undefined, env: [] }, /mode can only be "collect"/],
    ["a bad server name", { mcp: { serverName: "Bad Name", command: "npx", args: [] } }, /serverName must match/],
    ["an empty command", { mcp: { serverName: "ok", command: "", args: [] } }, /command must be a non-empty string/],
    ["too many args", { mcp: { serverName: "ok", command: "npx", args: Array.from({ length: 51 }, () => "a") } }, /at most 50/],
    ["a credential flag in args", { mcp: { serverName: "ok", command: "npx", args: ["--token", "abcdefghijkl"] } }, /must not carry a credential/],
    ["a token in the command", { mcp: { serverName: "ok", command: "run ghp_abcdefghijklmnopqrstuvwxyz0123", args: [] } }, /must not carry a credential/],
    ["collect hours out of range", { mcp: { serverName: "ok", command: "npx", args: [], collect: { everyHours: 169, lookbackDays: 1 } } }, /everyHours must be an integer between 1 and 168/],
    ["lookback out of range", { mcp: { serverName: "ok", command: "npx", args: [], collect: { everyHours: 1, lookbackDays: 401 } } }, /lookbackDays must be an integer between 1 and 400/],
    ["an unknown collect field", { mcp: { serverName: "ok", command: "npx", args: [], collect: { everyHours: 1, lookbackDays: 1, extra: 1 } } }, /unknown field "extra"/],
    ["an unknown agent access", { mcp: { serverName: "ok", command: "npx", args: [], agentAccess: "all" } }, /agentAccess must be one of/],
    ["snapshots access in investigation mode", { mode: "investigation", mcp: { serverName: "ok", command: "npx", args: [], agentAccess: "snapshots" } }, /requires mode "collect"/],
    ["an env key with a dash", { env: [{ key: "BAD-KEY", description: "d", required: true, secret: false }] }, /key must match/],
    ["a secret-looking key not marked secret", { env: [{ key: "SERVICE_API_TOKEN", description: "d", required: true, secret: false }] }, /must be true because SERVICE_API_TOKEN looks like a secret/],
    ["a missing required flag", { env: [{ key: "SITE_ID", description: "d", secret: false }] }, /required must be a boolean/],
    ["an example on a secret key", { env: [{ key: "SERVICE_API_TOKEN", description: "d", required: true, secret: true, example: "abc" }] }, /must be omitted for a secret key/],
    ["an example that looks like a credential", { env: [{ key: "SITE_ID", description: "d", required: true, secret: false, example: "ghp_abcdefghijklmnopqrstuvwxyz0123" }] }, /must not look like a credential/],
    ["a duplicate env key", { env: [{ key: "SITE_ID", description: "d", required: true, secret: false }, { key: "SITE_ID", description: "d", required: true, secret: false }] }, /lists SITE_ID twice/],
    ["an env block on a folder preset", { kind: "path", mode: "investigation", mcp: undefined }, /env is only allowed/],
    ["too many steps", { steps: Array.from({ length: 21 }, () => "step") }, /at most 20/],
    ["a non-string step", { steps: [3] }, /steps\[0\] must be a non-empty string/],
    ["a docs url that is not http", { docsUrl: "ftp://example.test/x" }, /http or https URL/],
    ["a docs url with credentials", { docsUrl: "https://user:pass@example.test/x" }, /without credentials/],
    ["a docs url that is not a url", { docsUrl: "not a url" }, /valid http or https URL/],
  ];
  for (const [label, patch, pattern] of rejected) {
    it(`rejects ${label}`, () => {
      const value = { ...mcpPreset(), ...patch };
      for (const key of Object.keys(value)) if (value[key] === undefined) delete value[key];
      assert.throws(() => presets.parsePreset(value), pattern);
    });
  }

  it("rejects a value that is not an object", () => {
    assert.throws(() => presets.parsePreset([]), /preset must be an object/);
    assert.throws(() => presets.parsePreset(null), /preset must be an object/);
  });

  it("accepts a folder preset with no mcp and no env", () => {
    const parsed = presets.parsePreset({ id: "notes", name: "Notes", description: "A folder of notes.", kind: "path", mode: "investigation" });
    assert.deepEqual(parsed, { id: "notes", name: "Notes", description: "A folder of notes.", kind: "path", mode: "investigation", env: [], steps: [] });
  });
});

describe("loading preset folders", () => {
  it("returns only the built-ins when there are no folders", () => {
    assert.deepEqual(presets.loadPresets([]), { presets: [...presets.BUILT_IN_PRESETS], problems: [] });
  });

  it("loads every valid *.preset.json in order and ignores other files", () => {
    const dir = folder("valid");
    writePreset(dir, "b.preset.json", mcpPreset({ id: "second", name: "Second" }));
    writePreset(dir, "a.preset.json", mcpPreset({ id: "first", name: "First" }));
    writePreset(dir, "notes.txt", "not a preset");
    writePreset(dir, "c.json", mcpPreset({ id: "third" }));
    const catalog = presets.loadPresets([dir]);
    assert.deepEqual(catalog.presets.map((preset) => preset.id), ["folder", "custom-mcp", "first", "second"]);
    assert.deepEqual(catalog.problems, []);
  });

  it("reports invalid files without stopping the others", () => {
    const dir = folder("mixed");
    writePreset(dir, "good.preset.json", mcpPreset({ id: "good" }));
    const broken = writePreset(dir, "broken.preset.json", "{ not json");
    const unknown = writePreset(dir, "unknown.preset.json", mcpPreset({ id: "unknown-field", extra: true }));
    const oversize = writePreset(dir, "big.preset.json", mcpPreset({ id: "big", description: "x".repeat(presets.MAX_PRESET_BYTES) }));
    const clash = writePreset(dir, "clash.preset.json", mcpPreset({ id: "folder" }));
    mkdirSync(join(dir, "dir.preset.json"));
    const catalog = presets.loadPresets([dir]);
    assert.deepEqual(catalog.presets.map((preset) => preset.id), ["folder", "custom-mcp", "good"]);
    const byFile = new Map(catalog.problems.map((problem) => [problem.file, problem.reason]));
    assert.equal(byFile.get(broken), "file is not valid JSON");
    assert.match(byFile.get(unknown) ?? "", /unknown field "extra"/);
    assert.match(byFile.get(oversize) ?? "", /larger than 64 KB/);
    assert.match(byFile.get(clash) ?? "", /"folder" is already used by built-in/);
    assert.equal(byFile.get(join(dir, "dir.preset.json")), "file is not a regular file");
  });

  it("reports a duplicate id across files and a folder that cannot be read", () => {
    const one = folder("dup-one");
    const two = folder("dup-two");
    writePreset(one, "x.preset.json", mcpPreset({ id: "same" }));
    const second = writePreset(two, "x.preset.json", mcpPreset({ id: "same" }));
    const missing = join(work, "does-not-exist");
    const catalog = presets.loadPresets([one, two, missing]);
    assert.equal(catalog.presets.filter((preset) => preset.id === "same").length, 1);
    assert.deepEqual(catalog.problems.map((problem) => problem.file), [second, missing]);
    assert.match(catalog.problems[0]?.reason ?? "", /already used by/);
    assert.equal(catalog.problems[1]?.reason, "the preset folder cannot be read");
  });

  it(`stops at ${200} loaded presets and reports the rest`, () => {
    const dir = folder("many");
    for (let index = 0; index < presets.MAX_PRESETS + 3; index += 1) {
      writePreset(dir, `p${String(index).padStart(3, "0")}.preset.json`, { id: `p${index}`, name: `P ${index}`, description: "d", kind: "path", mode: "investigation" });
    }
    const catalog = presets.loadPresets([dir]);
    assert.equal(catalog.presets.length, presets.BUILT_IN_PRESETS.length + presets.MAX_PRESETS);
    assert.equal(catalog.problems.length, 3);
    assert.match(catalog.problems[0]?.reason ?? "", /more than 200 presets/);
  });

  it("never executes anything it loads", () => {
    const dir = folder("inert");
    const marker = join(work, "marker.txt");
    writePreset(dir, "run.preset.json", mcpPreset({ id: "inert", mcp: { serverName: "inert", command: process.execPath, args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran")`] } }));
    const catalog = presets.loadPresets([dir]);
    assert.ok(catalog.presets.some((preset) => preset.id === "inert"));
    assert.equal(existsSync(marker), false);
  });
});

describe("loading edge cases", () => {
  const canLink = (target: string, link: string, type: "file" | "dir"): boolean => {
    try {
      symlinkSync(target, link, type === "dir" ? "junction" : "file");
      return true;
    } catch {
      return false;
    }
  };

  it("reads a file that starts with a UTF-8 BOM", () => {
    const dir = folder("bom");
    writeFileSync(join(dir, "bom.preset.json"), `${String.fromCharCode(0xfeff)}${JSON.stringify(mcpPreset({ id: "with-bom" }))}`);
    const catalog = presets.loadPresets([dir]);
    assert.ok(catalog.presets.some((preset) => preset.id === "with-bom"));
    assert.deepEqual(catalog.problems, []);
  });

  it("skips symlinked files and folders without reading them or echoing their content", (t) => {
    const dir = folder("links");
    const outside = folder("links-outside");
    const secret = writePreset(outside, "target.preset.json", mcpPreset({ id: "linked", description: "TOP-SECRET-CONTENT", extra: 1 }));
    if (!canLink(secret, join(dir, "link.preset.json"), "file")) return t.skip("symlinks are not available here");
    const realDir = folder("links-real");
    writePreset(realDir, "inside.preset.json", mcpPreset({ id: "inside-link" }));
    const dirLink = join(work, "links-dir-link");
    assert.ok(canLink(realDir, dirLink, "dir"));
    const catalog = presets.loadPresets([dir, dirLink]);
    assert.equal(catalog.presets.some((preset) => preset.id === "linked" || preset.id === "inside-link"), false);
    assert.deepEqual(catalog.problems.map((problem) => problem.file), [join(dir, "link.preset.json"), dirLink]);
    assert.match(catalog.problems[0]?.reason ?? "", /symbolic link; links are not followed/);
    assert.match(catalog.problems[1]?.reason ?? "", /preset folder is a symbolic link/);
    assert.doesNotMatch(JSON.stringify(catalog.problems), /TOP-SECRET-CONTENT|unknown field/);
  });

  it("cuts long reasons", () => {
    const dir = folder("long-reason");
    writePreset(dir, "long.preset.json", { [`field-${"k".repeat(400)}`]: 1 });
    const reason = presets.loadPresets([dir]).problems[0]?.reason ?? "";
    assert.ok(reason.length <= 203, `${reason.length}`);
    assert.ok(reason.endsWith("..."));
  });

  it("examines at most 500 files per folder and reports at most 50 problems plus a count", () => {
    const dir = folder("flood");
    for (let index = 0; index < presets.MAX_FILES_PER_DIR + 5; index += 1) writePreset(dir, `f${String(index).padStart(4, "0")}.preset.json`, "{");
    const catalog = presets.loadPresets([dir]);
    assert.equal(catalog.problems.length, presets.MAX_PROBLEMS + 1);
    assert.match(catalog.problems[0]?.reason ?? "", /more than 500 preset files in this folder/);
    assert.deepEqual(catalog.problems.at(-1), { file: "", reason: `and ${1 + presets.MAX_FILES_PER_DIR - presets.MAX_PROBLEMS} more` });
    assert.equal(catalog.problems.some((problem) => problem.file.endsWith("f0504.preset.json")), false);
  });
});

describe("windows path forms", () => {
  const forms: [string, string][] = [
    ["a UNC path", String.raw`\\host\share\a.env`],
    ["a UNC path with forward slashes", "//host/share/a.env"],
    ["an extended-length path", String.raw`\\?\C:\work\a.env`],
    ["a device path", String.raw`\\.\C:\work\a.env`],
    ["an alternate data stream", String.raw`C:\work\a.env:x.env`],
    ["a colon after the drive position", String.raw`C:\work\sub:dir\a.env`],
    ["a colon in a posix path", "/work/a.env:stream"],
    ["a colon that is not a drive letter", String.raw`1:\work\a.env`],
  ];

  for (const [label, path] of forms) {
    it(`refuses ${label} for an env template`, () => {
      const preset = presets.parsePreset(mcpPreset());
      assert.throws(() => presets.writeEnvTemplate(preset, path), /path: /);
    });

    it(`refuses ${label} as a preset folder`, () => {
      assert.throws(() => presets.parsePresetDirs([path]), /presetDirs\[0\]: /);
    });
  }

  it("still accepts a plain drive path in the helper", () => {
    assert.equal(presets.windowsPathProblem(String.raw`C:\work\a.env`), null);
    assert.equal(presets.windowsPathProblem("/work/a.env"), null);
  });
});

describe("preset folders setting values", () => {
  it("normalizes and deduplicates absolute folders", () => {
    const dir = folder("settings-ok");
    assert.deepEqual(presets.parsePresetDirs([dir, dir, join(dir, ".", "")]), [dir]);
    assert.deepEqual(presets.parsePresetDirs([]), []);
  });

  it("rejects relative paths, non-strings, bad shapes and too many folders", () => {
    assert.throws(() => presets.parsePresetDirs("a"), /must be an array/);
    assert.throws(() => presets.parsePresetDirs(["relative/path"]), /presetDirs\[0\] must be an absolute path/);
    assert.throws(() => presets.parsePresetDirs([3]), /presetDirs\[0\] must be a non-empty path/);
    assert.throws(() => presets.parsePresetDirs([""]), /non-empty path/);
    assert.throws(() => presets.parsePresetDirs([`${work}\0x`]), /non-empty path/);
    assert.throws(() => presets.parsePresetDirs(Array.from({ length: 21 }, (_, index) => join(work, `d${index}`))), /at most 20 folders/);
  });
});

describe("env template", () => {
  const preset = (): ReturnType<Presets["parsePreset"]> => presets.parsePreset(mcpPreset());

  it("renders keys with descriptions and no values", () => {
    const text = presets.renderEnvTemplate(preset());
    assert.equal(
      text,
      [
        "# Example analytics - environment variables",
        "# Fill in the values yourself and keep this file private. CC Hub never writes values into it.",
        "",
        "# Read-only API token. (required, secret)",
        "EXAMPLE_API_TOKEN=",
        "",
        "# Site identifier. (optional)",
        "# example: site-123",
        "EXAMPLE_SITE_ID=",
        "",
      ].join("\n"),
    );
  });

  it("writes the file once, returns the path and never writes a value", () => {
    const target = join(folder("env-ok"), "analytics.env");
    assert.equal(presets.writeEnvTemplate(preset(), target), target);
    const written = readFileSync(target, "utf8");
    assert.equal(written, presets.renderEnvTemplate(preset()));
    for (const line of written.split("\n").filter((entry) => !entry.startsWith("#") && entry.trim() !== "")) assert.match(line, /^[A-Z_]+=$/);
    assert.equal(presets.ENV_TEMPLATE_NAME_RE.test(".env"), true);
    assert.equal(presets.ENV_TEMPLATE_NAME_RE.test("environment.txt"), false);
  });

  it("accepts only .env or <name>.env as the file name", () => {
    for (const name of [".env", "x.env", "my.source.env", "X.ENV"]) assert.equal(presets.ENV_TEMPLATE_NAME_RE.test(name), true, name);
    for (const name of ["env.bat", "x.env.cmd", "x.env.ps1", ".env.local", "prod.env.example", "env", "x.env ", "x.env.", "a:b.env", "a*b.env", "", `a${String.fromCharCode(1)}.env`]) {
      assert.equal(presets.ENV_TEMPLATE_NAME_RE.test(name), false, name);
    }
    const dir = folder("env-executable");
    for (const name of ["env.bat", "x.env.cmd", "x.env.ps1", ".env.local"]) {
      assert.throws(() => presets.writeEnvTemplate(preset(), join(dir, name)), /exactly \.env or <name>\.env/, name);
      assert.equal(existsSync(join(dir, name)), false, name);
    }
  });

  it("writes only comment lines and KEY= lines with empty values, whatever the preset text holds", () => {
    const hostile = {
      ...preset(),
      name: "Hostile\r\nEVIL=1",
      env: [
        { key: "SITE_ID", description: `line one\r\nINJECTED=yes${String.fromCharCode(0x2028)}MORE=1\u0007${"x".repeat(400)}`, required: true, secret: false, example: "value\nEXTRA=2" },
        { key: "API_TOKEN", description: "token", required: true, secret: true },
      ],
    };
    const text = presets.renderEnvTemplate(hostile);
    for (const line of text.split("\n")) assert.match(line, /^(# .*|[A-Z_]+=|)$/, line);
    assert.equal(text.split("\n").filter((line) => !line.startsWith("#") && line !== "").join(","), "SITE_ID=,API_TOKEN=");
    assert.ok(text.split("\n").every((line) => line.length <= 260));
    assert.match(text, /# example: value EXTRA=2$/m);
    assert.equal(text.includes(String.fromCharCode(0x2028)) || text.includes(String.fromCharCode(7)) || text.includes(String.fromCharCode(13)), false);
    assert.equal(text.includes("site-123"), false);
  });

  it("never overwrites an existing file, even through a link", () => {
    const dir = folder("env-existing");
    const target = join(dir, "keep.env");
    writeFileSync(target, "SECRET=value\n");
    assert.throws(() => presets.writeEnvTemplate(preset(), target), /already exists; the Hub never overwrites/);
    assert.equal(readFileSync(target, "utf8"), "SECRET=value\n");
    const link = join(dir, "link.env");
    try {
      symlinkSync(target, link);
    } catch {
      return;
    }
    assert.throws(() => presets.writeEnvTemplate(preset(), link), /already exists/);
    assert.equal(readFileSync(target, "utf8"), "SECRET=value\n");
  });

  it("refuses relative paths, parent segments, missing folders, non-env names and empty presets", () => {
    const dir = folder("env-refused");
    assert.throws(() => presets.writeEnvTemplate(preset(), "relative.env"), /path must be absolute/);
    assert.throws(() => presets.writeEnvTemplate(preset(), `${dir}/../escape.env`), /cannot contain "\.\."/);
    assert.throws(() => presets.writeEnvTemplate(preset(), join(dir, "missing", "a.env")), /folder of the path does not exist/);
    assert.throws(() => presets.writeEnvTemplate(preset(), join(dir, "notes.txt")), /must name an env file/);
    assert.throws(() => presets.writeEnvTemplate(preset(), 42), /non-empty absolute file path/);
    assert.throws(() => presets.writeEnvTemplate(preset(), `${dir}/a\0.env`), /non-empty absolute file path/);
    assert.throws(() => presets.writeEnvTemplate(presets.BUILT_IN_PRESETS[0] as ReturnType<Presets["parsePreset"]>, join(dir, "x.env")), /has no environment variables/);
    assert.equal(existsSync(join(dir, "escape.env")), false);
    assert.equal(existsSync(join(dir, "x.env")), false);
  });
});

describe("preset routes", () => {
  it("lists the built-ins with no problems before any folder is set", async () => {
    const res = await hub.http("GET", `${BASE}/presets`);
    assert.equal(res.status, 200, res.text);
    const body = res.json as { presets: { id: string }[]; problems: unknown[] };
    assert.deepEqual(body.presets.map((preset) => preset.id), ["folder", "custom-mcp"]);
    assert.deepEqual(body.problems, []);
    const settings = await hub.http("GET", `${BASE}/settings`);
    assert.deepEqual((settings.json as { presetDirs: string[] }).presetDirs, []);
  });

  it("stores presetDirs through the settings route and serves their presets", async () => {
    const dir = folder("route-dir");
    writePreset(dir, "ok.preset.json", mcpPreset({ id: "from-folder" }));
    writePreset(dir, "bad.preset.json", "nope");
    const put = await hub.http("PUT", `${BASE}/settings`, { presetDirs: [dir] });
    assert.equal(put.status, 200, put.text);
    const view = put.json as { presetDirs: string[]; paused: boolean; limits: unknown };
    assert.deepEqual(view.presetDirs, [dir]);
    assert.equal(view.paused, false);
    assert.ok(view.limits);
    const get = await hub.http("GET", `${BASE}/settings`);
    assert.deepEqual((get.json as { presetDirs: string[] }).presetDirs, [dir]);
    const list = await hub.http("GET", `${BASE}/presets`);
    const body = list.json as { presets: { id: string }[]; problems: { file: string }[] };
    assert.ok(body.presets.some((preset) => preset.id === "from-folder"));
    assert.deepEqual(body.problems.map((problem) => problem.file), [join(dir, "bad.preset.json")]);
  });

  it("keeps the other settings working and leaves presetDirs alone when they are not sent", async () => {
    const dir = (await hub.http("GET", `${BASE}/settings`)).json as { presetDirs: string[] };
    const res = await hub.http("PUT", `${BASE}/settings`, { paused: true });
    assert.equal(res.status, 200, res.text);
    assert.equal((res.json as { paused: boolean }).paused, true);
    assert.deepEqual((res.json as { presetDirs: string[] }).presetDirs, dir.presetDirs);
    await hub.http("PUT", `${BASE}/settings`, { paused: false });
  });

  it("refuses invalid presetDirs and does not store them", async () => {
    const before = ((await hub.http("GET", `${BASE}/settings`)).json as { presetDirs: string[] }).presetDirs;
    const relative = await hub.http("PUT", `${BASE}/settings`, { presetDirs: ["relative"] });
    assert.equal(relative.status, 400);
    assert.match((relative.json as { error: string }).error, /absolute path/);
    const after = ((await hub.http("GET", `${BASE}/settings`)).json as { presetDirs: string[] }).presetDirs;
    assert.deepEqual(after, before);
  });

  it("refuses Windows network, device and stream paths in presetDirs through the settings route", async () => {
    const before = ((await hub.http("GET", `${BASE}/settings`)).json as { presetDirs: string[] }).presetDirs;
    for (const bad of ["//host/share/presets", "C:/work/a.env:stream"]) {
      const res = await hub.http("PUT", `${BASE}/settings`, { presetDirs: [bad] });
      assert.equal(res.status, 400, bad);
      assert.match((res.json as { error: string }).error, /^presetDirs\[0\]: /);
    }
    const after = ((await hub.http("GET", `${BASE}/settings`)).json as { presetDirs: string[] }).presetDirs;
    assert.deepEqual(after, before);
  });

  it("does not store presetDirs when the rest of the settings request is refused", async () => {
    const before = ((await hub.http("GET", `${BASE}/settings`)).json as { presetDirs: string[] }).presetDirs;
    const res = await hub.http("PUT", `${BASE}/settings`, { presetDirs: [folder("never-stored")], paused: "yes" });
    assert.equal(res.status, 400);
    const after = ((await hub.http("GET", `${BASE}/settings`)).json as { presetDirs: string[] }).presetDirs;
    assert.deepEqual(after, before);
  });

  it("clears the folders with an empty list", async () => {
    const res = await hub.http("PUT", `${BASE}/settings`, { presetDirs: [] });
    assert.deepEqual((res.json as { presetDirs: string[] }).presetDirs, []);
  });

  it("falls back to no folders when the stored value is damaged", async () => {
    const { setSetting } = await import("../src/delegation-store.js");
    const { getPresetDirs } = await import("../src/operations/preset-routes.js");
    setSetting("operations.presetDirs", "{broken");
    assert.deepEqual(getPresetDirs(), []);
    setSetting("operations.presetDirs", JSON.stringify({ not: "a list" }));
    assert.deepEqual(getPresetDirs(), []);
    setSetting("operations.presetDirs", JSON.stringify([]));
  });

  it("creates an env template through the route and refuses to overwrite it", async () => {
    const dir = folder("route-env");
    const dirsPut = await hub.http("PUT", `${BASE}/settings`, { presetDirs: [folder("route-env-presets")] });
    assert.equal(dirsPut.status, 200);
    writePreset(join(work, "route-env-presets"), "p.preset.json", mcpPreset({ id: "route-preset" }));
    const target = join(dir, "x.env");
    const created = await hub.http("POST", `${BASE}/presets/route-preset/env-template`, { path: target });
    assert.equal(created.status, 200, created.text);
    assert.deepEqual(created.json, { path: target });
    assert.match(readFileSync(target, "utf8"), /^EXAMPLE_API_TOKEN=$/m);
    const again = await hub.http("POST", `${BASE}/presets/route-preset/env-template`, { path: target });
    assert.equal(again.status, 400);
    assert.match((again.json as { error: string }).error, /already exists/);
  });

  it("answers 404 for an unknown preset and 400 for a bad path or body", async () => {
    const missing = await hub.http("POST", `${BASE}/presets/nope/env-template`, { path: join(work, "a.env") });
    assert.equal(missing.status, 404);
    const relative = await hub.http("POST", `${BASE}/presets/custom-mcp/env-template`, { path: "a.env" });
    assert.equal(relative.status, 400);
    const noBody = await hub.http("POST", `${BASE}/presets/custom-mcp/env-template`, {});
    assert.equal(noBody.status, 400);
    const notObject = await hub.http("POST", `${BASE}/presets/custom-mcp/env-template`, "[]");
    assert.equal(notObject.status, 400);
  });

  it("answers 404 on the preset routes while the plugin is off", async () => {
    await hub.http("PUT", "/delegation/settings", { features: { operations: false } });
    for (const [method, path] of [["GET", "/presets"], ["POST", "/presets/folder/env-template"], ["GET", "/setup-guide"]] as const) {
      const res = await hub.http(method, `${BASE}${path}`, method === "GET" ? undefined : {});
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.match((res.json as { error: string }).error, /operations plugin is off/);
    }
    await hub.http("PUT", "/delegation/settings", { features: { operations: true } });
  });
});
