import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";
import type { McpSourceConfig } from "../src/operations/types.js";

const box = s1Sandbox("cch-ops-validation-", { HUB_DELEGATION: "1" });

type Validation = typeof import("../src/operations/validation.js");
let validation: Validation;
let dbHandle: import("better-sqlite3").Database;

before(async () => {
  validation = await import("../src/operations/validation.js");
  dbHandle = (await import("../src/db.js")).db;
});

after(() => {
  dbHandle.close();
  rmSync(box.tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const mcp = (extra: Record<string, unknown>): Record<string, unknown> => ({
  name: "Demo",
  config: { kind: "mcp", serverName: "demo-source", command: "node", args: [], env: {}, envFile: null, ...extra },
});

type Extra = Record<string, unknown>;
type Positive = [label: string, extra: Extra, location: string, reason: RegExp, secret: string];

const GH = "ghp_abcdefABCDEF1234567890";
const JWT = "eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjM0NTYifQ.";
const GOOGLE = `AIza${"A".repeat(35)}`;

const POSITIVES: Positive[] = [
  ["github token as url user in env", { env: { AUTH_URL: `https://${GH}@github.com/o/r` } }, "config.env.AUTH_URL", /GitHub token/, GH],
  ["github token as url user in args", { args: [`https://${GH}@github.com/o/r`] }, "config.args[0]", /GitHub token/, GH],
  ["github token after a comma", { env: { LIST: `a,${GH}` } }, "config.env.LIST", /GitHub token/, GH],
  ["github token in parentheses", { env: { LIST: `(${GH})` } }, "config.env.LIST", /GitHub token/, GH],
  ["openai style key in brackets", { env: { LIST: "[sk-abcdefghijklmnopqrstuv]" } }, "config.env.LIST", /API secret key/, "sk-abcdefghijklmnopqrstuv"],
  ["github token after a percent escape", { env: { LIST: `%3D${GH}` } }, "config.env.LIST", /GitHub token/, GH],
  ["gho token", { env: { X: "gho_abcdefABCDEF1234567890" } }, "config.env.X", /GitHub token/, "gho_abcdefABCDEF1234567890"],
  ["ghs token", { env: { X: "ghs_abcdefABCDEF1234567890" } }, "config.env.X", /GitHub token/, "ghs_abcdefABCDEF1234567890"],
  ["ghu token", { env: { X: "ghu_abcdefABCDEF1234567890" } }, "config.env.X", /GitHub token/, "ghu_abcdefABCDEF1234567890"],
  ["ghr token", { env: { X: "ghr_abcdefABCDEF1234567890" } }, "config.env.X", /GitHub token/, "ghr_abcdefABCDEF1234567890"],
  ["fine grained github token", { env: { X: "github_pat_abcdefABCDEF1234567890_x" } }, "config.env.X", /GitHub token/, "github_pat_abcdefABCDEF1234567890_x"],
  ["gitlab token", { env: { X: "glpat-abcdefABCDEF1234567890" } }, "config.env.X", /GitLab token/, "glpat-abcdefABCDEF1234567890"],
  ["anthropic style key", { env: { X: "sk-ant-api03-abcdefABCDEF1234567890" } }, "config.env.X", /API secret key/, "sk-ant-api03-abcdefABCDEF1234567890"],
  ["stripe live key", { env: { X: "sk_live_abcdefghijklmnop" } }, "config.env.X", /Stripe key/, "sk_live_abcdefghijklmnop"],
  ["stripe restricted test key", { env: { X: "rk_test_abcdefghijklmnop" } }, "config.env.X", /Stripe key/, "rk_test_abcdefghijklmnop"],
  ["slack token", { env: { X: "xoxb-1234567890-abc" } }, "config.env.X", /Slack token/, "xoxb-1234567890-abc"],
  ["aws access key id", { env: { X: "AKIAABCDEFGHIJKLMNOP" } }, "config.env.X", /AWS access key/, "AKIAABCDEFGHIJKLMNOP"],
  ["aws session key id", { env: { X: "ASIAABCDEFGHIJKLMNOP" } }, "config.env.X", /AWS access key/, "ASIAABCDEFGHIJKLMNOP"],
  ["google api key", { env: { X: GOOGLE } }, "config.env.X", /Google API key/, GOOGLE],
  ["unsigned jwt", { env: { X: JWT } }, "config.env.X", /JWT/, JWT],
  ["signed jwt after a separator", { env: { X: "t=eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl" } }, "config.env.X", /JWT/, "eyJhbGciOiJIUzI1"],
  ["url password in env", { env: { AUTH_URL: "https://user:hunter2pass@host.test" } }, "config.env.AUTH_URL", /URL that contains a password/, "hunter2pass"],
  ["database url password", { env: { DATABASE_URL: "postgres://admin:S3cretPass@db.test/x" } }, "config.env.DATABASE_URL", /URL that contains a password/, "S3cretPass"],
  ["mongodb srv password", { env: { X: "mongodb+srv://u:pw9@cluster.test/db" } }, "config.env.X", /URL that contains a password/, "pw9"],
  ["redis password", { env: { X: "redis://:pw9@cache.test:6379" } }, "config.env.X", /URL that contains a password/, "pw9"],
  ["amqp password", { env: { X: "amqp://guest:pw9@mq.test" } }, "config.env.X", /URL that contains a password/, "pw9"],
  ["url password in an equals flag", { args: ["--url=https://user:abc123xyz@host.test"] }, "config.args[0]", /URL that contains a password/, "abc123xyz"],
  ["authorization header in env", { env: { HEADERS: "Authorization: Bearer abc123def456ghi789" } }, "config.env.HEADERS", /authorization header/, "abc123def456ghi789"],
  ["basic scheme value", { env: { X: "Basic dXNlcjpwYXNzd29yZA==" } }, "config.env.X", /authorization header/, "dXNlcjpwYXNzd29yZA"],
  ["authorization header in args", { args: ["--header", "Authorization: Bearer abc123def456ghi789"] }, "config.args[1]", /authorization header/, "abc123def456ghi789"],
  ["authorization token scheme", { env: { X: "authorization: token abc123def456ghi789" } }, "config.env.X", /authorization header/, "abc123def456ghi789"],
  ["flag with underscore name", { args: ["--access_token=x1"] }, "config.args[0]", /credential flag/, "x1"],
  ["client secret flag", { args: ["--client_secret=x1"] }, "config.args[0]", /credential flag/, "x1"],
  ["api key flag", { args: ["--api_key=x1"] }, "config.args[0]", /credential flag/, "x1"],
  ["token flag with next value", { args: ["--token", "v4lu3"] }, "config.args[1]", /credential flag/, "v4lu3"],
  ["uppercase password flag", { args: ["serve", "--PASSWORD=hunter2"] }, "config.args[1]", /credential flag/, "hunter2"],
  ["single dash private key flag with next value", { args: ["-private-key", "pem1"] }, "config.args[1]", /credential flag/, "pem1"],
  ["passphrase flag", { args: ["--passphrase=pp1"] }, "config.args[0]", /credential flag/, "pp1"],
  ["credential flag in command", { command: "npx server --token=abc" }, "config.command", /credential flag/, "abc"],
  ["credential flag with next value in command", { command: "npx server --password hunter2 --verbose" }, "config.command", /credential flag/, "hunter2"],
  ["token inside command", { command: `node ${GH}` }, "config.command", /GitHub token/, GH],
  ["authorization header inside command", { command: "curl -H Authorization: Bearer abc123def456ghi789" }, "config.command", /authorization header/, "abc123def456ghi789"],
  ["token as env key with empty value", { env: { [GH]: "" } }, "config.env key[0]", /GitHub token/, GH],
  ["url password as env key", { env: { "https://u:pw9@h.test": "" } }, "config.env key[0]", /URL that contains a password/, "pw9"],
  ["gpg passphrase named env key", { env: { GPG_PASSPHRASE: "abc" } }, "config.env.GPG_PASSPHRASE", /looks like a secret/, "abc"],
  ["secret named env key", { env: { API_TOKEN: "abc" } }, "config.env.API_TOKEN", /looks like a secret/, "abc"],
  ["pat named env key", { env: { GITHUB_PAT: "plain" } }, "config.env.GITHUB_PAT", /looks like a secret/, "plain"],
  ["passphrase named env key", { env: { my_passphrase_value: "plain" } }, "config.env.my_passphrase_value", /looks like a secret/, "plain"],
];

const NEGATIVES: [label: string, extra: Extra][] = [
  ["REGION=ASIA_PACIFIC", { env: { REGION: "ASIA_PACIFIC" } }],
  ["MARKET=ASIAN", { env: { MARKET: "ASIAN" } }],
  ["LANG=sk-SK", { env: { LANG: "sk-SK" } }],
  ["NOTE=risk sk-2 item", { env: { NOTE: "risk sk-2 item" } }],
  ["NAME_LABEL=AIzaTest", { env: { NAME_LABEL: "AIzaTest" } }],
  ["AUTH_URL=https://example.test", { env: { AUTH_URL: "https://example.test" } }],
  ["AUTH_URL=https://user@example.test", { env: { AUTH_URL: "https://user@example.test" } }],
  ["AUTH_URL with a port and no userinfo", { env: { AUTH_URL: "https://example.test:8080/a@b" } }],
  ["--locale sk-SK", { args: ["--locale", "sk-SK"] }],
  ["--locale=sk-SK", { args: ["--locale=sk-SK"] }],
  ["-y sk-mcp-server", { args: ["-y", "sk-mcp-server"] }],
  ["--no-password serve", { args: ["--no-password", "serve"] }],
  ["--skip-token /data", { args: ["--skip-token", "/data"] }],
  ["--token-file /x", { args: ["--token-file", "/x"] }],
  ["--password-file=/x", { args: ["--password-file=/x"] }],
  ["--token= empty", { args: ["--token="] }],
  ["--token followed by another flag", { args: ["--token", "--verbose"] }],
  ["--token as the last arg", { args: ["serve", "--token"] }],
  ["path /data/sk-notes", { args: ["/data/sk-notes"] }],
  ["windows path with AKIA-readme", { args: ["C:\\keys\\AKIA-readme.txt"] }],
  ["semver", { env: { VERSION: "1.2.3" }, args: ["1.2.3"] }],
  ["uuid", { env: { REQUEST: "123e4567-e89b-12d3-a456-426614174000" } }],
  ["base64-ish id under 20 chars", { env: { ID: "dXNlcjpwYXNzd29y", OTHER: "aB3dE5gH7jK9mN1" } }],
  ["token word without authorization context", { env: { NOTE: "token abcdefghijklmnop" } }],
  ["passphrase file env key", { env: { GPG_PASSPHRASE_FILE: "/x" } }],
  ["passphrase path env key", { env: { SSH_PASSPHRASE_PATH: "/x" } }],
  ["pat dir env key", { env: { GITHUB_PAT_DIR: "/x" } }],
  ["empty secret named key", { env: { API_TOKEN: "" } }],
  ["command with ordinary flags", { command: "npx --yes server --token-file /x --no-password" }],
  ["command with empty token flag", { command: "npx server --token=" }],
];

describe("credential rules reject", () => {
  for (const [label, extra, location, reason, secret] of POSITIVES) {
    it(label, () => {
      assert.throws(
        () => validation.parseSourceInput(mcp(extra)),
        (err: Error) => {
          assert.ok(err.message.startsWith(location), `${err.message} should start with ${location}`);
          assert.match(err.message, reason);
          assert.equal(err.message.includes(secret), false, "message must not echo the value");
          const key = Object.keys((extra.env ?? {}) as Record<string, string>)[0];
          if (key !== undefined && key === secret) assert.equal(err.message.includes(key), false);
          return true;
        },
      );
    });
  }
});

describe("credential keys are never echoed", () => {
  const key = `ghp_${"A".repeat(40)}`;
  it("uses the positional form when an env key is a credential and its value is not a string", () => {
    assert.throws(
      () => validation.parseSourceInput(mcp({ env: { REGION: "north", [key]: 1 } })),
      (err: Error) => {
        assert.equal(err.message, "config.env key[1] must be a string");
        assert.equal(err.message.includes(key), false);
        return true;
      },
    );
  });

  it("uses the positional form for a url password key", () => {
    assert.throws(
      () => validation.parseSourceInput(mcp({ env: { "https://u:pw9@h.test": null } })),
      (err: Error) => err.message === "config.env key[0] must be a string",
    );
  });

  it("keeps the named form for an ordinary key", () => {
    assert.throws(() => validation.parseSourceInput(mcp({ env: { REGION: 1 } })), /config\.env\.REGION must be a string/);
  });
});

describe("credential rules accept", () => {
  for (const [label, extra] of NEGATIVES) {
    it(label, () => {
      assert.doesNotThrow(() => validation.parseSourceInput(mcp(extra)));
    });
  }

  it("keeps the values it accepted", () => {
    const input = validation.parseSourceInput(mcp({ args: ["server.js", "--port", "8080"], env: { AUTH_URL: "https://example.test", REGION: "north" }, envFile: "/secrets/demo.env" }));
    const config = input.config as { env: Record<string, string>; args: string[]; envFile: string };
    assert.equal(config.env.AUTH_URL, "https://example.test");
    assert.deepEqual(config.args, ["server.js", "--port", "8080"]);
    assert.equal(config.envFile, "/secrets/demo.env");
  });
});

describe("credential rules on unchanged fields", () => {
  const legacy = (): McpSourceConfig => ({
    kind: "mcp",
    serverName: "demo-source",
    command: "node",
    args: ["--token=abc123"],
    env: { API_TOKEN: "leaked", AUTH_URL: "https://u:pw9@h.test" },
    envFile: null,
  });

  it("skips value checks for fields equal to the baseline", () => {
    const input = validation.parseSourceInput({ name: "Demo", config: legacy() }, "source", legacy());
    assert.equal(input.name, "Demo");
  });

  it("still checks a changed field and an added env entry", () => {
    assert.throws(() => validation.parseSourceInput({ name: "Demo", config: { ...legacy(), args: ["--token=other"] } }, "source", legacy()), /config\.args\[0\]/);
    assert.throws(() => validation.parseSourceInput({ name: "Demo", config: { ...legacy(), env: { ...legacy().env, X: GH } } }, "source", legacy()), /config\.env\.X/);
    assert.throws(() => validation.parseSourceInput({ name: "Demo", config: { ...legacy(), command: "node --token=abc" } }, "source", legacy()), /config\.command/);
  });

  it("checks everything when the baseline is not an mcp config", () => {
    assert.throws(() => validation.parseSourceInput({ name: "Demo", config: legacy() }, "source", { kind: "path", path: "/x" }), /config\.command|config\.args\[0\]/);
  });
});

describe("credential rules run in linear time", () => {
  const big = 100_000;
  const samples: [string, string][] = [
    ["plain letters", "a".repeat(big)],
    ["repeated jwt starts", "-eyJ".repeat(big / 4)],
    ["repeated jwt starts with dots", "-eyJabcdefgh.".repeat(Math.floor(big / 13))],
    ["repeated github prefixes", "ghp_".repeat(big / 4)],
    ["repeated sk prefixes", "sk-sk-".repeat(Math.floor(big / 6))],
    ["repeated url separators", "a://".repeat(big / 4)],
    ["long authority", `a://${"b:".repeat(big / 2)}`],
    ["repeated bearer words", "bearer ".repeat(Math.floor(big / 7))],
    ["authorization with long whitespace", `authorization token${" ".repeat(big)}`],
    ["repeated percent escapes", "%41".repeat(Math.floor(big / 3))],
    ["repeated flags", "--token ".repeat(big / 8)],
  ];
  for (const [label, value] of samples) {
    it(`${label} (100 KB)`, () => {
      const run = (): void => void validation.scrubMcpConfig({ kind: "mcp", serverName: "demo-source", command: value.slice(0, 1000), args: [value], env: { X: value }, envFile: null });
      run();
      const started = performance.now();
      run();
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 100, `${label} took ${elapsed.toFixed(1)} ms`);
    });
  }

  it("checks a 100 KB env value through the parser in under 100 ms", () => {
    const value = `${"a".repeat(50_000)} ${"-eyJ".repeat(12_500)}`;
    const started = performance.now();
    validation.parseSourceInput(mcp({ env: { X: value } }));
    assert.ok(performance.now() - started < 100);
  });
});

describe("scrubMcpConfig", () => {
  const scrub = (config: Partial<McpSourceConfig>) => validation.scrubMcpConfig({ kind: "mcp", serverName: "demo-source", command: "node", args: [], env: {}, envFile: null, ...config });

  it("blanks env values, trims inline flag values and drops flag pairs and stray credentials", () => {
    const result = scrub({
      command: `npx --password hunter2 server --token=abc ${GH}`,
      args: ["--token", "v1", "--api-key=k", "keep", "--url=https://u:pw9@h.test"],
      env: { API_TOKEN: "x", AUTH_URL: "https://u:pw9@h.test", REGION: "north", [GH]: "" },
    });
    assert.equal(result.config.command, "npx server --token=");
    assert.deepEqual(result.config.args, ["--api-key=", "keep"]);
    assert.deepEqual(result.config.env, { API_TOKEN: "", AUTH_URL: "", REGION: "north" });
    assert.ok(result.findings.length >= 6);
    assert.equal(JSON.stringify(result).includes("pw9"), false);
    assert.equal(JSON.stringify(result).includes(GH), false);
    assert.doesNotThrow(() => validation.parseSourceInput({ name: "Demo", config: result.config }));
  });

  it("falls back to the executable when the whole command still looks like a header", () => {
    const result = scrub({ command: "curl -H Authorization: Bearer abc123def456ghi789" });
    assert.equal(result.config.command, "curl");
    assert.deepEqual(result.findings.map((finding) => finding.location), ["config.command"]);
  });

  it("keeps dropping until no credential flag sits next to a plain word", () => {
    const first = scrub({ args: ["--token", `--api-key=ghp_${"A".repeat(40)}`, "serve"] });
    assert.doesNotThrow(() => validation.parseSourceInput({ name: "Demo", config: first.config }));
    assert.equal(JSON.stringify(first).includes("ghp_"), false);
    const second = scrub({ args: ["--pass", "--secret", "pw9", "keep"] });
    assert.doesNotThrow(() => validation.parseSourceInput({ name: "Demo", config: second.config }));
    assert.equal(JSON.stringify(second).includes("pw9"), false);
  });

  it("replaces a command that is removed entirely with a placeholder and warns", () => {
    const result = scrub({ command: "postgres://u:pw9@h/db" });
    assert.equal(result.config.command, "REPLACE_ME");
    assert.ok(result.findings.some((finding) => finding.location === "config.command" && /command removed because it contained a credential/.test(finding.reason)));
    assert.equal(JSON.stringify(result).includes("pw9"), false);
    assert.doesNotThrow(() => validation.parseSourceInput({ name: "Demo", config: result.config }));
  });

  it("leaves a clean config untouched", () => {
    const result = scrub({ command: "node", args: ["a.js"], env: { REGION: "north" } });
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.config.env, { REGION: "north" });
  });
});
