import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { sandboxEnv, serverDir } from "./helpers.js";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";

const box = s2Sandbox("cch-mcp-mask-", { HUB_DELEGATION: "1" });

type Mask = typeof import("../src/operations/source-mask.js");
type Store = typeof import("../src/operations/store.js");
let mask: Mask;
let store: Store;
let hub: S2Hub;
let dbHandle: import("better-sqlite3").Database;
let sourceId: string;
let roundId: string;

const BASE = "/delegation/operations";
const ASK = { "x-cchub-mask-secrets": "1" };
const TOKEN = "sk-live-abcdefghijklmnopqrstuvwx";
const DB_PASSWORD = "hunter22222";
const ECHO = "echo-secret-value-77";

const config = (): Record<string, unknown> => ({
  kind: "mcp",
  serverName: "demo-source",
  command: "node server.mjs --password=cmdsecret123456",
  args: ["serve", "--api-key=flagsecret123456", "--token", "nextsecret123456", "--region", "eu-1"],
  env: { API_TOKEN: TOKEN, ECHOED: ECHO, MODE: "fast", EMPTY_ONE: "" },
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

const tool = async (name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> => {
  const [reply] = await runMcp([{ method: "tools/call", params: { name, arguments: args } }]);
  return { isError: reply?.result?.isError ?? true, text: reply?.result?.content[0]?.text ?? "" };
};

interface StoredConfig {
  env: Record<string, string>;
  args: string[];
  command: string;
  envFile: string | null;
}

const stored = (): StoredConfig => (store.getSource(roundId)?.config ?? {}) as unknown as StoredConfig;

const roundConfig = (): Record<string, unknown> => ({
  kind: "mcp",
  serverName: "round-source",
  command: "node server.mjs --db-password=cmdsecret123456",
  args: ["serve", "--db-password=Pw1234abcd", "--key", "KeyValue9999", "--region", "eu-1"],
  env: { API_TOKEN: TOKEN, ECHOED: ECHO, MODE: "fast", EMPTY_ONE: "" },
  envFile: "/work/demo.env",
});

before(async () => {
  mask = await import("../src/operations/source-mask.js");
  store = await import("../src/operations/store.js");
  dbHandle = (await import("../src/db.js")).db;
  hub = await s2StartHub(box);
  const res = await hub.http("PUT", "/delegation/settings", { features: { operations: true } });
  assert.equal(res.status, 200, res.text);
  sourceId = store.createSource({ name: "Echo", kind: "mcp", projects: [], mode: "investigation", config: config() as never }).id;
  roundId = store.createSource({ name: "Roundtrip", kind: "mcp", projects: [], mode: "investigation", config: roundConfig() as never }).id;
});

after(async () => {
  await hub.close();
  if (dbHandle.open) dbHandle.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

interface MaskedConfig {
  env: unknown;
  args: unknown;
  command: unknown;
  envFile: unknown;
}

const maskedConfig = (input: Record<string, unknown>): MaskedConfig => (mask.maskSecrets({ id: "s", config: input }) as { config: MaskedConfig }).config;

describe("the mask is as wide as the Hub detectors and fails closed", () => {
  const cases: [string, string[], string[]][] = [
    ["a flag whose name ends in password", ["--db-password=Pw1234abcd"], ["--db-password=[redacted]"]],
    ["a bare key flag", ["--key=KeyValue9999"], ["--key=[redacted]"]],
    ["a flag with a separate auth value", ["--auth", "AuthValue9999", "--region", "eu-1"], ["--auth", "[redacted]", "--region", "eu-1"]],
    ["a short -p flag with a separate value", ["-p", "ShortPw9999", "serve"], ["-p", "[redacted]", "serve"]],
    ["an api key flag with a separate value", ["--api-key", "ApiKey99999"], ["--api-key", "[redacted]"]],
    ["a connection string argument", ["Server=db;Password=ConnPw9999;Database=x"], ["Server=db;Password=[redacted];Database=x"]],
    ["an assignment of a secret variable", ["PGPASSWORD=PgPw99999", "psql"], ["PGPASSWORD=[redacted]", "psql"]],
    ["a standalone token", ["ghp_abcdefghijklmnopqrstuvwxyz0123"], ["[redacted]"]],
    ["a credential flag followed by another flag", ["--token", "--region", "eu-1"], ["--token", "--region", "eu-1"]],
    ["plain pieces", ["serve", "--region", "eu-1", "--port", "8080"], ["serve", "--region", "eu-1", "--port", "8080"]],
  ];
  for (const [label, args, expected] of cases) {
    it(`masks ${label}`, () => {
      const masked = maskedConfig({ kind: "mcp", command: "node", args, env: {} });
      assert.deepEqual(masked.args, expected);
    });
  }

  it("masks secrets in the command, whatever form they take", () => {
    const masked = maskedConfig({
      kind: "mcp",
      command: `PGPASSWORD=PgPw99999 node srv.mjs --db-password=Pw1234abcd --key KeyValue9999 "Server=db;Password=${DB_PASSWORD};" -p ShortPw9999 --region eu-1`,
      args: [],
      env: {},
    });
    const command = String(masked.command);
    for (const secret of ["PgPw99999", "Pw1234abcd", "KeyValue9999", DB_PASSWORD, "ShortPw9999"]) assert.equal(command.includes(secret), false, secret);
    assert.ok(command.includes("--region eu-1") && command.includes("node srv.mjs"));
  });

  it("masks non-string values and unparseable shapes entirely", () => {
    const masked = maskedConfig({ kind: "mcp", command: 5, args: [1, "serve", { x: 1 }], env: { A: 3, B: null, C: ["x"], D: "" }, envFile: 7 });
    assert.equal(masked.command, "[redacted]");
    assert.deepEqual(masked.args, ["[redacted]", "serve", "[redacted]"]);
    assert.deepEqual(masked.env, { A: "[redacted]", B: "[redacted]", C: "[redacted]", D: "" });
    assert.equal(masked.envFile, "[redacted]");
    const shapes = maskedConfig({ kind: "mcp", command: "node", args: "--token abc", env: "A=secretvalue" });
    assert.equal(shapes.args, "[redacted]");
    assert.equal(shapes.env, "[redacted]");
    assert.equal(maskedConfig({ kind: "mcp" }).env, "[redacted]");
  });

  it("keeps masking a record that carries a config and walks into it", () => {
    const record = mask.maskSecrets({ id: "s1", kind: "mcp", config: config() }) as { config: { env: Record<string, string>; args: string[] } };
    assert.equal(record.config.env.API_TOKEN, "[set]");
    assert.ok(record.config.args.includes("--api-key=[redacted]"));
  });
});

describe("text echoed by a source's server", () => {
  it("redacts the env values of that source, 6 characters or longer, in every text field", () => {
    const answer = mask.maskSecrets({
      sourceId,
      status: "failed",
      error: `cannot connect with ${ECHO} to the host`,
      notes: [`token ${TOKEN} expired`, `mode fast is on`, { deep: `again ${ECHO}` }],
    }) as { error: string; notes: (string | { deep: string })[] };
    assert.equal(answer.error, "cannot connect with [redacted] to the host");
    assert.equal(answer.notes[0], "token [redacted] expired");
    assert.equal(answer.notes[1], "mode fast is on");
    assert.deepEqual(answer.notes[2], { deep: "again [redacted]" });
  });

  it("uses the config of a source record, a {source, check} pair and a snapshot-like node", () => {
    const record = { id: sourceId, config: config(), lastCheck: { summary: `bad ${ECHO}`, problems: [`p ${TOKEN}`] } };
    const masked = mask.maskSecrets(record) as typeof record;
    assert.equal(masked.lastCheck.summary, "bad [redacted]");
    assert.deepEqual(masked.lastCheck.problems, ["p [redacted]"]);
    const pair = mask.maskSecrets({ source: { id: sourceId, config: config() }, check: { problems: [`x ${ECHO}`] } }) as { check: { problems: string[] } };
    assert.deepEqual(pair.check.problems, ["x [redacted]"]);
    const snapshot = mask.maskSecrets({ id: "snap", sourceId, notes: [`note ${ECHO}`], series: [{ metric: `m-${TOKEN}` }] }) as { notes: string[]; series: { metric: string }[] };
    assert.deepEqual(snapshot.notes, ["note [redacted]"]);
    assert.equal(snapshot.series[0]?.metric, `m-${TOKEN}`, "series names are data, not diagnostics");
  });

  it("does not touch the same words in an answer that belongs to no source, nor short values", () => {
    const plain = mask.maskSecrets({ title: `the ${ECHO} word and fast mode`, body: "fast" }) as { title: string; body: string };
    assert.equal(plain.title, `the ${ECHO} word and fast mode`);
    assert.equal(plain.body, "fast");
    const scoped = mask.maskSecrets({ sourceId, text: "fast and EMPTY" }) as { text: string };
    assert.equal(scoped.text, "fast and EMPTY");
  });

  it("never rewrites text by pattern: only exact env values of the source are replaced", () => {
    const text = {
      sourceId,
      reason: `connection failed: Server=db;Password=${DB_PASSWORD};Port=1`,
      log: "started with --db-password=Pw1234abcd and --key value, utm_keyword=abc author=me password=\nghp_abcdefghijklmnopqrstuvwxyz0123",
      short: "ok",
    };
    assert.deepEqual(mask.maskSecrets(text), text);
    assert.deepEqual(mask.maskSecrets({ ...text, sourceId: undefined }), { ...text, sourceId: undefined });
  });

  it("is applied by the Hub only when asked, and only to Operations answers", async () => {
    store.recordSourceCheck(sourceId, "degraded", { ok: false, connectionChecked: true, checkedAt: Date.now(), summary: `failed with ${ECHO}`, tools: [], health: null, problems: [`rejected ${TOKEN}`] });
    const plain = await hub.http("GET", `${BASE}/sources/${sourceId}`);
    assert.ok(plain.text.includes(ECHO) && plain.text.includes(TOKEN), "the UI path is unchanged");
    const masked = await hub.http("GET", `${BASE}/sources/${sourceId}`, undefined, ASK);
    for (const secret of [ECHO, TOKEN, "flagsecret123456", "cmdsecret123456", "nextsecret123456"]) assert.equal(masked.text.includes(secret), false, secret);
    const list = await hub.http("GET", `${BASE}/sources`, undefined, ASK);
    assert.equal(list.text.includes(ECHO), false);
    const guide = await hub.http("GET", `${BASE}/setup-guide`, undefined, ASK);
    assert.equal((guide.json as { markdown: string }).markdown.includes("[set]"), true);
    const status = await tool("ops_status", {});
    assert.equal(status.text.includes(ECHO) || status.text.includes(TOKEN), false);
  });
});

describe("identity and config fields of a source are never rewritten", () => {
  const REGION = "production-eu";
  let identityId: string;

  const identityConfig = (): Record<string, unknown> => ({
    kind: "mcp",
    serverName: "production-eu",
    command: "node production-eu.mjs --mode collect",
    args: ["--region", REGION, "--kind", "collect"],
    env: { API_TOKEN: TOKEN, KIND_HINT: "collect", REGION },
    envFile: "/work/production-eu.env",
  });

  before(() => {
    identityId = store.createSource({ name: `Stripe ${REGION}`, kind: "mcp", projects: [REGION], mode: "collect", config: identityConfig() as never }).id;
    store.recordSourceCheck(identityId, "degraded", { ok: false, connectionChecked: true, checkedAt: 1234, summary: `region ${REGION} failed`, tools: [], health: null, problems: [`cannot reach ${REGION}`, `mode collect is on`] });
  });

  it("keeps name, mode, kind, state, projects, serverName, command, args and paths as stored while diagnostics are redacted", async () => {
    const got = JSON.parse((await tool("ops_get", { what: "sources", id: identityId })).text) as Record<string, unknown> & { config: Record<string, unknown>; lastCheck: { summary: string; problems: string[] } };
    assert.equal(got.name, `Stripe ${REGION}`);
    assert.equal(got.mode, "collect");
    assert.equal(got.kind, "mcp");
    assert.equal(got.state, "degraded");
    assert.deepEqual(got.projects, [REGION]);
    assert.equal(got.config.serverName, REGION);
    assert.equal(got.config.command, "node production-eu.mjs --mode collect");
    assert.deepEqual(got.config.args, ["--region", REGION, "--kind", "collect"]);
    assert.equal(got.config.envFile, "/work/production-eu.env");
    assert.equal(got.lastCheck.summary, "region [redacted] failed");
    assert.deepEqual(got.lastCheck.problems, ["cannot reach [redacted]", "mode [redacted] is on"]);
  });

  it("round trips the whole record get then save with every non-config field byte-identical in the store", async () => {
    const before = JSON.stringify(store.getSource(identityId));
    const got = JSON.parse((await tool("ops_get", { what: "sources", id: identityId })).text) as { name: string; mode: string; projects: string[]; config: unknown };
    const saved = await tool("ops_save_source", { id: identityId, name: got.name, mode: got.mode, projects: got.projects, config: got.config });
    assert.equal(saved.isError, false, saved.text);
    const after = store.getSource(identityId);
    assert.equal(after?.name, `Stripe ${REGION}`);
    assert.equal(after?.mode, "collect");
    assert.deepEqual(after?.projects, [REGION]);
    assert.deepEqual(after?.config, identityConfig());
    const strip = (record: string): Record<string, unknown> => {
      const { updatedAt: _updatedAt, ...rest } = JSON.parse(record) as Record<string, unknown>;
      return rest;
    };
    assert.deepEqual(strip(JSON.stringify(after)), strip(before));
  });

  it("applies the exact-value redaction only to the allowlisted diagnostic fields", () => {
    const node = {
      sourceId: identityId,
      id: REGION,
      name: REGION,
      kind: REGION,
      mode: "collect",
      state: REGION,
      projects: [REGION],
      serverName: REGION,
      path: `/data/${REGION}`,
      problems: [REGION],
      detail: REGION,
      details: { nested: REGION },
      error: REGION,
      reason: REGION,
      notes: [REGION],
      summary: REGION,
    };
    const masked = mask.maskSecrets(node) as Record<string, unknown>;
    for (const field of ["problems", "detail", "error", "reason", "notes", "summary"]) assert.ok(JSON.stringify(masked[field]).includes("[redacted]"), field);
    assert.deepEqual(masked.details, { nested: "[redacted]" });
    for (const field of ["id", "name", "kind", "mode", "state", "projects", "serverName", "path", "sourceId"]) assert.deepEqual(masked[field], node[field as keyof typeof node], field);
  });

  it("redacts an activity item title that carries the source in refs, and nothing else of it", async () => {
    const item = { kind: "collection", id: "run-1", at: 1, agentId: null, title: `Collection of Name - snapshot unavailable ${ECHO}`, status: "failed", investigationId: null, refs: { sourceId, snapshotId: null } };
    const masked = mask.maskSecrets([item]) as (typeof item)[];
    assert.equal(masked[0]?.title, "Collection of Name - snapshot unavailable [redacted]");
    assert.deepEqual({ ...masked[0], title: "" }, { ...item, title: "" });
    const collect = await import("../src/operations/collect-store.js");
    collect.insertCollectionRun({ sourceId, startedAt: Date.now(), finishedAt: Date.now(), status: "failed", snapshotId: null, error: `snapshot unavailable ${ECHO}`, changes: null });
    const plain = await hub.http("GET", `${BASE}/activity`);
    assert.ok(plain.text.includes(ECHO));
    const asked = await hub.http("GET", `${BASE}/activity`, undefined, ASK);
    assert.equal(asked.text.includes(ECHO), false);
    assert.ok(asked.text.includes("snapshot unavailable [redacted]"));
  });
});

describe("free text of everything that is not a source passes through untouched", () => {
  const OBJECTIVE = "Compare utm_keyword=abc with author=me sessions; sort with --key value; check password= handling and --api-key abc";
  const INSTRUCTIONS = "Use token=xyz in examples, never real ones; flag -p 8080 as the port\nsecond line: Server=db;Password=notreal;";
  let agentId: string;
  let chainId: string;
  let reportId: string;
  let decisionId: string;

  before(async () => {
    const validation = await import("../src/operations/validation.js");
    const chains = await import("../src/operations/chain-store.js");
    const decisions = await import("../src/operations/decision-store.js");
    agentId = store.createAgent("Texty", validation.parseAgentConfig({ objective: OBJECTIVE, instructions: INSTRUCTIONS })).id;
    const other = store.createAgent("Second", validation.parseAgentConfig({ objective: "second" })).id;
    chainId = chains.createChain("Texty chain", { description: OBJECTIVE, stages: [{ agents: [agentId] }, { agents: [other] }], schedule: null, onFailure: "continue" }).id;
    reportId = store.createReport({ agentId, title: "Report utm_keyword=abc", body: `${OBJECTIVE}\n${INSTRUCTIONS}` }).id;
    const raised = decisions.raiseDecision({ reportId, agentId, projects: [], question: `Keep --key value and password= as is? utm_keyword=abc`, options: ["yes", "author=me"], owner: null, due: null });
    decisionId = raised?.decision.id ?? "";
  });

  it("returns the same bytes with and without the mask header", async () => {
    for (const path of ["/agents", `/agents/${agentId}`, "/chains", `/chains/${chainId}`, "/reports", `/reports/${reportId}`, "/decisions", `/decisions/${decisionId}`, "/projects", "/overview"]) {
      const plain = await hub.http("GET", `${BASE}${path}`);
      const masked = await hub.http("GET", `${BASE}${path}`, undefined, ASK);
      assert.equal(plain.status, 200, path);
      assert.equal(masked.text, plain.text, path);
    }
    const guide = await hub.http("GET", `${BASE}/setup-guide`);
    assert.equal((await hub.http("GET", `${BASE}/setup-guide`, undefined, ASK)).text, guide.text);
    const presets = await hub.http("GET", `${BASE}/presets`);
    assert.equal((await hub.http("GET", `${BASE}/presets`, undefined, ASK)).text, presets.text);
  });

  it("keeps the texts of an agent byte-identical through ops_get then ops_save_agent", async () => {
    const got = JSON.parse((await tool("ops_get", { what: "agents", id: agentId })).text) as { name: string; config: { objective: string; instructions: string } };
    assert.equal(got.config.objective, OBJECTIVE);
    const saved = await tool("ops_save_agent", { id: agentId, name: got.name, config: got.config });
    assert.equal(saved.isError, false, saved.text);
    const after = store.getAgent(agentId)?.config;
    assert.equal(after?.objective, OBJECTIVE);
    assert.equal(after?.instructions, INSTRUCTIONS);
  });

  it("keeps the texts of a chain byte-identical through ops_get then ops_save_chain", async () => {
    const chains = await import("../src/operations/chain-store.js");
    const got = JSON.parse((await tool("ops_get", { what: "chains", id: chainId })).text) as { name: string; config: { description: string } };
    assert.equal(got.config.description, OBJECTIVE);
    const saved = await tool("ops_save_chain", { id: chainId, name: got.name, config: got.config });
    assert.equal(saved.isError, false, saved.text);
    assert.equal(chains.getChain(chainId)?.config.description, OBJECTIVE);
  });

  it("returns reports and decisions to the model as they are stored", async () => {
    const report = JSON.parse((await tool("ops_get", { what: "reports", id: reportId })).text) as { title: string; body: string };
    assert.equal(report.title, "Report utm_keyword=abc");
    assert.equal(report.body, `${OBJECTIVE}\n${INSTRUCTIONS}`);
    const decision = JSON.parse((await tool("ops_get", { what: "decisions", id: decisionId })).text) as { question: string; options: string[] };
    assert.equal(decision.question, "Keep --key value and password= as is? utm_keyword=abc");
    assert.deepEqual(decision.options, ["yes", "author=me"]);
  });
});

describe("saving back what ops_get returned", () => {
  it("restores stored env values, args and command: get, edit args, save leaves the secrets untouched", async () => {
    const got = await tool("ops_get", { what: "sources", id: roundId });
    assert.equal(got.isError, false);
    const view = JSON.parse(got.text) as { config: { env: Record<string, string>; args: string[]; command: string } };
    assert.equal(view.config.env.API_TOKEN, "[set]");
    const next = { ...view.config, args: view.config.args.map((arg) => (arg === "eu-1" ? "us-2" : arg)) };
    const saved = await tool("ops_save_source", { id: roundId, config: next });
    assert.equal(saved.isError, false, saved.text);
    const after = stored();
    assert.equal(after.env.API_TOKEN, TOKEN);
    assert.equal(after.env.ECHOED, ECHO);
    assert.equal(after.env.MODE, "fast");
    assert.equal(after.env.EMPTY_ONE, "");
    assert.deepEqual(after.args, ["serve", "--db-password=Pw1234abcd", "--key", "KeyValue9999", "--region", "us-2"]);
    assert.equal(after.command, "node server.mjs --db-password=cmdsecret123456");
    assert.equal(after.envFile, "/work/demo.env");
    assert.equal(saved.text.includes(TOKEN), false);
  });

  it("restores secrets when the model inserts, removes or reorders the other args", async () => {
    const got = JSON.parse((await tool("ops_get", { what: "sources", id: roundId })).text) as { config: { env: Record<string, string>; args: string[] } };
    const args = ["--verbose", ...got.config.args.filter((arg) => arg !== "serve")];
    const saved = await tool("ops_save_source", { id: roundId, config: { ...got.config, args } });
    assert.equal(saved.isError, false, saved.text);
    assert.deepEqual(stored().args, ["--verbose", "--db-password=Pw1234abcd", "--key", "KeyValue9999", "--region", "us-2"]);
    await tool("ops_save_source", { id: roundId, config: { ...got.config, args: ["serve", ...args.slice(1)] } });
    assert.equal(stored().args[0], "serve");
  });

  it("restores a command that was edited around its masked piece", async () => {
    const got = JSON.parse((await tool("ops_get", { what: "sources", id: roundId })).text) as { config: { command: string } };
    const command = `node other.mjs ${got.config.command.split(" ").slice(2).join(" ")}`;
    const saved = await tool("ops_save_source", { id: roundId, config: { ...(JSON.parse((await tool("ops_get", { what: "sources", id: roundId })).text) as { config: object }).config, command } });
    assert.equal(saved.isError, false, saved.text);
    assert.equal(stored().command, "node other.mjs --db-password=cmdsecret123456");
    await tool("ops_save_source", { id: roundId, config: { ...(JSON.parse((await tool("ops_get", { what: "sources", id: roundId })).text) as { config: object }).config, command: "node server.mjs --db-password=[redacted]" } });
    assert.equal(stored().command, "node server.mjs --db-password=cmdsecret123456");
  });

  it("refuses a [set] on a key that has no stored value, and a new source, with the same message", async () => {
    const got = JSON.parse((await tool("ops_get", { what: "sources", id: roundId })).text) as { config: { env: Record<string, string> } };
    const newKey = await tool("ops_save_source", { id: roundId, config: { ...got.config, env: { ...got.config.env, BRAND_NEW: "[set]" } } });
    assert.equal(newKey.isError, true);
    assert.match(newKey.text, /^replace \[set\] with the real value, or keep secrets in the env file\n/);
    assert.equal(stored().env.BRAND_NEW, undefined);
    const created = await tool("ops_save_source", { name: "Fresh", mode: "investigation", config: { ...got.config, env: { API_TOKEN: "[set]" } } });
    assert.equal(created.isError, true);
    assert.match(created.text, /replace \[set\] with the real value/);
    assert.equal(store.listSources().some((source) => source.name === "Fresh"), false);
    const unknownArg = await tool("ops_save_source", { id: roundId, config: { ...got.config, args: ["--token=[redacted]"] } });
    assert.equal(unknownArg.isError, true);
    assert.match(unknownArg.text, /replace \[set\]/);
    assert.equal(stored().args.includes("--token=[redacted]"), false);
  });

  it("keeps working for a person who really edits a value: real values are saved as given", async () => {
    const got = JSON.parse((await tool("ops_get", { what: "sources", id: roundId })).text) as { config: { env: Record<string, string> } };
    const saved = await tool("ops_save_source", { id: roundId, config: { ...got.config, env: { ...got.config.env, MODE: "slow" } } });
    assert.equal(saved.isError, false, saved.text);
    assert.equal(stored().env.MODE, "slow");
    assert.equal(stored().env.API_TOKEN, TOKEN);
  });
});

describe("unmasking edge cases", () => {
  const stor = config();

  it("passes configs that are not mcp, have no tokens or are not objects through unchanged", () => {
    const path = { kind: "path", path: "/data" };
    assert.deepEqual(mask.unmaskConfig(path, null), path);
    assert.equal(mask.unmaskConfig("text", null), "text");
    const clean = { kind: "mcp", command: "node", args: ["a"], env: { A: "1" }, envFile: null };
    assert.deepEqual(mask.unmaskConfig(clean, stor), clean);
  });

  it("restores a whole masked env, args, command or envFile and refuses them without a stored value", () => {
    const whole = mask.unmaskConfig({ kind: "mcp", command: "[redacted]", args: "[redacted]", env: "[redacted]", envFile: "[redacted]" }, stor) as Record<string, unknown>;
    assert.deepEqual(whole, { kind: "mcp", command: stor.command, args: stor.args, env: stor.env, envFile: stor.envFile });
    for (const field of [{ command: "[redacted]" }, { args: "[redacted]" }, { env: "[redacted]" }, { envFile: "[redacted]" }, { args: ["[redacted]"] }, { command: "run --x=[redacted]" }]) {
      assert.throws(() => mask.unmaskConfig({ kind: "mcp", ...field }, null), /replace \[set\] with the real value/);
    }
  });

  it("refuses a non-string args element and a stored value that is itself a mask token", () => {
    assert.throws(() => mask.unmaskConfig({ kind: "mcp", args: ["a", 3, "[redacted]"] }, stor), /replace \[set\]/);
    const corrupted = { kind: "mcp", env: { MODE: "[set]" } };
    assert.throws(() => mask.unmaskConfig({ kind: "mcp", env: { MODE: "[set]" } }, corrupted), /replace \[set\]/);
  });
});
