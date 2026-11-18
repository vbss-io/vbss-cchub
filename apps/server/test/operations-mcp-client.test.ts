import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fixtures } from "./helpers.js";
import { loadEnvFile, makeRedactor, McpClientError, openMcpClient, parseEnvText, planLaunch, type McpClient } from "../src/operations/mcp-client.js";

const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const SECRET = "s3cr3t-token-value-4242";
const isWindows = process.platform === "win32";

let tmp: string;
const open: McpClient[] = [];

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "cch-ops-mcp-"));
});

after(async () => {
  await Promise.all(open.map((client) => client.close()));
  rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const synth = async (env: Record<string, string> = {}, extra: { envFile?: string | null; timeoutMs?: number } = {}): Promise<McpClient> => {
  const client = await openMcpClient({ command: process.execPath, args: [SYNTH], env, ...extra });
  open.push(client);
  return client;
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const gone = async (pid: number): Promise<boolean> => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !alive(pid);
};

const rejection = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof Error);
    return err;
  }
  throw new Error("expected a rejection");
};

const WEIRD_SERVER = `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const capture = process.env.WEIRD_CAPTURE;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
process.stdout.write("not json at all\\n");
process.stdout.write("\\n");
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const message = JSON.parse(line);
  appendFileSync(capture, JSON.stringify(message) + "\\n");
  if (message.method === undefined || message.id === undefined) return;
  const { id, method, params } = message;
  if (method === "initialize") {
    send({ method: "notifications/message", params: { level: "info" } });
    send({ id: 900, method: "ping" });
    send({ id: 901, method: "sampling/createMessage" });
    send({ method: "orphan", id: null });
    send({ id: 4242, result: {} });
    send({ id, result: { protocolVersion: "1999-01-01", capabilities: {}, serverInfo: { name: "weird", version: "0" } } });
    return;
  }
  if (method === "tools/list") {
    if (params.cursor === undefined) return send({ id, result: { tools: [{ name: "alpha" }, { nope: true }, 7], nextCursor: "page-2" } });
    return send({ id, result: { tools: [{ name: "beta", description: "second" }] } });
  }
  if (params.name === "rpc-error") return send({ id, error: { code: -32000, message: "backend exploded" } });
  if (params.name === "rpc-error-bare") return send({ id, error: { code: -32000 } });
  if (params.name === "empty") return send({ id, result: {} });
  if (params.name === "scalar") return send({ id, result: 5 });
  if (params.name === "multi") return send({ id, result: { content: [{ type: "text", text: "one" }, { type: "image", data: "x" }, { type: "text", text: "two" }] } });
  if (params.name === "huge") return process.stdout.write("x".repeat(9 * 1024 * 1024));
  send({ id, result: { content: [{ type: "text", text: "ok" }] } });
});
`;

const answering = (initResult: string, listResult: string): string => `import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? ${initResult} : ${listResult};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`;

describe("stdio client against the synthetic server", () => {
  it("connects, lists tools and calls them", async () => {
    const client = await synth();
    assert.ok(client.pid && client.pid > 0);
    const tools = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), ["source_health", "source_snapshot", "list_items"]);
    assert.match(tools[1]?.description ?? "", /snapshot/);
    const health = JSON.parse(await client.callTool("source_health")) as { ok: boolean; details: { store: string } };
    assert.equal(health.ok, true);
    assert.equal(health.details.store, "demo-store");
    const items = JSON.parse(await client.callTool("list_items")) as { id: string }[];
    assert.deepEqual(items.map((item) => item.id), ["demo-1", "demo-2", "demo-3"]);
    const snapshot = JSON.parse(await client.callTool("source_snapshot", { from: "2026-03-01", to: "2026-03-03" })) as { series: { metric: string; points: unknown[] }[] };
    assert.equal(snapshot.series[0]?.metric, "orders");
    assert.equal(snapshot.series[0]?.points.length, 3);
    await client.close();
  });

  it("surfaces tool errors and unknown tools", async () => {
    const client = await synth();
    const bad = await rejection(client.callTool("source_snapshot", { from: "nope", to: "x" }));
    assert.match(bad.message, /tool "source_snapshot" failed: from and to must be ISO dates/);
    const unknown = await rejection(client.callTool("missing_tool"));
    assert.match(unknown.message, /unknown tool missing_tool/);
    await client.close();
  });

  it("applies config.env literals on top of process.env", async () => {
    process.env.SYNTH_PROCESS_LEVEL = "from-process-env-value";
    try {
      const client = await synth({ SYNTH_LEAK: "SYNTH_PROCESS_LEVEL", SYNTH_HEALTH: "fail" });
      const health = JSON.parse(await client.callTool("source_health")) as { ok: boolean; problems: string[] };
      assert.equal(health.ok, false);
      assert.ok(health.problems.includes("debug from-process-env-value"));
      await client.close();
    } finally {
      delete process.env.SYNTH_PROCESS_LEVEL;
    }
  });

  it("kills only its child by pid and leaves nothing behind", async () => {
    const client = await synth();
    const pid = client.pid as number;
    assert.equal(alive(pid), true);
    await client.close();
    assert.equal(await gone(pid), true);
    await client.close();
    assert.match((await rejection(client.listTools())).message, /not running/);
  });

  it("times out a slow request without hanging and still cleans up", async () => {
    const client = await synth({ SYNTH_SLOW_MS: "3000" }, { timeoutMs: 250 });
    const started = Date.now();
    const err = await rejection(client.listTools());
    assert.match(err.message, /"tools\/list" timed out after 250 ms/);
    assert.ok(Date.now() - started < 2500);
    const pid = client.pid as number;
    await client.close();
    assert.equal(await gone(pid), true);
  });

  it("times out while initializing and closes the child", async () => {
    const script = join(tmp, "mute.mjs");
    writeFileSync(script, "process.stdin.resume(); setInterval(() => undefined, 1000);\n");
    const started = Date.now();
    const err = await rejection(openMcpClient({ command: process.execPath, args: [script], timeoutMs: 300 }));
    assert.match(err.message, /"initialize" timed out after 300 ms/);
    assert.ok(err instanceof McpClientError && err.phase === "protocol");
    assert.ok(Date.now() - started < 4000);
  });

  it("reports a crash during initialize with the stderr tail", async () => {
    const err = await rejection(synth({ SYNTH_CRASH: "1" }));
    assert.ok(err instanceof McpClientError && err.phase === "protocol");
    assert.match(err.message, /exited \(code 3\)/);
    assert.match(err.message, /synthetic server crashed/);
  });

  it("reports a crash mid-call and keeps rejecting afterwards", async () => {
    const client = await synth({ SYNTH_CRASH: "call" });
    assert.equal((await client.listTools()).length, 3);
    const pid = client.pid as number;
    const err = await rejection(client.callTool("source_health"));
    assert.match(err.message, /exited \(code 3\)/);
    assert.equal(await gone(pid), true);
    assert.match((await rejection(client.callTool("source_health"))).message, /not running \(code 3\)/);
    await client.close();
  });

  it("answers server-initiated requests and tolerates noise", async () => {
    const capture = join(tmp, "weird-capture.jsonl");
    const script = join(tmp, "weird.mjs");
    writeFileSync(script, WEIRD_SERVER);
    const client = await openMcpClient({ command: process.execPath, args: [script], env: { WEIRD_CAPTURE: capture }, timeoutMs: 5000 });
    open.push(client);
    assert.deepEqual((await client.listTools()).map((tool) => `${tool.name}:${tool.description}`), ["alpha:", "beta:second"]);
    assert.equal(await client.callTool("multi"), "one\ntwo");
    assert.equal(await client.callTool("empty"), "");
    assert.equal(await client.callTool("scalar"), "");
    assert.match((await rejection(client.callTool("rpc-error"))).message, /rejected "tools\/call": backend exploded/);
    assert.match((await rejection(client.callTool("rpc-error-bare"))).message, /unknown error/);
    interface Seen {
      id?: number;
      method?: string;
      result?: unknown;
      error?: { code: number };
      params?: { clientInfo?: { name: string } };
    }
    const seen = readFileSync(capture, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Seen);
    assert.equal(seen.find((message) => message.method === "initialize")?.params?.clientInfo?.name, "cchub-operations");
    assert.ok(seen.some((message) => message.method === "notifications/initialized"));
    assert.deepEqual(seen.find((message) => message.id === 900)?.result, {});
    assert.equal(seen.find((message) => message.id === 901)?.error?.code, -32601);
    assert.match((await rejection(client.callTool("huge"))).message, /too large/);
    await client.close();
  });

  it("rejects a tools/list answer without a tools array", async () => {
    const script = join(tmp, "badlist.mjs");
    writeFileSync(script, answering('{ protocolVersion: "1" }', "{}"));
    const client = await openMcpClient({ command: process.execPath, args: [script], timeoutMs: 5000 });
    open.push(client);
    assert.match((await rejection(client.listTools())).message, /without a tools array/);
    await client.close();
  });

  it("rejects an initialize answer that is not an object", async () => {
    const script = join(tmp, "badinit.mjs");
    writeFileSync(script, answering('"nope"', "{}"));
    assert.match((await rejection(openMcpClient({ command: process.execPath, args: [script], timeoutMs: 5000 }))).message, /invalid result/);
  });
});

describe("spawn failures", () => {
  it("reports a missing command as a spawn error", async () => {
    const err = await rejection(openMcpClient({ command: join(tmp, "no-such-binary-here"), timeoutMs: 2000 }));
    assert.ok(err instanceof McpClientError && err.phase === "spawn");
    assert.match(err.message, /cannot start/);
  });

  it("reports an unreadable envFile as a spawn error", async () => {
    const err = await rejection(openMcpClient({ command: process.execPath, args: [SYNTH], envFile: join(tmp, "missing.env") }));
    assert.ok(err instanceof McpClientError && err.phase === "spawn");
    assert.match(err.message, /envFile is not readable/);
  });

  it("refuses arguments that cannot pass through a cmd shim", async () => {
    assert.throws(() => planLaunch("demo.cmd", ["50%"], {}, "win32"), /cannot be passed through a \.cmd shim/);
    assert.throws(() => planLaunch("demo.bat", ['a"b'], {}, "win32"), /cannot be passed through a \.cmd shim/);
    if (isWindows) {
      const err = await rejection(openMcpClient({ command: "C:\\tools\\demo.cmd", args: ["50%"], timeoutMs: 2000 }));
      assert.ok(err instanceof McpClientError && err.phase === "spawn");
    }
  });
});

describe("envFile", () => {
  it("parses dotenv-style lines by hand", () => {
    const parsed = parseEnvText(
      [
        "\uFEFF# a comment",
        "",
        "PLAIN=value one",
        'DOUBLE="quoted value # not a comment"',
        "SINGLE='single quoted'",
        "export EXPORTED=exported",
        "INLINE=before # trailing comment",
        "EMPTY=",
        "SPACED = spaced out ",
        "=novalue",
        "1BAD=skipped",
        "no equals sign",
        "KEY_WITH.DOT-DASH=ok",
      ].join("\r\n"),
    );
    assert.deepEqual(parsed, {
      PLAIN: "value one",
      DOUBLE: "quoted value # not a comment",
      SINGLE: "single quoted",
      EXPORTED: "exported",
      INLINE: "before",
      EMPTY: "",
      SPACED: "spaced out",
      "KEY_WITH.DOT-DASH": "ok",
    });
  });

  it("loads a file and reaches the child, while redaction hides the secret everywhere", async () => {
    const envFile = join(tmp, "creds.env");
    writeFileSync(envFile, `# fictional\nDEMO_API_VALUE="${SECRET}"\nOTHER=1\n`);
    assert.equal(loadEnvFile(envFile).DEMO_API_VALUE, SECRET);

    const client = await synth({ SYNTH_LEAK: "DEMO_API_VALUE" }, { envFile });
    const raw = JSON.parse(await client.callTool("source_health")) as { problems: string[] };
    assert.ok(raw.problems.some((problem) => problem.includes(SECRET)), "child received the envFile value");
    assert.equal(client.redact(raw.problems.join("|")).includes(SECRET), false);
    assert.match(client.redact(`x ${SECRET} y`), /x \[redacted\] y/);
    await client.close();

    const crashed = await rejection(synth({ SYNTH_LEAK: "DEMO_API_VALUE", SYNTH_CRASH: "1" }, { envFile }));
    assert.equal(crashed.message.includes(SECRET), false);
    assert.match(crashed.message, /\[redacted\]/);
  });

  it("keeps the stderr tail bounded and redacted", async () => {
    const script = join(tmp, "noisy.mjs");
    writeFileSync(script, 'process.stderr.write("a".repeat(30000) + " token=" + process.env.DEMO_API_VALUE + "\\n"); process.stdin.resume(); setInterval(() => undefined, 1000);\n');
    const envFile = join(tmp, "noisy.env");
    writeFileSync(envFile, `DEMO_API_VALUE=${SECRET}\n`);
    const err = await rejection(openMcpClient({ command: process.execPath, args: [script], envFile, timeoutMs: 500 }));
    assert.equal(err.message.includes(SECRET), false);
  });

  it("exposes at most 4 KB of redacted stderr", async () => {
    const script = join(tmp, "noisy-ok.mjs");
    writeFileSync(
      script,
      `import { createInterface } from "node:readline";
process.stderr.write("b".repeat(30000) + " token=" + process.env.DEMO_API_VALUE + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id } = JSON.parse(line);
  if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: {} }) + "\\n");
});
`,
    );
    const envFile = join(tmp, "noisy-ok.env");
    writeFileSync(envFile, `DEMO_API_VALUE=${SECRET}\n`);
    const client = await openMcpClient({ command: process.execPath, args: [script], envFile, timeoutMs: 5000 });
    open.push(client);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const tail = client.stderrTail();
    assert.ok(tail.length <= 4096);
    assert.equal(tail.includes(SECRET), false);
    assert.match(tail, /token=\[redacted\]/);
    await client.close();
  });

  it("redacts json-escaped forms and ignores values that are too short", () => {
    const redact = makeRedactor(['pa"ss-word-1', "abc"]);
    assert.equal(redact('raw pa"ss-word-1 and escaped pa\\"ss-word-1 and abc'), "raw [redacted] and escaped [redacted] and abc");
  });
});

describe("command resolution", () => {
  it("passes the command through untouched outside Windows", () => {
    assert.deepEqual(planLaunch("npx", ["-y", "demo"], {}, "linux"), { file: "npx", args: ["-y", "demo"], verbatim: false });
  });

  it("keeps real executables and explicit paths direct on Windows", () => {
    assert.deepEqual(planLaunch("C:\\tools\\demo.exe", ["a"], {}, "win32"), { file: "C:\\tools\\demo.exe", args: ["a"], verbatim: false });
    assert.deepEqual(planLaunch("unknown-cmd", [], { PATH: "" }, "win32"), { file: "unknown-cmd", args: [], verbatim: false });
  });

  it("wraps shims in cmd with quoted arguments", () => {
    const launch = planLaunch("C:\\tools\\demo.cmd", ["a b", "c\\"], { ComSpec: "C:\\Windows\\System32\\cmd.exe" }, "win32");
    assert.equal(launch.file, "C:\\Windows\\System32\\cmd.exe");
    assert.deepEqual(launch.args, ["/d", "/s", "/c", '""C:\\tools\\demo.cmd" "a b" "c\\\\""']);
    assert.equal(launch.verbatim, true);
    assert.equal(planLaunch("C:\\tools\\demo.bat", [], {}, "win32").file, "cmd.exe");
  });

  it("resolves bare commands through PATH and PATHEXT on Windows", () => {
    const dir = join(tmp, "bin");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "demo-tool.cmd"), "@echo off\r\n");
    writeFileSync(join(dir, "plain-tool.exe"), "");
    const env = { Path: ["", join(tmp, "nowhere"), dir].join(delimiter), PATHEXT: ".EXE;.CMD" };
    assert.match(planLaunch("demo-tool", [], env, "win32").args.join(" "), /demo-tool\.cmd/i);
    assert.equal(planLaunch("plain-tool.exe", [], env, "win32").file, join(dir, "plain-tool.exe"));
    assert.equal(planLaunch("plain-tool", [], env, "win32").file.toLowerCase(), join(dir, "plain-tool.exe").toLowerCase());
    assert.equal(planLaunch("demo-tool.cmd", [], { Path: dir }, "win32").verbatim, true);
  });

  it("runs a .cmd shim found on PATH", { skip: !isWindows }, async () => {
    const dir = join(tmp, "shims");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "synth-shim.cmd"), `@echo off\r\n"${process.execPath}" "${SYNTH}" %*\r\n`);
    const client = await openMcpClient({ command: "synth-shim", env: { PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` }, timeoutMs: 8000 });
    open.push(client);
    assert.equal((await client.listTools()).length, 3);
    const pid = client.pid as number;
    await client.close();
    assert.equal(await gone(pid), true);
  });

  it("resolves npx through its shim instead of failing to spawn", { skip: !isWindows }, async () => {
    const err = await rejection(openMcpClient({ command: "npx", args: ["--version"], timeoutMs: 20_000 }));
    assert.ok(err instanceof McpClientError);
    assert.equal(err.phase, "protocol");
    assert.match(err.message, /exited \(code 0\)/);
  });
});
