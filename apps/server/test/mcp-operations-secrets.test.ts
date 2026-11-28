import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { sandboxEnv, serverDir } from "./helpers.js";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";

const box = s2Sandbox("cch-mcp-secrets-", { HUB_DELEGATION: "1" });

type Mask = typeof import("../src/operations/source-mask.js");
type Store = typeof import("../src/operations/store.js");
let mask: Mask;
let store: Store;
let hub: S2Hub;
let dbHandle: import("better-sqlite3").Database;
let sourceId: string;

const BASE = "/delegation/operations";
const TOKEN = "sk-live-abcdefghijklmnopqrstuvwx";
const FLAG_SECRET = "flagsecret123456";
const NEXT_SECRET = "nextsecret123456";
const GH_TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123";
const COMMAND_SECRET = "cmdsecret123456";
const SECRETS = [TOKEN, FLAG_SECRET, NEXT_SECRET, GH_TOKEN, COMMAND_SECRET, "db-pass-9988"];

const secretConfig = (): Record<string, unknown> => ({
  kind: "mcp",
  serverName: "demo-source",
  command: `node server.mjs --password=${COMMAND_SECRET}`,
  args: ["serve", `--api-key=${FLAG_SECRET}`, "--token", NEXT_SECRET, GH_TOKEN, "--region", "eu-1"],
  env: { API_TOKEN: TOKEN, DB_URL: "mongodb://reader:db-pass-9988@db.example.net/x", MODE: "fast", EMPTY_ONE: "" },
  envFile: "/work/demo.env",
});

const runMcp = (messages: Record<string, unknown>[]): Promise<{ id: number; result?: { content: { text: string }[]; isError: boolean } }[]> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(serverDir, "src", "mcp.ts")], {
      cwd: serverDir,
      env: sandboxEnv(box, { HUB_URL: hub.web.base }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.on("error", reject);
    child.on("close", () => {
      const replies = out
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as { id: number; result?: { content: { text: string }[]; isError: boolean } });
      resolve(replies.sort((a, b) => a.id - b.id));
    });
    child.stdin.end(messages.map((message, index) => JSON.stringify({ jsonrpc: "2.0", id: index + 1, ...message })).join("\n") + "\n");
  });

const tool = async (name: string, args: Record<string, unknown>): Promise<string> => {
  const [reply] = await runMcp([{ method: "tools/call", params: { name, arguments: args } }]);
  assert.equal(reply?.result?.isError, false, reply?.result?.content[0]?.text);
  return reply?.result?.content[0]?.text ?? "";
};

const leaks = (text: string): string[] => SECRETS.filter((secret) => text.includes(secret));

before(async () => {
  mask = await import("../src/operations/source-mask.js");
  store = await import("../src/operations/store.js");
  dbHandle = (await import("../src/db.js")).db;
  hub = await s2StartHub(box);
  const res = await hub.http("PUT", "/delegation/settings", { features: { operations: true } });
  assert.equal(res.status, 200, res.text);
  sourceId = store.createSource({ name: "Leaky", kind: "mcp", projects: [], mode: "investigation", config: secretConfig() as never }).id;
});

after(async () => {
  await hub.close();
  if (dbHandle.open) dbHandle.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

describe("masking source configs", () => {
  it("shows env as key names only and masks credential-looking args and commands", () => {
    const masked = mask.maskSecrets({ id: "s1", config: secretConfig() }) as { config: { env: Record<string, string>; args: string[]; command: string; envFile: string } };
    assert.deepEqual(masked.config.env, { API_TOKEN: "[set]", DB_URL: "[set]", MODE: "[set]", EMPTY_ONE: "" });
    assert.deepEqual(masked.config.args, ["serve", "--api-key=[redacted]", "--token", "[redacted]", "[redacted]", "--region", "eu-1"]);
    assert.equal(masked.config.command, "node server.mjs --password=[redacted]");
    assert.equal(masked.config.envFile, "/work/demo.env");
    assert.deepEqual(leaks(JSON.stringify(masked)), []);
  });

  it("walks arrays and nested objects and leaves other configs and values alone", () => {
    const path = { kind: "path", path: "/data", excludePaths: ["a/"] };
    const out = mask.maskSecrets([{ source: { config: secretConfig() }, check: { ok: true } }, { config: path }, "text", 4, null]) as Record<string, unknown>[];
    assert.deepEqual(leaks(JSON.stringify(out)), []);
    assert.deepEqual(out[1], { config: path });
    assert.deepEqual(out.slice(2), ["text", 4, null]);
    assert.equal(mask.maskSecrets("plain"), "plain");
  });

  it("keeps configs without credentials unchanged and tolerates odd shapes", () => {
    const clean = { kind: "mcp", command: "node server.mjs", args: ["serve", "--region", "eu-1"], env: { MODE: "fast" }, envFile: null };
    const out = mask.maskSecrets(clean) as typeof clean;
    assert.deepEqual(out.args, clean.args);
    assert.equal(out.command, clean.command);
    assert.deepEqual(out.env, { MODE: "[set]" });
    const odd = mask.maskSecrets({ kind: "mcp", env: { A: 3 }, args: [1, 2] }) as { env: unknown; args: unknown };
    assert.deepEqual(odd, { kind: "mcp", env: { A: "[redacted]" }, args: ["[redacted]", "[redacted]"] });
  });
});

describe("the Hub masks only when asked", () => {
  it("returns the stored config without the header and a masked one with it", async () => {
    const plain = await hub.http("GET", `${BASE}/sources/${sourceId}`);
    assert.ok(leaks(plain.text).length > 0, "the UI still gets the stored config");
    const masked = await hub.http("GET", `${BASE}/sources/${sourceId}`, undefined, { [mask.MASK_HEADER]: mask.MASK_HEADER_VALUE });
    assert.deepEqual(leaks(masked.text), []);
    const config = (masked.json as { config: { env: Record<string, string>; args: string[] } }).config;
    assert.equal(config.env.API_TOKEN, "[set]");
    assert.equal(config.args[1], "--api-key=[redacted]");
    const list = await hub.http("GET", `${BASE}/sources`, undefined, { [mask.MASK_HEADER]: mask.MASK_HEADER_VALUE });
    assert.deepEqual(leaks(list.text), []);
    const other = await hub.http("GET", `${BASE}/sources/${sourceId}`, undefined, { [mask.MASK_HEADER]: "0" });
    assert.ok(leaks(other.text).length > 0);
  });
});

describe("cchub Operations tools never print secrets", () => {
  it("ops_get on a source", async () => {
    const text = await tool("ops_get", { what: "sources", id: sourceId });
    assert.deepEqual(leaks(text), []);
    const config = (JSON.parse(text) as { config: { env: Record<string, string>; args: string[]; envFile: string } }).config;
    assert.deepEqual(Object.keys(config.env), ["API_TOKEN", "DB_URL", "MODE", "EMPTY_ONE"]);
    assert.equal(config.env.API_TOKEN, "[set]");
    assert.equal(config.envFile, "/work/demo.env");
    assert.ok(config.args.includes("--api-key=[redacted]"));
  });

  it("ops_save_source (update) and ops_list sources", async () => {
    const saved = await tool("ops_save_source", { id: sourceId, name: "Leaky renamed" });
    assert.deepEqual(leaks(saved), []);
    assert.equal((JSON.parse(saved) as { name: string }).name, "Leaky renamed");
    assert.deepEqual(leaks(await tool("ops_list", { what: "sources" })), []);
    assert.deepEqual(leaks(await tool("ops_status", {})), []);
  });
});
