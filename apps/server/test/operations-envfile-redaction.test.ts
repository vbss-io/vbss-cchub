import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fixtures } from "./helpers.js";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { AgentConfig, SourceConfig, SourceRecord } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-envredact-", { HUB_DELEGATION: "1" });

const SYNTH = join(fixtures, "operations", "synthetic-mcp.mjs");
const MONGO_PASSWORD = "Xq9-Mongo-Pass-4412";
const MONGO_URL = `mongodb+srv://appuser:${MONGO_PASSWORD}@cluster0.example.net/maindb?retryWrites=true`;
const ENCODED_PASSWORD = "p%40ss-w0rd-%2F-77";
const ENCODED_URL = `mongodb://reader:${ENCODED_PASSWORD}@db.example.net:27017/other`;
const TOKEN = "ghp_demoTokenValue1234567";
const API_KEY = "demo-api-key-abcdef123";
const CLIENT_SECRET = "demo-client-secret-xyz9";
const SECRET_VALUES = [MONGO_URL, MONGO_PASSWORD, ENCODED_URL, ENCODED_PASSWORD, TOKEN, API_KEY, CLIENT_SECRET];
const PLAIN = {
  ORGS: "vbss",
  PROJECT: "plataforma",
  LABEL: "imaginaria",
  TIMEZONE: "America/Sao_Paulo",
  FEATURES: "certificates",
  HOSTS: "vbss-portfolio.example.com",
  REPOS: "vbss-ui,vbss-services",
};

const ENV_TEXT = [
  `MONGO_PRIMARY_URL=${MONGO_URL}`,
  `MONGO_READER_URL="${ENCODED_URL}"`,
  `GITHUB_TOKEN=${TOKEN}`,
  `SEARCH_API_KEY=${API_KEY}`,
  `OAUTH_CLIENT_SECRET='${CLIENT_SECRET}'`,
  ...Object.entries(PLAIN).map(([key, value]) => `${key}=${value}`),
].join("\n");

const delegation = await import("../src/delegation-store.js");
const secrets = await import("../src/secrets.js");
const store = await import("../src/operations/store.js");
const collectStore = await import("../src/operations/collect-store.js");
const collector = await import("../src/operations/collector.js");
const check = await import("../src/operations/source-check.js");
const profile = await import("../src/operations/profile.js");
const { openMcpClient, parseEnvText } = await import("../src/operations/mcp-client.js");
const { db } = await import("../src/db.js");

const envFile = join(box.tmp, "real-world.env");

before(() => {
  delegation.updateSettings({ workspacesRoot: box.root, autonomy: "full", features: { operations: true, delegated: true } });
  writeFileSync(envFile, ENV_TEXT);
});

after(() => {
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_sources; DELETE FROM ops_snapshots; DELETE FROM ops_collection_runs; DELETE FROM ops_agents; DELETE FROM ops_agent_revisions; DELETE FROM ops_agent_runs;`);
});

const mcpConfig = (env: Record<string, string>): SourceConfig => ({ kind: "mcp", serverName: "demo-store", command: process.execPath, args: [SYNTH], env, envFile });

const makeSource = (config: SourceConfig): SourceRecord =>
  store.createSource({ name: "Real world", kind: "mcp", projects: ["acme"], config, mode: "collect" });

const agentConfig = (sources: string[]): AgentConfig => ({
  objective: "Summarise",
  expectedOutcomes: [],
  projects: [],
  sources,
  model: null,
  limits: { maxTurns: 5, maxDurationMin: 5, maxTokensPerRun: null, maxRunsPerDay: null },
  audience: null,
  outputFormat: "markdown",
  stopConditions: [],
  schedule: null,
  instructions: "",
});

describe("envFileSecrets", () => {
  const parsed = parseEnvText(ENV_TEXT);

  it("keeps secret-named values and URL credentials, never the plain configuration", () => {
    const found = secrets.envFileSecrets(parsed);
    for (const value of SECRET_VALUES) assert.ok(found.includes(value), `missing ${value}`);
    for (const value of Object.values(PLAIN)) assert.equal(found.includes(value), false, `plain value ${value} would be redacted`);
    assert.equal(found.length, new Set(found).size);
  });

  it("redacts the whole URL and the password part alone, with the decoded form too", () => {
    const found = secrets.envFileSecrets({ DATABASE_URL: "postgres://svc:pa$$word-123@host:5432/app", OTHER_URL: "https://user@host.example/x", EMPTY_URL: "https://user:@host.example/" });
    assert.deepEqual(found.sort(), ["pa$$word-123", "postgres://svc:pa$$word-123@host:5432/app"].sort());
    assert.ok(secrets.envFileSecrets({ A_URL: `mongodb://u:${ENCODED_PASSWORD}@h/x` }).includes("p@ss-w0rd-/-77"));
    assert.ok(secrets.envFileSecrets({ A_URL: "mongodb://u:100%zz@h/x" }).includes("100%zz"));
  });

  it("treats keys ending in _PAT, _PASS and _PWD, or exactly PAT, PASS and PWD, as secret", () => {
    const found = secrets.envFileSecrets({ GITHUB_PAT: "pat-value-1", DB_PASS: "pass-value-2", MONGO_PWD: "pwd-value-3", PAT: "pat-value-4", PASS: "pass-value-5", PWD: "pwd-value-6", github_pat: "pat-value-7" });
    assert.deepEqual(found.sort(), ["pass-value-2", "pass-value-5", "pat-value-1", "pat-value-4", "pat-value-7", "pwd-value-3", "pwd-value-6"]);
    const kept = secrets.envFileSecrets({ CONFIG_PATH: "/etc/app", WORK_DIR: "/work", PATIENT: "alice", BYPASS: "yes", COMPASS_URL: "https://compass.example", PATH: "/usr/bin" });
    assert.deepEqual(kept, []);
  });

  it("treats a PEM block or a service-account JSON as secret, with the embedded key and client secret alone", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkq\\n-----END PRIVATE KEY-----";
    const account = JSON.stringify({ type: "service_account", project_id: "demo", private_key: pem, client_email: "svc@demo.iam.example" });
    const oauth = JSON.stringify({ client_id: "id-1", client_secret: "oauth-client-secret-55" });
    const found = secrets.envFileSecrets({ GOOGLE_CREDENTIALS_JSON_BLOB: account, SERVICE_ACCOUNT: oauth, CERT_BLOCK: pem });
    for (const value of [account, pem, oauth, "oauth-client-secret-55"]) assert.ok(found.includes(value), value);
    const truncated = '{ "private_key": "abc-truncated';
    assert.deepEqual(secrets.envFileSecrets({ SERVICE_ACCOUNT: truncated }), [truncated]);
    assert.deepEqual(secrets.envFileSecrets({ LIST: "[1,2]", NULLISH: "null", NUMBER: "42" }), []);
    assert.deepEqual(secrets.envFileSecrets({ SETTINGS: JSON.stringify({ project_id: "demo", region: "sa-east" }) }), []);
  });

  it("takes everything between :// and the last @ as userinfo, so a raw slash or hash in the password is covered", () => {
    const url = "mongodb+srv://u:ab/cd#ef@cluster0.example.net/db?x=1";
    const found = secrets.envFileSecrets({ MONGO_URL: url });
    assert.deepEqual(found.sort(), [url, "ab/cd#ef"].sort());
    assert.deepEqual(secrets.envFileSecrets({ A_URL: "redis://:only-pass-1@cache.example:6379" }).sort(), ["only-pass-1", "redis://:only-pass-1@cache.example:6379"].sort());
    assert.ok(secrets.envFileSecrets({ A_URL: "amqp://svc:p@ss@broker.example/vhost" }).includes("p@ss"));
    assert.deepEqual(secrets.envFileSecrets({ SITE_URL: "https://example.com/docs/a@b", FILE_URL: "file:///srv/data", WS_URL: "wss://ws.example:443/a/b" }), []);
  });

  it("ignores empty values and values that only look like URLs without credentials", () => {
    assert.deepEqual(secrets.envFileSecrets({ API_KEY: "", SITE_URL: "https://example.com/path@not-userinfo", NOTE: "mail me at a@b.c" }), []);
  });

  it("finds credentials in values that hold several URLs", () => {
    const found = secrets.envFileSecrets({ HOSTS: "https://a:first-pass-1@x.example, https://b:second-pass-2@y.example" });
    assert.ok(found.includes("first-pass-1") && found.includes("second-pass-2"));
  });
});

describe("client redactor", () => {
  it("redacts every secret shape and leaves plain configuration, even inside other words", async () => {
    const client = await openMcpClient({ command: process.execPath, args: [SYNTH], envFile, timeoutMs: 8000 });
    try {
      for (const value of SECRET_VALUES) assert.equal(client.redact(`x ${value} y`), "x [redacted] y", value);
      assert.equal(client.redact(`x ${JSON.stringify(MONGO_URL)} y`).includes(MONGO_PASSWORD), false);
      for (const value of Object.values(PLAIN)) assert.equal(client.redact(`keep ${value} here`), `keep ${value} here`, value);
      assert.equal(client.redact("vbss-portfolio and America/Sao_Paulo"), "vbss-portfolio and America/Sao_Paulo");
    } finally {
      await client.close();
    }
  });
});

describe("collector snapshot", () => {
  it("keeps non-secret values from the source and redacts the secret ones", async () => {
    const plain = await collector.collectSource(makeSource(mcpConfig({ SYNTH_LEAK: "ORGS", SYNTH_REVISION: "plain" })), { timeoutMs: 8000 });
    assert.equal(plain.status, "ok", plain.error ?? "");
    assert.deepEqual(collectStore.getSnapshot(plain.snapshotId ?? "")?.notes, ["debug vbss"]);
    for (const [key, secret] of [["MONGO_PRIMARY_URL", MONGO_URL], ["GITHUB_TOKEN", TOKEN], ["SEARCH_API_KEY", API_KEY], ["OAUTH_CLIENT_SECRET", CLIENT_SECRET]] as const) {
      const source = makeSource(mcpConfig({ SYNTH_LEAK: key, SYNTH_REVISION: key }));
      const run = await collector.collectSource(source, { timeoutMs: 8000 });
      assert.equal(run.status, "ok", run.error ?? "");
      const stored = collectStore.getSnapshot(run.snapshotId ?? "");
      assert.deepEqual(stored?.notes, ["debug [redacted]"], key);
      assert.equal(JSON.stringify(stored).includes(secret), false);
    }
  });

  it("redacts a collection failure message the same way", async () => {
    const leakingFailure = await collector.collectSource(makeSource(mcpConfig({ SYNTH_LEAK: "PROJECT", SYNTH_SNAPSHOT: "fail" })), { timeoutMs: 8000 });
    assert.equal(leakingFailure.status, "failed");
    assert.match(leakingFailure.error ?? "", /snapshot unavailable plataforma/);
    const secretFailure = await collector.collectSource(makeSource(mcpConfig({ SYNTH_LEAK: "GITHUB_TOKEN", SYNTH_SNAPSHOT: "fail" })), { timeoutMs: 8000 });
    assert.match(secretFailure.error ?? "", /snapshot unavailable \[redacted\]/);
  });
});

describe("source check health", () => {
  it("keeps plain problems readable and redacts secrets", async () => {
    const plain = await check.checkSource(makeSource(mcpConfig({ SYNTH_LEAK: "HOSTS", SYNTH_HEALTH: "fail" })), { timeoutMs: 8000 });
    assert.ok(plain.check.problems.includes(`debug ${PLAIN.HOSTS}`), plain.check.problems.join("|"));
    const secret = await check.checkSource(makeSource(mcpConfig({ SYNTH_LEAK: "MONGO_READER_URL", SYNTH_HEALTH: "fail" })), { timeoutMs: 8000 });
    assert.ok(secret.check.problems.includes("debug [redacted]"), secret.check.problems.join("|"));
    assert.equal(JSON.stringify(secret.check).includes(ENCODED_PASSWORD), false);
  });
});

describe("agent run config", () => {
  it("lists only the secret values and leaves plain configuration out of the run redactor", () => {
    const created = makeSource(mcpConfig({}));
    const built = profile.buildMcpConfig(profile.planSources(agentConfig([created.id])));
    for (const value of SECRET_VALUES) assert.ok(built.secrets.includes(value), `missing ${value}`);
    for (const value of Object.values(PLAIN)) assert.equal(built.secrets.includes(value), false, value);
    const redact = secrets.createRunRedactor(built.secrets);
    assert.equal(redact(`url ${MONGO_URL} token ${TOKEN} pw ${MONGO_PASSWORD}`), "url [redacted] token [redacted] pw [redacted]");
    const plainText = `orgs ${PLAIN.ORGS}, project ${PLAIN.PROJECT}, repo ${PLAIN.REPOS}, ${PLAIN.HOSTS}, ${PLAIN.TIMEZONE}, ${PLAIN.FEATURES}`;
    assert.equal(redact(plainText), plainText);
  });
});
