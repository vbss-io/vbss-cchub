import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";

const box = s2Sandbox("cch-ops-d4-", { HUB_DELEGATION: "1" });

const { db } = await import("../src/db.js");
const { isSecretKeyName, envFileSecrets } = await import("../src/secrets.js");
const presets = await import("../src/operations/presets.js");
const { isSecretVariable } = await import("../src/operations/validation.js");

let hub: S2Hub;
const BASE = "/delegation/operations";
const agentBody = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ name: "Weekly review", config: { objective: "Summarise the week" }, ...extra });

before(async () => {
  hub = await s2StartHub(box);
  const res = await hub.http("PUT", "/delegation/settings", { features: { operations: true } });
  assert.equal(res.status, 200, res.text);
});

after(async () => {
  await hub.close();
  if (db.open) db.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

beforeEach(() => {
  db.exec(`DELETE FROM ops_agents; DELETE FROM ops_agent_revisions;`);
});

describe("secret-like key names", () => {
  const secret = [
    "API_TOKEN",
    "GITHUB_TOKEN",
    "CLIENT_SECRET",
    "DB_PASSWORD",
    "DB_PASS",
    "DB_PWD",
    "GITHUB_PAT",
    "SERVICE_CREDENTIALS",
    "SERVICE_CREDENTIAL",
    "STRIPE_API_KEY",
    "OPENAI_APIKEY",
    "SIGNING_PRIVATE_KEY",
    "AWS_ACCESS_KEY",
    "AWS_ACCESS_KEY_ID",
    "SERVICE_KEY",
    "KEY",
    "AZURE_STORAGE_CONNECTION_STRING",
    "BASIC_AUTH",
    "KEY_PASSPHRASE",
    "STRIPE_<ACCOUNT>_API_KEY",
    "stripe_token",
  ];
  const plain = [
    "GA4_KEY_EVENTS_TOP",
    "AZURE_X_KEYVAULTS",
    "MONGO_X_AUTH_SOURCE",
    "SEARCH_KEYWORDS",
    "KEYVAULT_NAME",
    "SITE_ID",
    "REGION",
    "PROJECT_ID",
    "API_TOKEN_FILE",
    "SECRET_PATH",
    "AUTH_SOURCE",
    "COMPASS_URL",
    "PASSIVE_MODE",
    "STRIPE_<ACCOUNT>_ID",
  ];

  for (const name of secret) it(`flags ${name}`, () => assert.equal(isSecretKeyName(name), true));
  for (const name of plain) it(`does not flag ${name}`, () => assert.equal(isSecretKeyName(name), false));

  it("is the one function used for presets, source env and env files", () => {
    assert.equal(isSecretVariable, isSecretKeyName);
    assert.deepEqual(envFileSecrets({ GA4_KEY_EVENTS_TOP: "5-items-here", STRIPE_API_KEY: "sk_live_value_123" }), ["sk_live_value_123"]);
  });

  it("keeps the value based detection of env files", () => {
    assert.deepEqual(envFileSecrets({ DATABASE: "mongodb://user:hunter2pw@host/db" }).includes("hunter2pw"), true);
    assert.deepEqual(envFileSecrets({ BLOB: "-----BEGIN PRIVATE KEY-----abc" }), ["-----BEGIN PRIVATE KEY-----abc"]);
  });
});

describe("preset env keys", () => {
  const preset = (env: unknown[]): Record<string, unknown> => ({
    id: "example",
    name: "Example",
    description: "An example.",
    kind: "mcp",
    mode: "collect",
    mcp: { serverName: "example", command: "npx", args: ["-y", "example-mcp"] },
    env,
    steps: [],
  });

  it("accepts keys that merely contain KEY or AUTH as plain keys", () => {
    const parsed = presets.parsePreset(
      preset([
        { key: "GA4_KEY_EVENTS_TOP", description: "How many.", required: false, secret: false, example: "5" },
        { key: "AZURE_X_KEYVAULTS", description: "Vaults.", required: false, secret: false },
        { key: "MONGO_X_AUTH_SOURCE", description: "Auth db.", required: false, secret: false },
      ]),
    );
    assert.equal(parsed.env.length, 3);
  });

  it("still requires secret true for a secret-like name", () => {
    assert.throws(() => presets.parsePreset(preset([{ key: "STRIPE_API_KEY", description: "Key.", required: true, secret: false }])), /must be true because STRIPE_API_KEY looks like a secret/);
  });

  it("accepts a <NAME> placeholder inside a key and applies the secret rule to it", () => {
    const parsed = presets.parsePreset(preset([{ key: "STRIPE_<ACCOUNT>_API_KEY", description: "Key of one account.", required: false, secret: true }]));
    assert.equal(parsed.env[0]?.key, "STRIPE_<ACCOUNT>_API_KEY");
    assert.throws(() => presets.parsePreset(preset([{ key: "STRIPE_<ACCOUNT>_API_KEY", description: "Key.", required: false, secret: false }])), /must be true because/);
  });

  for (const key of ["STRIPE_<>_KEY", "<1X>_A", "A<B", "A>B", "A-B", "A_<B C>_D", `${"A".repeat(65)}`]) {
    it(`rejects the key ${key.slice(0, 20)}`, () => {
      assert.throws(() => presets.parsePreset(preset([{ key, description: "x", required: false, secret: true }])), /key must match/);
    });
  }

  it("writes pattern keys as commented lines and plain keys as active lines", () => {
    const parsed = presets.parsePreset(
      preset([
        { key: "STRIPE_<ACCOUNT>_API_KEY", description: "Key of one account.", required: false, secret: true },
        { key: "SITE_ID", description: "Site.", required: true, secret: false },
      ]),
    );
    const lines = presets.renderEnvTemplate(parsed).split("\n");
    assert.ok(lines.includes("# STRIPE_<ACCOUNT>_API_KEY="));
    assert.ok(lines.includes("SITE_ID="));
    assert.equal(lines.some((line) => line.startsWith("STRIPE_<")), false);
    assert.ok(lines.some((line) => line.startsWith("# Key of one account. (optional, secret, pattern:")));
  });
});

describe("agent id on creation", () => {
  it("uses the given id and reads it back", async () => {
    const res = await hub.http("POST", `${BASE}/agents`, agentBody({ id: "finance-watch" }));
    assert.equal(res.status, 201, res.text);
    assert.equal((res.json as { id: string }).id, "finance-watch");
    assert.equal((await hub.http("GET", `${BASE}/agents/finance-watch`)).status, 200);
  });

  it("answers 409 when the id is taken and 400 when it is not a slug", async () => {
    assert.equal((await hub.http("POST", `${BASE}/agents`, agentBody({ id: "taken" }))).status, 201);
    const again = await hub.http("POST", `${BASE}/agents`, agentBody({ id: "taken" }));
    assert.equal(again.status, 409);
    for (const id of ["Bad Id", "-x", "A", "", "a".repeat(42), 7]) assert.equal((await hub.http("POST", `${BASE}/agents`, agentBody({ id }))).status, 400, String(id));
  });

  it("keeps the generated uuid without an id", async () => {
    const res = await hub.http("POST", `${BASE}/agents`, agentBody());
    assert.match((res.json as { id: string }).id, /^[0-9a-f-]{36}$/);
  });
});
