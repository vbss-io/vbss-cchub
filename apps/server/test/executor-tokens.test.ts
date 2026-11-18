import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { RunRequest } from "../src/executor.js";

const FAKE = String.raw`
const argv = process.argv.slice(2);
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for await (const chunk of process.stdin) void chunk;
const mode = process.env.FAKE_TOKENS_MODE ?? "";
const session = "tokens-session";
emit({ type: "system", subtype: "hook_started", hook_event: "SessionStart", session_id: session });
emit({ type: "system", subtype: "init", session_id: session, model: "fake", mcp_servers: [] });
if (mode === "env") {
  emit({ type: "result", subtype: "success", is_error: false, session_id: session, result: process.env.HUB_GUARD_POLICY ?? "none", permission_denials: [] });
  process.exit(0);
}
const turn = (id) => {
  emit({ type: "stream_event", session_id: session, event: { type: "message_start", message: { id, usage: { input_tokens: 400, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 1 } } } });
  emit({ type: "stream_event", session_id: session, event: { type: "message_delta", usage: { output_tokens: 50 } } });
  emit({ type: "assistant", session_id: session, message: { id, model: "fake", usage: { input_tokens: 400, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 50 }, content: [{ type: "text", text: "step" }] } });
};
if (mode === "turns") {
  turn("m1");
  turn("m2");
  await sleep(50);
  for (let i = 3; i <= 40; i += 1) { turn("m" + i); await sleep(20); }
}
if (mode === "hang") { turn("m1"); turn("m1"); await sleep(20000); }
if (mode === "crash") { turn("m1"); process.stderr.write("boom\n"); process.exit(3); }
if (mode === "silent") { await sleep(20000); }
if (mode === "maxturns") { turn("m1"); emit({ type: "result", subtype: "error_max_turns", is_error: true, session_id: session, errors: ["max turns"], usage: { input_tokens: 400, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 50 } }); process.exit(1); }
emit({ type: "result", subtype: "success", is_error: false, session_id: session, result: "done", permission_denials: [], usage: { input_tokens: 300, cache_creation_input_tokens: 10, cache_read_input_tokens: 1000, output_tokens: 120 } });
`;

const dataDir = mkdtempSync(join(tmpdir(), "cch-exec-tokens-"));
const fakePath = join(dataDir, "fake-tokens.mjs");
writeFileSync(fakePath, FAKE);

process.env.HUB_DATA_DIR = dataDir;
process.env.HUB_HOME = join(dataDir, "home");
process.env.HUB_PORT = "4398";
process.env.HUB_CLAUDE_BIN = process.execPath;
process.env.HUB_CLAUDE_ARGS_PREFIX = JSON.stringify([fakePath]);
process.env.HUB_CODEX_BIN = process.execPath;
process.env.HUB_CODEX_ARGS_PREFIX = JSON.stringify([fakePath]);
process.env.HUB_SKIP = "1";
delete process.env.HUB_RESOURCE_DIR;

type Executor = typeof import("../src/executor.js");
let runTask: Executor["runTask"];

const request = (overrides: Partial<RunRequest>): RunRequest => ({
  runner: "claude",
  cwd: dataDir,
  addDirs: [],
  prompt: "count",
  systemContext: null,
  model: null,
  permissionMode: null,
  sandbox: null,
  sessionId: null,
  resumeSessionId: null,
  ...overrides,
});

async function inMode<T>(mode: string, fn: () => Promise<T>): Promise<T> {
  process.env.FAKE_TOKENS_MODE = mode;
  try {
    return await fn();
  } finally {
    delete process.env.FAKE_TOKENS_MODE;
  }
}

before(async () => {
  ({ runTask } = await import("../src/executor.js"));
});

after(() => {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("guard policy plumbing", () => {
  it("hands the run policy to the guard hook and never inherits one from the hub", async () => {
    const policy = { mcp: ["alpha"], roots: [{ path: dataDir, file: false, exclude: [] }], deny: [join(dataDir, "data")] };
    process.env.HUB_SHARE_ENV_PASSTHROUGH = "FAKE_TOKENS_MODE,HUB_GUARD_POLICY";
    process.env.HUB_GUARD_POLICY = "inherited";
    try {
      const passed = await inMode("env", () => runTask(request({ guard: "readonly", guardPolicy: policy, shareLabel: "operations" })));
      assert.equal(passed.status, "completed", passed.error ?? "");
      assert.deepEqual(JSON.parse(passed.result ?? "null"), policy);
      const stripped = await inMode("env", () => runTask(request({ guard: "readonly", shareLabel: "share" })));
      assert.equal(stripped.result, "none");
    } finally {
      delete process.env.HUB_SHARE_ENV_PASSTHROUGH;
      delete process.env.HUB_GUARD_POLICY;
    }
  });
});

describe("counted tokens on every exit path", () => {
  it("uses the per-message cap formula on a token-limit stop and fills the run telemetry from the stream", async () => {
    const out = await inMode("turns", () => runTask(request({ maxTokens: 1000 })));
    assert.equal(out.status, "failed");
    assert.equal(out.stopReason, "token-limit");
    const counted = out.countedTokens ?? 0;
    assert.ok(counted > 1000 && counted <= 1100, `counted ${counted}`);
    assert.ok((out.tokensIn ?? 0) >= 5500 + 5000, `tokensIn ${out.tokensIn}`);
    assert.ok((out.tokensOut ?? 0) >= 51, `tokensOut ${out.tokensOut}`);
  });

  it("keeps the counter and the last known telemetry when the run is aborted", async () => {
    const controller = new AbortController();
    const running = inMode("hang", () => runTask(request({ signal: controller.signal })));
    await new Promise((resolve) => setTimeout(resolve, 600));
    controller.abort(new Error("timed out after 1 min"));
    const out = await running;
    assert.equal(out.status, "cancelled");
    assert.equal(out.error, "timed out after 1 min");
    assert.equal(out.countedTokens, 550);
    assert.equal(out.tokensIn, 5500);
    assert.equal(out.tokensOut, 50);
  });

  it("counts a crash after usage and a max-turns stop", async () => {
    const crash = await inMode("crash", () => runTask(request({})));
    assert.equal(crash.status, "failed");
    assert.equal(crash.countedTokens, 550);
    const turns = await inMode("maxturns", () => runTask(request({})));
    assert.equal(turns.stopReason, "turn-limit");
    assert.equal(turns.countedTokens, 550);
    assert.equal(turns.tokensIn, 5500);
  });

  it("falls back to the final usage without stream events and reports unknown without any usage", async () => {
    const done = await runTask(request({}));
    assert.equal(done.status, "completed");
    assert.equal(done.countedTokens, 430);
    assert.equal(done.tokensIn, 1310);
    assert.equal(done.tokensOut, 120);
    const controller = new AbortController();
    const running = inMode("silent", () => runTask(request({ signal: controller.signal })));
    await new Promise((resolve) => setTimeout(resolve, 400));
    controller.abort();
    const silent = await running;
    assert.equal(silent.status, "cancelled");
    assert.equal(silent.countedTokens, null);
    assert.equal(silent.tokensIn, null);
    assert.equal(silent.tokensOut, null);
  });

  it("leaves codex runs without a counter", async () => {
    const out = await runTask(request({ runner: "codex" }));
    assert.equal(out.countedTokens, null);
  });
});
