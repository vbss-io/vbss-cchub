import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { serverDir } from "./helpers.js";
import { after, before, beforeEach, describe, it } from "node:test";
import { s2Sandbox, s2StartHub, type S2Hub } from "./helpers/s2-env.js";

const box = s2Sandbox("cch-ops-d4-", { HUB_DELEGATION: "1" });

const { db } = await import("../src/db.js");
const { isSecretKeyName, isSecretEnvName, envFileSecrets, baseSecretName } = await import("../src/secrets.js");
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
    "PGPASSWORD",
    "TS_AUTHKEY",
    "AUTHORIZATION",
    "AUTHORITY_TOKEN",
    "AZURE_STORAGE_KEY1",
    "STRIPE_KEY_LIVE",
    "DOCKER_AUTH_CONFIG",
    "NPM_AUTHTOKEN",
    "GITHUBTOKEN",
    "clientSecret",
    "API_KEYS",
    "API_KEY",
    "X_PRIVATE_KEY",
    "STRIPE_<ACCOUNT>_API_KEY",
    "DB_PASSWORD",
    "SESSION_TOKEN",
    "OAUTH_CLIENT_SECRET",
    "X_PAT",
    "KEYSTORE_PASSWORD",
    "KEYSTORE",
    "AUTH_URL_TOKEN",
    "API_TOKEN",
    "DB_PASS",
    "DB_PWD",
    "SERVICE_CREDENTIALS",
    "OPENAI_APIKEY",
    "AWS_ACCESS_KEY_ID",
    "KEY",
    "AZURE_STORAGE_CONNECTION_STRING_KEY",
    "BASIC_AUTH",
    "KEY_PASSPHRASE",
    "stripe_token",
    "keyVaultSecret",
    "KEYVAULTSECRET",
    "passportSecret",
    "authorSecret",
    "keywordSecret",
    "KEY_EVENTSECRET",
    "commonKey",
    "daemonKey",
    "standbyPassword",
    "BYPASSWORD",
    "ecomPassword",
    "telecomPassword",
    "intercomPassword",
    "COMPASSPHRASE",
    "AUTHORISATION",
    "PROXY_AUTHORISATION",
    "KEYVAULT_SECRET",
    "AUTHOR_TOKEN",
    "PASSPORT_KEY",
    "KEYWORD_API_KEY",
    "MONKEY_PASSWORD",
    "AUTH_MODE_SECRET",
    "X_AUTH_SOURCE_PASSWORD",
    "BYPASS_TOKEN",
  ];
  const plain = [
    "GA4_KEY_EVENTS_TOP",
    "AZURE_X_KEYVAULTS",
    "AZURE_KEYVAULT_EXCLUDE",
    "MONGO_X_AUTH_SOURCE",
    "KEYWORDS",
    "SEARCH_KEYWORDS",
    "MONKEY",
    "PASSPORT_NUMBER",
    "AUTHOR",
    "AUTHORS",
    "COMPASS",
    "BYPASS_CACHE",
    "PASSIVE_CHECK",
    "KEYBOARD_LAYOUT",
    "AUTH_MODE",
    "AUTH_TYPE",
    "AUTH_METHOD",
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

  it("never stops treating as secret a name that the base commit treated as secret, unless it holds a known plain word", () => {
    const base = (name: string): boolean =>
      ((/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i.test(name) && !/(URL|PATH|DIR|SOCK|FILE|NAME|SCOPE|LABEL|PORT|TARGET|MODE|SHELL|REGION|TYPE|PROMPTS|SDK|PROJECT_ID)$/i.test(name)) ||
        ((/_PAT$/i.test(name) || /PASSPHRASE/i.test(name)) && !/(URL|PATH|DIR|SOCK|FILE|NAME|SCOPE|LABEL|PORT|TARGET|MODE|SHELL|REGION|TYPE|PROMPTS|SDK|PROJECT_ID)$/i.test(name)) ||
        /(^|_)(PAT|PASS|PWD)$/i.test(name));
    const plainWords = /KEYVAULT|KEY_EVENT|KEYWORD|KEYBOARD|KEYSPACE|AUTH_SOURCE|AUTH_MODE|AUTH_TYPE|AUTH_URL|AUTH_METHOD|AUTHOR(?!IZ|IT)|MONKEY|PASSPORT|COMPASS|BYPASS|PASSIVE|PASSENGER/i;
    const root = join(serverDir, "..", "..");
    const files = [...readdirSync(join(serverDir, "test")).map((name) => join(serverDir, "test", name)), ...readdirSync(join(serverDir, "src"), { recursive: true, encoding: "utf8" }).map((name) => join(serverDir, "src", name))].filter((file) => file.endsWith(".ts") && existsSync(file) && statSync(file).isFile());
    assert.ok(root.length > 0 && files.length > 50);
    const names = new Set<string>();
    for (const file of files) for (const match of readFileSync(file, "utf8").matchAll(/[A-Za-z_][A-Za-z0-9_]{2,}/g)) names.add(match[0]);
    let checked = 0;
    for (const name of names) {
      if (!base(name)) continue;
      checked += 1;
      if (!isSecretKeyName(name)) assert.match(name, plainWords, `${name} was secret at the base commit`);
    }
    assert.ok(checked > 200, `only ${checked} names checked`);
    for (const name of ["PGPASSWORD", "TS_AUTHKEY", "AUTHORIZATION", "AZURE_STORAGE_KEY1", "STRIPE_KEY_LIVE", "DOCKER_AUTH_CONFIG", "NPM_AUTHTOKEN", "GITHUBTOKEN", "clientSecret", "API_KEYS"]) assert.equal(base(name), true, name);
  });

  it("matches the base rule for 5,000 generated names unless whole plain words explain the difference", () => {
    const secretWords = ["KEY", "TOKEN", "SECRET", "PASSWORD", "PASS", "PWD", "AUTH", "AUTHORIZATION", "CREDENTIAL", "PASSPHRASE", "PASSWD", "PAT"];
    const filler = ["HOST", "DATA", "USER", "SITE", "COMMON", "DAEMON", "STANDBY", "ECOM", "TELECOM", "INTERCOM", "ACCOUNT", "STORE", "REGION", "FILE", "URL", "NAME", "PORT", "MODE", "TOP", "LIMIT"];
    const plainUnits: string[][] = [["KEYVAULT"], ["KEYVAULTS"], ["KEY", "VAULT"], ["KEY", "VAULTS"], ["KEY", "EVENT"], ["KEY", "EVENTS"], ["KEYWORD"], ["KEYWORDS"], ["KEYBOARD"], ["KEYSPACE"], ["AUTH", "SOURCE"], ["AUTH", "MODE"], ["AUTH", "TYPE"], ["AUTH", "URL"], ["AUTH", "METHOD"], ["AUTHOR"], ["AUTHORS"], ["MONKEY"], ["MONKEYS"], ["PASSPORT"], ["PASSPORTS"], ["COMPASS"], ["BYPASS"], ["PASSIVE"], ["PASSENGER"], ["PASSENGERS"]];
    const base = (name: string): boolean => baseSecretName(name);
    let seed = 20_260_101;
    const next = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    const pick = <T,>(list: readonly T[]): T => list[next(list.length)] as T;
    const camel = (words: string[]): string => words.map((word, index) => (index === 0 ? word.toLowerCase() : word[0] + word.slice(1).toLowerCase())).join("");
    let explained = 0;
    let secretNames = 0;
    for (let count = 0; count < 5000; count += 1) {
      const units: { words: string[]; plain: boolean }[] = [];
      const length = 1 + next(4);
      for (let at = 0; at < length; at += 1) {
        const roll = next(10);
        if (roll < 4) units.push({ words: [pick(secretWords)], plain: false });
        else if (roll < 8) units.push({ words: [pick(filler)], plain: false });
        else units.push({ words: pick(plainUnits), plain: true });
      }
      const hasPlain = units.some((unit) => unit.plain);
      const words = units.flatMap((unit) => unit.words);
      const forms = hasPlain ? ["snake", "camel"] : ["snake", "camel", "joined"];
      const form = pick(forms);
      const name = form === "snake" ? words.join("_") : form === "camel" ? camel(words) : words.join("");
      const head = isSecretKeyName(name);
      const kept = units.filter((unit) => !unit.plain).flatMap((unit) => unit.words);
      const expected = hasPlain ? base(kept.join("_")) || kept.some((word) => base(word)) : base(form === "snake" ? name : form === "camel" ? words.join("_") : name);
      if (!hasPlain && form === "camel") {
        assert.equal(head, base(words.join("_")) || words.some((word) => base(word)) || base(name), name);
      } else {
        assert.equal(head, expected, `${name} (${form})`);
      }
      if (base(name) && !head) {
        explained += 1;
        assert.equal(hasPlain, true, `${name} stopped being secret without a plain word`);
        assert.equal(kept.length === 0 || (!base(kept.join("_")) && !kept.some((word) => base(word))), true, name);
      }
      if (head) secretNames += 1;
    }
    assert.ok(explained > 50 && secretNames > 1000, `${explained} ${secretNames}`);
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

describe("secret key names relax only whole single-case snake segments", () => {
  const stillSecret = [
    "AZURE_KEYVAULT_SECRETs",
    "AWS_BYPASS_TOKENs",
    "KEYVAULT_TOKENv2",
    "AUTHOR_KEYs",
    "keyEventsTOKENs",
    "keyVaultSecret",
    "KEYVAULTSECRET",
    "KEYFILE_KEYWORDS",
    "PASSWORDFILE_KEYVAULT",
    "TOKENTYPE_AUTHOR",
    "bypassWord",
    "compassWd",
    "STRIPE_<TOKEN>",
    "<SECRET>_VALUE",
    "KEYVAULT_<PASSWORD>",
    "API_KEY_EVENTS",
    "ACCESS_KEY_VAULT",
    "keyvault_secret",
    "Azure_Keyvault_Secret",
  ];
  const plain = ["GA4_KEY_EVENTS_TOP", "AZURE_X_KEYVAULTS", "AZURE_KEYVAULT_EXCLUDE", "MONGO_X_AUTH_SOURCE", "azure_x_keyvaults", "KEYWORDS", "AUTHOR"];

  it("keeps every adversarial name secret", () => {
    assert.deepEqual(stillSecret.filter((name) => !isSecretKeyName(name)), []);
  });

  it("frees only the intended plain names", () => {
    assert.deepEqual(plain.filter((name) => isSecretKeyName(name)), []);
  });

  it("never calls a name secret that the base rule did not", () => {
    const names = ["HOME", "PORT", "REGION", "KEY_VAULT_SECRET_NAME", "OAUTH_AUTH_URL", "PASSPORT_NUMBER", "DATABASE_URL"];
    assert.deepEqual(names.filter((name) => isSecretKeyName(name) && !baseSecretName(name)), []);
  });

  it("judges a placeholder by a neutral stand-in, and by its inner text when that names a secret", () => {
    const secret = ["STRIPE_API_KEY_<NAME>", "AZURE_TOKEN_<NAME>", "DB_PASSWORD_<TYPE>", "SECRET_KEY_<TYPE>", "OAUTH_TOKEN_<URL>", "KEY_<PASSPORT>", "TOKEN_<AUTH_URL>", "STRIPE_<TOKEN>", "<SECRET>_VALUE", "<KEY>", "STRIPE_<ACCOUNT>_API_KEY"];
    assert.deepEqual(secret.filter((name) => !isSecretKeyName(name)), []);
    assert.equal(isSecretKeyName("REGION_<NAME>"), false);
    assert.equal(isSecretKeyName("AZURE_<ORG>_KEYVAULTS"), false);
  });

  it("keeps the process-environment rule exactly as it was", () => {
    assert.equal(isSecretEnvName("PWD"), false);
    assert.equal(isSecretEnvName("GA4_KEY_EVENTS_TOP"), true);
    assert.equal(isSecretEnvName("API_TOKEN"), true);
  });

  it("does not free a key that a qualifier makes a credential", () => {
    assert.deepEqual(["CLIENT_KEY_VAULT", "STORAGE_KEY_EVENTS", "SHARED_KEY_VAULTS"].filter((name) => !isSecretKeyName(name)), []);
  });

  it("leaves mixed-case and non-snake names to the base rule", () => {
    const names = ["keyVaultUrl", "key-vault-secret", "key.events.token", "KeyEventsTop", "authSource", "Monkey_Password"];
    assert.deepEqual(names.filter((name) => isSecretKeyName(name) !== baseSecretName(name)), []);
  });
});
