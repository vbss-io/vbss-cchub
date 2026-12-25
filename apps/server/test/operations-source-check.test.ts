import assert from "node:assert/strict";
import { accessSync, mkdirSync, opendirSync, rmSync, statSync, utimesSync, writeFileSync, type Dir, type Dirent, type Stats } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { fixtures } from "./helpers.js";
import { s1Listen, s1Request, s1Sandbox, type S1Listening } from "./helpers/s1-env.js";
import type { PathFs } from "../src/operations/source-check.js";
import type { SourceCheck, SourceConfig, SourceMode, SourceRecord, SourceState } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-check-", { HUB_DELEGATION: "1" });

const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const SECRET = "s3cr3t-token-value-4242";
const MCP_JSON_SECRET = "workspace-mcp-secret-9911";

type Store = typeof import("../src/operations/store.js");
type Check = typeof import("../src/operations/source-check.js");
type Validation = typeof import("../src/operations/validation.js");

let store: Store;
let check: Check;
let validation: Validation;
let dbHandle: import("better-sqlite3").Database;
let web: S1Listening;
const events: { event: string; data: unknown }[] = [];

before(async () => {
  store = await import("../src/operations/store.js");
  check = await import("../src/operations/source-check.js");
  validation = await import("../src/operations/validation.js");
  dbHandle = (await import("../src/db.js")).db;
  const { updateSettings } = await import("../src/delegation-store.js");
  const { onBroadcast } = await import("../src/sse.js");
  const { sourceTestRouter } = await import("../src/operations/source-routes.js");
  updateSettings({ workspacesRoot: box.root });
  onBroadcast((event, data) => events.push({ event, data }));
  const app = express();
  app.use(express.json());
  app.use("/delegation/operations", sourceTestRouter());
  web = await s1Listen(app);
});

after(async () => {
  await web.close();
  dbHandle.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  dbHandle.exec(`DELETE FROM ops_sources;`);
  events.length = 0;
});

const mcpConfig = (env: Record<string, string> = {}, extra: { envFile?: string | null; script?: string } = {}): SourceConfig => ({
  kind: "mcp",
  serverName: "demo-store",
  command: process.execPath,
  args: [extra.script ?? SYNTH],
  env,
  envFile: extra.envFile ?? null,
});

const make = (config: SourceConfig, mode: SourceMode = "investigation"): SourceRecord =>
  store.createSource(validation.parseSourceInput({ name: "Demo source", config, mode, projects: [] }));

const run = async (config: SourceConfig, mode: SourceMode = "investigation", timeoutMs = 8000): Promise<{ state: SourceState; check: SourceCheck; source: SourceRecord }> =>
  check.checkSource(make(config, mode), { timeoutMs });

const rowText = (id: string): string => JSON.stringify(dbHandle.prepare(`SELECT * FROM ops_sources WHERE id = ?`).get(id));

const scriptFor = (name: string, tools: string[]): string => {
  const file = join(box.tmp, `${name}.mjs`);
  const list = JSON.stringify(tools.map((tool) => ({ name: tool })));
  writeFileSync(
    file,
    `import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: "2024-11-05" } : { tools: ${list} };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`,
  );
  return file;
};

describe("mcp sources", () => {
  it("is ready when the server answers and health is ok", async () => {
    const result = await run(mcpConfig());
    assert.equal(result.state, "ready");
    assert.equal(result.check.ok, true);
    assert.deepEqual(result.check.tools, ["source_health", "source_snapshot", "list_items"]);
    assert.equal(result.check.health?.ok, true);
    assert.equal(result.check.health?.credential.state, "valid");
    assert.match(result.check.summary, /Connected, 3 tools, health ok, latest data 2026-03-01/);
    assert.deepEqual(result.check.problems, []);
    assert.equal(result.source.state, "ready");
    assert.equal(result.source.lastCheckAt, result.check.checkedAt);
    assert.deepEqual(store.getSource(result.source.id)?.lastCheck, result.check);
  });

  it("is ready in collect mode when both contract tools exist", async () => {
    const result = await run(mcpConfig(), "collect");
    assert.equal(result.state, "ready");
  });

  it("marks an expired credential", async () => {
    const result = await run(mcpConfig({ SYNTH_HEALTH: "expired" }));
    assert.equal(result.state, "credential-expired");
    assert.equal(result.check.ok, false);
    assert.equal(result.check.health?.credential.state, "expired");
    assert.deepEqual(result.check.problems, ["credential expired"]);
  });

  it("degrades when the source reports a failure", async () => {
    const result = await run(mcpConfig({ SYNTH_HEALTH: "fail" }));
    assert.equal(result.state, "degraded");
    assert.equal(result.check.ok, false);
    assert.deepEqual(result.check.problems, ["demo-store api unreachable"]);
    assert.equal(result.check.health?.ok, false);
  });

  it("degrades with a generic problem when health is not ok and lists none", async () => {
    const script = join(box.tmp, "silent-fail.mjs");
    writeFileSync(
      script,
      `import { createInterface } from "node:readline";
const health = { contractVersion: 1, ok: false, checkedAt: "2026-03-02T10:00:00Z", credential: { state: "valid", expiresAt: null }, coverage: { from: null, to: null }, latestDataAt: null, details: {}, problems: [] };
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: "2024-11-05" } : method === "tools/list" ? { tools: [{ name: "source_health" }] } : { content: [{ type: "text", text: JSON.stringify(health) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`,
    );
    const result = await run(mcpConfig({}, { script }));
    assert.equal(result.state, "degraded");
    assert.deepEqual(result.check.problems, ["the source reported itself as not ok"]);
  });

  it("degrades when ok health still lists problems, and notes an expiring credential", async () => {
    const script = join(box.tmp, "expiring.mjs");
    writeFileSync(
      script,
      `import { createInterface } from "node:readline";
const base = { contractVersion: 1, ok: true, checkedAt: "2026-03-02T10:00:00Z", credential: { state: "expiring", expiresAt: "2026-04-01" }, coverage: { from: null, to: null }, latestDataAt: null, details: {}, problems: [] };
const health = process.env.EXPIRING_PROBLEM ? { ...base, problems: ["late data"] } : base;
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: "2024-11-05" } : method === "tools/list" ? { tools: [{ name: "source_health" }] } : { content: [{ type: "text", text: JSON.stringify(health) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`,
    );
    const ready = await run(mcpConfig({}, { script }));
    assert.equal(ready.state, "ready");
    assert.match(ready.check.summary, /credential expiring/);
    assert.doesNotMatch(ready.check.summary, /latest data/);
    const degraded = await run(mcpConfig({ EXPIRING_PROBLEM: "1" }, { script }));
    assert.equal(degraded.state, "degraded");
    assert.deepEqual(degraded.check.problems, ["late data"]);
  });

  it("degrades when health is not valid JSON", async () => {
    const result = await run(mcpConfig({ SYNTH_HEALTH: "garbage" }));
    assert.equal(result.state, "degraded");
    assert.equal(result.check.health, null);
    assert.deepEqual(result.check.tools, ["source_health", "source_snapshot", "list_items"]);
    assert.match(result.check.problems.join("|"), /did not return JSON/);
  });

  it("degrades when health breaks the contract", async () => {
    const script = join(box.tmp, "bad-contract.mjs");
    writeFileSync(
      script,
      `import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: "2024-11-05" } : method === "tools/list" ? { tools: [{ name: "source_health" }] } : { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`,
    );
    const result = await run(mcpConfig({}, { script }));
    assert.equal(result.state, "degraded");
    assert.match(result.check.problems.join("|"), /source contract/);
  });

  it("degrades when the health call itself dies", async () => {
    const result = await run(mcpConfig({ SYNTH_CRASH: "call" }));
    assert.equal(result.state, "degraded");
    assert.match(result.check.summary, /health check failed/);
    assert.match(result.check.problems.join("|"), /exited \(code 3\)/);
    assert.deepEqual(result.check.tools, ["source_health", "source_snapshot", "list_items"]);
  });

  it("degrades on a slow server", async () => {
    const started = Date.now();
    const result = await check.checkSource(make(mcpConfig({ SYNTH_SLOW_MS: "120000" })), { timeoutMs: 3000 });
    assert.equal(result.state, "degraded");
    assert.match(result.check.summary, /MCP server failed/);
    assert.match(result.check.problems.join("|"), /timed out after 3000 ms/);
    assert.ok(Date.now() - started < 60_000);
  });

  it("gives the source_health call its own, longer timeout", async () => {
    assert.equal(check.CHECK_REQUEST_TIMEOUT_MS, 20_000);
    assert.equal(check.CHECK_HEALTH_TIMEOUT_MS, 90_000);
    const result = await check.checkSource(make(mcpConfig({ SYNTH_HEALTH_SLOW_MS: "4000" })), { timeoutMs: 3000, healthTimeoutMs: 20_000 });
    assert.equal(result.state, "ready");
    assert.match(result.check.summary, /health ok/);
    const slow = await check.checkSource(make(mcpConfig({ SYNTH_HEALTH_SLOW_MS: "120000" })), { timeoutMs: 8000, healthTimeoutMs: 400 });
    assert.equal(slow.state, "degraded");
    assert.match(slow.check.problems.join("|"), /timed out after 400 ms/);
  });

  it("degrades with a readable summary when the server crashes on initialize", async () => {
    const result = await run(mcpConfig({ SYNTH_CRASH: "1" }));
    assert.equal(result.state, "degraded");
    assert.match(result.check.summary, /did not initialize/);
    assert.match(result.check.summary, /exited \(code 3\)/);
  });

  it("is not-configured when the command cannot be started", async () => {
    const result = await run({ ...(mcpConfig() as Extract<SourceConfig, { kind: "mcp" }>), command: join(box.tmp, "missing-binary") });
    assert.equal(result.state, "not-configured");
    assert.match(result.check.summary, /Cannot start the MCP server/);
    assert.equal(result.check.ok, false);
  });

  it("is not-configured when the envFile cannot be read", async () => {
    const result = await run(mcpConfig({}, { envFile: join(box.tmp, "absent.env") }));
    assert.equal(result.state, "not-configured");
    assert.match(result.check.problems.join("|"), /envFile is not readable/);
  });

  it("is ready without health when the server has no source_health tool", async () => {
    const result = await run(mcpConfig({}, { script: scriptFor("plain", ["list_items"]) }));
    assert.equal(result.state, "ready");
    assert.equal(result.check.health, null);
    assert.deepEqual(result.check.tools, ["list_items"]);
    assert.match(result.check.summary, /no source_health tool/);
  });

  it("marks the connection as checked only when source_health answered", async () => {
    const answered = await run(mcpConfig());
    assert.equal(answered.check.connectionChecked, true);
    assert.equal(store.getSource(answered.source.id)?.lastCheck?.connectionChecked, true);
    const unhealthy = await run(mcpConfig({ SYNTH_HEALTH: "fail" }));
    assert.equal(unhealthy.check.connectionChecked, true);
    const expired = await run(mcpConfig({ SYNTH_HEALTH: "expired" }));
    assert.equal(expired.check.connectionChecked, true);
    const noHealth = await run(mcpConfig({}, { script: scriptFor("plain-conn", ["list_items"]) }));
    assert.equal(noHealth.state, "ready");
    assert.equal(noHealth.check.connectionChecked, false);
    const garbage = await run(mcpConfig({ SYNTH_HEALTH: "garbage" }));
    assert.equal(garbage.state, "degraded");
    assert.equal(garbage.check.connectionChecked, false);
    const collectPlain = await run(mcpConfig({}, { script: scriptFor("collect-conn", ["list_items"]) }), "collect");
    assert.equal(collectPlain.check.connectionChecked, false);
    const crashed = await run(mcpConfig({ SYNTH_CRASH: "1" }));
    assert.equal(crashed.check.connectionChecked, false);
    const unspawnable = await run({ ...(mcpConfig() as Extract<SourceConfig, { kind: "mcp" }>), command: join(box.tmp, "missing-binary") });
    assert.equal(unspawnable.check.connectionChecked, false);
    const midCall = await run(mcpConfig({ SYNTH_CRASH: "call" }));
    assert.equal(midCall.check.connectionChecked, false);
  });

  it("degrades collect mode without the contract tools", async () => {
    const plain = await run(mcpConfig({}, { script: scriptFor("collect-plain", ["list_items"]) }), "collect");
    assert.equal(plain.state, "degraded");
    assert.deepEqual(plain.check.problems, ["collect mode needs source_health and source_snapshot"]);
    const partial = await run(mcpConfig({}, { script: scriptFor("collect-partial", ["source_health"]) }), "collect");
    assert.equal(partial.state, "degraded");
    assert.deepEqual(partial.check.problems, ["collect mode needs source_health and source_snapshot"]);
    assert.deepEqual(partial.check.tools, ["source_health"]);
  });

  it("never lets an envFile secret reach the check, the summary, the problems or the database", async () => {
    const envFile = join(box.tmp, "secret.env");
    writeFileSync(envFile, `DEMO_API_KEY="${SECRET}"\n`);
    const config = mcpConfig({ SYNTH_LEAK: "DEMO_API_KEY", SYNTH_HEALTH: "fail" }, { envFile });

    const leaky = await run(config);
    assert.equal(leaky.state, "degraded");
    assert.match(leaky.check.problems.join("|"), /debug \[redacted\]/);
    const crashed = await run(mcpConfig({ SYNTH_LEAK: "DEMO_API_KEY", SYNTH_CRASH: "1" }, { envFile }));
    assert.match(crashed.check.summary, /\[redacted\]/);
    const broken = await run(mcpConfig({ SYNTH_LEAK: "DEMO_API_KEY", SYNTH_CRASH: "call" }, { envFile }));
    assert.match(broken.check.problems.join("|"), /\[redacted\]/);

    for (const result of [leaky, crashed, broken]) {
      assert.equal(JSON.stringify(result.check).includes(SECRET), false);
      assert.equal(JSON.stringify(result.source).includes(SECRET), false);
      assert.equal(rowText(result.source.id).includes(SECRET), false);
    }
  });

  it("walks arrays, objects and scalars when redacting health details", async () => {
    const envFile = join(box.tmp, "secret-details.env");
    writeFileSync(envFile, `DEMO_API_KEY=${SECRET}\n`);
    const script = join(box.tmp, "leaky-details.mjs");
    writeFileSync(
      script,
      `import { createInterface } from "node:readline";
const health = { contractVersion: 1, ok: true, checkedAt: "2026-03-02T10:00:00Z", credential: { state: "valid", expiresAt: null }, coverage: { from: null, to: null }, latestDataAt: null, details: { echo: process.env.DEMO_API_KEY, count: 3, live: true, none: null }, problems: [] };
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: "2024-11-05" } : method === "tools/list" ? { tools: [{ name: "source_health" }] } : { content: [{ type: "text", text: JSON.stringify(health) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`,
    );
    const result = await run(mcpConfig({}, { script, envFile }));
    assert.equal(result.state, "ready");
    assert.deepEqual(result.check.health?.details, { echo: "[redacted]", count: 3, live: true, none: null });
    assert.equal(rowText(result.source.id).includes(SECRET), false);
  });

  it("redacts secrets used as object keys in health details and drops colliding keys", async () => {
    const envFile = join(box.tmp, "secret-keys.env");
    writeFileSync(envFile, `DEMO_API_KEY=${SECRET}\n`);
    const script = join(box.tmp, "leaky-keys.mjs");
    writeFileSync(
      script,
      `import { createInterface } from "node:readline";
const secret = process.env.DEMO_API_KEY;
const details = { [secret]: true, "[redacted]": "collides", [secret + "-tail"]: 1 };
const health = { contractVersion: 1, ok: true, checkedAt: "2026-03-02T10:00:00Z", credential: { state: "valid", expiresAt: null }, coverage: { from: null, to: null }, latestDataAt: null, details, problems: [] };
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: "2024-11-05" } : method === "tools/list" ? { tools: [{ name: "source_health" }] } : { content: [{ type: "text", text: JSON.stringify(health) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`,
    );
    const result = await run(mcpConfig({}, { script, envFile }));
    assert.equal(result.state, "ready");
    assert.deepEqual(result.check.health?.details, { "[redacted]": true, "[redacted]-tail": 1 });
    assert.equal(JSON.stringify(result.check).includes(SECRET), false);
    assert.equal(rowText(result.source.id).includes(SECRET), false);
  });

  it("is not-configured, naming only the key, when an envFile value contains NUL", async () => {
    const envFile = join(box.tmp, "nul.env");
    writeFileSync(envFile, Buffer.from("DEMO_API_KEY=nul-part-one\u0000nul-part-two\n", "utf8"));
    const result = await run(mcpConfig({}, { envFile }));
    assert.equal(result.state, "not-configured");
    assert.match(result.check.problems.join("|"), /DEMO_API_KEY/);
    for (const text of [JSON.stringify(result.check), JSON.stringify(result.source), rowText(result.source.id)]) {
      assert.equal(text.includes("nul-part-one"), false);
      assert.equal(text.includes("nul-part-two"), false);
    }
  });
});

describe("path sources", () => {
  it("waits for a missing path", async () => {
    const result = await run({ kind: "path", path: join(box.tmp, "not-there") });
    assert.equal(result.state, "waiting-file");
    assert.equal(result.check.ok, false);
    assert.match(result.check.summary, /Waiting for the path to appear/);
  });

  it("summarises a single file", async () => {
    const file = join(box.tmp, "export.csv");
    writeFileSync(file, "a,b\n1,2\n");
    const stamp = new Date("2026-02-03T04:05:06.000Z");
    utimesSync(file, stamp, stamp);
    const result = await run({ kind: "path", path: file });
    assert.equal(result.state, "ready");
    assert.equal(result.check.summary, "1 file, 8 B, latest change 2026-02-03T04:05:06.000Z");
  });

  it("summarises a folder without recursing", async () => {
    const dir = join(box.tmp, "drop-folder");
    mkdirSync(join(dir, "nested"), { recursive: true });
    writeFileSync(join(dir, "nested", "deep.txt"), "ignored");
    writeFileSync(join(dir, "one.txt"), "x".repeat(2048));
    writeFileSync(join(dir, "two.txt"), "y".repeat(1024 * 1024));
    const old = new Date("2026-01-01T00:00:00.000Z");
    const recent = new Date("2026-01-02T00:00:00.000Z");
    utimesSync(join(dir, "one.txt"), old, old);
    utimesSync(join(dir, "two.txt"), recent, recent);
    const result = await run({ kind: "path", path: dir });
    assert.equal(result.state, "ready");
    assert.equal(result.check.summary, "2 files, 1.0 MB, latest change 2026-01-02T00:00:00.000Z");
    const kb = await run({ kind: "path", path: join(dir, "one.txt") });
    assert.match(kb.check.summary, /2\.0 KB/);
  });

  it("waits while the folder is empty", async () => {
    const dir = join(box.tmp, "empty-folder");
    mkdirSync(dir, { recursive: true });
    const result = await run({ kind: "path", path: dir });
    assert.equal(result.state, "waiting-file");
    assert.match(result.check.summary, /folder is empty/);
  });

  it("caps the file count", async () => {
    const dir = join(box.tmp, "many-files");
    mkdirSync(dir, { recursive: true });
    for (let index = 0; index < 1010; index += 1) writeFileSync(join(dir, `f${index}.txt`), "z");
    const result = await run({ kind: "path", path: dir });
    assert.equal(result.state, "ready");
    assert.match(result.check.summary, /^1000\+ files, 1000 B/);
  });
});

const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: simulated failure at C:\\private\\location`), { code });

const realFs: PathFs = { statSync, accessSync, opendirSync };

const fileDirent = (name: string): Dirent => ({ name, isFile: () => true }) as Dirent;

const endlessDir = (counter: { reads: number; closed: boolean }): Dir =>
  ({
    readSync: () => {
      counter.reads += 1;
      return fileDirent(`f${counter.reads}.txt`);
    },
    closeSync: () => {
      counter.closed = true;
    },
  }) as unknown as Dir;

describe("path sources under filesystem errors", () => {
  const folder = (name: string): string => {
    const dir = join(box.tmp, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "one.txt"), "x");
    return dir;
  };

  const checked = async (path: string, overrides: Partial<PathFs>): Promise<Awaited<ReturnType<Check["checkSource"]>>> =>
    check.checkSource(make({ kind: "path", path }), { fs: { ...realFs, ...overrides } });

  it("degrades with the error code, and records the state, when the folder listing is denied", async () => {
    const dir = folder("denied-listing");
    const result = await checked(dir, {
      opendirSync: () => {
        throw errno("EACCES");
      },
    });
    assert.equal(result.state, "degraded");
    assert.deepEqual(result.check.problems, ["path not readable (EACCES)"]);
    assert.equal(store.getSource(result.source.id)?.state, "degraded");
    assert.equal(JSON.stringify(result.check).includes("private"), false);
  });

  it("degrades when reading the listing fails midway and still closes the handle", async () => {
    const dir = folder("failing-listing");
    const counter = { reads: 0, closed: false };
    const result = await checked(dir, {
      opendirSync: () =>
        ({
          readSync: () => {
            counter.reads += 1;
            throw errno("EIO");
          },
          closeSync: () => {
            counter.closed = true;
          },
        }) as unknown as Dir,
    });
    assert.equal(result.state, "degraded");
    assert.deepEqual(result.check.problems, ["path not readable (EIO)"]);
    assert.equal(counter.closed, true);
  });

  it("waits for the path on ENOENT and ENOTDIR only", async () => {
    const dir = folder("missing-variants");
    for (const code of ["ENOENT", "ENOTDIR"]) {
      const result = await checked(dir, {
        statSync: () => {
          throw errno(code);
        },
      });
      assert.equal(result.state, "waiting-file", code);
    }
  });

  it("degrades with the code when the path cannot be inspected for any other reason", async () => {
    const dir = folder("inspect-denied");
    for (const code of ["EACCES", "EPERM", "ELOOP"]) {
      const result = await checked(dir, {
        statSync: () => {
          throw errno(code);
        },
      });
      assert.equal(result.state, "degraded", code);
      assert.deepEqual(result.check.problems, [`path not accessible (${code})`]);
    }
    const unknown = await checked(dir, {
      statSync: () => {
        throw new Error("no code at all");
      },
    });
    assert.deepEqual(unknown.check.problems, ["path not accessible (UNKNOWN)"]);
  });

  it("reports the code when the read permission probe fails", async () => {
    const dir = folder("probe-denied");
    const result = await checked(dir, {
      accessSync: () => {
        throw errno("EACCES");
      },
    });
    assert.equal(result.state, "degraded");
    assert.deepEqual(result.check.problems, ["path not readable (EACCES)"]);
  });

  it("reads at most one entry past the file cap instead of loading the whole folder", async () => {
    const dir = folder("endless-folder");
    const counter = { reads: 0, closed: false };
    const result = await checked(dir, {
      opendirSync: () => endlessDir(counter),
      statSync: ((path: string) => (path === dir ? statSync(dir) : { size: 1, mtimeMs: 1000 })) as unknown as PathFs["statSync"],
    });
    assert.equal(result.state, "ready");
    assert.match(result.check.summary, /^1000\+ files, 1000 B/);
    assert.equal(counter.reads, 1001);
    assert.equal(counter.closed, true);
  });
});

const writeWorkspace = (name: string, mcp: string | null, withContext = true): void => {
  const contextDir = join(box.root, name);
  mkdirSync(contextDir, { recursive: true });
  const folders = withContext ? [{ name: "(workspace)", path: name }] : [];
  writeFileSync(join(box.root, `${name}.code-workspace`), JSON.stringify({ folders }));
  if (mcp !== null) writeFileSync(join(contextDir, ".mcp.json"), mcp);
  else rmSync(join(contextDir, ".mcp.json"), { force: true });
};

describe("workspace sources", () => {
  const servers = JSON.stringify({ mcpServers: { "demo-store": { command: "node", env: { DEMO_TOKEN_VALUE: MCP_JSON_SECRET } }, "demo-files": { command: "node" } } });

  it("is ready when every chosen MCP server is in the workspace .mcp.json", async () => {
    writeWorkspace("pilot", servers);
    const result = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store", "demo-files"] });
    assert.equal(result.state, "ready");
    assert.equal(result.check.summary, "Workspace pilot: 2 of 2 MCP servers found");
    assert.deepEqual(result.check.problems, []);
    assert.equal(JSON.stringify(result.check).includes(MCP_JSON_SECRET), false);
    assert.equal(rowText(result.source.id).includes(MCP_JSON_SECRET), false);
  });

  it("counts as a checked connection, like path sources", async () => {
    writeWorkspace("pilot", servers);
    const workspace = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store"] });
    assert.equal(workspace.check.connectionChecked, true);
    const missing = await run({ kind: "path", path: join(box.tmp, "not-there") });
    assert.equal(missing.check.connectionChecked, true);
    const file = join(box.tmp, "conn.csv");
    writeFileSync(file, "a\n");
    assert.equal((await run({ kind: "path", path: file })).check.connectionChecked, true);
  });

  it("is ready without a server selection once the workspace exists", async () => {
    writeWorkspace("pilot", null);
    const result = await run({ kind: "workspace", workspace: "pilot", mcpServers: [] });
    assert.equal(result.state, "ready");
    assert.match(result.check.summary, /no MCP servers selected/);
  });

  it("degrades per missing server", async () => {
    writeWorkspace("pilot", servers);
    const result = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store", "demo-ghost", "demo-void"] });
    assert.equal(result.state, "degraded");
    assert.equal(result.check.ok, false);
    assert.equal(result.check.summary, "Workspace pilot: 1 of 3 MCP servers found");
    assert.deepEqual(result.check.problems, ['MCP server "demo-ghost" is not in the workspace .mcp.json', 'MCP server "demo-void" is not in the workspace .mcp.json']);
  });

  it("degrades when the workspace does not exist", async () => {
    const result = await run({ kind: "workspace", workspace: "no-such-workspace", mcpServers: ["demo-store"] });
    assert.equal(result.state, "degraded");
    assert.deepEqual(result.check.problems, ['workspace "no-such-workspace" was not found']);
  });

  it("degrades when the workspace file is unreadable", async () => {
    writeFileSync(join(box.root, "broken.code-workspace"), "{ not json");
    const result = await run({ kind: "workspace", workspace: "broken", mcpServers: ["demo-store"] });
    assert.equal(result.state, "degraded");
    assert.deepEqual(result.check.problems, ['workspace "broken" could not be read']);
  });

  it("degrades without leaking when .mcp.json is missing or malformed", async () => {
    writeWorkspace("pilot", null);
    const missing = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store"] });
    assert.equal(missing.state, "degraded");
    assert.deepEqual(missing.check.problems, ["the workspace root has no readable .mcp.json"]);

    writeWorkspace("pilot", `{ "mcpServers": { "demo-store": { "env": { "DEMO_TOKEN_VALUE": "${MCP_JSON_SECRET}" `);
    const malformed = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store"] });
    assert.equal(malformed.state, "degraded");
    assert.equal(JSON.stringify(malformed.check).includes(MCP_JSON_SECRET), false);
  });

  it("treats a .mcp.json without a servers object as having no servers", async () => {
    writeWorkspace("pilot", JSON.stringify([1, 2]));
    const arrayRoot = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store"] });
    assert.equal(arrayRoot.state, "degraded");
    assert.equal(arrayRoot.check.summary, "Workspace pilot: 0 of 1 MCP servers found");
    writeWorkspace("pilot", JSON.stringify({ mcpServers: ["demo-store"] }));
    const listed = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store"] });
    assert.equal(listed.state, "degraded");
    writeWorkspace("pilot", "null");
    assert.equal((await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store"] })).state, "degraded");
  });

  it("degrades when a chosen workspace server is http or sse and names it", async () => {
    const remote = JSON.stringify({
      mcpServers: {
        "demo-store": { command: "node" },
        "demo-http": { type: "http", url: "http://127.0.0.1:1/mcp" },
        "demo-sse": { type: "sse", url: "http://127.0.0.1:1/sse", headers: { Authorization: `Bearer ${MCP_JSON_SECRET}` } },
        "demo-url": { url: "http://127.0.0.1:1/x" },
        "demo-stdio": { type: "stdio", command: "node" },
      },
    });
    writeWorkspace("pilot", remote);
    const result = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store", "demo-http", "demo-sse", "demo-url", "demo-stdio"] });
    assert.equal(result.state, "degraded");
    assert.equal(result.check.ok, false);
    assert.match(result.check.summary, /^Workspace pilot: 5 of 5 MCP servers found, 3 not supported in agent runs$/);
    assert.equal(result.check.problems.length, 3);
    for (const name of ["demo-http", "demo-sse", "demo-url"]) {
      assert.ok(result.check.problems.includes(`MCP server "${name}": http/sse servers are not supported in agent runs`), name);
    }
    assert.equal(JSON.stringify(result.check).includes(MCP_JSON_SECRET), false);
    const stdio = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-store", "demo-stdio"] });
    assert.equal(stdio.state, "ready");
    const mixed = await run({ kind: "workspace", workspace: "pilot", mcpServers: ["demo-http", "demo-ghost"] });
    assert.deepEqual(mixed.check.problems, ['MCP server "demo-ghost" is not in the workspace .mcp.json', 'MCP server "demo-http": http/sse servers are not supported in agent runs']);
  });

  it("falls back to the folder named after the workspace when the file lists no context folder", async () => {
    writeWorkspace("loose", servers, false);
    const result = await run({ kind: "workspace", workspace: "loose", mcpServers: ["demo-files"] });
    assert.equal(result.state, "ready");
  });
});

describe("state transitions and persistence", () => {
  it("moves a source through every state across consecutive checks", async () => {
    const source = make(mcpConfig());
    assert.equal(source.state, "not-configured");
    const sequence: [Record<string, string>, SourceState][] = [
      [{}, "ready"],
      [{ SYNTH_HEALTH: "fail" }, "degraded"],
      [{ SYNTH_HEALTH: "expired" }, "credential-expired"],
      [{ SYNTH_HEALTH: "garbage" }, "degraded"],
      [{}, "ready"],
    ];
    for (const [env, expected] of sequence) {
      store.updateSource(source.id, validation.parseSourceInput({ name: "Demo source", config: mcpConfig(env), mode: "investigation", projects: [] }));
      const current = store.getSource(source.id) as SourceRecord;
      const result = await check.checkSource(current, { timeoutMs: 8000 });
      assert.equal(result.state, expected);
      assert.equal(store.getSource(source.id)?.state, expected);
    }
    store.updateSource(source.id, validation.parseSourceInput({ name: "Demo source", config: { kind: "path", path: join(box.tmp, "later-file") }, mode: "investigation", projects: [] }));
    assert.equal((await check.checkSource(store.getSource(source.id) as SourceRecord)).state, "waiting-file");
    writeFileSync(join(box.tmp, "later-file"), "arrived");
    assert.equal((await check.checkSource(store.getSource(source.id) as SourceRecord)).state, "ready");
  });

  it("broadcasts an operations event after recording a check", async () => {
    await check.checkSource(make({ kind: "path", path: join(box.tmp, "nothing-here") }));
    const emitted = events.filter((entry) => entry.event === "operations");
    assert.equal(emitted.length, 1);
    assert.equal(typeof (emitted[0]?.data as { changedAt: number }).changedAt, "number");
  });

  it("evaluates without persisting", async () => {
    const source = make({ kind: "path", path: join(box.tmp, "nothing-here") });
    const result = await check.evaluateSource(source);
    assert.equal(result.state, "waiting-file");
    assert.equal(store.getSource(source.id)?.lastCheck, null);
    assert.equal(events.length, 0);
  });
});

describe("POST /sources/:id/test", () => {
  const post = (id: string) => s1Request(web.base, "POST", `/delegation/operations/sources/${id}/test`, {});

  it("answers 404 for an unknown source", async () => {
    const res = await post("does-not-exist");
    assert.equal(res.status, 404);
    assert.equal((res.json as { error: string }).error, "source not found");
  });

  it("answers 404 for an archived source", async () => {
    const source = make({ kind: "path", path: join(box.tmp, "nothing-here") });
    store.archiveSource(source.id);
    assert.equal((await post(source.id)).status, 404);
  });

  it("answers 200 with the updated source and the check", async () => {
    const source = make(mcpConfig());
    const res = await post(source.id);
    assert.equal(res.status, 200, res.text);
    const body = res.json as { source: SourceRecord; check: SourceCheck };
    assert.equal(body.source.id, source.id);
    assert.equal(body.source.state, "ready");
    assert.equal(body.check.ok, true);
    assert.deepEqual(body.source.lastCheck, body.check);
    assert.equal(store.getSource(source.id)?.state, "ready");
    assert.equal(events.filter((entry) => entry.event === "operations").length, 1);
  });

  it("answers 200 with a degraded check instead of an error when the source is broken", async () => {
    const source = make({ kind: "workspace", workspace: "no-such-workspace", mcpServers: [] });
    const res = await post(source.id);
    assert.equal(res.status, 200);
    assert.equal((res.json as { source: SourceRecord }).source.state, "degraded");
  });
});
