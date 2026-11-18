import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { fixtures, serverDir } from "./helpers.js";
import { loadEnvFile, makeRedactor, McpClientError, openMcpClient, parseEnvText, planLaunch, type McpClient } from "../src/operations/mcp-client.js";

const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const FLOOD_DRIVER = join(fixtures, "operations", "flood-driver.mjs");
const CLIENT_MODULE = fileURLToPath(new URL("../src/operations/mcp-client.ts", import.meta.url));
const SECRET = "s3cr3t-token-value-4242";
const isWindows = process.platform === "win32";
const MAX_SERVER_REQUESTS = 50;
const FRAGMENT = 8;
const FLOOD_HEAP_MB = 64;
const hasNpx = spawnSync(isWindows ? "where" : "which", ["npx"], { stdio: "ignore" }).status === 0;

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
  const deadline = Date.now() + 15_000;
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
    const client = await synth({ SYNTH_SLOW_MS: "120000" }, { timeoutMs: 250 });
    const started = Date.now();
    const err = await rejection(client.listTools());
    assert.match(err.message, /"tools\/list" timed out after 250 ms/);
    assert.ok(Date.now() - started < 60_000);
    const pid = client.pid as number;
    assert.equal(await gone(pid), true);
    await client.close();
  });

  it("times out while initializing and closes the child", async () => {
    const script = join(tmp, "mute.mjs");
    writeFileSync(script, "process.stdin.resume(); setInterval(() => undefined, 1000);\n");
    const started = Date.now();
    const err = await rejection(openMcpClient({ command: process.execPath, args: [script], timeoutMs: 300 }));
    assert.match(err.message, /"initialize" timed out after 300 ms/);
    assert.ok(err instanceof McpClientError && err.phase === "protocol");
    assert.ok(Date.now() - started < 60_000);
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
    const deadline = Date.now() + 15_000;
    while (!client.stderrTail().includes("token=") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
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
    const pidFile = join(tmp, "shim-grandchild.pid");
    const client = await openMcpClient({ command: "synth-shim", env: { PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`, SYNTH_PID_FILE: pidFile }, timeoutMs: 30_000 });
    open.push(client);
    assert.equal((await client.listTools()).length, 3);
    const pid = client.pid as number;
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    assert.ok(grandchild > 0 && grandchild !== pid);
    assert.equal(alive(grandchild), true);
    await client.close();
    assert.equal(await gone(pid), true);
    assert.equal(await gone(grandchild), true);
  });

  it("resolves npx through its shim instead of failing to spawn", { skip: !isWindows || !hasNpx, timeout: 120_000 }, async () => {
    const err = await rejection(openMcpClient({ command: "npx", args: ["--version"], timeoutMs: 90_000 }));
    assert.ok(err instanceof McpClientError);
    assert.equal(err.phase, "protocol");
    assert.match(err.message, /exited \(code 0\)/);
  });
});

const longSecret = (seed: string, length: number): string => {
  let out = "";
  let block = seed;
  while (out.length < length) {
    block = createHash("sha256").update(block).digest("hex");
    out += block;
  }
  return out.slice(0, length);
};

const leakedFragment = (text: string, secret: string): string | null => {
  for (let at = 0; at + FRAGMENT <= secret.length; at += 1) {
    const fragment = secret.slice(at, at + FRAGMENT);
    if (text.includes(fragment)) return fragment;
  }
  return null;
};

const waitFor = async (condition: () => boolean, ms = 15_000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return condition();
};

const lineCount = (file: string): number => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0).length : 0);

interface FloodOutcome {
  code: number | null;
  message: string;
  elapsed: number;
  childGone: boolean;
}

const runFloodDriver = async (mode: string, timeoutMs: number, name: string): Promise<FloodOutcome> => {
  const pidFile = join(tmp, `${name}.pid`);
  const driver = spawn(
    process.execPath,
    ["--import", "tsx", `--max-old-space-size=${FLOOD_HEAP_MB}`, FLOOD_DRIVER, CLIENT_MODULE, SYNTH, mode, pidFile, String(timeoutMs)],
    { cwd: serverDir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let stdout = "";
  driver.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  driver.stderr.resume();
  const guard = setTimeout(() => driver.kill(), 90_000);
  const code = await new Promise<number | null>((resolve) => driver.once("close", resolve));
  clearTimeout(guard);
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (pid > 0 && alive(pid)) process.kill(pid);
  }
  const last = stdout.trim().split("\n").pop() ?? "";
  try {
    const parsed = JSON.parse(last) as { message: string; elapsed: number; childGone: boolean };
    return { code, ...parsed };
  } catch {
    return { code, message: `driver output: ${stdout.slice(0, 200)}`, elapsed: -1, childGone: false };
  }
};

describe("stderr redaction under overflow", () => {
  it("never exposes any fragment of a long secret when stderr overflows the buffer", async () => {
    const secret = longSecret("overflow", 1000);
    const envFile = join(tmp, "overflow.env");
    writeFileSync(envFile, `DEMO_API_VALUE=${secret}\n`);
    const err = await rejection(synth({ SYNTH_STDERR_SECRET_VAR: "DEMO_API_VALUE", SYNTH_STDERR_LINES: "30", SYNTH_CRASH: "1" }, { envFile }));
    assert.ok(err instanceof McpClientError && err.phase === "protocol");
    assert.match(err.message, /exited \(code 3\)/);
    assert.match(err.message, /Bearer \[redacted\]/);
    assert.equal(leakedFragment(err.message, secret), null);
    assert.ok(err.message.length < 6000);
  });

  it("redacts a secret that arrives split across stderr chunks", async () => {
    const secret = longSecret("split", 600);
    const half = secret.length / 2;
    const script = join(tmp, "split-stderr.mjs");
    writeFileSync(
      script,
      `const value = process.env.DEMO_API_VALUE;
process.stderr.write("first " + value.slice(0, ${half}));
setTimeout(() => process.stderr.write(value.slice(${half}) + " last\\n", () => process.exit(3)), 150);
process.stdin.resume();
`,
    );
    const envFile = join(tmp, "split.env");
    writeFileSync(envFile, `DEMO_API_VALUE=${secret}\n`);
    const err = await rejection(openMcpClient({ command: process.execPath, args: [script], envFile, timeoutMs: 15_000 }));
    assert.match(err.message, /first \[redacted\] last/);
    assert.equal(leakedFragment(err.message, secret), null);
  });

  it("keeps only redacted text in the bounded buffer and drops the leading partial line", async () => {
    const secret = longSecret("bounded", 900);
    const script = join(tmp, "bounded-stderr.mjs");
    writeFileSync(
      script,
      `import { createInterface } from "node:readline";
const value = process.env.DEMO_API_VALUE;
for (let index = 0; index < 3000; index += 1) process.stderr.write("noise " + index + "\\n");
for (let index = 0; index < 40; index += 1) process.stderr.write("line " + index + " Bearer " + value + " end\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id } = JSON.parse(line);
  if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: {} }) + "\\n");
});
`,
    );
    const envFile = join(tmp, "bounded.env");
    writeFileSync(envFile, `DEMO_API_VALUE=${secret}\n`);
    const client = await openMcpClient({ command: process.execPath, args: [script], envFile, timeoutMs: 15_000 });
    open.push(client);
    assert.equal(await waitFor(() => client.stderrTail().includes("line 39")), true);
    const tail = client.stderrTail();
    assert.ok(tail.length <= 4096);
    assert.equal(leakedFragment(tail, secret), null);
    assert.match(tail, /line 39 Bearer \[redacted\] end$/);
    await client.close();
  });
});

describe("spawn input validation", () => {
  it("rejects an envFile value that contains NUL and names only the key", async () => {
    const envFile = join(tmp, "nul.env");
    writeFileSync(envFile, Buffer.from("DEMO_API_VALUE=before-nul-secret\u0000after-nul-secret\n", "utf8"));
    const err = await rejection(openMcpClient({ command: process.execPath, args: [SYNTH], envFile, timeoutMs: 2000 }));
    assert.ok(err instanceof McpClientError);
    assert.equal(err.phase, "spawn");
    assert.match(err.message, /DEMO_API_VALUE/);
    assert.match(err.message, /NUL/);
    assert.equal(err.message.includes("before-nul-secret"), false);
    assert.equal(err.message.includes("after-nul-secret"), false);
  });

  it("rejects an env literal that contains NUL and names only the key", async () => {
    const err = await rejection(openMcpClient({ command: process.execPath, args: [SYNTH], env: { DEMO_LITERAL: "literal\u0000value-text" }, timeoutMs: 2000 }));
    assert.ok(err instanceof McpClientError);
    assert.equal(err.phase, "spawn");
    assert.match(err.message, /DEMO_LITERAL/);
    assert.equal(err.message.includes("value-text"), false);
  });

  it("turns any synchronous spawn failure into a spawn error", async () => {
    const err = await rejection(openMcpClient({ command: "bad\u0000command", timeoutMs: 2000 }));
    assert.ok(err instanceof McpClientError);
    assert.equal(err.phase, "spawn");
  });
});

describe("server-initiated floods", () => {
  it("answers server requests up to the per-client cap and keeps working", async () => {
    const report = join(tmp, "pings-within-cap.txt");
    const client = await synth({ SYNTH_PINGS: String(MAX_SERVER_REQUESTS), SYNTH_PING_REPORT: report }, { timeoutMs: 15_000 });
    assert.equal((await client.listTools()).length, 3);
    assert.equal(await waitFor(() => lineCount(report) === MAX_SERVER_REQUESTS), true);
    await client.close();
  });

  it("kills the server and fails the call once the cap is exceeded", async () => {
    const report = join(tmp, "pings-over-cap.txt");
    const pidFile = join(tmp, "pings-over-cap.pid");
    const err = await rejection(
      (async () => {
        const client = await synth({ SYNTH_PINGS: String(MAX_SERVER_REQUESTS * 3), SYNTH_PING_REPORT: report, SYNTH_PID_FILE: pidFile }, { timeoutMs: 15_000 });
        return client.listTools();
      })(),
    );
    assert.ok(err instanceof McpClientError && err.phase === "protocol");
    assert.match(err.message, new RegExp(`more than ${MAX_SERVER_REQUESTS} requests`));
    assert.equal(await gone(Number(readFileSync(pidFile, "utf8"))), true);
    assert.ok(lineCount(report) <= MAX_SERVER_REQUESTS);
  });

  it("survives a ping flood that never reads stdin with a small heap and kills the child", { timeout: 120_000 }, async () => {
    const outcome = await runFloodDriver("ping", 5000, "ping-flood");
    assert.equal(outcome.code, 0, outcome.message);
    assert.match(outcome.message, new RegExp(`more than ${MAX_SERVER_REQUESTS} requests`));
    assert.equal(outcome.childGone, true);
  });

  it("still times out and kills the child while a notification flood is being processed", { timeout: 120_000 }, async () => {
    const outcome = await runFloodDriver("notify", 1500, "notify-flood");
    assert.equal(outcome.code, 0, outcome.message);
    assert.match(outcome.message, /timed out after 1500 ms/);
    assert.equal(outcome.childGone, true);
  });

  it("kills a server that stops reading its input instead of buffering without bound", async () => {
    const pidFile = join(tmp, "deaf.pid");
    const script = join(tmp, "deaf.mjs");
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(process.env.DEAF_PID, String(process.pid));
const lines = createInterface({ input: process.stdin });
lines.once("line", (line) => {
  const { id } = JSON.parse(line);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: {} }) + "\\n");
  lines.pause();
});
setInterval(() => undefined, 1000);
`,
    );
    const client = await openMcpClient({ command: process.execPath, args: [script], env: { DEAF_PID: pidFile }, timeoutMs: 30_000 });
    open.push(client);
    const err = await rejection(client.callTool("anything", { blob: "a".repeat(3 * 1024 * 1024) }));
    assert.match(err.message, /not reading its input/);
    assert.equal(await gone(Number(readFileSync(pidFile, "utf8"))), true);
  });

  it("kills the server when a single message line is larger than the limit", async () => {
    const pidFile = join(tmp, "wide.pid");
    const script = join(tmp, "wide.mjs");
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(process.env.WIDE_PID, String(process.pid));
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: {} }) + "\\n");
  else process.stdout.write("x".repeat(5 * 1024 * 1024) + "\\n");
});
setInterval(() => undefined, 1000);
`,
    );
    const client = await openMcpClient({ command: process.execPath, args: [script], env: { WIDE_PID: pidFile }, timeoutMs: 30_000 });
    open.push(client);
    const err = await rejection(client.listTools());
    assert.match(err.message, /too large/);
    assert.equal(await gone(Number(readFileSync(pidFile, "utf8"))), true);
  });
});
