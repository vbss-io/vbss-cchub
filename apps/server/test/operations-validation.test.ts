import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { s1Sandbox } from "./helpers/s1-env.js";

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

describe("secret detection in mcp sources", () => {
  it("rejects env names ending in _PAT or containing PASSPHRASE, without echoing the value", () => {
    for (const env of [{ GITHUB_PAT: "ghp_x" }, { DEPLOY_PAT: "plain" }, { SSH_PASSPHRASE: "plain" }, { my_passphrase_value: "plain" }]) {
      const key = Object.keys(env)[0] as string;
      assert.throws(
        () => validation.parseSourceInput(mcp({ env })),
        (err: Error) => err.message.includes(`config.env.${key}`) && !err.message.includes(Object.values(env)[0] as string),
        key,
      );
    }
  });

  it("rejects credential-looking env values under any name and never echoes them", () => {
    const samples: Record<string, string> = {
      A: "ghp_abcdef",
      B: "gho_abcdef",
      C: "ghs_abcdef",
      D: "ghu_abcdef",
      E: "github_pat_abcdef",
      F: "glpat-abcdef",
      G: "sk-abcdef",
      H: "sk_live_abcdef",
      I: "rk_live_abcdef",
      J: "xoxb-abcdef",
      K: "xoxp-abcdef",
      L: "AKIAABCDEF123456",
      M: "ASIAABCDEF123456",
      N: "AIzaSyABCDEF",
      O: "eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl",
      P: "Bearer ghp_abcdef",
      Q: "x=sk-abcdef",
    };
    for (const [name, value] of Object.entries(samples)) {
      assert.throws(
        () => validation.parseSourceInput(mcp({ env: { [name]: value } })),
        (err: Error) => err.message.includes(`config.env.${name}`) && !err.message.includes(value),
        value,
      );
    }
    assert.throws(() => validation.parseSourceInput(mcp({ env: { GITHUB_PAT: "ghp_x" } })), /GITHUB_PAT/);
    assert.throws(() => validation.parseSourceInput(mcp({ env: { AUTH_URL: "ghp_x" } })), /AUTH_URL/);
  });

  it("rejects args that carry a secret, naming the position and not the value", () => {
    const cases: [string[], number][] = [
      [["--token=abc123"], 0],
      [["run", "--password=hunter2"], 1],
      [["--secret=s"], 0],
      [["--api-key=k"], 0],
      [["--apikey=k"], 0],
      [["--client-secret=c"], 0],
      [["--TOKEN=abc123"], 0],
      [["serve", "--token", "abc123"], 2],
      [["--password", "hunter2"], 1],
      [["--api-key", "k"], 1],
      [["--client-secret", "c"], 1],
      [["--url", "ghp_abcdef"], 1],
      [["Bearer sk-abcdef"], 0],
    ];
    for (const [args, position] of cases) {
      assert.throws(
        () => validation.parseSourceInput(mcp({ args })),
        (err: Error) => err.message.includes(`config.args[${position}]`) && !/abc123|hunter2|ghp_abcdef|sk-abcdef/.test(err.message),
        args.join(" "),
      );
    }
  });

  it("accepts ordinary values", () => {
    const input = validation.parseSourceInput(
      mcp({
        args: ["server.js", "--port", "8080", "--token-file=/etc/demo/token", "--token=", "--verbose", "--token", "--other", "/data/sk-notes", "--url=https://example.test/path"],
        env: { AUTH_URL: "https://example.test", REGION: "north", DATA_DIR: "/var/data/risk-report", GITHUB_PAT: "", NOTE: "task-list and desk-1" },
        envFile: "/secrets/demo.env",
      }),
    );
    assert.equal(input.config.kind, "mcp");
    assert.equal((input.config as { env: Record<string, string> }).env.AUTH_URL, "https://example.test");
  });
});
